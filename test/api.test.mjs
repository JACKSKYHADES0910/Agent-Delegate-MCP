import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { runChat } from '../lib/chat.mjs';
import { toolNames } from '../lib/tool-definitions.mjs';

const script = fileURLToPath(new URL('../server.mjs', import.meta.url));
const setup = fileURLToPath(new URL('../setup.mjs', import.meta.url));
const api = { type: 'chat-completions', baseUrl: 'https://example.invalid/v1', model: 'demo', apiKeyEnv: 'FAKE_KEY_A' };

function fixture(t) {
  const root = mkdtempSync(join(resolve(tmpdir()), 'agent-mcp-'));
  t.after(() => {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const file = join(root, 'config.json');
  const env = { ...process.env, AGENT_DELEGATE_CONFIG: file, FAKE_KEY_A: 'mock-key-alpha', FAKE_KEY_B: 'mock-key-beta' };
  const cli = (path, ...args) => spawnSync(process.execPath, [path, ...args], { env, encoding: 'utf8', timeout: 5000, windowsHide: true });
  return { root, file, env, cli };
}

test('both presets are usable, do not overwrite, and expose no key or endpoint in status', t => {
  for (const preset of ['api', 'multi']) {
    const { file, cli, env } = fixture(t);
    assert.equal(cli(setup, 'init', preset).status, 0);
    const config = readFileSync(file, 'utf8');
    assert.equal(JSON.parse(config).defaultProfile, preset === 'api' ? 'api' : 'desktop');
    assert.equal(cli(setup, 'init', 'api').status, 1);
    assert.equal(readFileSync(file, 'utf8'), config);
    env.DEEPSEEK_API_KEY = 'fake-preset-only';
    const result = cli(script, '--check', 'api');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).ready, true);
    assert.doesNotMatch(result.stdout + config, /fake-preset-only/);
    assert.doesNotMatch(result.stdout, /https|DEEPSEEK_API_KEY/);
    delete env.DEEPSEEK_API_KEY;
    assert.equal(cli(script, '--check', 'api').status, 1);
  }
});

test('missing, malformed, or unsafe config never falls back or echoes secrets', t => {
  const { file, cli } = fixture(t);
  assert.equal(cli(script, '--check').status, 1);
  for (const patch of [{ apiKey: 'never-echo-this' }, { baseUrl: 'http://example.invalid' },
    { baseUrl: 'https://me:never-echo-this@example.invalid' }, { baseUrl: 'https://example.invalid?token=never-echo-this' },
    { apiKeyEnv: 'never-echo-this' }, { type: 'invalid' }, { projects: ['relative'] }, { defaultProject: tmpdir() },
    { maxTokens: -1 }, { baseUrl: 'https://example.invalid/chat/completions/' }]) {
    writeFileSync(file, JSON.stringify({ defaultProfile: 'a', profiles: { a: { ...api, ...patch } } }));
    const result = cli(script, '--check');
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr + result.stdout, /never-echo-this|mock-key/);
  }
  writeFileSync(file, JSON.stringify({ defaultProfile: 'h', profiles: { h: { type: 'harness', model: 'x', dshCmd: 'relative/dsh.cmd' } } }));
  assert.equal(cli(script, '--check').status, 1);
  writeFileSync(file, '{"profiles": "never-echo-this"');
  const invalid = cli(script, '--check');
  assert.equal(invalid.status, 1);
  assert.doesNotMatch(invalid.stderr, /never-echo-this/);
  writeFileSync(file, JSON.stringify({
    defaultProfile: 'a', profiles: { a: api },
    capabilities: [{ id: 'unsafe.mcp', kind: 'mcp', label: 'Unsafe', description: 'Executable', command: 'never-echo-this' }]
  }));
  const unsafeCatalog = cli(script, '--check');
  assert.equal(unsafeCatalog.status, 1);
  assert.doesNotMatch(unsafeCatalog.stderr + unsafeCatalog.stdout, /never-echo-this/);
});

async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return 'http://127.0.0.1:' + server.address().port;
}

function client(t, env) {
  const child = spawn(process.execPath, [script], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => { child.stdin.end(); child.kill(); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let seq = 0;
  function send(method, params, id) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n');
  }
  async function rpc(method, params) {
    const id = ++seq;
    send(method, params, id);
    const raw = (await lines.next()).value;
    assert.doesNotMatch(raw, /mock-key|FAKE_KEY|private-detail/);
    const response = JSON.parse(raw);
    assert.equal(response.id, id);
    return response;
  }
  async function call(name, args, fail = false) {
    const { result } = await rpc('tools/call', { name, arguments: args });
    const text = result.content[0].text;
    assert.equal(result.isError, fail, text);
    return fail ? text : JSON.parse(text);
  }
  return { rpc, call, send };
}

test('stdio routes by name, keeps revisions on one backend, checks access and stops on errors', { timeout: 15000 }, async t => {
  const { env, file, root } = fixture(t);
  const requests = [];
  const url = await listen(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    requests.push({ url: req.url, auth: req.headers.authorization, input });
    if (input.model === 'limited') { res.writeHead(429); return res.end('private-detail'); }
    const prompt = input.messages[1].content;
    const sum = prompt.match(/只输出 (\d+) \+ (\d+) 的十进制/);
    const content = sum ? String(+sum[1] + +sum[2]) : 'answer ' + requests.length;
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content, reasoning_content: 'private-detail' } }],
      usage: { prompt_tokens: 7, completion_tokens: 4, total_tokens: 11, other: 'private-detail' } }));
  });
  const a = { ...api, baseUrl: url + '/v1/', model: 'vendor/model-A', projects: [root], defaultProject: root };
  const b = { ...api, baseUrl: url + '/b', model: 'new-pro', apiKeyEnv: 'FAKE_KEY_B', maxTokens: 4096 };
  writeFileSync(file, JSON.stringify({ defaultProfile: '主订阅', profiles: { 主订阅: a, B: b, busy: { ...b, model: 'limited' } } }));
  writeFileSync(join(root, 'x.md'), 'original-text');
  const { rpc, send, call } = client(t, env);
  assert.equal((await rpc('tools/call', { name: 'agent_status', arguments: { live: true } })).error.code, -32002);
  const init = { protocolVersion: '2025-06-18' };
  assert.equal((await rpc('initialize', init)).result.protocolVersion, init.protocolVersion);
  send('notifications/initialized', {});
  assert.equal((await rpc('initialize', init)).error.code, -32600);
  assert.deepEqual((await rpc('tools/list')).result.tools.map(tool => tool.name), [...toolNames]);
  assert.deepEqual((await call('agent_status', {})).profiles, ['主订阅', 'B', 'busy']);
  assert.deepEqual((await call('dsh_status', {})).profiles, ['主订阅', 'B', 'busy']);
  const task = { task: 'summarize', files: ['x.md'] };
  for (const patch of [{ profile: 'unknown' }, { profile: 'B', project: root }, { baseUrl: url }, { apiKeyEnv: 'FAKE_KEY_A' }])
    await call('agent_delegate', { ...task, ...patch }, true);
  assert.equal(requests.length, 0);
  const first = await call('agent_delegate', task);
  assert.equal(first.profile, '主订阅');
  assert.deepEqual(first.usage, { inputTokens: 7, outputTokens: 4, totalTokens: 11 });
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].input.model, 'vendor/model-A');
  assert.equal(requests[0].auth, 'Bearer mock-key-alpha');
  assert.equal(requests[0].input.tools, undefined);
  assert(!JSON.stringify(requests[0].input).includes('mock-key'));
  const next = await call('agent_delegate', { task: 'second', profile: 'B' });
  assert.equal(next.model, 'new-pro');
  assert.equal(requests[1].url, '/b/chat/completions');
  assert.equal(requests[1].auth, 'Bearer mock-key-beta');
  assert.equal(requests[1].input.max_tokens, 4096);
  const revision = { taskId: first.taskId, feedback: 'be concise' };
  await call('agent_revise', { ...revision, profile: 'B' }, true);
  writeFileSync(join(root, 'x.md'), 'replacement');
  assert.equal((await call('agent_revise', revision)).attempt, 2);
  assert.equal(requests[2].auth, 'Bearer mock-key-alpha');
  assert.match(requests[2].input.messages[1].content, /original-text/);
  assert.doesNotMatch(requests[2].input.messages[1].content, /replacement/);
  assert.equal((await call('agent_status', { profile: 'B', live: true })).live, 'passed');
  assert.match(await call('agent_delegate', { profile: 'busy', task: 'test' }, true), /429/);
  assert.equal(requests.length, 5);
  writeFileSync(join(root, 'x.md'), 'workflow-original');
  const wf = await call('agent_workflow_start', { task: 'workflow task', files: ['x.md'] });
  writeFileSync(join(root, 'x.md'), 'workflow-new');
  assert.equal(wf.stage.id, 'requirement_brief');
  assert.equal(wf.route.profile, '主订阅');
  const firstStep = await call('agent_workflow_step', { runId: wf.runId, artifact: 'requirements' });
  assert.equal(firstStep.stage.id, 'reverse_brief');
  const workerStep = await call('agent_workflow_step', { runId: wf.runId });
  assert.equal(workerStep.stage.id, 'requirement_alignment');
  assert.equal(workerStep.artifact.kind, 'worker');
  assert.equal(requests.length, 6);
  assert.equal(requests[5].auth, 'Bearer mock-key-alpha');
  assert.match(requests[5].input.messages[1].content, /requirements/);
  assert.match(requests[5].input.messages[1].content, /workflow-original/);
  assert.doesNotMatch(requests[5].input.messages[1].content, /workflow-new/);
  const listed = await call('agent_workflow_status', {});
  assert.equal(listed.runs.some(run => run.runId === wf.runId), true);
  const canceled = await call('agent_workflow_cancel', { runId: wf.runId });
  assert.equal(canceled.status, 'cancelled');
  assert.match(await call('agent_workflow_step', { runId: wf.runId }, true), /已结束或被阻塞/);
});

test('chat adapter rejects redirects, tool calls, truncated replies, oversized output, timeout and cancellation', async t => {
  const oldKey = process.env.FAKE_KEY_A;
  process.env.FAKE_KEY_A = 'fake-only';
  t.after(() => { if (oldKey === undefined) delete process.env.FAKE_KEY_A; else process.env.FAKE_KEY_A = oldKey; });
  let hits = 0;
  const baseUrl = await listen(t, (req, res) => {
    hits++;
    if (hits === 1) { res.writeHead(307, { Location: '/other' }); return res.end(); }
    if (hits === 4) return res.end('x'.repeat(4 * 1024 * 1024 + 1));
    if (hits > 4) return;
    const message = { role: 'assistant', content: 'incomplete' };
    if (hits === 2) message.tool_calls = [{}];
    res.end(JSON.stringify({ choices: [{ message, finish_reason: hits === 2 ? 'stop' : 'length' }] }));
  });
  const run = options => runChat({ prompt: 'hello', mode: 'report' }, { ...api, baseUrl }, options);
  await assert.rejects(run(), /重定向/);
  assert.equal(hits, 1);
  await assert.rejects(run(), /纯文本/);
  await assert.rejects(run(), { code: 'OUTPUT_LIMIT', message: /8192/ });
  await assert.rejects(run(), { code: 'RESPONSE_TOO_LARGE', message: /4 MiB/ });
  await assert.rejects(run({ timeoutMs: 75 }), { code: 'TIMEOUT', message: /超时/ });
  const controller = new AbortController();
  const pending = run({ signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /取消/);
});
