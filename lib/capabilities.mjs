import { assertSafeText } from './materials.mjs';

export const capabilityKinds = Object.freeze(['skill', 'mcp', 'plugin']);
export const maxCapabilities = 32;
export const maxCapabilityCalls = 16;

const capabilityFields = new Set(['id', 'kind', 'label', 'description', 'maxCalls']);
const capabilityIdPattern = /^[A-Za-z][A-Za-z0-9._:-]{0,63}$/;

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function invalid(message) {
  return new Error(message);
}

export function normalizeCapabilityId(value) {
  if (typeof value !== 'string' || !capabilityIdPattern.test(value))
    throw invalid('能力 id 必须是以字母开头的稳定 ASCII 标识，最多 64 个字符。');
  return value;
}

export function normalizeCapabilityDescriptor(value) {
  if (!isObject(value)) throw invalid('能力描述必须是对象。');
  if (Object.keys(value).some(key => !capabilityFields.has(key)))
    throw invalid('能力描述含未知字段。只允许 id、kind、label、description、maxCalls，禁止命令、路径、URL、环境变量或密钥。');
  const id = normalizeCapabilityId(value.id);
  if (!capabilityKinds.includes(value.kind)) throw invalid('能力 kind 只支持 skill、mcp 或 plugin。');
  if (typeof value.label !== 'string' || !value.label.trim() || value.label.length > 120)
    throw invalid('能力 label 需要 1 至 120 个字符。');
  if (typeof value.description !== 'string' || !value.description.trim() || value.description.length > 500)
    throw invalid('能力 description 需要 1 至 500 个字符。');
  assertSafeText(value.label);
  assertSafeText(value.description);
  const maxCalls = value.maxCalls ?? 1;
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 1 || maxCalls > maxCapabilityCalls)
    throw invalid('能力 maxCalls 必须是 1 至 16 的整数。');
  return Object.freeze({
    id,
    kind: value.kind,
    label: value.label.trim(),
    description: value.description.trim(),
    maxCalls
  });
}

export function normalizeCapabilityCatalog(value = []) {
  if (!Array.isArray(value)) throw invalid('capabilities 必须是数组。');
  if (value.length > maxCapabilities) throw invalid('capabilities 最多声明 32 项能力。');
  const seen = new Set();
  const normalized = value.map(item => {
    const descriptor = normalizeCapabilityDescriptor(item);
    if (seen.has(descriptor.id)) throw invalid('capabilities 中存在重复的能力 id。');
    seen.add(descriptor.id);
    return descriptor;
  });
  return Object.freeze(normalized);
}

export function createGrantStore(initialDescriptors = []) {
  const entries = new Map();

  const publicState = entry => Object.freeze({
    ...entry.descriptor,
    usedCalls: entry.usedCalls,
    remainingCalls: entry.descriptor.maxCalls - entry.usedCalls
  });

  function add(value) {
    if (entries.size >= maxCapabilities) throw invalid('单个 Worker 最多获得 32 项能力授权。');
    const descriptor = normalizeCapabilityDescriptor(value);
    if (entries.has(descriptor.id)) throw invalid('能力已经授权：' + descriptor.id);
    const entry = { descriptor, usedCalls: 0 };
    entries.set(descriptor.id, entry);
    return publicState(entry);
  }

  for (const descriptor of normalizeCapabilityCatalog(initialDescriptors)) add(descriptor);

  return Object.freeze({
    list() {
      return Object.freeze([...entries.values()].map(entry => entry.descriptor));
    },
    snapshot() {
      return Object.freeze([...entries.values()].map(publicState));
    },
    has(id) {
      return entries.has(id);
    },
    get(id) {
      const entry = entries.get(id);
      return entry ? publicState(entry) : null;
    },
    add,
    consume(id) {
      const entry = entries.get(id);
      if (!entry) throw invalid('能力未授权：' + id);
      if (entry.usedCalls >= entry.descriptor.maxCalls)
        throw invalid('能力调用次数已达上限：' + id);
      entry.usedCalls += 1;
      return publicState(entry);
    }
  });
}
