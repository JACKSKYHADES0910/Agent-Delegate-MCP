import { createHash, randomUUID } from 'node:crypto';
import { assertSafeText, maxPromptBytes, prepareContinuation, addPromptContext, outputLimitErrors } from './materials.mjs';
import { bufferLimits } from './buffer.mjs';
import { createGrantStore, normalizeCapabilityCatalog, normalizeCapabilityDescriptor, maxCapabilities } from './capabilities.mjs';
import { controlProtocolPrompt, parseWorkerControl } from './control-protocol.mjs';

export const maxJobAttempts = 3;
export const maxAssignments = 8;
export const maxRoundsDefault = 8;

const assignmentIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const replayableEventActions = new Set(['reply', 'approve', 'deny', 'takeover', 'ack', 'feedback', 'retry']);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function boundedInteger(value, fallback, min, max, name) {
  const number = value ?? fallback;
  if (!Number.isSafeInteger(number) || number < min || number > max)
    throw Error(`${name} 必须是 ${min} 至 ${max} 的整数。`);
  return number;
}

function cleanText(value, name, { required = true, max = 12000 } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') throw Error(name + ' 必须是字符串。');
  const text = value.trim();
  if (required && !text) throw Error(name + ' 不能为空。');
  if (text.length > max) throw Error(`${name} 不能超过 ${max} 字符。`);
  if (text) assertSafeText(text);
  return text;
}

function safeFailure(error) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{2,64}$/.test(error.code) ? error.code : 'WORKER_FAILED';
  let message = typeof error?.message === 'string' ? error.message.trim() : 'Worker 执行失败。';
  message = message.replace(/(?:[A-Za-z]:)?[\\/]Users[\\/][^\\/\s]+/gi, '[local-user]')
    .replace(/[\\/](?:home|Users)[\\/][^\\/\s]+/g, '[local-user]');
  if (!message || message.length > 600) message = message.slice(0, 600) || 'Worker 执行失败。';
  try { assertSafeText(message); } catch { message = 'Worker 执行失败，细节因安全限制已隐藏。'; }
  return { code, message };
}

function addUsage(total = {}, usage = {}) {
  const next = { ...total };
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens']) {
    if (Number.isSafeInteger(usage[key]) && usage[key] >= 0) next[key] = (next[key] || 0) + usage[key];
  }
  return next;
}

function preview(text, limit = 600) {
  return text.length <= limit ? text : text.slice(0, limit) + '…';
}

function resolutionDigest(action, content, grant) {
  return sha256(JSON.stringify({ action, content: content ?? null, grant: grant ?? null }));
}

function assertAllowedKeys(input, allowed, name) {
  if (!isObject(input)) throw Error(name + ' 参数必须是对象。');
  if (Object.keys(input).some(key => !allowed.has(key))) throw Error(name + ' 含未知参数。');
}

function normalizeEventKindList(kinds) {
  if (kinds === undefined) return undefined;
  if (!Array.isArray(kinds) || kinds.length > 16 || kinds.some(kind => typeof kind !== 'string' || !kind.trim()))
    throw Error('kinds 必须是最多 16 个非空字符串。');
  return [...new Set(kinds.map(kind => kind.trim()))];
}

export function createJobManager({
  router,
  bufferStore,
  doorbell,
  capabilityCatalog = [],
  onDoorbell = null,
  now = Date.now,
  ttlMs = 24 * 60 * 60_000,
  globalMaxConcurrency = 8
} = {}) {
  if (!router || !bufferStore || !doorbell) throw Error('Job Manager 缺少路由、Buffer 或 Doorbell 依赖。');
  if (!Number.isSafeInteger(globalMaxConcurrency) || globalMaxConcurrency < 1 || globalMaxConcurrency > 32)
    throw Error('globalMaxConcurrency 必须是 1 至 32 的整数。');

  const catalog = normalizeCapabilityCatalog(capabilityCatalog);
  const catalogById = new Map(catalog.map(item => [item.id, item]));
  const sessions = new Map();
  const jobs = new Map();
  const reminders = new Map();
  let globalRunning = 0;
  let sequence = 0;
  let shuttingDown = false;

  function jobFor(id) {
    if (typeof id !== 'string' || !id) throw Error('需要有效的 jobId。');
    const job = jobs.get(id);
    if (!job) throw Error('异步任务不存在或已经结束。');
    return job;
  }

  function sessionFor(id) {
    if (typeof id !== 'string' || !id) throw Error('需要有效的 sessionId。');
    const session = sessions.get(id);
    if (!session) throw Error('异步会话不存在、已结束或 MCP 进程已重启。');
    return session;
  }

  function canonicalProject(profile, project) {
    if (typeof router.authorizeProject !== 'function') throw Error('路由没有项目授权接口，无法创建 Work Buffer。');
    return router.authorizeProject({ profile, project });
  }

  function checkpoint(session, decision) {
    if (session.workflow) return;
    const events = doorbell.list({ sessionId: session.sessionId })
      .filter(event => ['pending', 'claimed', 'resolved'].includes(event.status));
    for (const event of events) {
      if (event.eventId === decision?.event.eventId) Object.assign(event, decision.event);
      if (event.status === 'resolved') event.payload = {};
      else if (event.kind === 'capability_request') {
        delete event.payload.descriptor;
        event.payload.permission = 'permission_needed';
      }
    }
    // Only persist review state. A recovery record must never become a runnable prompt.
    const saved = session.jobs.map(job => decision?.job.jobId === job.jobId ? decision.job : job).map(job => ({
      jobId: job.jobId, assignmentId: job.assignmentId, route: job.route,
      status: job.status, reviewState: job.reviewState, attempt: job.attempt, rounds: job.rounds,
      usage: job.usage, elapsedMs: job.elapsedMs, pendingEventId: job.pendingEventId,
      result: job.result, failure: job.failure
    }));
    try {
      bufferStore.checkpoint(session.sessionId, {
        kind: 'jobs', maxConcurrency: session.maxConcurrency, maxRounds: session.maxRounds,
        jobs: saved, events, capabilityAudit: decision?.audit ? [...session.capabilityAudit, decision.audit] : session.capabilityAudit
      });
      delete session.checkpointError;
    } catch (error) {
      session.checkpointError = '恢复记录写入失败，请保留当前进程并检查本地存储。';
      throw error;
    }
  }

  function notify(event) {
    try {
      onDoorbell?.({
        eventId: event.eventId, sessionId: event.sessionId, jobId: event.jobId,
        assignmentId: event.assignmentId, kind: event.kind, blocking: event.blocking,
        createdAt: event.createdAt
      });
    } catch { /* The queue is authoritative even when host notifications fail. */ }
  }

  function clearReminder(eventId) {
    clearTimeout(reminders.get(eventId));
    reminders.delete(eventId);
  }

  function remindOnExpiry(event) {
    clearReminder(event.eventId);
    if (event.status !== 'claimed') return;
    const timer = setTimeout(() => {
      reminders.delete(event.eventId);
      const pending = doorbell.list({ jobId: event.jobId, includeClosed: false })
        .find(item => item.eventId === event.eventId);
      if (pending?.status === 'pending') notify(pending);
      else if (pending) remindOnExpiry(pending);
    }, Math.max(1, event.leaseExpiresAt - now())).unref();
    reminders.set(event.eventId, timer);
  }

  function workerPayload(job, grants = job.grants.list()) {
    const nonce = randomUUID();
    return { ...addPromptContext(job.original, controlProtocolPrompt({ nonce, grants })), nonce };
  }

  function buildContinuationPayload(job, data) {
    const grants = [...job.grants.list()];
    if (data.decision?.grant) grants.push(data.decision.grant);
    return withBuffer(job, prepareContinuation(workerPayload(job, grants), data));
  }

  function withBuffer(job, required) {
    const room = Math.max(0, maxPromptBytes - required.bytes - 128);
    const context = bufferStore.contextPack({
      sessionId: job.sessionId,
      assignmentId: job.assignmentId,
      excludeIds: [job.sessionRef.goalEntryId, job.result?.entryId],
      maxBytes: Math.min(bufferLimits.maxContextBytes, room)
    });
    return prepareContinuation(required, { bufferContext: context.text });
  }

  function eventPayload(job, extra = {}) {
    return {
      sessionId: job.sessionId,
      jobId: job.jobId,
      assignmentId: job.assignmentId,
      attempt: job.attempt,
      maxAttempts: maxJobAttempts,
      rounds: job.rounds,
      maxRounds: sessions.get(job.sessionId).maxRounds,
      ...extra
    };
  }

  function emitEvent(job, input) {
    const event = doorbell.add({
      sessionId: job.sessionId,
      jobId: job.jobId,
      assignmentId: job.assignmentId,
      kind: input.kind,
      blocking: input.blocking ?? false,
      deadlineAt: input.deadlineAt,
      expiresAt: input.expiresAt,
      replyCostHint: input.replyCostHint ?? 'medium',
      payload: eventPayload(job, input.payload ?? {})
    });
    try {
      bufferStore.recordEvent(job.sessionId, {
        eventId: event.eventId, jobId: event.jobId, assignmentId: event.assignmentId,
        kind: event.kind, blocking: event.blocking, createdAt: event.createdAt,
        payloadDigest: sha256(JSON.stringify(event.payload))
      });
    } catch { /* Buffer event audit is best-effort; the doorbell itself is authoritative. */ }
    job.pendingEventId = event.eventId;
    try { checkpoint(job.sessionRef); } catch { /* Keep the live event and expose the storage error in status. */ }
    notify(event);
    return event;
  }

  function appendJobBuffer(job, input) {
    try {
      return bufferStore.append(job.sessionId, {
        assignmentId: job.assignmentId,
        actor: input.actor ?? 'system',
        visibility: input.visibility ?? 'main',
        ...input
      });
    } catch {
      return null;
    }
  }

  function finishFailure(job, error, payload = job.payload) {
    if (job.status === 'cancelled' || job.status === 'interrupted') return;
    const failure = safeFailure(error);
    job.status = 'failed';
    job.failure = failure;
    job.failedPayload = outputLimitErrors.has(failure.code) ? null : payload;
    if (error?.usage) job.usage = addUsage(job.usage, error.usage);
    if (Number.isFinite(error?.elapsedMs)) job.elapsedMs += Math.max(0, error.elapsedMs);
    job.payload = null;
    appendJobBuffer(job, {
      kind: 'job_failure', visibility: 'main', title: `Worker failure · ${job.assignmentId}`,
      content: `${failure.code}\n${failure.message}`, summary: failure.message
    });
    try {
      emitEvent(job, {
        kind: 'job_failed', blocking: false, replyCostHint: 'high',
        payload: {
          failure,
          canRetry: !!job.failedPayload && job.attempt < maxJobAttempts && job.rounds < job.sessionRef.maxRounds
        }
      });
    } catch {
      job.pendingEventId = null;
      job.failure.queueError = 'Doorbell 队列暂不可用，请通过 agent_job_status 查看失败状态。';
    }
  }

  function handleControl(job, parsed, rawText) {
    const session = job.sessionRef;
    if (job.rounds >= session.maxRounds) {
      finishFailure(job, Object.assign(Error('Worker 交互轮次已达上限，由主 Agent 接管。'), { code: 'ROUND_LIMIT' }), job.payload);
      return;
    }
    job.lastOutput = rawText;
    job.status = 'waiting';
    job.payload = null;
    if (parsed.type === 'question') {
      const entry = appendJobBuffer(job, {
        kind: 'worker_question', actor: 'worker', visibility: 'assignment',
        title: `Worker question · ${job.assignmentId}`, content: parsed.message,
        summary: preview(parsed.message, 300)
      });
      emitEvent(job, {
        kind: 'question', blocking: true, replyCostHint: 'low',
        payload: { message: parsed.message, entryId: entry?.id ?? null }
      });
      return;
    }

    const granted = job.grants.get(parsed.capabilityId);
    const known = granted ?? catalogById.get(parsed.capabilityId) ?? null;
    const exhausted = !!granted && granted.remainingCalls <= 0;
    const permission = granted && !exhausted ? 'authorized' : 'permission_needed';
    const content = JSON.stringify({ capabilityId: parsed.capabilityId, purpose: parsed.purpose, input: parsed.input });
    const entry = appendJobBuffer(job, {
      kind: 'capability_request', actor: 'worker', visibility: 'main',
      title: `Capability request · ${parsed.capabilityId}`, content,
      summary: parsed.purpose
    });
    job.pendingRequest = {
      capabilityId: parsed.capabilityId, permission, exhausted, descriptor: known,
      purpose: parsed.purpose, input: parsed.input, inputDigest: sha256(parsed.serializedInput)
    };
    emitEvent(job, {
      kind: 'capability_request', blocking: true, replyCostHint: 'medium',
      payload: {
        capabilityId: parsed.capabilityId, permission, exhausted,
        descriptor: known, purpose: parsed.purpose, input: parsed.input,
        inputDigest: job.pendingRequest.inputDigest, entryId: entry?.id ?? null
      }
    });
  }

  function handleResult(job, text) {
    if (Buffer.byteLength(text, 'utf8') > bufferLimits.maxEntryBytes) {
      finishFailure(job, Object.assign(Error('Worker 结果超过 256 KiB Buffer 上限。'), { code: 'OUTPUT_TOO_LARGE' }), job.payload);
      return;
    }
    const entry = bufferStore.append(job.sessionId, {
      assignmentId: job.assignmentId, kind: 'worker_result', actor: 'worker',
      visibility: 'assignment', title: `Worker result · ${job.assignmentId}`,
      content: text, summary: preview(text.trim(), 300)
    });
    job.status = 'completed';
    job.reviewState = 'awaiting_main';
    const resultDigest = sha256(text.trim().replaceAll('\r\n', '\n'));
    job.unchanged = resultDigest === job.lastResultDigest;
    job.lastResultDigest = resultDigest;
    job.lastOutput = text;
    job.result = {
      entryId: entry.id, digest: entry.digest, bytes: entry.bytes,
      preview: preview(text, 600), truncatedPreview: text.length > 600,
      relativePath: entry.relativePath
    };
    job.payload = null;
    emitEvent(job, {
      kind: 'job_result', blocking: false, replyCostHint: 'high',
      payload: {
        result: job.result, unchanged: job.unchanged,
        canRevise: !job.unchanged && job.attempt < maxJobAttempts && job.rounds < job.sessionRef.maxRounds,
        usage: job.usage, elapsedMs: job.elapsedMs
      }
    });
  }

  async function execute(job) {
    const session = job.sessionRef;
    const controller = new AbortController();
    job.controller = controller;
    job.rounds += 1;
    job.status = 'running';
    job.updatedAt = now();
    globalRunning += 1;
    session.running += 1;
    let payload = job.payload;
    try {
      if (job.rounds === 1) payload = withBuffer(job, payload);
      checkpoint(session);
      const response = await router.run(payload, controller.signal);
      if (controller.signal.aborted || job.status === 'cancelled' || job.status === 'interrupted') return;
      job.usage = addUsage(job.usage, response.usage);
      if (Number.isFinite(response.elapsedMs)) job.elapsedMs += Math.max(0, response.elapsedMs);
      const parsed = parseWorkerControl(response.text, payload.nonce);
      if (parsed.type === 'result') handleResult(job, parsed.text);
      else handleControl(job, parsed, response.text);
    } catch (error) {
      if (controller.signal.aborted || job.status === 'cancelled' || job.status === 'interrupted') return;
      finishFailure(job, error, payload);
    } finally {
      job.controller = null;
      job.updatedAt = now();
      session.running = Math.max(0, session.running - 1);
      globalRunning = Math.max(0, globalRunning - 1);
      pump();
    }
  }

  function pump() {
    if (shuttingDown) return;
    while (globalRunning < globalMaxConcurrency) {
      const candidate = [...jobs.values()]
        .filter(job => job.status === 'queued' && job.sessionRef.status === 'active' &&
          job.sessionRef.running < job.sessionRef.maxConcurrency)
        .sort((a, b) => a.createdAt - b.createdAt || a.sequence - b.sequence)[0];
      if (!candidate) break;
      void execute(candidate);
    }
  }

  function publicJob(job) {
    return {
      jobId: job.jobId, assignmentId: job.assignmentId, status: job.status,
      taskPreview: preview(job.task, 300),
      reviewState: job.reviewState, attempt: job.attempt, maxAttempts: maxJobAttempts,
      rounds: job.rounds, maxRounds: job.sessionRef.maxRounds,
      route: { ...job.route }, usage: { ...job.usage }, elapsedMs: job.elapsedMs,
      pendingEventId: job.pendingEventId,
      capabilities: job.grants.snapshot(),
      ...(job.pendingRequest ? { pendingRequest: job.pendingRequest } : {}),
      ...(job.result ? { result: job.result } : {}),
      ...(job.failure ? { failure: job.failure } : {})
    };
  }

  function sessionSummary(session) {
    const events = doorbell.list({ sessionId: session.sessionId, includeClosed: false });
    let bufferSummary = null;
    try {
      const saved = bufferStore.summary(session.sessionId);
      session.expiresAt = saved.expiresAt;
      session.updatedAt = saved.updatedAt;
      bufferSummary = {
        status: saved.status, bytes: saved.bytes, entryCount: saved.entryCount,
        planRevision: saved.planRevision, planItems: saved.plan?.items?.length ?? 0
      };
    } catch { bufferSummary = null; }
    return {
      sessionId: session.sessionId, title: session.title, status: session.status,
      ...(session.recovered ? { recovered: true } : {}),
      ...(session.workflow ? { workflow: session.workflow } : {}),
      ...(session.checkpointError ? { checkpointError: session.checkpointError } : {}),
      mode: session.workflow ? 'workflow' : session.jobs.length === 1 ? 'one-to-one' : 'one-to-many',
      maxConcurrency: session.maxConcurrency, maxRounds: session.maxRounds,
      createdAt: session.createdAt, updatedAt: session.updatedAt, expiresAt: session.expiresAt,
      jobs: session.jobs.map(publicJob),
      pendingEvents: events.map(event => ({
        eventId: event.eventId, jobId: event.jobId, kind: event.kind,
        blocking: event.blocking, status: event.status, createdAt: event.createdAt,
        deadlineAt: event.deadlineAt, leaseExpiresAt: event.leaseExpiresAt, payload: event.payload
      })),
      buffer: bufferSummary,
      next: session.recovered ? '仅供主 Agent 接管。用 agent_job_wait 领取事件，回传 leaseId 与 takeover 或结果 ack。核对计划与证据后用 agent_work_finalize 归档。'
        : events.length ? '调用 agent_job_wait 获取 Doorbell 事件建议，再用 agent_job_reply 处理。' : '后台任务继续运行，可等待 Doorbell 或稍后查询状态。'
    };
  }

  function start(input) {
    assertAllowedKeys(input, new Set(['goal', 'title', 'project', 'maxConcurrency', 'maxRounds', 'assignments', 'plan']), 'agent_job_start');
    const goal = cleanText(input.goal, 'goal', { max: 12000 });
    const title = cleanText(input.title ?? preview(goal.replace(/\s+/g, ' '), 120), 'title', { max: 200 });
    const project = cleanText(input.project, 'project', { max: 4096 });
    const maxConcurrency = boundedInteger(input.maxConcurrency, 2, 1, maxAssignments, 'maxConcurrency');
    const maxRounds = boundedInteger(input.maxRounds, maxRoundsDefault, 1, 12, 'maxRounds');
    if (!Array.isArray(input.assignments) || input.assignments.length < 1 || input.assignments.length > maxAssignments)
      throw Error(`assignments 需要 1 至 ${maxAssignments} 项。`);

    const seenIds = new Set();
    const prepared = input.assignments.map((item, index) => {
      if (!isObject(item)) throw Error('assignment 必须是对象。');
      assertAllowedKeys(item, new Set(['id', 'task', 'profile', 'files', 'mode', 'capabilityIds', 'grants']), 'assignment');
      const id = item.id ?? `assignment-${index + 1}`;
      if (typeof id !== 'string' || !assignmentIdPattern.test(id)) throw Error('assignment.id 格式无效。');
      if (seenIds.has(id)) throw Error('assignment.id 不能重复。');
      seenIds.add(id);
      const capabilityIds = item.capabilityIds ?? [];
      if (!Array.isArray(capabilityIds) || capabilityIds.length > maxCapabilities ||
          !capabilityIds.every(capabilityId => typeof capabilityId === 'string') ||
          new Set(capabilityIds).size !== capabilityIds.length)
        throw Error('capabilityIds 必须是不重复的能力 id 数组。');
      const descriptors = capabilityIds.map(capabilityId => {
        const descriptor = catalogById.get(capabilityId);
        if (!descriptor) throw Error('能力未在配置 catalog 中声明，不能预授权：' + capabilityId);
        return descriptor;
      });
      if (item.grants !== undefined && !Array.isArray(item.grants)) throw Error('assignment.grants 必须是数组。');
      for (const value of item.grants ?? []) descriptors.push(normalizeCapabilityDescriptor(value));
      const descriptorIds = new Set(descriptors.map(descriptor => descriptor.id));
      if (descriptorIds.size !== descriptors.length) throw Error('assignment 中不能重复授权同一能力。');
      if (descriptors.length > maxCapabilities) throw Error('单个 Worker 最多获得 32 项能力授权。');
      const task = cleanText(item.task, 'assignment.task', { max: 12000 });
      const profile = item.profile ?? undefined;
      canonicalProject(profile, project);
      const base = router.prepare({ task, files: item.files ?? [], project, mode: item.mode ?? 'report', profile });
      return { id, task, base, descriptors };
    });

    const sessionId = randomUUID();
    const session = {
      sessionId, title, goal, project, status: 'active', jobs: [],
      maxConcurrency, maxRounds, running: 0, createdAt: now(), updatedAt: now(), expiresAt: now() + ttlMs,
      capabilityAudit: []
    };
    for (const item of prepared) {
      const jobId = randomUUID();
      const grants = createGrantStore(item.descriptors);
      const job = {
        jobId, assignmentId: item.id, sessionId, sessionRef: session, sequence: ++sequence,
        task: item.task, route: { profile: item.base.profile, model: item.base.model },
        grants, attempt: 1, rounds: 0, status: 'queued', reviewState: 'running',
        usage: {}, elapsedMs: 0, createdAt: now(), updatedAt: now(),
        pendingEventId: null, pendingRequest: null, lastOutput: null,
        controller: null, payload: null, original: addPromptContext(item.base, '本次任务目标：' + goal),
        result: null, failure: null, failedPayload: null
      };
      job.payload = workerPayload(job);
      session.jobs.push(job);
    }
    // No assignment becomes schedulable until every final prompt has passed preflight.
    bufferStore.openSession({ sessionId, project, title, ttlMs, plan: input.plan, routes: session.jobs.map(job => job.route), onExpired() {
      session.status = 'expired';
      for (const job of session.jobs) job.controller?.abort();
      release(session, '会话已过期。');
    } }, () => {
      session.goalEntryId = bufferStore.append(sessionId, {
        kind: 'goal', actor: 'main', visibility: 'shared', title: '任务目标',
        content: goal, summary: preview(goal.replace(/\s+/g, ' '), 300), pinned: true
      }).id;
      checkpoint(session);
    });
    sessions.set(sessionId, session);
    for (const job of session.jobs) jobs.set(job.jobId, job);
    pump();
    return { started: true, ...sessionSummary(session), assignments: session.jobs.map(job => ({
      assignmentId: job.assignmentId, jobId: job.jobId, route: job.route, capabilities: job.grants.snapshot()
    })) };
  }

  function status(input = {}) {
    assertAllowedKeys(input, new Set(['sessionId', 'jobId']), 'agent_job_status');
    if (input.jobId !== undefined) {
      const job = jobFor(input.jobId);
      if (input.sessionId !== undefined && job.sessionId !== input.sessionId) throw Error('jobId 与 sessionId 不匹配。');
      return { job: publicJob(job), session: sessionSummary(job.sessionRef) };
    }
    if (input.sessionId !== undefined) return sessionSummary(sessionFor(input.sessionId));
    return { sessions: [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt).map(sessionSummary) };
  }

  async function wait(input = {}, signal) {
    assertAllowedKeys(input, new Set(['sessionId', 'jobId', 'kinds', 'timeoutMs', 'leaseMs', 'focus']), 'agent_job_wait');
    if (input.sessionId !== undefined) sessionFor(input.sessionId);
    if (input.jobId !== undefined) {
      const job = jobFor(input.jobId);
      if (input.sessionId !== undefined && job.sessionId !== input.sessionId) throw Error('jobId 与 sessionId 不匹配。');
    }
    const focus = input.focus === undefined ? {} : input.focus;
    assertAllowedKeys(focus, new Set(['interruptible', 'switchCost', 'costByKind']), 'focus');
    const result = await doorbell.wait({
      sessionId: input.sessionId ?? (input.jobId ? jobFor(input.jobId).sessionId : undefined),
      ...(input.jobId !== undefined ? { jobId: input.jobId } : {}),
      ...(input.kinds !== undefined ? { kinds: normalizeEventKindList(input.kinds) } : {}),
      timeoutMs: boundedInteger(input.timeoutMs, 15000, 0, 60000, 'timeoutMs'),
      leaseMs: boundedInteger(input.leaseMs, 30000, 1000, 300000, 'leaseMs'),
      focus,
      signal
    });
    const claimed = new Set(result.events.map(event => event.sessionId));
    try {
      for (const id of claimed) if (sessions.has(id)) checkpoint(sessionFor(id));
    } catch (error) {
      doorbell.releaseClaims(result.events);
      // Other sessions may have already saved this batch before the failed write.
      for (const id of claimed) {
        try { if (sessions.has(id)) checkpoint(sessionFor(id)); }
        catch { /* checkpointError stays visible on the affected session. */ }
      }
      throw error;
    }
    for (const event of result.events) remindOnExpiry(event);
    return result;
  }

  function validateGrantForEvent(event, job, input) {
    const capabilityId = event.payload?.capabilityId;
    if (input.action !== 'approve' && input.grant !== undefined) throw Error('只有 approve 可以附带 grant。');
    let grant = null;
    if (input.grant !== undefined) {
      grant = normalizeCapabilityDescriptor(input.grant);
      if (grant.id !== capabilityId) throw Error('grant.id 必须与 Worker 请求的 capabilityId 一致。');
    }
    const existing = job.grants.get(capabilityId);
    if (input.action === 'approve') {
      if (grant && existing) throw Error('该能力已经存在授权，不能重复添加。');
      if (!grant && !input.content) throw Error('批准时必须提供新的 grant 或脱敏的能力结果。');
      if (existing) {
        if (existing.remainingCalls <= 0) throw Error('该能力授权次数已用尽，不能继续批准。');
      } else if (grant && job.grants.list().length >= maxCapabilities) {
        throw Error('单个 Worker 最多获得 32 项能力授权。');
      }
    }
    return grant;
  }

  function validateReply(event, job, input) {
    const action = input.action;
    if (job.sessionRef.recovered &&
        (!(action === 'takeover' || (event.kind === 'job_result' && action === 'ack')) ||
         input.content !== undefined || input.grant !== undefined))
      throw Error('恢复后仅可由主 Agent 接管或确认已有结果，禁止续发、重试和授权。');
    if (!replayableEventActions.has(action)) throw Error('未知的 Doorbell 回复动作。');
    const allowed = {
      question: new Set(['reply', 'takeover']),
      capability_request: new Set(['approve', 'deny', 'takeover']),
      job_result: new Set(['ack', 'feedback', 'takeover']),
      job_failed: new Set(['retry', 'takeover'])
    }[event.kind];
    if (!allowed?.has(action)) throw Error(`事件 ${event.kind} 不支持动作 ${action}。`);
    if (['retry', 'feedback'].includes(action) && job.rounds >= job.sessionRef.maxRounds)
      throw Error('Worker 交互轮次已达上限，由主 Agent 接管。');
    const content = input.content === undefined ? undefined : cleanText(input.content, 'content', { required: false, max: 65536 });
    let grant = null;
    if (event.kind === 'capability_request') grant = validateGrantForEvent(event, job, { ...input, content });
    else if (input.grant !== undefined) throw Error('只有 capability_request 可以附带 grant。');
    if (event.kind === 'question' && action === 'reply' && !content) throw Error('回复 Worker 问题需要 content。');
    if (event.kind === 'job_result' && action === 'feedback') {
      if (job.unchanged) throw Error('返工结果无变化，停止返工，由主 Agent 接管。');
      cleanText(content, 'feedback', { max: 4000 });
      if (job.attempt >= maxJobAttempts) throw Error('本任务已达 3 次尝试上限，由主 Agent 接管。');
    }
    if (event.kind === 'job_failed' && action === 'retry') {
      if (!job.failedPayload) throw Error('没有可重试的失败调用，请由主 Agent 接管。');
      if (job.attempt >= maxJobAttempts) throw Error('本任务已达 3 次尝试上限，由主 Agent 接管。');
    }
    if (['reply', 'approve', 'deny'].includes(action) && job.status !== 'waiting') throw Error('该 Worker 已经不在等待状态。');
    if (event.kind === 'job_result' && job.status !== 'completed') throw Error('Worker 结果状态已经变化。');
    if (event.kind === 'job_failed' && !['failed', 'interrupted'].includes(job.status)) throw Error('Worker 失败状态已经变化。');
    return { content, grant };
  }

  function prepareReplyContinuation(job, event, action, content, grant) {
    const base = { previous: job.lastOutput };
    if (event.kind === 'question') {
      return buildContinuationPayload(job, { ...base, decision: { action, message: content ?? '由主 Agent 接管。' } });
    }
    if (event.kind === 'capability_request') {
      const capabilityId = event.payload.capabilityId;
      const decision = {
        action, capabilityId,
        ...(grant ? { grant: { id: grant.id, kind: grant.kind, label: grant.label, description: grant.description, maxCalls: grant.maxCalls } } : {}),
        ...(content && action === 'deny' ? { reason: content } : {})
      };
      return buildContinuationPayload(job, {
        ...base,
        decision,
        ...(content && action === 'approve' ? { capabilityResult: { kind: 'text', text: content } } : {})
      });
    }
    if (event.kind === 'job_result' && action === 'feedback') {
      return buildContinuationPayload(job, { ...base, feedback: content });
    }
    return null;
  }

  function reply(input) {
    assertAllowedKeys(input, new Set(['eventId', 'action', 'content', 'grant', 'leaseId']), 'agent_job_reply');
    const eventId = cleanText(input.eventId, 'eventId', { max: 64 });
    const event = doorbell.list({ includeClosed: true }).find(item => item.eventId === eventId);
    if (!event) throw Error('Doorbell 事件不存在或已被清理。');
    const existingJob = jobs.get(event.jobId) ?? null;
    if (event.status === 'resolved') {
      const content = input.content === undefined ? undefined : cleanText(input.content, 'content', { required: false, max: 65536 });
      const grant = input.grant === undefined ? null : normalizeCapabilityDescriptor(input.grant);
      const replay = doorbell.resolve(eventId, { action: input.action, resolutionDigest: resolutionDigest(input.action, content, grant) });
      return { duplicate: replay.duplicate, event: replay.event, ...(existingJob ? { job: publicJob(existingJob), sessionId: existingJob.sessionId } : {}) };
    }
    if (event.status === 'expired' || event.status === 'cancelled') throw Error('事件已取消或过期，不能再解决。');
    const job = jobFor(event.jobId);
    const { content, grant } = validateReply(event, job, input);
    const digest = resolutionDigest(input.action, content, grant);

    const resumePayload = ['reply', 'approve', 'deny', 'feedback'].includes(input.action)
      ? prepareReplyContinuation(job, event, input.action, content, grant)
      : null;
    const next = { ...job, pendingEventId: null, pendingRequest: null, updatedAt: now() };
    if (input.action === 'ack') next.reviewState = 'accepted';
    else if (input.action === 'takeover') {
      next.reviewState = 'main_takeover';
      next.status = 'blocked';
    } else {
      next.status = 'queued';
      next.reviewState = input.action === 'feedback' ? 'rework' : 'running';
      next.payload = input.action === 'retry' ? job.failedPayload : resumePayload;
      next.failedPayload = null;
      next.failure = null;
      next.result = null;
      if (['retry', 'feedback'].includes(input.action)) next.attempt += 1;
    }
    const capabilityId = event.payload.capabilityId;
    const known = grant ?? job.grants.get(capabilityId) ?? catalogById.get(capabilityId);
    const audit = event.kind === 'capability_request' ? {
      eventId, jobId: job.jobId, assignmentId: job.assignmentId, capabilityId,
      kind: known?.kind ?? 'unknown', permission: event.payload.permission,
      decision: input.action, inputDigest: event.payload.inputDigest,
      resultDigest: content ? sha256(content) : null, at: now()
    } : null;
    // Publish the receipt and next job state together, before consuming a grant or resuming work.
    const resolved = doorbell.resolve(eventId, { action: input.action, resolutionDigest: digest, leaseId: input.leaseId },
      receipt => checkpoint(job.sessionRef, { job: next, event: receipt, audit }));
    Object.assign(job, next);
    clearReminder(eventId);

    if (audit) {
      if (input.action === 'approve') {
        if (grant) job.grants.add(grant);
        if (content && job.grants.has(capabilityId)) job.grants.consume(capabilityId);
      }
      job.sessionRef.capabilityAudit.push(audit);
      appendJobBuffer(job, {
        kind: 'capability_result', actor: 'main', visibility: 'assignment',
        title: `Capability decision · ${capabilityId}`,
        content: content || `${input.action}: ${capabilityId}`,
        summary: `${input.action} · ${capabilityId}`
      });
    } else if (event.kind === 'question' && input.action === 'reply') {
      appendJobBuffer(job, {
        kind: 'main_reply', actor: 'main', visibility: 'assignment',
        title: `Main-agent reply · ${job.assignmentId}`, content, summary: preview(content, 300)
      });
    } else if (event.kind === 'job_result' && input.action === 'feedback') {
      appendJobBuffer(job, {
        kind: 'feedback', actor: 'main', visibility: 'assignment',
        title: `Review feedback · ${job.assignmentId}`, content, summary: preview(content, 300)
      });
    } else {
      appendJobBuffer(job, {
        kind: 'job_decision', actor: 'main', visibility: 'main',
        title: `Doorbell decision · ${event.kind}`, content: input.action, summary: input.action
      });
    }

    pump();
    return { duplicate: false, event: resolved.event, job: publicJob(job), sessionId: job.sessionId };
  }

  function cancelJob(job, reason) {
    clearReminder(job.pendingEventId);
    const eventCancel = doorbell.cancelJob(job.jobId, reason);
    const active = !!job.pendingEventId || ['queued', 'running', 'waiting'].includes(job.status);
    if (active) {
      job.status = 'cancelled';
      job.controller?.abort();
      job.reviewState = 'cancelled';
      job.failure = { code: 'CANCELLED', message: reason };
      job.payload = null;
      job.pendingEventId = null;
      job.pendingRequest = null;
      job.updatedAt = now();
      appendJobBuffer(job, {
        kind: 'job_cancelled', visibility: 'main', title: `Cancelled · ${job.assignmentId}`,
        content: reason, summary: reason
      });
    }
    return { jobId: job.jobId, cancelled: active, eventsClosed: eventCancel.length, status: job.status };
  }

  function cancel(input = {}) {
    assertAllowedKeys(input, new Set(['sessionId', 'jobId', 'reason']), 'agent_job_cancel');
    const reason = cleanText(input.reason ?? '由主 Agent 取消。', 'reason', { max: 500 });
    if (input.jobId !== undefined) {
      const job = jobFor(input.jobId);
      if (input.sessionId !== undefined && job.sessionId !== input.sessionId) throw Error('jobId 与 sessionId 不匹配。');
      const result = cancelJob(job, reason);
      checkpoint(job.sessionRef);
      return { ...result, session: sessionSummary(job.sessionRef) };
    }
    if (input.sessionId === undefined) throw Error('agent_job_cancel 需要 sessionId 或 jobId。');
    const session = sessionFor(input.sessionId);
    const cancelled = session.jobs.map(job => cancelJob(job, reason)).filter(item => item.cancelled);
    doorbell.cancelSession(session.sessionId, reason);
    checkpoint(session);
    return { sessionId: session.sessionId, cancelled, session: sessionSummary(session) };
  }

  function restoreSession(state, manifest, routes, entries) {
    const { sessionId } = manifest;
    const session = {
      ...manifest, status: 'interrupted', recovered: true, jobs: [], running: 0,
      maxConcurrency: state.maxConcurrency, maxRounds: state.maxRounds,
      capabilityAudit: state.capabilityAudit ?? []
    };
    if (state.kind === 'workflow') {
      if (routes.length !== 1 || !isObject(state.workflow) || typeof state.workflow.stage !== 'string')
        throw Error('工作流恢复记录无效。');
      session.workflow = {
        ...state.workflow, previousStatus: state.workflow.status, wasBusy: state.workflow.busy,
        status: 'interrupted', busy: false
      };
    } else {
      if (state.kind !== 'jobs' || !Array.isArray(state.jobs) || state.jobs.length !== routes.length ||
          !Array.isArray(state.events) || state.events.length > maxAssignments * 12 ||
          !Array.isArray(session.capabilityAudit))
        throw Error('异步恢复记录无效。');
      const ids = new Set();
      const events = state.events;
      for (const [index, saved] of state.jobs.entries()) {
        const { jobId, assignmentId, route, status, pendingEventId, result } = saved;
        if (typeof jobId !== 'string' || !jobId || ids.has(jobId) || jobs.has(jobId) ||
            !assignmentIdPattern.test(assignmentId) || route.profile !== routes[index].profile ||
            route.model !== routes[index].model ||
            !['running', 'queued', 'completed', 'blocked', 'waiting', 'failed', 'cancelled', 'interrupted'].includes(status))
          throw Error('任务归属或状态无效。');
        ids.add(jobId);
        if (result && !entries.some(entry => entry.id === result.entryId && entry.digest === result.digest &&
            entry.kind === 'worker_result' && entry.assignmentId === assignmentId))
          throw Error('Worker 结果证据不匹配。');
        const job = {
          ...saved, task: '', sessionId, sessionRef: session, grants: createGrantStore(),
          payload: null, failedPayload: null, controller: null, pendingRequest: null
        };
        const active = events.filter(event => event.jobId === jobId && event.status !== 'resolved');
        const pending = active[0];
        if (active.length > 1 || (pending?.eventId ?? null) !== pendingEventId ||
            (status === 'waiting' && !pending) ||
            (pending && (pending.assignmentId !== assignmentId ||
              !({ question: ['waiting'], capability_request: ['waiting'], job_result: ['completed'],
                job_failed: ['failed', 'interrupted'] })[pending.kind]?.includes(status))))
          throw Error('Doorbell 与任务状态不匹配。');
        if (pending) {
          pending.payload.canRetry = false;
          pending.payload.canRevise = false;
          if (pending.kind === 'capability_request') {
            pending.payload.permission = 'permission_needed';
            delete pending.payload.descriptor;
          }
        } else if (['queued', 'running'].includes(status)) {
          // The provider may already have charged the request. Only the main agent may take over.
          job.status = job.reviewState = 'interrupted';
          job.failure = { code: 'INTERRUPTED', message: '进程退出，未自动重发。请核对已有证据并接管。' };
          job.pendingEventId = jobId;
          events.push({
            eventId: jobId, sessionId, jobId, assignmentId, kind: 'job_failed', status: 'pending',
            createdAt: now(), updatedAt: now(), leaseCount: 0, replyCostHint: 'high',
            payload: { sessionId, jobId, assignmentId, failure: job.failure, canRetry: false }
          });
        }
        session.jobs.push(job);
      }
      if (events.some(event => event.sessionId !== sessionId || !ids.has(event.jobId)))
        throw Error('Doorbell 事件归属异常。');
      doorbell.restore(events);
    }
    sessions.set(sessionId, session);
    for (const job of session.jobs) jobs.set(job.jobId, job);
    for (const event of doorbell.list({ sessionId, includeClosed: false })) {
      remindOnExpiry(event);
      notify(event);
    }
    return sessionSummary(session);
  }

  function recoveryAction(input) {
    assertAllowedKeys(input, new Set(['action', 'project', 'profile', 'sessionId']), 'agent_work_buffer');
    const project = cleanText(input.project, 'project', { max: 4096 });
    const profile = input.profile ?? router.defaultProfile;
    canonicalProject(profile, project);
    const authorize = (routes, root) => routes.some(route => route.profile === profile) &&
      routes.every(route => typeof route.profile === 'string' && typeof route.model === 'string' &&
        router.authorizeProject({ profile: route.profile, model: route.model, project }) === root);
    if (input.action === 'discover') return bufferStore.discover(project, authorize);
    const sessionId = cleanText(input.sessionId, 'sessionId', { max: 64 });
    return bufferStore.recover(project, sessionId, authorize, restoreSession,
      () => release(sessionFor(sessionId), '会话已过期。'));
  }

  function bufferAction(input = {}) {
    if (input?.action === 'discover' || input?.action === 'recover') return recoveryAction(input);
    assertAllowedKeys(input, new Set(['action', 'sessionId', 'entryId', 'assignmentId', 'kind', 'actor', 'visibility', 'title', 'content', 'summary', 'pinned', 'refs']), 'agent_work_buffer');
    if (!['list', 'read', 'append'].includes(input.action)) throw Error('agent_work_buffer action 只支持 list、read 或 append。');
    const sessionId = cleanText(input.sessionId, 'sessionId', { max: 64 });
    if (input.action === 'list') return bufferStore.list(sessionId);
    if (input.action === 'read') {
      const result = bufferStore.read(sessionId, input.entryId);
      if (result.entry && result.entry.content.length > 8000) {
        const entry = result.entry;
        return { session: result.session, entry: {
          id: entry.id, sequence: entry.sequence, kind: entry.kind, actor: entry.actor,
          visibility: entry.visibility, title: entry.title, summary: entry.summary,
          digest: entry.digest, bytes: entry.bytes, createdAt: entry.createdAt,
          relativePath: entry.relativePath, preview: preview(entry.content, 2000), truncated: true
        } };
      }
      return result;
    }
    if (!input.kind || !input.title || typeof input.content !== 'string') throw Error('append 需要 kind、title 和 content。');
    const entry = bufferStore.append(sessionId, {
      assignmentId: input.assignmentId, kind: input.kind, actor: input.actor ?? 'main',
      visibility: input.visibility ?? 'shared', title: input.title, content: input.content,
      summary: input.summary ?? '', pinned: input.pinned ?? false, refs: input.refs ?? []
    });
    return { appended: true, entry };
  }

  function planUpdate(input = {}) {
    assertAllowedKeys(input, new Set(['sessionId', 'title', 'expectedRevision', 'items']), 'agent_plan_update');
    const sessionId = cleanText(input.sessionId, 'sessionId', { max: 64 });
    return bufferStore.setPlan(sessionId, {
      title: input.title ?? '本次任务计划', expectedRevision: input.expectedRevision,
      items: input.items
    });
  }

  function finalize(input = {}) {
    assertAllowedKeys(input, new Set(['sessionId', 'status', 'summary', 'completed', 'verification', 'risks']), 'agent_work_finalize');
    const session = sessionFor(input.sessionId);
    const status = input.status ?? 'completed';
    if (!['completed', 'cancelled', 'failed'].includes(status)) throw Error('status 只支持 completed、cancelled 或 failed。');
    const summary = cleanText(input.summary, 'summary', { max: 4000 });
    const completed = cleanText(input.completed ?? '', 'completed', { required: false, max: 16000 });
    const verification = cleanText(input.verification ?? '', 'verification', { required: false, max: 16000 });
    const risks = cleanText(input.risks ?? '', 'risks', { required: false, max: 8000 });
    if (status === 'completed' && session.jobs.some(job => ['queued', 'running', 'waiting'].includes(job.status)))
      throw Error('仍有 Worker 正在运行或等待 Doorbell，完成、取消或接管后再生成最终记录。');
    if (status === 'completed' && session.jobs.some(job => job.pendingEventId))
      throw Error('仍有 Worker 结果或失败未处理，请先验收、接管或取消。');
    if (status !== 'completed') {
      for (const job of session.jobs) {
        if (['queued', 'running', 'waiting'].includes(job.status)) cancelJob(job, `会话结束：${status}`);
      }
    }
    const previousStatus = session.status;
    session.status = 'finalizing';
    let report;
    try {
      report = bufferStore.finalize(session.sessionId, {
        status, summary, completed, verification, risks,
        jobs: session.jobs.map(publicJob), capabilityAudit: session.capabilityAudit
      });
    } catch (error) {
      session.status = previousStatus;
      throw error;
    }
    session.status = status;
    session.updatedAt = now();
    release(session, '会话已完成最终记录。');
    return report;
  }

  function release(session, reason) {
    doorbell.cancelSession(session.sessionId, reason);
    sessions.delete(session.sessionId);
    for (const job of session.jobs) {
      clearReminder(job.pendingEventId);
      jobs.delete(job.jobId);
    }
  }

  function shutdown() {
    shuttingDown = true;
    for (const id of reminders.keys()) clearReminder(id);
    for (const session of sessions.values()) {
      for (const job of session.jobs) {
        if (['queued', 'running'].includes(job.status)) {
          if (job.controller) job.controller.abort();
          job.status = 'interrupted';
          job.failure = { code: 'INTERRUPTED', message: 'MCP 进程关闭，后台任务未完成。' };
          job.pendingEventId = null;
        }
      }
    }
  }

  return {
    start, status, wait, reply, cancel, shutdown,
    replayNotices() { for (const event of doorbell.list({ includeClosed: false })) notify(event); },
    buffer: bufferAction, planUpdate, finalize,
    catalog() { return { capabilities: [...catalog], defaultWorkerCapabilities: [] }; }
  };
}
