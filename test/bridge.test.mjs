import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { prepare, deliver } from '../lib/materials.mjs';
import { desktop, parseRun } from '../lib/harness.mjs';
import { configure, verify } from '../setup.mjs';
import { toolNames } from '../lib/tool-definitions.mjs';

function scratch(t) {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, 'dsh-test-'));
  t.after(() => {
    assert.equal(dirname(resolve(root)), temp);
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}

function fixture(t) {
  const home = scratch(t);
  const project = join(home, '演示 项目');
  mkdirSync(project);
  const file = 'input.c';
  const base = { task: '找出重复项', project, files: [file] };
  writeFileSync(join(project, file), 'int a = 364; // 唯一测试标记\n');
  writeFileSync(join(home, 'config.toml'), "[projects.'" + project + "']\r\ntrust_level = \"trusted\"\r\n");
  return { home, project, base };
}

function useConfig(t, home, projects = [], profile = {
  type: 'chat-completions', baseUrl: 'https://example.invalid', apiKeyEnv: 'MOCK_MCP_KEY', model: 'demo'
}) {
  const previous = process.env.AGENT_DELEGATE_CONFIG;
  const previousKey = process.env.MOCK_MCP_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_DELEGATE_CONFIG;
    else process.env.AGENT_DELEGATE_CONFIG = previous;
    if (previousKey === undefined) delete process.env.MOCK_MCP_KEY;
    else process.env.MOCK_MCP_KEY = previousKey;
  });
  process.env.AGENT_DELEGATE_CONFIG = join(home, 'settings.json');
  process.env.MOCK_MCP_KEY = 'fake-offline-check-key';
  writeFileSync(process.env.AGENT_DELEGATE_CONFIG, JSON.stringify({
    defaultProfile: 'mock', profiles: { mock: { ...profile, projects } }
  }));
}

test('only explicit UTF-8 files under a trusted project enter the prompt', t => {
  const { home, project, base } = fixture(t);
  writeFileSync(join(project, 'other.md'), 'Never send this');
  const alias = join(home, '项目别名');
  symlinkSync(project, alias, 'junction');
  assert.match(prepare({ ...base, project: alias }, home).prompt, /唯一测试标记/);
  const { prompt, count, bytes } = prepare(base, home);
  assert.equal(count, 1);
  assert.equal(bytes, Buffer.byteLength(prompt));
  assert.match(prompt, /唯一测试标记/);
  assert(!prompt.includes('Never send this') && !prompt.includes(project));
  assert.throws(() => prepare({ ...base, project: home }, home), /信任/);
  assert.throws(() => prepare({ ...base, project: undefined }, home), /信任/);
  assert.throws(() => prepare({ ...base, mode: '__proto__' }, home));
  assert.throws(() => prepare({ ...base, files: Array(161).fill('a') }, home));
});

test('paths, credentials, binary and oversize inputs are refused before contacting DSH', t => {
  const { home, project, base } = fixture(t);
  const check = file => prepare({ ...base, files: [file] }, home);
  for (const file of ['../config.toml', '..\\config.toml', '.git/config', '.env', 'C:\\data\\a.c', '/etc/passwd',
    'keys.pem', 'my.credentials.json', 'file:stream', 'file.', 'CON', 'src/*.c']) assert.throws(() => check(file));
  for (const input of ['api_key = "abcdefghi123"', 'Bearer ignored\nAuthorization: Bearer xxxxxxxxx',
    '-----BEGIN OPENSSH PRIVATE KEY-----', Buffer.from([0, 33]), Buffer.from([255]), 'x'.repeat(768 * 1024)]) {
    writeFileSync(join(project, 'sample.txt'), input);
    assert.throws(() => check('sample.txt'));
  }
  assert.throws(() => prepare({ task: 'password=1234567890' }), /凭据/);
  assert.throws(() => prepare({ task: 'API_TOKEN=example_dummy_token' }), /凭据/);
  assert.throws(() => prepare({ task: 'TOKEN=example_dummy_token' }), /凭据/);
});

test('junctions are rejected before opening any destination', t => {
  const { home, project, base } = fixture(t);
  let root = project, name = 'junction';
  try {
    symlinkSync(home, join(project, name), 'junction');
  } catch (err) {
    if (err.code !== 'EPERM') throw err;
    // Sandboxed Windows may prohibit creating junctions. Only inspect link metadata.
    root = join(homedir(), '.codex', 'skills');
    name = existsSync(root) && readdirSync(root, { withFileTypes: true }).find(d => d.isSymbolicLink())?.name;
    if (!name) return t.skip('Windows denied creating a junction and no test junction is available.');
    writeFileSync(join(home, 'config.toml'), "[projects.'" + root + "']\ntrust_level = \"trusted\"\n");
  }
  assert.throws(() => prepare({ ...base, project: root, files: [name + '/not-opened.txt'] }, home), /联接/);
});

test('exit, final reason, session id and absence of tool calls are mandatory', () => {
  const start = { type: 'session', sessionId: 's' };
  const end = { type: 'final', sessionId: 's', reason: { kind: 'completed' }, text: 'answer' };
  const stream = (...records) => records.map(r => JSON.stringify(r)).join('\n');
  const result = parseRun(stream(start, { type: 'thinking', text: 'private' }, { type: 'status', phase: 'step_end', usage: { totalTokens: 13 } }, end), 0);
  assert.deepEqual(result, { text: 'answer', usage: { totalTokens: 13 } });
  assert.throws(() => parseRun(stream(start, end), 1));
  assert.throws(() => parseRun(stream(start, { ...end, truncated: true }), 0), /OUTPUT_TRUNCATED/);
  assert.throws(() => parseRun(stream(start), 0), /MISSING_FINAL/);
  assert.throws(() => parseRun(stream(start, { ...end, text: '' }), 0), /EMPTY_FINAL/);
  for (const bad of [{ sessionId: 'wrong' }, { text: '' }, { reason: null }, { truncated: true }, { reason: { kind: 'error' } }])
    assert.throws(() => parseRun(stream(start, { ...end, ...bad }), 0));
  assert.throws(() => parseRun(stream(start, { type: 'tool_call' }, end), 0));
  assert.throws(() => parseRun(stream(start, start, end), 0));
  assert.throws(() => parseRun(stream(start, { type: 'error' }, end), 0));
  assert.throws(() => parseRun(stream(start, { ...end, reason: { kind: 'error', error: { code: 'TRANSPORT', message: 'do not echo' } } }), 1),
    err => err.message.startsWith('TRANSPORT') && !err.message.includes('do not echo'));
});

test('Harness distinguishes output budget, exit, session and unknown incomplete endings safely', () => {
  const check = (kind, exit, sessionId, code) => {
    const data = [
      { type: 'session', sessionId: 's' },
      { type: 'status', phase: 'step_end', usage: { outputTokens: 32768 } },
      { type: 'final', sessionId, reason: { kind, message: 'private-detail' }, text: 'partial-patch' }
    ].map(item => JSON.stringify(item)).join('\n');
    assert.throws(() => parseRun(data, exit), error => {
      assert.equal(error.code, code);
      assert.equal(error.usage.outputTokens, 32768);
      assert.doesNotMatch(error.message, /private-detail|partial-patch|private-reason/);
      return true;
    });
  };
  check('length', 0, 's', 'OUTPUT_LIMIT');
  check('completed', 1, 's', 'HARNESS_EXIT');
  check('completed', 0, 'other', 'SESSION_MISMATCH');
  check('private-reason', 0, 's', 'INCOMPLETE');
});

test('long result stays local with a short preview', () => {
  const text = '材料'.repeat(6000);
  const result = deliver(prepare({ task: '汇总' }), { text });
  try {
    assert.equal(result.preview.length, 800);
    assert.equal(result.truncatedPreview, true);
    assert.equal(readFileSync(result.file, 'utf8'), text);
  } finally { rmSync(result.file); }
});

test('installation is idempotent and uninstall preserves existing UTF-8 config, BOM and user rules', t => {
  const { home } = fixture(t);
  useConfig(t, home);
  const config = join(home, 'config.toml'), agents = join(home, 'AGENTS.md');
  const toml = readFileSync(config);
  const preferences = '\uFEFF# 中文偏好\r\n请保留原文';
  writeFileSync(agents, preferences);
  const { entry } = configure(home, false, true);
  assert.equal(configure(home).changed, 0);
  assert(existsSync(entry));
  assert.equal(readFileSync(config, 'utf8').match(/^\[mcp_servers\.agent_delegate\]$/gm).length, 1);
  assert.match(readFileSync(agents, 'utf8'), /agent_delegate/);
  assert.match(readFileSync(agents, 'utf8'), /agent_revise/);
  assert.match(readFileSync(agents, 'utf8'), /最多返工 2 次/);
  configure(home, true);
  assert.deepEqual(readFileSync(config), toml);
  assert.equal(readFileSync(agents, 'utf8'), preferences);
  assert(!existsSync(entry));
  assert.equal(configure(home, true).changed, 0);
});

test('existing unowned MCP block is never overwritten', t => {
  const home = scratch(t);
  useConfig(t, home);
  const conflict = '[mcp_servers.agent_delegate]\ncommand = "owned"';
  writeFileSync(join(home, 'config.toml'), conflict);
  assert.throws(() => configure(home), /同名/);
  assert.equal(readFileSync(join(home, 'config.toml'), 'utf8'), conflict);
  assert(!existsSync(join(home, 'agent-delegate')));
});

// Integration fixture: real DSH CLI with a fake API-key route on IPv4 loopback.
// Only the isolated test copy uses a fake model endpoint. No real account or keys.
test('MCP -> desktop dsh -> local SSE fixture -> verified result and usage', { timeout: 75000 }, async t => {
  let found;
  try { found = desktop(); } catch { return t.skip('DeepSeek Harness Desktop not installed.'); }
  const { home, base } = fixture(t);
  useConfig(t, home, [base.project], { type: 'harness', model: 'deepseek-v4-pro', dshCmd: found.shim });
  const { entry, shim } = configure(home);
  assert.equal(shim, undefined);
  const requests = [];
  const largePatch = 'diff --git a/example.txt b/example.txt\n--- /dev/null\n+++ b/example.txt\n@@ -0,0 +1,2048 @@\n' +
    '+example text for offline verification\n'.repeat(2048);
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-v4-pro', object: 'model' }] }));
    }
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    requests.push(body);
    const prompt = body.messages[0].content[0].text;
    const sum = prompt.match(/只输出 (\d+) \+ (\d+) 的十进制/);
    let text = sum ? String(+sum[1] + +sum[2]) : (prompt.includes('唯一测试标记') ? '模拟结果 364' : '缺少输入');
    if (prompt.includes('反馈甲')) text = '修订 A';
    if (prompt.includes('反馈乙')) text = '修订 B';
    const limited = prompt.includes('simulate-output-limit');
    if (limited) text = 'partial-patch';
    if (prompt.includes('simulate-large-complete')) text = largePatch;
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const message = { id: 'mock', type: 'message', role: 'assistant', content: [], model: 'deepseek-v4-pro',
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 84, output_tokens: 0 } };
    for (const ev of [
      { type: 'message_start', message },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: limited ? 'max_tokens' : 'end_turn', stop_sequence: null },
        usage: { input_tokens: 84, output_tokens: limited ? 32768 : 5 } },
      { type: 'message_stop' }
    ]) res.write('event: ' + ev.type + '\ndata: ' + JSON.stringify(ev) + '\n\n');
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const worker = join(dirname(entry), 'lib', 'worker.yml');
  const overlay = readFileSync(worker, 'utf8')
    .replace('provider: deepseek-account', 'provider: deepseek-official')
    .replace('id: llm-deepseek-account', 'id: llm-deepseek')
    .replace('    maxTokens:', '    baseURL: ' + url + '\n    apiKeyEnv: AGENT_DELEGATE_OUTPUT_LIMIT\n    maxTokens:');
  writeFileSync(worker, overlay);
  writeFileSync(join(home, '.credentials.yaml'), 'version: 1\nrecords: {}\n');
  const oldHome = process.env.DSH_HOME;
  try {
    process.env.DSH_HOME = home;
    const checked = await verify({ entry, shim }, true);
    assert.equal(checked.verifiedTool, 'agent_delegate');
    assert.equal(checked.live, 'passed');
    assert.equal(checked.usage.totalTokens, 89);
    assert.equal(requests.length, 1);
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = oldHome;
  }
  const child = spawn(process.execPath, [entry], {
    windowsHide: true, env: { ...process.env, CODEX_HOME: home, DSH_HOME: home }, stdio: ['pipe', 'pipe', 'inherit']
  });
  t.after(() => child.stdin.end());
  const lines = createInterface({ input: child.stdout });
  let id = 0;
  async function send(method, params) {
    const pending = once(lines, 'line');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const [line] = await pending;
    const response = JSON.parse(line);
    assert.equal(response.id, id);
    return response.result;
  }
  assert.equal((await send('initialize', { protocolVersion: '2025-06-18' })).protocolVersion, '2025-06-18');
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  assert.deepEqual((await send('tools/list', {})).tools.map(t => t.name).sort(), [...toolNames].sort());
  const blocked = await send('tools/call', { name: 'agent_delegate', arguments: { ...base, files: ['.env'] } });
  assert(blocked.isError);
  assert.equal(requests.length, 1);
  const check = await send('tools/call', { name: 'agent_status', arguments: { live: true } });
  assert(!check.isError, check.content[0].text);
  assert.equal(JSON.parse(check.content[0].text).live, 'passed');
  const result = await send('tools/call', { name: 'agent_delegate', arguments: base });
  assert(!result.isError, result.content[0].text);
  const value = JSON.parse(result.content[0].text);
  assert.equal(value.answer, '模拟结果 364');
  assert.equal(value.usage.totalTokens, 89);
  assert.equal(requests.length, 3);
  assert.equal(value.attempt, 1);
  assert.equal(value.remainingRevisions, 2);
  const retry = (feedback, extra = {}) => send('tools/call', {
    name: 'agent_revise', arguments: { taskId: value.taskId, feedback, ...extra }
  });
  assert((await retry('不得改文件范围', { files: ['other.txt'] })).isError);
  assert((await retry('password=1234567890')).isError);
  assert.equal(requests.length, 3);
  writeFileSync(join(base.project, base.files[0]), 'NEW FILE VERSION');
  for (const [feedback, attempt, expected] of [['反馈甲', 2, '修订 A'], ['反馈乙', 3, '修订 B']]) {
    const out = await retry(feedback);
    assert(!out.isError, out.content[0].text);
    const revision = JSON.parse(out.content[0].text);
    assert.equal(revision.taskId, value.taskId);
    assert.equal(revision.attempt, attempt);
    assert.equal(revision.remainingRevisions, 3 - attempt);
    assert.equal(revision.answer, expected);
    const prompt = requests.at(-1).messages[0].content[0].text;
    assert.match(prompt, /唯一测试标记/);
    assert.doesNotMatch(prompt, /NEW FILE VERSION/);
  }
  assert((await retry('超过次数')).isError);
  assert.equal(requests.length, 5);
  for (const body of requests) {
    assert.equal(body.model, 'deepseek-v4-pro');
    assert.deepEqual(body.tools ?? [], []);
    assert.equal(body.max_tokens, 8192);
    assert(!JSON.stringify(body).includes('codex-cooperation'));
    assert(!JSON.stringify(body).includes('agent-delegate-dsh-'));
    assert(!JSON.stringify(body).includes('dsh-test-'));
  }
  const limited = await send('tools/call', {
    name: 'agent_delegate', arguments: { mode: 'patch', task: 'simulate-output-limit' }
  });
  assert.equal(requests.length, 6);
  assert.equal(requests.at(-1).max_tokens, 32768);
  assert.equal(limited.isError, true, limited.content[0].text);
  assert.match(limited.content[0].text, /OUTPUT_LIMIT|OUTPUT_TRUNCATED/);
  assert.doesNotMatch(limited.content[0].text, /partial-patch/);
  const complete = await send('tools/call', {
    name: 'agent_delegate', arguments: { mode: 'patch', task: 'simulate-large-complete' }
  });
  assert.equal(requests.length, 7);
  assert.equal(complete.isError, false, complete.content[0].text);
  const draft = JSON.parse(complete.content[0].text);
  assert.equal(dirname(resolve(draft.file)), resolve(tmpdir()));
  t.after(() => rmSync(draft.file, { force: true }));
  assert.equal(draft.truncatedPreview, true);
  assert.ok(readFileSync(draft.file).equals(Buffer.from(largePatch)));
  child.stdin.end();
  await once(child, 'close');
});
