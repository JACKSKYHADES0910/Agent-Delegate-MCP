import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { harness } from './harness.mjs';
import { chat } from './chat.mjs';
import { normalizeCapabilityCatalog } from './capabilities.mjs';
import { codexHome, prepare, prepareSnapshot, resolveTrustedProject } from './materials.mjs';

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => isObject(value) && Object.keys(value).every(k => keys.includes(k));
const localPath = value => typeof value === 'string' && isAbsolute(value) && !/^[/\\]{2}/.test(value);

const adapters = new Map([['harness', harness], ['chat-completions', chat]]);

export function configPath() {
  const override = process.env.AGENT_DELEGATE_CONFIG;
  const path = override ?? join(homedir(), '.agent-delegate', 'config.json');
  if (!localPath(path)) throw Error('AGENT_DELEGATE_CONFIG 必须是本地绝对路径。');
  return path;
}

export function loadConfig() {
  const path = configPath();
  if (process.env.AGENT_DELEGATE_CONFIG === undefined && !existsSync(path)) {
    return { defaultProfile: 'desktop', profiles: { desktop: { type: 'harness', model: 'deepseek-flash', projects: [] } }, capabilities: [], builtin: true };
  }
  let config;
  try {
    config = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch { throw Error('无法读取订阅配置，请检查文件路径与 JSON 格式。'); }
  if (!only(config, ['defaultProfile', 'profiles', 'capabilities']) || !isObject(config.profiles) ||
      typeof config.defaultProfile !== 'string' || !Object.hasOwn(config.profiles, config.defaultProfile))
    throw Error('请在 profiles 中定义 defaultProfile 指定的订阅。');

  for (const [name, p] of Object.entries(config.profiles)) {
    if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u.test(name) || name.trim() !== name ||
        !isObject(p) || typeof p.model !== 'string' || !/^[a-z0-9][a-z0-9._:/-]{0,159}$/i.test(p.model))
      throw Error('订阅名称或模型 ID 无效。');
    const adapter = adapters.get(p.type);
    if (!adapter) throw Error('不支持该订阅类型。');
    const fields = ['type', 'model', 'projects', 'defaultProject', ...adapter.fields];
    if (!only(p, fields)) throw Error('订阅含未知字段，禁止在配置中写入密钥。');
    adapter.validate?.(p);
    if (p.projects === undefined) p.projects = [];
    if (!Array.isArray(p.projects) || !p.projects.every(localPath)) throw Error('projects 需要本地绝对路径数组。');
    if (p.defaultProject !== undefined && !p.projects.includes(p.defaultProject))
      throw Error('defaultProject 必须在当前订阅的 projects 中。');
  }
  config.capabilities = normalizeCapabilityCatalog(config.capabilities ?? []);
  return config;
}

function selectProfile(config, name = config.defaultProfile) {
  if (typeof name !== 'string' || !Object.hasOwn(config.profiles, name))
    throw Error('订阅不存在，请先查看 agent_status。');
  return { profile: name, ...config.profiles[name] };
}

// Only this boundary maps a subscription to a backend. Revisions reuse the original route.
export function createRouter(config, shim) {
  const policyFor = p => config.builtin && shim ? codexHome : p.projects;
  return {
    defaultProfile: config.defaultProfile,
    status(name) {
      const p = selectProfile(config, name);
      return { profile: p.profile, model: p.model, ...adapters.get(p.type).status(p, { shim }),
        defaultProfile: config.defaultProfile, profiles: Object.keys(config.profiles) };
    },
    prepare(input) {
      const p = selectProfile(config, input.profile);
      const job = prepare({ ...input, project: input.project ?? p.defaultProject }, policyFor(p));
      return { ...job, profile: p.profile, model: p.model };
    },
    snapshot(input) {
      const p = selectProfile(config, input.profile);
      const snapshot = prepareSnapshot({ ...input, project: input.project ?? p.defaultProject }, policyFor(p));
      return { snapshot, profile: p.profile, model: p.model };
    },
    authorizeProject(input) {
      const p = selectProfile(config, input.profile);
      if (input.model !== undefined && input.model !== p.model) throw Error('原订阅的模型已变更。');
      const project = input.project ?? p.defaultProject;
      const root = resolveTrustedProject(project, policyFor(p));
      if (!root) throw Error('Work Buffer 需要当前订阅已授权的确切项目根目录。');
      return root;
    },
    capabilityCatalog() {
      return [...(config.capabilities ?? [])];
    },
    run(job, signal, timeoutMs) {
      const p = selectProfile(config, job.profile);
      return adapters.get(p.type).run(job, p, { shim, signal, timeoutMs });
    }
  };
}
