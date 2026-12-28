import { randomUUID } from 'node:crypto';
import { assertSafeText } from './materials.mjs';

const kindsPattern = /^[a-z][a-z0-9_:-]{0,39}$/;
const costs = new Set(['low', 'medium', 'high']);
const closed = new Set(['resolved', 'cancelled', 'expired']);
const maxPayloadBytes = 64 * 1024;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const requireId = (value, name) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 64)
    throw Error(name + ' 必须是 1 至 64 字符的非空字符串。');
  return value;
};
const requireKind = (value, name = 'kind') => {
  if (typeof value !== 'string' || !kindsPattern.test(value)) throw Error(name + ' 格式无效。');
  return value;
};

function normalizeFocus(focus = {}) {
  if (!isObject(focus)) throw Error('focus 必须是对象。');
  if (Object.keys(focus).some(key => !['interruptible', 'switchCost', 'costByKind'].includes(key)))
    throw Error('focus 含未知字段。');
  const interruptible = focus.interruptible ?? true;
  const switchCost = focus.switchCost ?? 'medium';
  if (typeof interruptible !== 'boolean') throw Error('focus.interruptible 必须是布尔值。');
  if (!costs.has(switchCost)) throw Error('focus.switchCost 必须是 low、medium 或 high。');
  const costByKind = focus.costByKind ?? {};
  if (!isObject(costByKind) || Object.keys(costByKind).length > 64) throw Error('focus.costByKind 无效。');
  for (const [kind, cost] of Object.entries(costByKind)) {
    requireKind(kind, 'costByKind key');
    if (!costs.has(cost)) throw Error('costByKind 只能使用 low、medium 或 high。');
  }
  return { interruptible, switchCost, costByKind: { ...costByKind } };
}

function safePayload(payload) {
  if (!isObject(payload)) throw Error('payload 必须是对象。');
  const serialized = JSON.stringify(payload);
  if (serialized === undefined || Buffer.byteLength(serialized) > maxPayloadBytes)
    throw Error('事件 payload 超过 64 KiB 上限。');
  assertSafeText(serialized);
  return JSON.parse(serialized);
}

export function scoreEvent(event, at = Date.now(), rawFocus = {}) {
  const focus = normalizeFocus(rawFocus);
  const cost = focus.costByKind[event.kind] ?? event.replyCostHint;
  const reasons = [];
  let score = event.blocking ? 35 : 10;
  if (event.blocking) reasons.push('blocking');

  const ageSeconds = Math.max(0, (at - event.createdAt) / 1000);
  score += Math.min(20, ageSeconds / 3);
  if (ageSeconds >= 30) reasons.push('aged');

  score += { low: 25, medium: 15, high: 5 }[cost];
  reasons.push('replyCost:' + cost);

  let urgent = false;
  if (event.deadlineAt !== null) {
    const remaining = event.deadlineAt - at;
    if (remaining <= 0) {
      score += 45;
      urgent = true;
      reasons.push('deadlineExpired');
    } else if (remaining <= 30_000) {
      score += 35;
      urgent = true;
      reasons.push('deadlineSoon');
    } else if (remaining <= 120_000) {
      score += 25;
      reasons.push('deadlineWithin2m');
    } else if (remaining <= 300_000) {
      score += 15;
      reasons.push('deadlineWithin5m');
    } else {
      score += 5;
    }
  }

  if (focus.interruptible) reasons.push('focusInterruptible');
  else reasons.push('focusProtected');
  reasons.push('switchCost:' + focus.switchCost);

  const priorityScore = Math.min(100, Math.max(0, Math.round(score)));
  let recommendation;
  if (urgent) recommendation = 'handleNow';
  else {
    const thresholdNow = focus.interruptible === false ? 80 : focus.switchCost === 'high' ? 75 : focus.switchCost === 'medium' ? 60 : 50;
    const thresholdCheckpoint = focus.interruptible === false ? 40 : focus.switchCost === 'high' ? 35 : focus.switchCost === 'medium' ? 25 : 20;
    recommendation = priorityScore >= thresholdNow ? 'handleNow'
      : priorityScore >= thresholdCheckpoint ? 'handleAfterCheckpoint' : 'queue';
  }
  return { priorityScore, recommendation, reasonCodes: reasons, effectiveReplyCost: cost };
}

export function createDoorbell({ now = Date.now, maxEvents = 128, defaultLeaseMs = 30_000 } = {}) {
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > 10_000)
    throw Error('maxEvents 必须是 1 至 10000 的整数。');
  if (!Number.isSafeInteger(defaultLeaseMs) || defaultLeaseMs < 1 || defaultLeaseMs > 300_000)
    throw Error('defaultLeaseMs 必须是 1 至 300000 的整数。');

  const store = new Map();
  const waiters = new Set();
  let sequence = 0;

  const clone = value => structuredClone(value);
  const refreshState = event => {
    const at = now();
    if (!closed.has(event.status) && event.expiresAt !== null && event.expiresAt <= at) {
      event.status = 'expired';
      event.leaseExpiresAt = null;
      event.resolutionAction = 'expired';
      event.resolvedAt = at;
      event.updatedAt = at;
    } else if (event.status === 'claimed' && event.leaseExpiresAt !== null && event.leaseExpiresAt <= at) {
      event.status = 'pending';
      event.leaseExpiresAt = null;
      event.leaseId = null;
      event.updatedAt = at;
    }
  };

  function prune({ resolvedTtlMs = 5 * 60_000 } = {}) {
    if (!Number.isSafeInteger(resolvedTtlMs) || resolvedTtlMs < 0) throw Error('resolvedTtlMs 无效。');
    const at = now();
    let removed = 0;
    for (const [id, event] of store) {
      refreshState(event);
      if (closed.has(event.status) && event.updatedAt + resolvedTtlMs <= at) {
        store.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  function notifyWaiters() {
    for (const waiter of [...waiters]) waiter.check();
  }

  function ensureCapacity(count = 1) {
    prune();
    if (store.size + count <= maxEvents) return;
    const removable = [...store.values()]
      .filter(event => closed.has(event.status))
      .sort((a, b) => a.updatedAt - b.updatedAt || a.sequence - b.sequence);
    if (store.size - removable.length + count > maxEvents) throw Error('Doorbell 队列已满，请先处理或取消待处理事件。');
    while (store.size + count > maxEvents) store.delete(removable.shift().eventId);
  }

  function prepare(input) {
    if (!isObject(input)) throw Error('Doorbell 事件参数必须是对象。');
    const sessionId = requireId(input.sessionId, 'sessionId');
    const jobId = requireId(input.jobId, 'jobId');
    const assignmentId = input.assignmentId === undefined ? null : requireId(input.assignmentId, 'assignmentId');
    const kind = requireKind(input.kind);
    if (input.blocking !== undefined && typeof input.blocking !== 'boolean') throw Error('blocking 必须是布尔值。');
    const replyCostHint = input.replyCostHint ?? 'medium';
    if (!costs.has(replyCostHint)) throw Error('replyCostHint 必须是 low、medium 或 high。');
    const deadlineAt = input.deadlineAt ?? null;
    if (deadlineAt !== null && (!Number.isFinite(deadlineAt) || deadlineAt < 0)) throw Error('deadlineAt 必须是毫秒时间戳或 null。');
    const expiresAt = input.expiresAt ?? null;
    if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt < 0)) throw Error('expiresAt 必须是毫秒时间戳或 null。');
    const payload = safePayload(input.payload ?? {});
    const at = now();
    return {
      eventId: randomUUID(),
      sessionId,
      jobId,
      assignmentId,
      kind,
      blocking: input.blocking ?? false,
      deadlineAt,
      expiresAt,
      replyCostHint,
      payload,
      status: 'pending',
      sequence: ++sequence,
      createdAt: at,
      updatedAt: at,
      leaseId: null,
      leaseCount: 0,
      leaseExpiresAt: null,
      resolvedAt: null,
      resolutionAction: null,
      resolutionDigest: null,
      cancelReason: null
    };
  }

  function add(input) {
    const event = prepare(input);
    ensureCapacity();
    store.set(event.eventId, event);
    notifyWaiters();
    return clone(event);
  }

  function restore(records) {
    const ids = new Set();
    const events = records.map(record => {
      const event = prepare(record);
      const { eventId, status, createdAt, updatedAt, leaseId, leaseCount, leaseExpiresAt,
        resolvedAt, resolutionAction, resolutionDigest } = record;
      requireId(eventId, 'eventId');
      if (store.has(eventId) || ids.has(eventId) || !Number.isSafeInteger(createdAt) ||
          !Number.isSafeInteger(updatedAt) || !Number.isSafeInteger(leaseCount) || leaseCount < 0 ||
          !['pending', 'claimed', 'resolved'].includes(status) ||
          (status === 'claimed' && (!leaseCount || !Number.isSafeInteger(leaseExpiresAt) ||
            leaseExpiresAt > updatedAt + 300_000 || !leaseId)) ||
          (status === 'resolved' && (!Number.isSafeInteger(resolvedAt) || !resolutionAction || !resolutionDigest)))
        throw Error('Doorbell 恢复记录无效或重复。');
      ids.add(eventId);
      Object.assign(event, { eventId, status, createdAt, updatedAt, leaseCount });
      if (status === 'claimed') Object.assign(event, { leaseId: requireId(leaseId, 'leaseId'), leaseExpiresAt });
      if (status === 'resolved') Object.assign(event, { resolvedAt, resolutionAction, resolutionDigest });
      refreshState(event);
      return event;
    });
    // Receipts are expendable under pressure. Never displace a live event.
    const active = events.filter(event => !closed.has(event.status));
    ensureCapacity(active.length);
    for (const event of active) store.set(event.eventId, event);
    for (const event of events) {
      if (closed.has(event.status) && store.size < maxEvents) store.set(event.eventId, event);
    }
    notifyWaiters();
  }

  function matching(event, filter) {
    return (!filter.sessionId || event.sessionId === filter.sessionId) &&
      (!filter.jobId || event.jobId === filter.jobId) &&
      (!filter.kinds || filter.kinds.has(event.kind));
  }

  function claim(filter, leaseMs, focus) {
    const at = now();
    const events = [];
    for (const event of store.values()) {
      refreshState(event);
      if (event.status === 'pending' && matching(event, filter)) {
        event.status = 'claimed';
        event.leaseExpiresAt = at + leaseMs;
        event.leaseId = randomUUID();
        event.leaseCount += 1;
        event.updatedAt = at;
        const scoring = scoreEvent(event, at, focus);
        events.push({ ...clone(event), ...scoring });
      }
    }
    events.sort((a, b) => b.priorityScore - a.priorityScore || a.createdAt - b.createdAt || a.sequence - b.sequence);
    return events;
  }

  function releaseClaims(claims) {
    for (const { eventId, leaseId } of claims) {
      const event = store.get(eventId);
      if (event?.status !== 'claimed' || event.leaseId !== leaseId) continue;
      event.status = 'pending';
      event.leaseId = event.leaseExpiresAt = null;
      event.leaseCount -= 1;
      event.updatedAt = now();
    }
    queueMicrotask(notifyWaiters);
  }

  function nextLeaseDelay(filter) {
    const at = now();
    let next = null;
    for (const event of store.values()) {
      refreshState(event);
      if (event.status === 'claimed' && matching(event, filter))
        next = next === null ? event.leaseExpiresAt : Math.min(next, event.leaseExpiresAt);
    }
    return next === null ? null : Math.max(0, next - at);
  }

  function wait(input = {}) {
    if (!isObject(input)) return Promise.reject(Error('wait 参数必须是对象。'));
    try {
      const sessionId = input.sessionId === undefined ? null : requireId(input.sessionId, 'sessionId');
      const jobId = input.jobId === undefined ? null : requireId(input.jobId, 'jobId');
      const kinds = input.kinds === undefined ? null : input.kinds;
      if (kinds !== null && (!Array.isArray(kinds) || kinds.length > 16 || kinds.some(kind => {
        try { requireKind(kind); return false; } catch { return true; }
      }))) throw Error('kinds 必须是最多 16 个有效事件类型。');
      const timeoutMs = input.timeoutMs ?? 15_000;
      const leaseMs = input.leaseMs ?? defaultLeaseMs;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 60_000) throw Error('timeoutMs 必须是 0 至 60000 的整数。');
      if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 300_000) throw Error('leaseMs 必须是 1 至 300000 的整数。');
      const focus = normalizeFocus(input.focus ?? {});
      const signal = input.signal;
      if (signal !== undefined && !(signal instanceof AbortSignal)) throw Error('signal 必须是 AbortSignal。');
      const filter = { sessionId, jobId, kinds: kinds ? new Set(kinds) : null };
      const deadline = now() + timeoutMs;

      return new Promise((resolve, reject) => {
        let settled = false;
        let timer = null;
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          waiters.delete(waiter);
          if (timer !== null) clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          if (error) reject(error);
          else resolve(value);
        };
        const onAbort = () => finish(Error('等待已取消。'));
        const check = () => {
          if (settled) return;
          if (signal?.aborted) return finish(Error('等待已取消。'));
          if (timer !== null) {
            clearTimeout(timer);
            timer = null;
          }
          const events = claim(filter, leaseMs, focus);
          if (events.length) return finish(null, { timedOut: false, events, suggestedEventId: events[0].eventId });
          const remaining = deadline - now();
          if (remaining <= 0) return finish(null, { timedOut: true, events: [], suggestedEventId: null });
          const leaseWait = nextLeaseDelay(filter);
          const delay = Math.max(1, Math.min(remaining, leaseWait === null ? remaining : leaseWait, 60_000));
          timer = setTimeout(check, delay);
        };
        const waiter = {
          filter, check,
          cancel: () => finish(null, { timedOut: false, cancelled: true, events: [], suggestedEventId: null })
        };
        waiters.add(waiter);
        if (signal) {
          if (signal.aborted) return onAbort();
          signal.addEventListener('abort', onAbort, { once: true });
        }
        check();
      });
    } catch (err) {
      return Promise.reject(err);
    }
  }

  function resolve(eventId, input = {}, beforeCommit) {
    requireId(eventId, 'eventId');
    if (!isObject(input)) throw Error('resolve 参数必须是对象。');
    const action = requireKind(input.action, 'action');
    const digest = input.resolutionDigest ?? null;
    if (digest !== null && (typeof digest !== 'string' || digest.length > 128)) throw Error('resolutionDigest 无效。');
    const event = store.get(eventId);
    if (!event) throw Error('事件不存在或已被清理。');
    refreshState(event);
    if (event.status === 'resolved') {
      if (event.resolutionAction === action && event.resolutionDigest === digest)
        return { duplicate: true, event: clone(event) };
      throw Error('事件已由不同决定解决，禁止覆盖。');
    }
    if (event.status === 'cancelled' || event.status === 'expired')
      throw Error('事件已取消或过期，不能再解决。');
    // Preserve legacy first delivery. After expiry, only the current claimant may decide.
    if ((event.status === 'pending' && event.leaseCount > 0) ||
        ((input.leaseId !== undefined || event.leaseCount > 1) &&
         (event.status !== 'claimed' || input.leaseId !== event.leaseId)))
      throw Error('Doorbell 租约已失效，请重新领取并回传最新 leaseId。');
    const at = now();
    const resolved = {
      ...event, status: 'resolved', resolutionAction: action, resolutionDigest: digest,
      resolvedAt: at, updatedAt: at, leaseExpiresAt: null, leaseId: null
    };
    beforeCommit?.(resolved);
    store.set(eventId, resolved);
    return { duplicate: false, event: clone(resolved) };
  }

  function cancelWhere(predicate, reason) {
    const at = now();
    if (typeof reason !== 'undefined' && typeof reason !== 'string') throw Error('取消原因必须是字符串。');
    const cleanReason = (reason ?? 'cancelled').trim();
    if (!cleanReason || cleanReason.length > 500) throw Error('取消原因必须是 1 至 500 字符。');
    assertSafeText(cleanReason);
    const cancelled = [];
    for (const event of store.values()) {
      refreshState(event);
      if ((event.status === 'pending' || event.status === 'claimed') && predicate(event)) {
        event.status = 'cancelled';
        event.resolutionAction = 'cancelled';
        event.cancelReason = cleanReason;
        event.resolvedAt = at;
        event.updatedAt = at;
        event.leaseExpiresAt = null;
        event.leaseId = null;
        cancelled.push(clone(event));
      }
    }
    for (const waiter of waiters) if (predicate(waiter.filter)) waiter.cancel();
    return cancelled;
  }

  function cancelJob(jobId, reason) {
    requireId(jobId, 'jobId');
    return cancelWhere(event => event.jobId === jobId, reason);
  }

  function cancelSession(sessionId, reason) {
    requireId(sessionId, 'sessionId');
    return cancelWhere(event => event.sessionId === sessionId, reason);
  }

  function list(filter = {}) {
    if (!isObject(filter)) throw Error('list 参数必须是对象。');
    const sessionId = filter.sessionId === undefined ? null : requireId(filter.sessionId, 'sessionId');
    const jobId = filter.jobId === undefined ? null : requireId(filter.jobId, 'jobId');
    const includeClosed = filter.includeClosed ?? true;
    if (typeof includeClosed !== 'boolean') throw Error('includeClosed 必须是布尔值。');
    const events = [];
    for (const event of store.values()) {
      refreshState(event);
      if ((!sessionId || event.sessionId === sessionId) && (!jobId || event.jobId === jobId) &&
          (includeClosed || !closed.has(event.status))) events.push(clone(event));
    }
    return events.sort((a, b) => a.sequence - b.sequence);
  }

  return {
    add,
    restore,
    wait,
    releaseClaims,
    resolve,
    cancelJob,
    cancelSession,
    list,
    prune,
    get size() { return store.size; }
  };
}
