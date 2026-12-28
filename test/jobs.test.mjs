import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createBufferStore } from '../lib/buffer.mjs';
import { createDoorbell } from '../lib/doorbell.mjs';
import { createJobManager } from '../lib/jobs.mjs';

function scratch(t) {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, 'agent-jobs-'));
  t.after(() => {
    assert.equal(dirname(root), temp);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

const tick = () => new Promise(resolveTick => setImmediate(resolveTick));
async function eventually(check, timeoutMs = 1500) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await tick();
  }
  throw Error('condition timed out');
}

function nonceFrom(prompt) {
  const match = /nonce="([^"]+)"/.exec(prompt);
  assert.ok(match, 'worker prompt must contain the nonce-bound control protocol');
  return match[1];
}

function control(nonce, value) {
  return `<agent-delegate-control protocol="1" nonce="${nonce}">\n${JSON.stringify(value)}\n</agent-delegate-control>`;
}

function fakeRouter(project, handler = async () => ({ text: 'done', usage: {}, elapsedMs: 1 })) {
  const runs = [];
  return {
    runs,
    authorizeProject({ project: candidate }) {
      const target = candidate ?? project;
      assert.equal(resolve(target), resolve(project));
      return resolve(project);
    },
    prepare(input) {
      if (input.task === 'invalid-assignment') throw Error('assignment rejected');
      const profile = input.profile ?? 'mock';
      const prompt = `BASE TASK: ${input.task}`;
      return {
        prompt, bytes: Buffer.byteLength(prompt), mode: input.mode ?? 'report',
        count: input.files?.length ?? 0, profile, model: 'model-' + profile
      };
    },
    async run(job, signal) {
      runs.push({ job, signal });
      return handler(job, signal, runs.length);
    }
  };
}

function harness(t, { router: customRouter, catalog = [] } = {}) {
  const project = scratch(t);
  const router = customRouter ?? fakeRouter(project);
  const bufferStore = createBufferStore();
  const doorbell = createDoorbell();
  const notices = [];
  const manager = createJobManager({
    router, bufferStore, doorbell, capabilityCatalog: catalog,
    onDoorbell: notice => notices.push(notice)
  });
  t.after(() => manager.shutdown());
  return { project, router, bufferStore, doorbell, manager, notices };
}

test('1-to-1 job runs asynchronously, rings the doorbell, and finalizes with a clean plan report', async t => {
  const project = scratch(t);
  let release;
  const router = fakeRouter(project, () => new Promise(resolveRun => {
    release = () => resolveRun({ text: 'completed-result', usage: { inputTokens: 10, outputTokens: 3, totalTokens: 13 }, elapsedMs: 12 });
  }));
  const bufferStore = createBufferStore();
  const doorbell = createDoorbell();
  const manager = createJobManager({ router, bufferStore, doorbell });
  t.after(() => manager.shutdown());

  const started = manager.start({
    goal: 'Complete one bounded task', project,
    assignments: [{ id: 'one', task: 'do one thing' }]
  });
  assert.equal(started.mode, 'one-to-one');
  assert.equal(started.jobs[0].status, 'running');
  assert.equal(router.runs.length, 1);
  assert.equal(manager.status({ sessionId: started.sessionId }).jobs[0].attempt, 1);

  const waiting = manager.wait({
    sessionId: started.sessionId, timeoutMs: 1000,
    focus: { interruptible: false, switchCost: 'high', costByKind: { job_result: 'high' } }
  });
  release();
  const bell = await waiting;
  assert.equal(bell.events.length, 1);
  assert.equal(bell.events[0].kind, 'job_result');
  assert.notEqual(bell.events[0].recommendation, 'handleNow');
  const accepted = manager.reply({ eventId: bell.events[0].eventId, action: 'ack' });
  assert.equal(accepted.job.reviewState, 'accepted');

  manager.planUpdate({
    sessionId: started.sessionId, title: 'Delivery plan',
    items: [
      { id: 'P1', title: 'Dispatch and run', owner: 'worker', acceptance: 'Worker result exists', status: 'completed', assignmentIds: ['one'] },
      { id: 'P2', title: 'Final integration', owner: 'main', acceptance: 'Main agent accepts evidence', status: 'pending' }
    ]
  });
  const report = manager.finalize({
    sessionId: started.sessionId, status: 'completed', summary: 'One bounded task completed and reviewed.',
    completed: 'Worker result reviewed by main agent.', verification: 'Local tests passed.', risks: 'None.'
  });
  assert.equal(report.cleanupPending, false);
  assert.equal(existsSync(report.reportFile), true);
  const markdown = readFileSync(report.reportFile, 'utf8');
  assert.match(markdown, /✅/);
  assert.match(markdown, /⏳/);
  assert.match(markdown, /Delivery plan/);
  assert.match(markdown, /✅ 已完成/);
  assert.match(markdown, /已验收/);
  assert.doesNotMatch(markdown, /elapsedMs=|attempt=|profile=/);
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', started.sessionId)), false);
  assert.equal(bufferStore.list().length, 0);
});

test('1-to-N scheduling respects per-session concurrency and locks each assignment route', async t => {
  const project = scratch(t);
  const gates = new Map();
  const startedTasks = [];
  const router = fakeRouter(project, job => new Promise(resolveRun => {
    const task = /BASE TASK: ([^\s]+)/.exec(job.prompt)?.[1];
    startedTasks.push({ task, profile: job.profile, model: job.model });
    gates.set(task, result => resolveRun({ text: `result-${task}`, usage: { totalTokens: 2 }, elapsedMs: 3 }));
  }));
  const { manager, doorbell } = harness(t, { router });
  const started = manager.start({
    goal: 'Run a small fan-out', project, maxConcurrency: 2,
    assignments: [
      { id: 'a', task: 'task-a', profile: 'alpha' },
      { id: 'b', task: 'task-b', profile: 'beta' },
      { id: 'c', task: 'task-c', profile: 'gamma' }
    ]
  });
  assert.equal(started.mode, 'one-to-many');
  await tick();
  assert.deepEqual(startedTasks.map(item => item.task), ['task-a', 'task-b']);
  assert.deepEqual(startedTasks.map(item => item.profile), ['alpha', 'beta']);
  assert.equal(manager.status({ sessionId: started.sessionId }).jobs.find(job => job.assignmentId === 'c').status, 'queued');

  gates.get('task-a')();
  await eventually(() => gates.has('task-c'));
  assert.deepEqual(startedTasks.map(item => item.task), ['task-a', 'task-b', 'task-c']);
  assert.equal(started.jobs.find(job => job.assignmentId === 'c').route.profile, 'gamma');
  gates.get('task-b')();
  gates.get('task-c')();
  await eventually(() => manager.status({ sessionId: started.sessionId }).jobs.every(job => job.status === 'completed'));
  const events = (await manager.wait({ sessionId: started.sessionId, timeoutMs: 20 })).events;
  assert.equal(events.length, 3);
  for (const event of events) manager.reply({ eventId: event.eventId, action: 'ack' });
  const report = manager.finalize({ sessionId: started.sessionId, summary: 'Fan-out finished.' });
  assert.equal(report.cleanupPending, false);
  assert.equal(doorbell.list({ sessionId: started.sessionId, includeClosed: false }).length, 0);
});

test('Worker capability requests stay unauthorized by default and only resume after main-agent mediation', async t => {
  const project = scratch(t);
  let followupPrompt = '';
  const router = fakeRouter(project, (job, _signal, call) => {
    if (call === 1) {
      const nonce = nonceFrom(job.prompt);
      assert.match(job.prompt, /默认没有任何 Skill、MCP 或插件权限/);
      return {
        text: control(nonce, {
          kind: 'capability_request', capabilityId: 'figma.inspect',
          purpose: 'Read layout bounds', input: { nodeId: '1:2' }
        }), usage: { totalTokens: 5 }, elapsedMs: 4
      };
    }
    followupPrompt = job.prompt;
    return { text: 'finished after capability result', usage: { totalTokens: 6 }, elapsedMs: 4 };
  });
  const { manager } = harness(t, { router });
  const started = manager.start({
    goal: 'Use a capability safely', project,
    assignments: [{ id: 'cap', task: 'inspect the layout' }]
  });
  const event = (await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(event.kind, 'capability_request');
  assert.equal(event.payload.permission, 'permission_needed');
  assert.equal(event.payload.descriptor, null);
  assert.equal(router.runs.length, 1, 'no capability is executed by the service');

  const grant = { id: 'figma.inspect', kind: 'mcp', label: 'Figma inspect', description: 'Read node bounds', maxCalls: 2 };
  manager.reply({ eventId: event.eventId, action: 'approve', grant, content: 'sanitized bounds' });
  const resultBell = await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 });
  assert.equal(resultBell.events[0].kind, 'job_result');
  assert.match(followupPrompt, /CAPABILITY RESULT|外部能力结果/);
  assert.match(followupPrompt, /sanitized bounds/);
  assert.match(followupPrompt, /scaffold|MAIN AGENT|主 Agent 的可信决定/);
  const state = manager.status({ sessionId: started.sessionId }).jobs[0];
  assert.deepEqual(state.capabilities.map(item => ({ id: item.id, usedCalls: item.usedCalls, remainingCalls: item.remainingCalls })),
    [{ id: 'figma.inspect', usedCalls: 1, remainingCalls: 1 }]);
  manager.reply({ eventId: resultBell.events[0].eventId, action: 'ack' });
  const report = manager.finalize({ sessionId: started.sessionId, summary: 'Capability mediation completed.', completed: 'Main agent supplied sanitized result.' });
  assert.match(readFileSync(report.reportFile, 'utf8'), /figma\.inspect/);
});

test('pre-authorized capabilities still require an explicit main-agent Doorbell decision', async t => {
  const project = scratch(t);
  const router = fakeRouter(project, (job, _signal, call) => ({
    text: call === 1
      ? control(nonceFrom(job.prompt), {
          kind: 'capability_request', capabilityId: 'docs.mcp', purpose: 'Read a doc', input: { path: 'README.md' }
        })
      : 'finished after denial',
    usage: {}, elapsedMs: 1
  }));
  const { manager } = harness(t, { router });
  const started = manager.start({
    goal: 'Authorized still mediated', project,
    assignments: [{
      id: 'docs', task: 'read docs',
      grants: [{ id: 'docs.mcp', kind: 'mcp', label: 'Docs MCP', description: 'Read project docs', maxCalls: 1 }]
    }]
  });
  const event = (await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(event.payload.permission, 'authorized');
  assert.equal(event.payload.descriptor.id, 'docs.mcp');
  assert.equal(router.runs.length, 1);
  const denied = manager.reply({ eventId: event.eventId, action: 'deny', content: 'Not needed' });
  assert.ok(['queued', 'running'].includes(denied.job.status));
  const result = await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 });
  assert.equal(result.events[0].kind, 'job_result');
  manager.cancel({ sessionId: started.sessionId });
});

test('Worker questions and result feedback preserve one task snapshot and attempt accounting', async t => {
  const project = scratch(t);
  const prompts = [];
  const router = fakeRouter(project, (job, _signal, call) => {
    prompts.push(job.prompt);
    if (call === 1) return {
      text: control(nonceFrom(job.prompt), { kind: 'question', message: 'Which branch should I target?' }),
      usage: { totalTokens: 2 }, elapsedMs: 1
    };
    if (call === 2) return { text: 'draft-v1', usage: { totalTokens: 3 }, elapsedMs: 1 };
    return { text: 'draft-v2', usage: { totalTokens: 4 }, elapsedMs: 1 };
  });
  const { manager } = harness(t, { router });
  const started = manager.start({ goal: 'Iterative question and review', project, assignments: [{ id: 'q', task: 'draft text' }] });
  const question = (await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(question.kind, 'question');
  manager.reply({ eventId: question.eventId, action: 'reply', content: 'main branch' });
  const firstResult = (await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(firstResult.kind, 'job_result');
  assert.match(prompts[1], /main branch/);
  manager.reply({ eventId: firstResult.eventId, action: 'feedback', content: 'make it concise' });
  const secondResult = (await manager.wait({ sessionId: started.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(secondResult.payload.attempt, 2);
  assert.match(prompts[2], /draft-v1/);
  assert.match(prompts[2], /make it concise/);
  manager.reply({ eventId: secondResult.eventId, action: 'ack' });
  assert.equal(manager.status({ sessionId: started.sessionId }).jobs[0].attempt, 2);
});

test('a lost wait gets one metadata reminder on expiry, without a second Worker call', async t => {
  const { project, manager, router, notices } = harness(t);
  const { sessionId } = manager.start({ project, goal: 'one', assignments: [{ task: 'sample' }] });
  const [event] = (await manager.wait({ sessionId, timeoutMs: 1000, leaseMs: 1000 })).events;
  await new Promise(resolveDelay => setTimeout(resolveDelay, 1100));
  assert.deepEqual(notices.map(notice => notice.eventId), [event.eventId, event.eventId]);
  assert.doesNotMatch(JSON.stringify(notices), /payload|leaseId|done/);
  const [second] = (await manager.wait({ sessionId, timeoutMs: 0 })).events;
  manager.reply({ eventId: second.eventId, leaseId: second.leaseId, action: 'ack' });
  assert.equal(router.runs.length, 1);
});

test('a failed first checkpoint releases the job slot and its new directory before dispatch', t => {
  const { project, manager, bufferStore, router } = harness(t);
  const input = { project, goal: 'one', assignments: [{ task: 'sample' }] };
  const write = bufferStore.checkpoint;
  bufferStore.checkpoint = () => { throw Error('storage unavailable'); };
  assert.throws(() => manager.start(input), /storage unavailable/);
  assert.deepEqual(manager.status().sessions, []);
  assert.equal(router.runs.length, 0);
  assert.equal(bufferStore.list().length, 0);
  assert.deepEqual(readdirSync(join(project, '.agent-delegate', 'buffer')), []);
  bufferStore.checkpoint = write;
  assert.equal(manager.start(input).started, true);
});

test('a failed multi-session wait returns undelivered leases to the queue and disk', async t => {
  const { project, manager, bufferStore, router, doorbell } = harness(t);
  const ids = ['one', 'two'].map(goal =>
    manager.start({ project, goal, assignments: [{ task: goal }] }).sessionId);
  await eventually(() => doorbell.list().length === 2);
  const write = bufferStore.checkpoint;
  let count = 0;
  bufferStore.checkpoint = (id, state) => {
    if (++count === 2) throw Error('storage unavailable');
    write(id, state);
  };
  await assert.rejects(manager.wait({ timeoutMs: 0, leaseMs: 300000 }), /storage unavailable/);
  bufferStore.checkpoint = write;
  for (const id of ids) {
    const file = join(project, '.agent-delegate', 'buffer', id, 'recovery.json');
    const [saved] = JSON.parse(readFileSync(file, 'utf8')).state.events;
    assert.equal(saved.status, 'pending');
    assert.equal(saved.leaseCount, 0);
    assert.equal(saved.leaseId, null);
  }
  const { events } = await manager.wait({ timeoutMs: 0 });
  assert.equal(events.length, 2);
  for (const event of events) manager.reply({ eventId: event.eventId, action: 'ack' });
  assert.equal(router.runs.length, 2);
});

test('a failed decision checkpoint leaves the original event claimable without scheduling work', async t => {
  const { project, manager, bufferStore, router } = harness(t);
  const { sessionId } = manager.start({ project, goal: 'one', assignments: [{ task: 'sample' }] });
  const [event] = (await manager.wait({ sessionId, timeoutMs: 1000 })).events;
  const original = bufferStore.checkpoint;
  bufferStore.checkpoint = () => { throw Error('storage unavailable'); };
  assert.throws(() => manager.reply({
    eventId: event.eventId, leaseId: event.leaseId, action: 'feedback', content: 'try another'
  }), /storage unavailable/);
  bufferStore.checkpoint = original;
  const saved = manager.status({ sessionId });
  assert.equal(saved.pendingEvents[0]?.eventId, event.eventId);
  assert.equal(saved.jobs[0].attempt, 1);
  manager.reply({ eventId: event.eventId, leaseId: event.leaseId, action: 'ack' });
  assert.equal(router.runs.length, 1);
});

test('output exhaustion preserves usage and prevents resending the same oversized patch', async t => {
  const project = scratch(t);
  const router = fakeRouter(project, () => {
    throw Object.assign(Error('OUTPUT_LIMIT'), { code: 'OUTPUT_LIMIT', usage: { outputTokens: 32768 }, elapsedMs: 456 });
  });
  const { manager } = harness(t, { router });
  const { sessionId } = manager.start({ goal: 'large patch', project, assignments: [{ task: 'sample', mode: 'patch' }] });
  const [failure] = (await manager.wait({ sessionId, timeoutMs: 1000 })).events;
  assert.equal(failure.payload.canRetry, false);
  assert.equal(failure.payload.failure.code, 'OUTPUT_LIMIT');
  const [job] = manager.status({ sessionId }).jobs;
  assert.equal(job.usage.outputTokens, 32768);
  assert.equal(job.elapsedMs, 456);
  assert.throws(() => manager.reply({ eventId: failure.eventId, action: 'retry' }), /接管/);
  manager.reply({ eventId: failure.eventId, action: 'takeover' });
  assert.equal(router.runs.length, 1);
});

test('failures produce retryable Doorbells and cancellation aborts an in-flight Worker', async t => {
  const project = scratch(t);
  let call = 0;
  let abortSeen = false;
  const router = fakeRouter(project, async (job, signal) => {
    call += 1;
    if (job.prompt.includes('fail once') && call === 1) throw Error('TRANSPORT: unavailable');
    if (job.prompt.includes('stay running')) return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { abortSeen = true; reject(Error('aborted')); }, { once: true });
    });
    return { text: 'recovered', usage: { totalTokens: 1 }, elapsedMs: 1 };
  });
  const { manager } = harness(t, { router });

  const retryJob = manager.start({ goal: 'Retry failure', project, assignments: [{ id: 'retry', task: 'fail once' }] });
  const failure = (await manager.wait({ sessionId: retryJob.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(failure.kind, 'job_failed');
  assert.equal(failure.payload.canRetry, true);
  assert.match(failure.payload.failure.message, /TRANSPORT/);
  manager.reply({ eventId: failure.eventId, action: 'retry' });
  const recovered = (await manager.wait({ sessionId: retryJob.sessionId, timeoutMs: 1000 })).events[0];
  assert.equal(recovered.kind, 'job_result');
  assert.equal(recovered.payload.attempt, 2);
  manager.reply({ eventId: recovered.eventId, action: 'ack' });
  manager.finalize({ sessionId: retryJob.sessionId, summary: 'Recovered after one retry.' });

  const running = manager.start({ goal: 'Cancel running', project, assignments: [{ id: 'run', task: 'stay running' }] });
  await eventually(() => router.runs.at(-1)?.job.prompt.includes('stay running'));
  assert.throws(() => manager.finalize({ sessionId: running.sessionId, summary: 'too early' }), /正在运行|等待 Doorbell/);
  const cancelled = manager.cancel({ sessionId: running.sessionId, reason: 'stop now' });
  assert.equal(cancelled.session.jobs[0].status, 'cancelled');
  await eventually(() => abortSeen);
  const report = manager.finalize({ sessionId: running.sessionId, status: 'cancelled', summary: 'Cancelled while running.' });
  assert.equal(report.cleanupPending, false);
});

test('invalid assignments fail transactionally before spawning Workers or creating a Buffer', t => {
  const project = scratch(t);
  const router = fakeRouter(project);
  const { manager, bufferStore } = harness(t, { router });
  assert.throws(() => manager.start({
    goal: 'invalid batch', project,
    assignments: [{ id: 'ok', task: 'valid' }, { id: 'bad', task: 'invalid-assignment' }]
  }), /assignment rejected/);
  assert.equal(router.runs.length, 0);
  assert.deepEqual(bufferStore.list(), []);
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer')), false);
});

test('the complete batch must fit including control instructions before any job can run', async t => {
  const { router, manager, project, bufferStore } = harness(t);
  const prepare = router.prepare;
  router.prepare = input => input.task === 'huge'
    ? { ...prepare(input), prompt: 'x'.repeat(768 * 1024 - 10) } : prepare(input);
  const start = assignments => manager.start({ project, goal: 'preflight', assignments });
  assert.throws(() => start([{ task: 'never send' }, { task: 'huge' }]), /768 KiB/);
  assert.deepEqual(manager.status().sessions, []);
  assert.deepEqual(bufferStore.list(), []);
  assert.throws(() => start([{ id: 123, task: 'invalid' }]), /id/);
  assert.throws(() => manager.start({ project, goal: 'test', plan: { items: [] }, assignments: [{ task: 'work' }] }), /计划表/);
  assert.deepEqual(bufferStore.list(), []);
  start([{ task: 'valid' }]);
  await tick();
  assert.equal(router.runs.length, 1);
  assert.match(router.runs[0].job.prompt, /preflight/);
});

for (const action of ['feedback', 'retry']) {
  test('round limit blocks ' + action + ' before resolution and cancellation closes event', async t => {
    const project = scratch(t);
    const router = fakeRouter(project, async () => {
      if (action === 'retry') throw Error('failed');
      return { text: 'draft' };
    });
    const { manager } = harness(t, { router });
    const { sessionId } = manager.start({ project, goal: 'limit', maxRounds: 1, assignments: [{ task: 'work' }] });
    const [event] = (await manager.wait({ sessionId })).events;
    assert.throws(() => manager.reply({ eventId: event.eventId, action, content: 'again' }), /轮次/);
    assert.equal(router.runs.length, 1);
    const { session } = manager.cancel(action === 'retry' ? { jobId: event.jobId } : { sessionId });
    assert.equal(session.jobs[0].pendingEventId, null);
    assert.equal(session.jobs[0].status, 'cancelled');
    assert.deepEqual(session.pendingEvents, []);
    assert.throws(() => manager.reply({ eventId: event.eventId, action, content: 'again' }), /取消/);
  });
}

test('a grant without a result leaves its first mediated call available', async t => {
  const project = scratch(t);
  const grant = { id: 'docs', kind: 'mcp', label: 'Docs', description: 'Read docs' };
  const router = fakeRouter(project, (job, signal, n) => ({
    text: n < 3 ? control(nonceFrom(job.prompt), {
      kind: 'capability_request', capabilityId: grant.id, purpose: 'Read docs'
    }) : 'done'
  }));
  const { manager } = harness(t, { router });
  const { sessionId } = manager.start({ project, goal: 'access', assignments: [{ task: 'read' }] });
  const next = async () => (await manager.wait({ sessionId })).events[0];
  const first = await next();
  manager.reply({ eventId: first.eventId, action: 'approve', grant });
  const second = await next();
  assert.equal(second.payload.permission, 'authorized');
  assert.equal(second.payload.descriptor.remainingCalls, 1);
  const approved = manager.reply({ eventId: second.eventId, action: 'approve', content: 'safe fact' });
  assert.equal(approved.job.capabilities[0].remainingCalls, 0);
  const result = await next();
  assert.throws(() => manager.finalize({ sessionId, summary: 'premature' }), /验收/);
  manager.reply({ eventId: result.eventId, action: 'ack' });
  const report = manager.finalize({ sessionId, summary: 'done' });
  assert.match(readFileSync(report.reportFile, 'utf8'), /docs/);
});

test('a large previous draft fits once and does not crowd out review feedback', async t => {
  const project = scratch(t);
  const router = fakeRouter(project, () => ({ text: 'x'.repeat(90 * 1024) }));
  router.prepare = () => ({ prompt: 'a'.repeat(620 * 1024), profile: 'mock', model: 'v1' });
  const { manager } = harness(t, { router });
  const { sessionId } = manager.start({ project, goal: 'review', assignments: [{ task: 'big' }] });
  const [result] = (await manager.wait({ sessionId })).events;
  manager.reply({ eventId: result.eventId, action: 'feedback', content: 'revise once' });
  assert.match(router.runs[1].job.prompt, /revise once/);
  assert.ok(router.runs[1].job.bytes <= 768 * 1024);
  await tick();
});

test('Buffer expiry aborts in-flight calls, removes job indexes and retires Doorbells', async t => {
  const project = scratch(t);
  let time = Date.now();
  const now = () => time;
  const bufferStore = createBufferStore({ now });
  const doorbell = createDoorbell({ now });
  const router = fakeRouter(project, (job, signal, n) => n === 1 ? { text: 'draft' }
    : new Promise(resolveRun => signal.addEventListener('abort', () => resolveRun({ text: 'late' }))));
  const manager = createJobManager({ router, bufferStore, doorbell, now, ttlMs: 100 });
  t.after(() => manager.shutdown());
  manager.start({ project, goal: 'expire', assignments: [{ task: 'one' }, { task: 'two' }] });
  await tick();
  assert.equal(doorbell.list().length, 1);
  time += 101;
  assert.equal(bufferStore.prune().length, 1);
  assert.equal(router.runs[1].signal.aborted, true);
  assert.deepEqual(manager.status().sessions, []);
  assert.deepEqual(doorbell.list({ includeClosed: false }), []);
});

test('a queued assignment receives the current shared brief and plan, with private items excluded', async t => {
  const project = scratch(t);
  const router = fakeRouter(project);
  const { manager } = harness(t, { router });
  const { sessionId } = manager.start({ project, maxConcurrency: 1, goal: 'dispatch', assignments: [
    { id: 'a', task: 'first' }, { id: 'b', task: 'second' }
  ] });
  for (const visibility of ['main', 'shared', 'assignment']) {
    manager.buffer({ action: 'append', sessionId, kind: 'memo', title: 'memo', assignmentId: 'a',
      visibility, content: 'note-for-' + visibility });
  }
  manager.planUpdate({ sessionId, items: [
    { id: 'p1', title: 'newest plan', owner: 'main', acceptance: 'reviewed', status: 'pending' }
  ] });
  await tick();
  const prompt = router.runs[1].job.prompt;
  assert.match(prompt, /newest plan/);
  assert.match(prompt, /note-for-shared/);
  assert.doesNotMatch(prompt, /note-for-(main|assignment)/);
});

test('an unchanged revision cannot spend another model call', async t => {
  const { manager, router, project } = harness(t);
  const { sessionId } = manager.start({ project, goal: 'review', assignments: [{ task: 'work' }] });
  const next = async () => (await manager.wait({ sessionId })).events[0];
  manager.reply({ eventId: (await next()).eventId, action: 'feedback', content: 'fix it' });
  const revised = await next();
  assert.equal(revised.payload.canRevise, false);
  assert.equal(revised.payload.unchanged, true);
  assert.throws(() => manager.reply({ eventId: revised.eventId, action: 'feedback', content: 'again' }), /无变化/);
  assert.equal(router.runs.length, 2);
  manager.reply({ eventId: revised.eventId, action: 'takeover' });
});

test('cancelling a session wakes its long polls before any Worker result arrives', async t => {
  const project = scratch(t);
  const router = fakeRouter(project, (job, signal) => new Promise(resolveRun =>
    signal.addEventListener('abort', () => resolveRun({ text: 'late' }))));
  const { manager } = harness(t, { router });
  const { sessionId, jobs } = manager.start({ project, goal: 'cancel', assignments: [{ task: 'stop' }] });
  const sessionWait = manager.wait({ sessionId, timeoutMs: 200 });
  const jobWait = manager.wait({ jobId: jobs[0].jobId, timeoutMs: 200 });
  manager.cancel({ sessionId });
  for (const result of await Promise.all([sessionWait, jobWait])) {
    assert.equal(result.cancelled, true);
    assert.equal(result.timedOut, false);
    assert.deepEqual(result.events, []);
  }
});
