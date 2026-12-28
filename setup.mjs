import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { desktop, storePath } from './lib/harness.mjs';
import { codexHome } from './lib/materials.mjs';
import { loadConfig, configPath } from './lib/profiles.mjs';
import { toolNames } from './lib/tool-definitions.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const v2Files = ['server.mjs', 'package.json', 'lib/materials.mjs', 'lib/harness.mjs', 'lib/worker.yml',
  'lib/profiles.mjs', 'lib/chat.mjs', 'lib/review.mjs'];
const v3Files = [...v2Files, 'lib/workflow.mjs'];
const files = [...v3Files, 'lib/buffer.mjs', 'lib/capabilities.mjs',
  'lib/control-protocol.mjs', 'lib/doorbell.mjs', 'lib/jobs.mjs', 'lib/tool-definitions.mjs'];
const legacyFiles = ['bridge.mjs', 'worker.yml', 'review.mjs', 'server.mjs'];
const runtimeName = 'agent-delegate';
const legacyRuntimeName = 'codex-to-dsh';
const markerText = 'agent-delegate 4\n';
const managedFiles = new Map([['agent-delegate 2\n', v2Files], ['agent-delegate 3\n', v3Files], [markerText, files]]);
const legacyMarkers = ['codex-to-dsh 1\n', 'codex-to-dsh 2\n'];

const instructions = [
  '### Agent Delegate MCP 协作偏好',
  '主代理先拆任务、列出可验证的验收条件，再把允许发给默认订阅的繁琐工作交给 agent_delegate。仅在明确指定时切换订阅。专用插件、账号操作、项目写入和执行验证留给主代理。简单问题直接处理。用户要求不外发时禁用。',
  '功能开发、重构或跨模块修改优先用 agent_workflow_start 进入九阶段流程，严格按 agent_workflow_step 返回的阶段推进。主代理负责评审、写文件、测试与验收；简单独立任务用 agent_delegate。上库转测与 DTS 暂不纳入。',
  '并行、异步或需要 Worker 提问、能力申请与缓冲记忆的任务用 agent_job_start。Worker 默认没有任何 Skill、MCP 或插件权限，只能经 Doorbell 向主代理提出请求；主代理必须亲自评估、授权并在自己的工具环境中执行，服务不会自动调用插件。用 agent_job_wait 在自然检查点收取事件，并结合当前任务决定立即处理、检查点后处理或排队。',
  '可信项目内的工作流在需求对齐后用 buffer.sessionId 调 agent_plan_update 建立计划，进入 Coding 前确认计划，联调结束前更新验收状态，工作流自动归档。异步任务用 agent_job_start 返回的 sessionId 维护计划，逐项验收后用 agent_work_finalize 生成记录并清理缓存。不要把 .agent-delegate 或本地工作纪要提交到 Git。',
  '只传任务、验收条件及必要的当前项目相对文件名。禁止外发密钥、隐私、保密或未经授权的材料和聊天历史。不要让模型再委派。',
  '主代理按项核对证据、差异或测试，合格立即采用。未通过且可修正时用原 taskId 调 agent_revise，反馈失败项、脱敏证据和期望结果。每个子任务初稿 1 次、最多返工 2 次。无实质进展、重复错误、调用异常、工具不可用或次数用尽时直接接管，禁止新建同一任务重置次数。不要直接执行草稿中的命令，用完删除本次临时文件。'
].join('\n');

function mark(prefix, kind, part) {
  return kind === 'toml' ? '# ' + prefix + ':' + part : '<!-- ' + prefix + ':' + part + ' -->';
}

function findBlock(original, kind) {
  let found;
  for (const prefix of ['agent-delegate', legacyRuntimeName]) {
    const begin = mark(prefix, kind, 'begin');
    const end = mark(prefix, kind, 'end');
    const starts = original.split(begin).length - 1;
    const ends = original.split(end).length - 1;
    if (!starts && !ends) continue;
    if (found || starts !== 1 || ends !== 1) throw Error('协作配置标记冲突，已保留原文。');
    const first = original.indexOf(begin);
    const last = original.indexOf(end);
    if (first > last || (first && original[first - 1] !== '\n') ||
        !/^\r?\n/.test(original.slice(first + begin.length)) || original[last - 1] !== '\n' ||
        !/^(?:\r?\n|$)/.test(original.slice(last + end.length)))
      throw Error('协作配置标记无效，已保留原文。');
    found = { first, last, endLength: end.length, legacy: prefix === legacyRuntimeName };
  }
  return found;
}

function modify(original, kind, content) {
  const isConfig = kind === 'toml';
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const block = findBlock(original, kind);
  let clean = original;
  if (block) {
    const before = original.slice(0, block.first).replace(/(?:\r?\n){2}$/, '');
    const after = original.slice(block.last + block.endLength).replace(/^\r?\n/, '');
    clean = before + (before && after ? newline : '') + after;
  }
  if (content == null) return clean;
  if (isConfig && /^\s*\[\s*["']?mcp_servers["']?\s*\.\s*["']?(?:agent_delegate|codex_to_dsh)["']?\s*(?:\.|\])/m.test(clean))
    throw Error('已有同名且非本安装器管理的 MCP 配置，已停止，未覆盖。');
  return clean + (clean ? newline.repeat(2) : '') +
    [mark('agent-delegate', kind, 'begin'), content.replace(/\n/g, newline), mark('agent-delegate', kind, 'end'), ''].join(newline);
}

function read(path) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) throw Error('配置路径不是普通文件，已停止。');
  return readFileSync(path);
}

function write(path, data) {
  if (data === null) { if (existsSync(path)) unlinkSync(path); return; }
  const tmp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, path);
  } finally { if (existsSync(tmp)) unlinkSync(tmp); }
}

function registration(entry, shim, profiles) {
  const keys = new Set(Object.values(profiles).map(p => p.apiKeyEnv).filter(Boolean));
  const config = process.env.AGENT_DELEGATE_CONFIG;
  const lines = [
    '[mcp_servers.agent_delegate]',
    'command = ' + JSON.stringify(process.execPath),
    'args = ' + JSON.stringify(shim ? [entry, shim] : [entry]),
    'startup_timeout_sec = 15',
    'tool_timeout_sec = 400'
  ];
  if (keys.size) lines.push('env_vars = ' + JSON.stringify([...keys]));
  if (config) lines.push('[mcp_servers.agent_delegate.env]', 'AGENT_DELEGATE_CONFIG = ' + JSON.stringify(config));
  return lines.join('\n');
}

function removeEmpty(dir) {
  try { rmdirSync(dir); } catch (err) {
    if (err.code !== 'ENOTEMPTY' && err.code !== 'ENOENT') throw err;
  }
}

function hasLegacyBlock(path) {
  const data = read(path);
  if (!data) return false;
  const text = data.toString('utf8');
  return text.includes('<!-- codex-to-dsh:begin -->') || text.includes('# codex-to-dsh:begin');
}

function previousRegisteredShim(path) {
  const data = read(path);
  if (!data) return null;
  try {
    const text = data.toString('utf8');
    const block = findBlock(text, 'toml');
    if (!block) return null;
    const content = text.slice(block.first, block.last + block.endLength);
    const line = content.split('\n').map(item => item.endsWith('\r') ? item.slice(0, -1) : item)
      .find(item => item.trimStart().startsWith('args = '));
    if (!line) return null;
    const args = JSON.parse(line.trimStart().slice(7).trim());
    return Array.isArray(args) && args.length > 1 && typeof args[1] === 'string' ? args[1] : null;
  } catch { return null; }
}

export function configure(home, removing = false, autoDelegate = false) {
  const runtime = join(home, runtimeName);
  const lib = join(runtime, 'lib');
  const legacyRuntime = join(home, legacyRuntimeName);
  const legacyLib = join(legacyRuntime, 'lib');
  const entry = join(runtime, 'server.mjs');
  const config = join(home, 'config.toml');
  const override = join(home, 'AGENTS.override.md');
  const normal = join(home, 'AGENTS.md');
  const settings = removing ? undefined : loadConfig();
  const needsLegacyShim = usesPositionalShim(settings);
  const shim = needsLegacyShim ? (previousRegisteredShim(config) || desktop().shim) : undefined;
  const changes = [];
  const stage = (path, edit) => {
    const prev = read(path);
    const next = edit(prev);
    if (next === null ? prev !== null : !prev?.equals(next)) changes.push({ path, prev, next });
  };
  for (const dir of [runtime, lib, legacyRuntime, legacyLib]) {
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (st && (!st.isDirectory() || st.isSymbolicLink())) throw Error('安装路径不是普通目录。');
  }
  const marker = join(runtime, '.managed');
  const previous = read(marker)?.toString('utf8');
  if (existsSync(runtime) && !managedFiles.has(previous) && !(removing && previous === undefined))
    throw Error('安装目录发生冲突，请保留现场并检查 agent-delegate 目录。');
  const legacyMarkerPath = join(legacyRuntime, '.managed');
  const legacyPrevious = read(legacyMarkerPath)?.toString('utf8');
  const legacy = legacyMarkers.includes(legacyPrevious);
  if (existsSync(legacyRuntime) && !legacy)
    throw Error('检测到非本安装器管理的旧 codex-to-dsh 目录，已保留现场，请在迁移前检查。');
  const owned = managedFiles.get(previous) ?? [];
  for (const file of removing ? owned : new Set([...owned, ...files])) {
    stage(join(runtime, file), prev => {
      if (prev && !owned.includes(file)) throw Error('安装目录内已有非托管的同名文件。');
      return removing || !files.includes(file) ? null : readFileSync(join(here, file));
    });
  }
  stage(marker, () => removing ? null : Buffer.from(markerText));
  if (legacy) {
    const oldOwned = legacyPrevious === 'codex-to-dsh 1\n' ? legacyFiles : v2Files;
    for (const file of oldOwned) stage(join(legacyRuntime, file), () => null);
    stage(legacyMarkerPath, () => null);
  }
  const edit = (path, kind, body) => stage(path, prev => {
    const str = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(prev || Buffer.alloc(0));
    if (!body && !str.includes('agent-delegate:') && !str.includes('codex-to-dsh:')) return prev;
    const changed = modify(str, kind, body);
    return Buffer.from(changed);
  });
  edit(config, 'toml', removing ? null : registration(entry, shim, settings.profiles));
  const migrateRules = hasLegacyBlock(normal) || hasLegacyBlock(override);
  if (removing || autoDelegate || migrateRules) {
    const primary = read(override)?.toString('utf8').trim() ? override : normal;
    for (const path of [normal, override]) edit(path, 'md', !removing && path === primary ? instructions : null);
  }
  const newlyCreated = [lib, runtime].filter(dir => !existsSync(dir));
  const done = [];
  function rollback() {
    for (const { path, prev, next } of done.reverse()) {
      const current = read(path);
      if (next === null ? current === null : next.equals(current)) {
        if (prev !== null) mkdirSync(dirname(path), { recursive: true });
        write(path, prev);
      }
    }
    if (!removing) for (const dir of newlyCreated) removeEmpty(dir);
  }
  try {
    if (!removing) mkdirSync(lib, { recursive: true });
    for (const change of changes) {
      const { path, prev, next } = change;
      const current = read(path);
      if (prev === null ? current !== null : !prev.equals(current)) throw Error('配置在安装过程中被其他程序更新，已停止。');
      write(path, next);
      done.push(change);
    }
  } catch (err) {
    rollback();
    throw err;
  }
  if (legacy) {
    removeEmpty(legacyLib);
    removeEmpty(legacyRuntime);
  }
  if (removing && (previous || legacy)) {
    removeEmpty(lib);
    removeEmpty(runtime);
  }
  return { entry, shim, changed: changes.length, rollback };
}

// Use a real stdio MCP client for the installation check. Never send real project data.
export function verify({ entry, shim }, live) {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, shim ? [entry, shim] : [entry], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const reader = createInterface({ input: child.stdout });
    const timeout = setTimeout(() => finish(Error('MCP 自检超时。')), 105000);
    const a = randomInt(111, 900), b = randomInt(11, 99);
    let done = false, status;
    function finish(err, status) {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      child.stdin.end();
      if (err) {
        child.kill();
        fail(err);
      } else ok(status);
    }
    function send(id, method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    }
    child.on('error', finish);
    child.stdin.on('error', finish);
    child.on('close', () => finish(Error('MCP 服务提前退出。')));
    reader.on('line', line => {
      try {
        const { id, result } = JSON.parse(line);
        if (id === 1 && result?.capabilities?.tools) {
          send(undefined, 'notifications/initialized', {});
          send(2, 'tools/list', {});
        } else if (id === 2 && toolNames.every(name => result?.tools?.some(t => t.name === name))) {
          send(3, 'tools/call', { name: 'agent_status', arguments: { live: false } });
        } else if (id === 3 && result?.content) {
          if (result.isError) return finish(Error(result.content[0].text));
          status = JSON.parse(result.content[0].text);
          if (status.maxAttempts !== 3) return finish(Error('自检结果不完整。'));
          if (status.ready !== true) return finish(Error('默认订阅未就绪，请检查桌面登录或 API 密钥环境变量。'));
          if (!live) return finish(null, status);
          const task = '联网自检，只输出 ' + a + ' + ' + b + ' 的十进制计算结果，不加单位、标点或说明。';
          send(4, 'tools/call', { name: 'agent_delegate', arguments: { task, mode: 'report' } });
        } else if (id === 4 && status && result?.content) {
          if (result.isError) return finish(Error(result.content[0].text));
          const r = JSON.parse(result.content[0].text);
          if (r.model !== status.model || r.answer?.trim() !== String(a + b) || !r.taskId || r.attempt !== 1 || r.remainingRevisions !== 2)
            return finish(Error('收到模型回复，但未通过随机算术校验。'));
          finish(null, { ...status, live: 'passed', verifiedTool: 'agent_delegate', usage: r.usage, elapsedMs: r.elapsedMs });
        } else finish(Error('MCP 握手或工具清单校验失败。'));
      } catch (err) { finish(err); }
    });
    send(1, 'initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'agent-delegate-setup', version: '2' }, capabilities: {} });
  });
}

function samePath(a, b) {
  return !!a && !!b && relative(a, b) === '';
}

function canonicalProject(value) {
  if (typeof value !== 'string' || !value || !isAbsolute(value) || /^[/\\]{2}/.test(value))
    throw Error('项目路径必须是本地绝对路径。');
  let resolved, home;
  try {
    resolved = realpathSync.native(value);
    home = realpathSync.native(homedir());
  } catch { throw Error('项目路径不存在或无法访问。'); }
  if (!statSync(resolved).isDirectory()) throw Error('项目路径必须是目录。');
  if (dirname(resolved) === resolved || samePath(resolved, home))
    throw Error('不能把磁盘根目录或用户主目录直接配置为项目。');
  return resolved;
}

function resolveProjects(projects, defaultProject) {
  const list = [...new Set((projects ?? []).map(canonicalProject))];
  if (defaultProject !== undefined) {
    const preferred = canonicalProject(defaultProject);
    if (!list.includes(preferred)) throw Error('defaultProject 必须包含在 projects 中。');
    return { projects: list, defaultProject: preferred };
  }
  return { projects: list, ...(list.length ? { defaultProject: list[0] } : {}) };
}

export function choosePreset(mode, harnessReady, apiReady, apiKeyEnv = 'DEEPSEEK_API_KEY') {
  const allowed = ['auto', 'api', 'desktop', 'multi'];
  if (!allowed.includes(mode)) throw Error('安装模式必须是 auto、api、desktop 或 multi。');
  if (mode === 'auto') {
    if (harnessReady && apiReady) return 'multi';
    if (harnessReady) return 'desktop';
    if (apiReady) return 'api';
    throw Error('未检测到可用的 DeepSeek Harness 登录或环境变量 ' + apiKeyEnv + '，未写入任何文件。');
  }
  if ((mode === 'api' || mode === 'multi') && !apiReady)
    throw Error('未检测到环境变量 ' + apiKeyEnv + '，未写入任何文件。');
  if ((mode === 'desktop' || mode === 'multi') && !harnessReady)
    throw Error('未检测到可用的 DeepSeek Harness Desktop 登录，未写入任何文件。');
  return mode;
}

function probeProviders(apiKeyEnv) {
  let harnessReady = false, dshCmd;
  try {
    const found = desktop();
    dshCmd = found.shim;
    harnessReady = existsSync(storePath);
  } catch { /* Provider is unavailable; auto mode reports the combined result. */ }
  return { harnessReady, apiReady: !!process.env[apiKeyEnv]?.trim(), dshCmd };
}

export function provisionConfig({ mode = 'auto', projects = [], defaultProject, apiKeyEnv = 'DEEPSEEK_API_KEY' } = {}) {
  if (typeof apiKeyEnv !== 'string' || !/^[A-Z_][A-Z0-9_]*$/.test(apiKeyEnv))
    throw Error('apiKeyEnv 必须是大写环境变量名。');
  const file = configPath();
  if (existsSync(file)) {
    loadConfig();
    return { path: file, created: false };
  }
  const selected = resolveProjects(projects, defaultProject);
  const detected = probeProviders(apiKeyEnv);
  const preset = choosePreset(mode, detected.harnessReady, detected.apiReady, apiKeyEnv);
  const shared = selected.projects.length ? { projects: selected.projects, defaultProject: selected.defaultProject } : { projects: [] };
  const profiles = {};
  if (preset === 'desktop' || preset === 'multi') {
    profiles.desktop = { type: 'harness', model: 'deepseek-flash',
      ...(detected.dshCmd ? { dshCmd: detected.dshCmd } : {}), ...shared };
  }
  if (preset === 'api' || preset === 'multi') {
    profiles.api = { type: 'chat-completions', baseUrl: 'https://api.deepseek.com',
      apiKeyEnv, model: 'deepseek-flash', ...shared };
  }
  const config = { defaultProfile: preset === 'api' ? 'api' : 'desktop', profiles };
  const content = JSON.stringify(config, null, 2) + '\n';
  const data = Buffer.from(content);
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code === 'EEXIST') { loadConfig(); return { path: file, created: false }; }
    throw err;
  }
  try {
    loadConfig();
  } catch (err) {
    write(file, null);
    throw err;
  }
  return {
    path: file,
    created: true,
    preset,
    rollback() {
      const current = read(file);
      if (current && current.equals(data)) write(file, null);
    }
  };
}

function parseInstallOptions(args) {
  const options = { mode: 'auto', projects: [], autoDelegate: false, apiKeyEnv: 'DEEPSEEK_API_KEY' };
  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    const eq = raw.indexOf('=');
    const flag = eq < 0 ? raw : raw.slice(0, eq);
    const inline = eq < 0 ? undefined : raw.slice(eq + 1);
    const value = () => {
      if (inline !== undefined) return inline;
      if (i + 1 >= args.length) throw Error(flag + ' 缺少参数值。');
      i += 1;
      return args[i];
    };
    if (flag === '--auto-delegate' && inline === undefined) options.autoDelegate = true;
    else if (flag === '--mode') options.mode = value();
    else if (flag === '--project') options.projects.push(value());
    else if (flag === '--default-project') options.defaultProject = value();
    else if (flag === '--api-key-env') options.apiKeyEnv = value();
    else throw Error('未知安装参数。');
  }
  if (!['auto', 'api', 'desktop', 'multi'].includes(options.mode)) throw Error('无效的 --mode。');
  if (!/^[A-Z_][A-Z0-9_]*$/.test(options.apiKeyEnv)) throw Error('--api-key-env 必须是大写环境变量名。');
  return options;
}

function initConfig(preset) {
  const file = configPath();
  const config = JSON.parse(readFileSync(join(here, 'examples', 'config.example.json'), 'utf8'));
  if (preset === 'api') {
    delete config.profiles.desktop;
    config.defaultProfile = 'api';
  } else if (config.profiles.desktop) {
    try { config.profiles.desktop.dshCmd = desktop().shim; } catch { /* PATH lookup can still work later. */ }
  }
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code === 'EEXIST') throw Error('已存在配置，未覆盖。请直接编辑 ' + file);
    throw err;
  }
  console.log('已创建 ' + file + '。设置所需环境变量后运行 node setup.mjs install。');
}

function usesPositionalShim(settings) {
  return !!settings && (settings.builtin ||
    Object.values(settings.profiles).some(profile => profile.type === 'harness' && !profile.dshCmd));
}

if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  const action = process.argv[2];
  const usage = 'Usage: node setup.mjs install [--mode auto|api|desktop|multi] [--project <dir>] [--default-project <dir>] [--api-key-env <name>] [--auto-delegate] | init api|multi | check | uninstall';
  try {
    if (action === 'init') {
      if (process.argv.length !== 4 || !['api', 'multi'].includes(process.argv[3])) throw Error(usage);
      initConfig(process.argv[3]);
    } else if (action === 'uninstall') {
      if (process.argv.length !== 3) throw Error(usage);
      configure(codexHome, true);
      console.log('已移除本工具管理的配置与程序。保留订阅配置，请重启 Codex。');
    } else if (action === 'check') {
      if (process.argv.length !== 3) throw Error(usage);
      const settings = loadConfig();
      const shim = usesPositionalShim(settings) ? desktop().shim : undefined;
      const status = await verify({ entry: join(here, 'server.mjs'), shim }, false);
      console.log(JSON.stringify(status));
      console.log('离线 MCP 握手和工具清单验证通过。未调用模型。');
    } else if (action === 'install') {
      const options = parseInstallOptions(process.argv.slice(3));
      let created, location;
      try {
        created = provisionConfig({
          mode: options.mode, projects: options.projects,
          defaultProject: options.defaultProject, apiKeyEnv: options.apiKeyEnv
        });
        if (created.created) console.log('已创建订阅配置 ' + created.path + '（预设 ' + created.preset + '）。');
        else console.log('使用已有订阅配置 ' + created.path + '，未覆盖。');
        location = configure(codexHome, false, options.autoDelegate);
        const status = await verify(location, false);
        console.log(JSON.stringify(status));
        console.log('离线 MCP 握手、工具清单和默认订阅就绪检查通过。未调用模型。');
        console.log('安装完成。请重启相关客户端并新建会话。');
      } catch (err) {
        let rollbackError;
        try { location?.rollback?.(); } catch (cleanup) { rollbackError = cleanup; }
        try { created?.rollback?.(); } catch (cleanup) { rollbackError ??= cleanup; }
        if (rollbackError) throw Error(err.message + '；回滚未完全成功：' + rollbackError.message);
        throw err;
      }
    } else throw Error(usage);
  } catch (err) {
    console.error('操作未完成。', err.message);
    process.exitCode = 1;
  }
}
