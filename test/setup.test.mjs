import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configure } from '../setup.mjs';

function fixture(t) {
  const home = mkdtempSync(join(resolve(tmpdir()), 'delegate-setup-'));
  const previous = process.env.AGENT_DELEGATE_CONFIG;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_DELEGATE_CONFIG;
    else process.env.AGENT_DELEGATE_CONFIG = previous;
    assert.equal(dirname(resolve(home)), resolve(tmpdir()));
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const path = join(home, '订阅 配置.json');
  const api = { type: 'chat-completions', model: 'demo', baseUrl: 'http://127.0.0.1:1', apiKeyEnv: 'MOCK_MCP_KEY' };
  writeFileSync(path, JSON.stringify({ defaultProfile: 'demo', profiles: { demo: api, other: api } }));
  process.env.AGENT_DELEGATE_CONFIG = path;
  return { home, path, config: join(home, 'config.toml'), agents: join(home, 'AGENTS.md'), runtime: join(home, 'agent-delegate') };
}

async function setup(home, ...args) {
  const env = { ...process.env, CODEX_HOME: home, MOCK_MCP_KEY: 'fake-install-test' };
  const script = fileURLToPath(new URL('../setup.mjs', import.meta.url));
  const child = spawn(process.execPath, [script, ...args], { env, windowsHide: true });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', text => { output += text; });
  }
  const [code] = await once(child, 'close');
  return { code, output };
}

test('Windows launchers run from the extracted directory in batch mode', { skip: process.platform !== 'win32' }, async t => {
  const { home, runtime } = fixture(t);
  const env = { ...process.env, CODEX_HOME: home, MOCK_MCP_KEY: 'fake-install-test' };
  const cwd = fileURLToPath(new URL('../', import.meta.url));
  for (const script of ['Install.cmd', 'Uninstall.cmd']) {
    const child = spawn('cmd.exe', ['/d', '/c', script, '--batch'], { cwd, env, windowsHide: true, stdio: 'ignore' });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, script);
    assert.equal(existsSync(runtime), script === 'Install.cmd');
  }
});

test('CLI installs offline without Desktop, global rules or saved key values', async t => {
  const { home, path, config, agents, runtime } = fixture(t);
  const result = await setup(home, 'install');
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /"live":"untested"/);
  assert(!existsSync(agents));
  const toml = readFileSync(config, 'utf8');
  assert(toml.includes('args = ' + JSON.stringify([join(runtime, 'server.mjs')])));
  assert(toml.includes('AGENT_DELEGATE_CONFIG = ' + JSON.stringify(path)));
  assert(toml.includes('env_vars = ["MOCK_MCP_KEY"]'));
  assert(!(toml + result.output).includes('fake-install-test'));
  assert.equal(configure(home).changed, 0);
  rmSync(path);
  assert.equal((await setup(home, 'uninstall')).code, 0);
  assert(!existsSync(runtime));
});

test('failed offline check restores the original config and removes new runtime directories', async t => {
  const { home, path, config, agents, runtime } = fixture(t);
  const settings = JSON.parse(readFileSync(path, 'utf8'));
  settings.profiles.demo.apiKeyEnv = 'MISSING_MCP_INSTALL_TEST_KEY';
  writeFileSync(path, JSON.stringify(settings));
  writeFileSync(config, '# user settings');
  const result = await setup(home, 'install', '--auto-delegate');
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /未就绪/);
  assert.equal(readFileSync(config, 'utf8'), '# user settings');
  assert(!existsSync(runtime));
  assert(!existsSync(agents));
});

test('automatic delegation requires opt-in and respects an active override', async t => {
  const { home, agents } = fixture(t);
  const override = join(home, 'AGENTS.override.md');
  const preferences = '\uFEFF# user rules\r\nkeep this';
  writeFileSync(agents, 'original');
  writeFileSync(override, preferences);
  const result = await setup(home, 'install', '--auto-delegate');
  assert.equal(result.code, 0, result.output);
  assert.match(readFileSync(override, 'utf8'), /agent_delegate/);
  assert.equal(readFileSync(agents, 'utf8'), 'original');
  assert.equal(configure(home).changed, 0);
  configure(home, true);
  assert.equal(readFileSync(override, 'utf8'), preferences);
});

test('legacy upgrade migrates owned files and rules, and rollback restores them', t => {
  const { home, agents, config } = fixture(t);
  const legacyRuntime = join(home, 'codex-to-dsh');
  const newRuntime = join(home, 'agent-delegate');
  const marker = join(legacyRuntime, '.managed');
  const legacy = join(legacyRuntime, 'bridge.mjs');
  const old = '# rules\n\n<!-- codex-to-dsh:begin -->\nold instructions\n<!-- codex-to-dsh:end -->\n';
  const oldConfig = '# user\n\n# codex-to-dsh:begin\n[mcp_servers.codex_to_dsh]\ncommand = "old"\n# codex-to-dsh:end\n';
  mkdirSync(legacyRuntime);
  writeFileSync(marker, 'codex-to-dsh 1\n');
  writeFileSync(legacy, 'legacy');
  writeFileSync(agents, old);
  writeFileSync(config, oldConfig);
  const installed = configure(home);
  assert(existsSync(installed.entry));
  assert(!existsSync(legacy));
  assert(!existsSync(legacyRuntime));
  assert.match(readFileSync(agents, 'utf8'), /agent_delegate/);
  assert.doesNotMatch(readFileSync(agents, 'utf8'), /old instructions/);
  assert.match(readFileSync(config, 'utf8'), /\[mcp_servers\.agent_delegate\]/);
  assert.doesNotMatch(readFileSync(config, 'utf8'), /codex_to_dsh|old/);
  installed.rollback();
  assert.equal(readFileSync(legacy, 'utf8'), 'legacy');
  assert.equal(readFileSync(marker, 'utf8'), 'codex-to-dsh 1\n');
  assert.equal(readFileSync(agents, 'utf8'), old);
  assert.equal(readFileSync(config, 'utf8'), oldConfig);
  assert(!existsSync(newRuntime));
  configure(home);
  configure(home, true);
  assert.equal(readFileSync(agents, 'utf8'), '# rules');
  assert(!existsSync(newRuntime));
  assert(!existsSync(legacyRuntime));
});
test('uninstall refuses a foreign ownership marker and leaves extra files intact', t => {
  const { home, runtime } = fixture(t);
  const marker = join(runtime, '.managed');
  const extra = join(runtime, 'lib', 'user.txt');
  const { entry } = configure(home);
  const contents = readFileSync(marker);
  writeFileSync(marker, 'foreign\n');
  assert.throws(() => configure(home, true), /冲突/);
  assert(existsSync(entry));
  writeFileSync(marker, contents);
  writeFileSync(extra, 'keep me');
  configure(home, true);
  assert.equal(readFileSync(extra, 'utf8'), 'keep me');
  assert.equal(configure(home, true).changed, 0);
});

test('broken managed blocks and alternate TOML quoting never overwrite user data', t => {
  const { home, runtime, config } = fixture(t);
  for (const input of ['# codex-to-dsh:begin\n', '# codex-to-dsh:begin\nx\n# codex-to-dsh:end trailing',
    '# codex-to-dsh:end\n# codex-to-dsh:begin\n', '[ "mcp_servers" . "codex_to_dsh" ]\n']) {
    writeFileSync(config, input);
    assert.throws(() => configure(home), /标记|同名/);
    assert.equal(readFileSync(config, 'utf8'), input);
    assert(!existsSync(runtime));
  }
});
