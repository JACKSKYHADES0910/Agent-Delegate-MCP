import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configure } from '../setup.mjs';
import { desktop, storePath } from '../lib/harness.mjs';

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

async function runSetup(home, args, envExtra = {}) {
  const env = { ...process.env, CODEX_HOME: home, MOCK_MCP_KEY: 'fake-install-test', ...envExtra };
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

function setup(home, ...args) {
  return runSetup(home, args);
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

test('auto install creates an API profile in one command and never overwrites it later', async t => {
  const { home, config } = fixture(t);
  const generated = join(home, 'generated.json');
  const project = join(home, '项目目录');
  mkdirSync(project);
  const canonicalProject = realpathSync.native(project);
  const previous = process.env.AGENT_DELEGATE_CONFIG;
  process.env.AGENT_DELEGATE_CONFIG = generated;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_DELEGATE_CONFIG;
    else process.env.AGENT_DELEGATE_CONFIG = previous;
  });
  const result = await runSetup(home, ['install', '--mode', 'api', '--project', project, '--api-key-env', 'MOCK_MCP_KEY']);
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /预设 api/);
  const first = readFileSync(generated, 'utf8');
  const parsed = JSON.parse(first);
  assert.equal(parsed.defaultProfile, 'api');
  assert.equal(parsed.profiles.api.baseUrl, 'https://api.deepseek.com');
  assert.equal(parsed.profiles.api.apiKeyEnv, 'MOCK_MCP_KEY');
  assert.deepEqual(parsed.profiles.api.projects, [canonicalProject]);
  assert.equal(parsed.profiles.api.defaultProject, canonicalProject);
  assert(!first.includes('fake-install-test'));
  const toml = readFileSync(config, 'utf8');
  assert.match(toml, /args = \[".*agent-delegate.*server\.mjs"\]/);
  assert(!toml.includes('dsh.cmd'));
  assert(toml.includes('env_vars = ["MOCK_MCP_KEY"]'));
  assert(!result.output.includes('fake-install-test'));

  const repeat = await runSetup(home, ['install', '--mode', 'multi', '--project', join(home, 'ignored')]);
  assert.equal(repeat.code, 0, repeat.output);
  assert.match(repeat.output, /使用已有订阅配置/);
  assert.equal(readFileSync(generated, 'utf8'), first);
});

test('auto install fails without writing when no provider is available and rejects unsafe projects', async t => {
  const { home, runtime } = fixture(t);
  const generated = join(home, 'nothing.json');
  const missingHarness = join(home, 'missing-dsh');
  const isolated = { AGENT_DELEGATE_CONFIG: generated, MOCK_MCP_KEY: '', PATH: '', DSH_HOME: missingHarness };
  const none = await runSetup(home, ['install', '--mode', 'auto'], isolated);
  assert.equal(none.code, 1);
  assert.match(none.output, /未检测到|未写入/);
  assert(!existsSync(generated));
  assert(!existsSync(runtime));

  const apiOnly = await runSetup(home, ['install', '--mode', 'api', '--api-key-env', 'MOCK_MCP_KEY'], isolated);
  assert.equal(apiOnly.code, 1);
  assert.match(apiOnly.output, /MOCK_MCP_KEY/);
  assert(!existsSync(generated));

  const project = join(home, 'safe-project');
  mkdirSync(project);
  const relative = await runSetup(home, ['install', '--mode', 'api', '--project', 'relative', '--api-key-env', 'MOCK_MCP_KEY'],
    { AGENT_DELEGATE_CONFIG: generated });
  assert.equal(relative.code, 1);
  assert.match(relative.output, /项目路径|绝对路径/);
  assert(!existsSync(generated));
});

test('newly provisioned config is rolled back when Codex registration conflicts', async t => {
  const { home, config, runtime } = fixture(t);
  const generated = join(home, 'provisioned.json');
  const project = join(home, 'project');
  mkdirSync(project);
  const conflict = '[mcp_servers.agent_delegate]\ncommand = "owned"';
  writeFileSync(config, conflict);
  const result = await runSetup(home, ['install', '--mode', 'api', '--project', project, '--api-key-env', 'MOCK_MCP_KEY'],
    { AGENT_DELEGATE_CONFIG: generated });
  assert.equal(result.code, 1);
  assert.match(result.output, /同名/);
  assert(!existsSync(generated));
  assert.equal(readFileSync(config, 'utf8'), conflict);
  assert(!existsSync(runtime));
});

test('preset selection has explicit deterministic outcomes', async () => {
  const { choosePreset } = await import('../setup.mjs');
  assert.equal(choosePreset('auto', true, true), 'multi');
  assert.equal(choosePreset('auto', true, false), 'desktop');
  assert.equal(choosePreset('auto', false, true), 'api');
  assert.throws(() => choosePreset('auto', false, false, 'MY_KEY'), /MY_KEY/);
  assert.throws(() => choosePreset('desktop', false, true), /Harness/);
  assert.throws(() => choosePreset('multi', true, false), /MY_KEY|DEEPSEEK_API_KEY/);
});

test('auto install detects local Harness and stores dshCmd in the profile instead of positional args', async t => {
  let found;
  try {
    found = desktop();
    if (!existsSync(storePath)) return t.skip('DeepSeek Harness login is not installed.');
  } catch { return t.skip('DeepSeek Harness Desktop is not installed.'); }
  const { home, config } = fixture(t);
  const generated = join(home, 'harness.json');
  const previous = process.env.AGENT_DELEGATE_CONFIG;
  process.env.AGENT_DELEGATE_CONFIG = generated;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_DELEGATE_CONFIG;
    else process.env.AGENT_DELEGATE_CONFIG = previous;
  });
  const result = await runSetup(home, ['install', '--mode', 'auto'],
    { AGENT_DELEGATE_CONFIG: generated, MOCK_MCP_KEY: '', DEEPSEEK_API_KEY: '' });
  assert.equal(result.code, 0, result.output);
  const parsed = JSON.parse(readFileSync(generated, 'utf8'));
  assert.equal(parsed.defaultProfile, 'desktop');
  assert.equal(parsed.profiles.desktop.dshCmd, found.shim);
  const toml = readFileSync(config, 'utf8');
  assert.match(toml, /args = \[".*agent-delegate.*server\.mjs"\]/);
  assert(!toml.includes('dsh.cmd'));
  assert(!toml.includes('DEEPSEEK_API_KEY'));
});

test('v2 Harness config without dshCmd keeps its previously registered shim during upgrade', t => {
  const { home, config, runtime } = fixture(t);
  const settings = join(home, 'harness-v2.json');
  writeFileSync(settings, JSON.stringify({
    defaultProfile: 'desktop',
    profiles: { desktop: { type: 'harness', model: 'deepseek-flash', projects: [] } }
  }));
  const previous = process.env.AGENT_DELEGATE_CONFIG;
  process.env.AGENT_DELEGATE_CONFIG = settings;
  t.after(() => {
    if (previous === undefined) delete process.env.AGENT_DELEGATE_CONFIG;
    else process.env.AGENT_DELEGATE_CONFIG = previous;
  });
  const oldEntry = join(runtime, 'server.mjs');
  const oldShim = join(home, 'tools', 'dsh.cmd');
  const oldConfig = '# keep\n\n# agent-delegate:begin\n[mcp_servers.agent_delegate]\n' +
    'command = "old"\nargs = ' + JSON.stringify([oldEntry, oldShim]) + '\n' +
    'startup_timeout_sec = 15\ntool_timeout_sec = 400\n# agent-delegate:end\n';
  writeFileSync(config, oldConfig);
  const installed = configure(home);
  const next = readFileSync(config, 'utf8');
  assert.match(next, new RegExp(JSON.stringify([oldEntry, oldShim]).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(next, /# keep/);
  installed.rollback();
  assert.equal(readFileSync(config, 'utf8'), oldConfig);
  assert(!existsSync(join(runtime, 'lib', 'workflow.mjs')));
});

test('v2 runtime upgrade owns only v2 files and refuses to overwrite a user workflow module', t => {
  const { home, runtime } = fixture(t);
  const v2Files = ['server.mjs', 'package.json', 'lib/materials.mjs', 'lib/harness.mjs', 'lib/worker.yml',
    'lib/profiles.mjs', 'lib/chat.mjs', 'lib/review.mjs'];
  const marker = join(runtime, '.managed');
  const workflow = join(runtime, 'lib', 'workflow.mjs');
  mkdirSync(join(runtime, 'lib'), { recursive: true });
  writeFileSync(marker, 'agent-delegate 2\n');
  for (const file of v2Files) {
    mkdirSync(dirname(join(runtime, file)), { recursive: true });
    writeFileSync(join(runtime, file), 'old:' + file);
  }
  writeFileSync(workflow, 'user workflow');
  assert.throws(() => configure(home), /非托管/);
  assert.equal(readFileSync(workflow, 'utf8'), 'user workflow');
  assert.equal(readFileSync(marker, 'utf8'), 'agent-delegate 2\n');
  rmSync(workflow);
  const installed = configure(home);
  assert.equal(readFileSync(marker, 'utf8'), 'agent-delegate 4\n');
  assert.match(readFileSync(workflow, 'utf8'), /createWorkflow/);
  installed.rollback();
  assert.equal(readFileSync(marker, 'utf8'), 'agent-delegate 2\n');
  assert(!existsSync(workflow));
  assert.equal(readFileSync(join(runtime, 'server.mjs'), 'utf8'), 'old:server.mjs');
});

test('upgrading and uninstalling older versions preserves unowned async modules', t => {
  const { home, runtime } = fixture(t);
  const marker = join(runtime, '.managed');
  const custom = join(runtime, 'lib', 'jobs.mjs');
  mkdirSync(dirname(custom), { recursive: true });
  writeFileSync(custom, 'user data');
  for (const version of [2, 3]) {
    writeFileSync(marker, 'agent-delegate ' + version + '\n');
    assert.throws(() => configure(home), /非托管/);
    configure(home, true);
    assert.equal(readFileSync(custom, 'utf8'), 'user data');
  }
});
