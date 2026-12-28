import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverFile = fileURLToPath(new URL('../server.mjs', import.meta.url));

function scratch(t) {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, 'agent-mcp-jobs-'));
  t.after(() => {
    assert.equal(dirname(root), temp);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

async function jsonServer(t, handler) {
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = await handler(JSON.parse(body));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data));
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(resolveClose => server.close(resolveClose)));
  return 'http://127.0.0.1:' + server.address().port;
}

function client(t, env) {
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, ...env }, windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit']
  });
  t.after(() => { child.stdin.end(); child.kill(); });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  const notices = [];
  let id = 0;
  lines.on('line', line => {
    const message = JSON.parse(line);
    if (message.method === 'notifications/message') notices.push(message.params);
    if (message.id !== undefined) {
      const entry = pending.get(message.id);
      if (entry) { pending.delete(message.id); entry.resolve(message); }
    }
  });
  function rpc(method, params) {
    const requestId = ++id;
    return new Promise((resolveRpc, rejectRpc) => {
      const timer = setTimeout(() => {
        pending.delete(requestId);
        rejectRpc(Error('MCP request timed out: ' + method));
      }, 10000);
      pending.set(requestId, {
        resolve(message) { clearTimeout(timer); resolveRpc(message); }
      });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n');
    });
  }
  function notify(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }
  async function call(name, args) {
    const response = await rpc('tools/call', { name, arguments: args });
    assert.equal(response.error, undefined, JSON.stringify(response.error));
    assert.equal(response.result.isError, false, response.result.content?.[0]?.text);
    return JSON.parse(response.result.content[0].text);
  }
  return { child, rpc, notify, call, notices };
}

async function recoveryFixture(t, handler) {
  const project = scratch(t);
  const file = join(project, 'settings.json');
  let calls = 0;
  const baseUrl = await jsonServer(t, async input => {
    const content = await handler(input.messages[1].content, ++calls);
    return { choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }] };
  });
  const profile = { type: 'chat-completions', baseUrl, apiKeyEnv: 'FAKE_JOB_KEY', model: 'fixture', projects: [project] };
  async function connect(profiles = { mock: profile }) {
    writeFileSync(file, JSON.stringify({ defaultProfile: 'mock', profiles }));
    const mcp = client(t, { AGENT_DELEGATE_CONFIG: file, FAKE_JOB_KEY: 'fixture-key' });
    await mcp.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    mcp.notify('notifications/initialized', {});
    mcp.discover = () => mcp.call('agent_work_buffer', { action: 'discover', project });
    mcp.recover = sessionId => mcp.call('agent_work_buffer', { action: 'recover', project, sessionId });
    mcp.close = hard => new Promise(resolveClose => {
      mcp.child.once('close', resolveClose);
      if (hard) mcp.child.kill();
      else mcp.child.stdin.end();
    });
    return mcp;
  }
  return { project, profile, connect, calls: () => calls };
}

test('stdio restart preserves evidence, leases and decisions without replaying paid requests', async t => {
  const { project, connect, calls } = await recoveryFixture(t, () => 'local result');
  const first = await connect();
  const { sessionId } = await first.call('agent_job_start', {
    project, goal: 'audit',
    plan: { items: [{ id: 'p', title: 'verify', owner: 'main', status: 'review', acceptance: 'pass' }] },
    assignments: [{ task: 'sample' }]
  });
  const [event] = (await first.call('agent_job_wait', { sessionId, leaseMs: 1500 })).events;
  const next = await connect();
  await assert.rejects(next.recover(sessionId), /占用|运行/);
  await first.close(true);
  const [previous] = (await next.discover()).sessions;
  assert.equal(previous.sessionId, sessionId);
  const recovered = await next.recover(sessionId);
  assert.equal(recovered.recovered, true);
  assert.ok(recovered.expiresAt > previous.expiresAt, 'takeover refreshes the sliding TTL');
  assert.equal(recovered.buffer.planRevision, 1);
  assert.equal(recovered.pendingEvents[0].eventId, event.eventId);
  assert.equal(next.notices[0].data.eventId, event.eventId);
  assert.doesNotMatch(JSON.stringify(next.notices), /local result|leaseId/);
  assert.equal((await next.call('agent_work_buffer', {
    action: 'read', sessionId, entryId: event.payload.result.entryId
  })).entry.content, 'local result');
  const [again] = (await next.call('agent_job_wait', { sessionId, timeoutMs: 3000 })).events;
  assert.equal(again.eventId, event.eventId);
  assert.notEqual(again.leaseId, event.leaseId);
  const ack = { eventId: event.eventId, action: 'ack', leaseId: again.leaseId };
  await assert.rejects(next.call('agent_job_reply', { ...ack, action: 'feedback', content: 'repeat' }), /接管/);
  await assert.rejects(next.call('agent_job_reply', { ...ack, leaseId: event.leaseId }), /租约/);
  assert.equal((await next.call('agent_job_reply', ack)).duplicate, false);
  await next.close();
  const last = await connect();
  assert.deepEqual((await last.recover(sessionId)).pendingEvents, []);
  assert.equal((await last.call('agent_job_reply', ack)).duplicate, true);
  await assert.rejects(last.call('agent_job_reply', { ...ack, action: 'takeover' }), /不同决定/);
  assert.equal(calls(), 1);
  await last.call('agent_work_finalize', { sessionId, summary: 'verified' });
  assert.deepEqual((await last.discover()).sessions, []);
});

test('recovery rechecks every route and never restores a live capability grant', async t => {
  const { project, profile, connect, calls } = await recoveryFixture(t, text => {
    const nonce = /nonce="([^"]+)"/.exec(text)[1];
    return '<agent-delegate-control protocol="1" nonce="' + nonce + '">\n' +
      '{"kind":"capability_request","capabilityId":"sample.read","purpose":"test","input":null}\n</agent-delegate-control>';
  });
  const profiles = { mock: profile, other: { ...profile, model: 'secondary' } };
  const mcp = await connect(profiles);
  const { sessionId } = await mcp.call('agent_job_start', {
    project, goal: 'test', assignments: [
      { task: 'one', profile: 'other', grants: [{ id: 'sample.read', kind: 'mcp', label: 'Read', description: 'Example', maxCalls: 1 }] },
      { task: 'two' }
    ]
  });
  const { events } = await mcp.call('agent_job_wait', { sessionId, kinds: ['capability_request'], timeoutMs: 3000 });
  assert.ok(events.length);
  if (events.length < 2) await mcp.call('agent_job_wait', { sessionId, jobId: (await mcp.call('agent_job_status', { sessionId })).jobs.find(j => j.jobId !== events[0].jobId).jobId });
  await mcp.close();
  const restricted = await connect();
  assert.deepEqual((await restricted.discover()).sessions, []);
  await assert.rejects(restricted.recover(sessionId));
  const allowed = await connect(profiles);
  const saved = await allowed.recover(sessionId);
  assert.equal(saved.pendingEvents.length, 2);
  assert.deepEqual(saved.jobs[0].capabilities, []);
  for (const event of saved.pendingEvents) {
    assert.equal(event.payload.permission, 'permission_needed');
    await assert.rejects(allowed.call('agent_job_reply', { eventId: event.eventId, action: 'approve', content: 'data' }), /接管/);
    await allowed.call('agent_job_reply', { eventId: event.eventId, action: 'takeover' });
  }
  assert.equal(calls(), 2);
});

test('only one process takes over a disconnected running and queued batch without new calls', { timeout: 12000 }, async t => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const { project, connect, calls } = await recoveryFixture(t, () => {
    started.resolve();
    return reply.promise;
  });
  const first = await connect();
  const { sessionId } = await first.call('agent_job_start', {
    project, goal: 'two', maxConcurrency: 1, assignments: [{ task: 'in flight' }, { task: 'queued' }]
  });
  await started.promise;
  await first.close();
  reply.resolve('too late');
  const clients = [await connect(), await connect(), await connect(), await connect()];
  const results = await Promise.allSettled(clients.map(mcp => mcp.recover(sessionId)));
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const winner = results.findIndex(result => result.status === 'fulfilled');
  const session = results[winner].value;
  for (const [index, client] of clients.entries()) {
    if (index === winner) continue;
    assert.deepEqual((await client.call('agent_job_status', {})).sessions, []);
    await assert.rejects(client.recover(sessionId), /占用|运行/);
  }
  assert.deepEqual(session.jobs.map(job => [job.status, job.rounds]), [['interrupted', 1], ['interrupted', 0]]);
  const mcp = clients[winner];
  const { events } = await mcp.call('agent_job_wait', { sessionId, timeoutMs: 0 });
  assert.equal(events.length, 2);
  for (const { eventId, leaseId, payload } of events) {
    assert.equal(payload.canRetry, false);
    await assert.rejects(mcp.call('agent_job_reply', { eventId, leaseId, action: 'retry' }), /接管/);
    await mcp.call('agent_job_reply', { eventId, leaseId, action: 'takeover' });
  }
  await mcp.call('agent_work_finalize', { sessionId, summary: 'checked' });
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', sessionId)), false);
  assert.equal(calls(), 1);
});

test('an incomplete ownership claim fails closed until the recorded owner can be verified', async t => {
  const { project, connect, calls } = await recoveryFixture(t, () => 'done');
  const first = await connect();
  const { runId } = await first.call('agent_workflow_start', { project, task: 'ownership' });
  await first.close();
  const dir = join(project, '.agent-delegate', 'buffer', runId);
  const owner = readdirSync(dir).find(name => name.startsWith('owner-'));
  const claim = join(dir, owner + '.1');
  writeFileSync(claim, '', { flag: 'wx' });
  const next = await connect();
  await assert.rejects(next.recover(runId));
  assert.deepEqual((await next.discover()).sessions, []);
  assert.equal(readFileSync(claim, 'utf8'), '');
  writeFileSync(claim, JSON.stringify({ pid: process.pid }));
  await assert.rejects(next.recover(runId), /占用|运行/);
  assert.equal(calls(), 0);
});

test('recovery refuses copied, altered or cross-profile buffers and preserves their evidence', async t => {
  const { project, profile, connect } = await recoveryFixture(t, () => 'result');
  const other = scratch(t);
  const first = await connect();
  writeFileSync(join(project, 'sample.txt'), 'fixture-original-material');
  const { sessionId } = await first.call('agent_job_start', {
    project, goal: 'audit', assignments: [{ task: 'one', files: ['sample.txt'] }]
  });
  const [event] = (await first.call('agent_job_wait', { sessionId })).events;
  await first.close();
  const dir = join(project, '.agent-delegate', 'buffer', sessionId);
  const recovery = join(dir, 'recovery.json');
  const source = readFileSync(recovery, 'utf8');
  assert.doesNotMatch(source, /fixture-original-material|fixture-key|apiKeyEnv|nonce=|127\.0\.0\.1/);
  cpSync(join(project, '.agent-delegate'), join(other, '.agent-delegate'), { recursive: true });
  const client = await connect({ mock: { ...profile, projects: [project, other] }, sibling: profile });
  const discover = args => client.call('agent_work_buffer', { action: 'discover', ...args });
  assert.deepEqual((await discover({ project: other })).sessions, []);
  assert.deepEqual((await discover({ project, profile: 'sibling' })).sessions, []);
  const changed = await connect({ mock: { ...profile, model: 'different' } });
  await assert.rejects(changed.recover(sessionId));
  writeFileSync(recovery, source.replace(event.eventId, 'different-event'));
  await assert.rejects(client.recover(sessionId), /校验/);
  writeFileSync(recovery, source);
  const evidence = join(project, event.payload.result.relativePath);
  writeFileSync(evidence, readFileSync(evidence, 'utf8').replace('"content": "result"', '"content": "edited"'));
  await assert.rejects(client.recover(sessionId), /校验/);
  assert.equal(existsSync(evidence), true);
});

test('a disconnected workflow retains an in-flight stage without any automatic replay', { timeout: 12000 }, async t => {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const { project, connect, calls } = await recoveryFixture(t, () => {
    started.resolve();
    return reply.promise;
  });
  const first = await connect();
  const { runId } = await first.call('agent_workflow_start', { project, task: 'test' });
  await first.call('agent_workflow_step', { runId, artifact: 'kept' });
  first.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call',
    params: { name: 'agent_workflow_step', arguments: { runId } } }) + '\n');
  await started.promise;
  await first.close();
  reply.resolve('late');
  const next = await connect();
  const saved = await next.recover(runId);
  assert.equal(saved.workflow.stage, 'reverse_brief');
  assert.equal(saved.workflow.attempts.reverse_brief, 1);
  assert.equal(calls(), 1);
  assert.equal(saved.buffer.entryCount, 2);
});

test('buffered workflow recovery keeps stage and evidence but cannot run a Worker', async t => {
  const { project, connect, calls } = await recoveryFixture(t, () => 'brief');
  const first = await connect();
  const { runId } = await first.call('agent_workflow_start', { project, task: 'test' });
  await first.call('agent_workflow_step', { runId, artifact: 'keep evidence' });
  await first.close();
  const second = await connect();
  const saved = await second.recover(runId);
  assert.equal(saved.workflow.stage, 'reverse_brief');
  assert.equal(saved.status, 'interrupted');
  const listed = await second.call('agent_work_buffer', { sessionId: runId, action: 'list' });
  assert.equal(listed.entries[1].summary, 'keep evidence');
  await assert.rejects(second.call('agent_workflow_step', { runId }));
  assert.equal(calls(), 0);
  await second.call('agent_work_finalize', { sessionId: runId, summary: 'main agent took over' });
});

test('MCP async job exposes catalog, doorbell mediation, Work Buffer, plan, and final cleanup end to end', { timeout: 20000 }, async t => {
  const project = scratch(t);
  const prompts = [];
  const api = await jsonServer(t, input => {
    const prompt = input.messages[1].content;
    prompts.push(prompt);
    let content;
    if (prompts.length === 1) {
      const nonce = /nonce="([^"]+)"/.exec(prompt)?.[1];
      assert.ok(nonce);
      content = `<agent-delegate-control protocol="1" nonce="${nonce}">\n${JSON.stringify({
        kind: 'capability_request', capabilityId: 'figma.inspect',
        purpose: 'Read selected node bounds', input: { nodeId: '1:2' }
      })}\n</agent-delegate-control>`;
    } else {
      content = 'layout result: 100x50';
    }
    return {
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
      usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }
    };
  });
  const configDir = join(project, '.config');
  mkdirSync(configDir, { recursive: true });
  const configFile = join(configDir, 'settings.json');
  writeFileSync(configFile, JSON.stringify({
    defaultProfile: 'mock',
    capabilities: [{ id: 'figma.inspect', kind: 'mcp', label: 'Figma inspect', description: 'Read selected node bounds', maxCalls: 2 }],
    profiles: { mock: { type: 'chat-completions', baseUrl: api, apiKeyEnv: 'FAKE_JOB_KEY', model: 'mock-model', projects: [project], defaultProject: project } }
  }));

  const { rpc, notify, call, notices } = client(t, { AGENT_DELEGATE_CONFIG: configFile, FAKE_JOB_KEY: 'fake-job-key' });
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-06-18', clientInfo: { name: 'jobs-test', version: '1' }, capabilities: {}
  });
  assert.equal(initialized.result.capabilities.logging !== undefined, true);
  notify('notifications/initialized', {});
  const catalog = await call('agent_capability_catalog', {});
  assert.deepEqual(catalog.defaultWorkerCapabilities, []);
  assert.equal(catalog.capabilities[0].id, 'figma.inspect');

  const started = await call('agent_job_start', {
    goal: 'Inspect layout with mediated capability', project,
    plan: { items: [{ id: 'P1', title: 'Check bounds first', owner: 'worker', acceptance: 'Layout', status: 'pending' }] },
    assignments: [{ id: 'ui', task: 'inspect selected node' }]
  });
  const sessionId = started.sessionId;
  assert.equal(started.mode, 'one-to-one');
  const capabilityBell = await call('agent_job_wait', { sessionId, timeoutMs: 3000 });
  assert.equal(capabilityBell.events[0].kind, 'capability_request');
  assert.match(prompts[0], /Check bounds first/);
  assert.equal(capabilityBell.events[0].payload.permission, 'permission_needed');
  assert.equal(notices[0]?.data.eventId, capabilityBell.events[0].eventId);
  assert.equal(notices[0].data.payload, undefined);
  assert.equal((await rpc('logging/setLevel', { level: 'invalid' })).error.code, -32602);
  assert.deepEqual((await rpc('logging/setLevel', { level: 'warning' })).result, {});

  const approved = await call('agent_job_reply', {
    eventId: capabilityBell.events[0].eventId, action: 'approve',
    grant: { id: 'figma.inspect', kind: 'mcp', label: 'Figma inspect', description: 'Read selected node bounds', maxCalls: 2 },
    content: 'sanitized bounds: 100x50'
  });
  assert.equal(approved.event.status, 'resolved');
  const resultBell = await call('agent_job_wait', { sessionId, timeoutMs: 3000 });
  assert.equal(resultBell.events[0].kind, 'job_result');
  assert.equal(notices.length, 1, 'the logging threshold does not suppress queued events');
  await rpc('logging/setLevel', { level: 'info' });
  assert.equal(notices[1].data.eventId, resultBell.events[0].eventId);
  assert.equal(notices[1].data.payload, undefined);
  assert.equal((await call('agent_job_wait', { sessionId, timeoutMs: 0 })).timedOut, true);
  assert.match(prompts[1], /sanitized bounds: 100x50/);
  assert.notEqual(/nonce="([^"]+)"/.exec(prompts[0])[1], /nonce="([^"]+)"/.exec(prompts[1])[1]);
  assert.match(prompts[1], /外部能力结果/);

  const resultEntryId = resultBell.events[0].payload.result.entryId;
  const bufferRead = await call('agent_work_buffer', { action: 'read', sessionId, entryId: resultEntryId });
  assert.equal(bufferRead.entry.content, 'layout result: 100x50');
  const plan = await call('agent_plan_update', {
    sessionId, title: 'UI inspection plan', expectedRevision: 1,
    items: [
      { id: 'P1', title: 'Inspect layout', owner: 'worker', acceptance: 'Layout result exists', status: 'completed', assignmentIds: ['ui'] },
      { id: 'P2', title: 'Accept result', owner: 'main', acceptance: 'Main agent accepts evidence', status: 'review' }
    ]
  });
  assert.match(plan.markdown, /✅/);
  assert.match(plan.markdown, /👀/);
  await call('agent_job_reply', { eventId: resultBell.events[0].eventId, action: 'ack' });
  const finalized = await call('agent_work_finalize', {
    sessionId, summary: 'UI inspection completed through main-agent capability mediation.',
    completed: 'Worker result reviewed.', verification: 'Result content and plan verified.', risks: 'None.'
  });
  assert.equal(finalized.cleanupPending, false);
  const report = readFileSync(finalized.reportFile, 'utf8');
  assert.match(report, /UI inspection plan/);
  assert.match(report, /figma\.inspect/);
  assert.equal(report.includes(project), false);
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', sessionId)), false);
});
