import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
