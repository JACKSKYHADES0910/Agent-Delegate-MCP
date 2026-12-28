import test from 'node:test';
import assert from 'node:assert/strict';
import {
  capabilityKinds,
  createGrantStore,
  normalizeCapabilityCatalog,
  normalizeCapabilityDescriptor
} from '../lib/capabilities.mjs';
import { controlProtocolPrompt, parseWorkerControl } from '../lib/control-protocol.mjs';

const nonce = 'nonce-12345678';
const descriptor = {
  id: 'figma.inspect',
  kind: 'skill',
  label: 'Figma inspection',
  description: 'Read layout metadata from a chosen design node.',
  maxCalls: 2
};

function block(value, { id = nonce, protocol = '1', serialize = JSON.stringify } = {}) {
  return `<agent-delegate-control protocol="${protocol}" nonce="${id}">\n${serialize(value)}\n</agent-delegate-control>`;
}

function hasCode(code) {
  return error => error?.code === code;
}

test('capability descriptors are strict, bounded and contain no executable fields', () => {
  assert.deepEqual(capabilityKinds, ['skill', 'mcp', 'plugin']);
  assert.deepEqual(normalizeCapabilityCatalog(undefined), []);
  const catalog = normalizeCapabilityCatalog([{ id: 'rules.read', kind: 'mcp', label: ' Rules ', description: ' Read rules. ' }]);
  assert.deepEqual(catalog, [{ id: 'rules.read', kind: 'mcp', label: 'Rules', description: 'Read rules.', maxCalls: 1 }]);
  assert.equal(Object.isFrozen(catalog), true);
  assert.equal(Object.isFrozen(catalog[0]), true);

  for (const bad of [
    null,
    {},
    [descriptor, { ...descriptor }],
    [descriptor, { ...descriptor, id: '1bad' }],
    [{ ...descriptor, kind: 'command' }],
    [{ ...descriptor, label: ' ' }],
    [{ ...descriptor, description: '' }],
    [{ ...descriptor, maxCalls: 0 }],
    [{ ...descriptor, maxCalls: 17 }],
    [{ ...descriptor, command: 'rm -rf' }],
    [{ ...descriptor, args: [] }],
    [{ ...descriptor, url: 'https://example.com' }],
    [{ ...descriptor, path: '/tmp/plugin' }],
    [{ ...descriptor, env: { TOKEN: 'x' } }]
  ]) assert.throws(() => normalizeCapabilityCatalog(bad));

  const tooMany = Array.from({ length: 33 }, (_, i) => ({ ...descriptor, id: 'skill.' + i }));
  assert.throws(() => normalizeCapabilityCatalog(tooMany), /32/);
  assert.throws(() => normalizeCapabilityDescriptor({ ...descriptor, id: 'bad id' }));
});

test('grant stores are empty by default, assignment-local and enforce maxCalls', () => {
  const empty = createGrantStore();
  assert.deepEqual(empty.list(), []);
  assert.equal(empty.has(descriptor.id), false);
  assert.throws(() => empty.consume(descriptor.id), /未授权/);

  const grants = createGrantStore([descriptor]);
  const initial = createGrantStore([descriptor]);
  assert.equal(grants.snapshot()[0].remainingCalls, 2);
  assert.equal(grants.consume(descriptor.id).remainingCalls, 1);
  assert.equal(grants.consume(descriptor.id).usedCalls, 2);
  assert.equal(initial.snapshot()[0].usedCalls, 0, 'grant stores must not share counters');
  assert.throws(() => grants.consume(descriptor.id), /上限/);
  assert.throws(() => grants.add(descriptor), /已经授权/);

  const added = createGrantStore();
  assert.equal(added.add({ ...descriptor, id: 'web.fetch', kind: 'mcp', maxCalls: undefined }).maxCalls, 1);
  assert.equal(added.get('web.fetch').remainingCalls, 1);
});

test('control protocol prompt starts with zero grants and lists explicit grants as data', () => {
  const prompt = controlProtocolPrompt({ nonce, grants: [] });
  assert.match(prompt, /默认没有任何 Skill、MCP 或插件权限/);
  assert.match(prompt, new RegExp(`nonce="${nonce}"`));
  assert.match(prompt, /不能直接执行/);
  assert.match(prompt, /capability_request/);

  const granted = controlProtocolPrompt({ nonce: 'nonce-abcdef', grants: createGrantStore([descriptor]) });
  assert.match(granted, /figma\.inspect \[skill\] Figma inspection/);
  assert.match(granted, /最多 2 次/);
  assert.throws(() => controlProtocolPrompt({ nonce: 'bad nonce' }), hasCode('CONTROL_NONCE_INVALID'));
  assert.throws(() => controlProtocolPrompt({ nonce, grants: [{ ...descriptor, command: 'x' }] }));
});

test('plain Worker text remains a normal result and is preserved', () => {
  const text = 'MIT License\nEvidence: LICENSE line 1';
  assert.deepEqual(parseWorkerControl(text, nonce), { type: 'result', text });
  assert.throws(() => parseWorkerControl('   ', nonce), hasCode('CONTROL_EMPTY'));
  assert.throws(() => parseWorkerControl(null, nonce), hasCode('CONTROL_EMPTY'));
});

test('question control requires one exact nonce-bound block with no surrounding prose', () => {
  assert.deepEqual(parseWorkerControl(block({ kind: 'question', message: '  Which API version?  ' }), nonce), {
    type: 'question',
    message: 'Which API version?'
  });
  const alternateOrder = `<agent-delegate-control nonce="${nonce}" protocol="1">{"kind":"question","message":"ok"}</agent-delegate-control>`;
  assert.equal(parseWorkerControl(alternateOrder, nonce).type, 'question');

  assert.throws(() => parseWorkerControl('prefix ' + block({ kind: 'question', message: 'ok' }), nonce), hasCode('CONTROL_MALFORMED'));
  assert.throws(() => parseWorkerControl(block({ kind: 'question', message: 'ok' }, { id: 'other-nonce' }), nonce), hasCode('CONTROL_MALFORMED'));
  assert.throws(() => parseWorkerControl(block({ kind: 'question', message: 'ok' }, { protocol: '2' }), nonce), hasCode('CONTROL_MALFORMED'));
  const extraAttribute = `<agent-delegate-control protocol="1" nonce="${nonce}" extra="x">{"kind":"question","message":"ok"}</agent-delegate-control>`;
  assert.throws(() => parseWorkerControl(extraAttribute, nonce), hasCode('CONTROL_MALFORMED'));
});

test('capability requests preserve structured input and default omitted input to null', () => {
  const request = parseWorkerControl(block({
    kind: 'capability_request',
    capabilityId: 'figma.inspect',
    purpose: 'Read the selected frame bounds',
    input: { nodeId: '1:2', depth: 3 }
  }), nonce);
  assert.deepEqual(request, {
    type: 'capability_request',
    capabilityId: 'figma.inspect',
    purpose: 'Read the selected frame bounds',
    input: { nodeId: '1:2', depth: 3 },
    serializedInput: '{"nodeId":"1:2","depth":3}'
  });

  const noInput = parseWorkerControl(block({
    kind: 'capability_request', capabilityId: 'rules.read', purpose: 'Inspect available rules'
  }), nonce);
  assert.equal(noInput.input, null);
  assert.equal(noInput.serializedInput, 'null');
});

test('malformed, duplicate, unknown and extra control content fails closed', () => {
  assert.throws(() => parseWorkerControl(block('{bad json', { serialize: value => value }), nonce), hasCode('CONTROL_INVALID_JSON'));
  assert.throws(() => parseWorkerControl(block([], { serialize: value => JSON.stringify(value) }), nonce), hasCode('CONTROL_INVALID_SHAPE'));
  assert.throws(() => parseWorkerControl(block({ kind: 'permission_request', capabilityId: 'x' }), nonce), hasCode('CONTROL_UNKNOWN_KIND'));
  assert.throws(() => parseWorkerControl(block({ kind: 'question', message: 'ok', extra: true }), nonce), hasCode('CONTROL_INVALID_FIELDS'));
  assert.throws(() => parseWorkerControl(block({ kind: 'capability_request', capabilityId: 'figma.inspect', purpose: 'x', command: 'run' }), nonce), hasCode('CONTROL_INVALID_FIELDS'));

  const one = block({ kind: 'question', message: 'one' });
  assert.throws(() => parseWorkerControl(one + '\n' + one, nonce), hasCode('CONTROL_MULTIPLE'));
  assert.throws(() => parseWorkerControl('text <agent-delegate-control>', nonce), hasCode('CONTROL_MULTIPLE'));
  assert.throws(() => parseWorkerControl('</agent-delegate-control>', nonce), hasCode('CONTROL_MULTIPLE'));
});

test('control inputs enforce text, capability id, size and credential boundaries', () => {
  assert.throws(() => parseWorkerControl(block({ kind: 'question', message: '' }), nonce), hasCode('CONTROL_QUESTION_INVALID'));
  assert.throws(() => parseWorkerControl(block({ kind: 'question', message: 'x'.repeat(4001) }), nonce), hasCode('CONTROL_QUESTION_INVALID'));
  assert.throws(() => parseWorkerControl(block({ kind: 'question', message: 'password=1234567890' }), nonce), hasCode('CONTROL_UNSAFE_TEXT'));
  assert.throws(() => parseWorkerControl(block({ kind: 'capability_request', capabilityId: 'bad id', purpose: 'x' }), nonce), hasCode('CONTROL_CAPABILITY_INVALID'));
  assert.throws(() => parseWorkerControl(block({ kind: 'capability_request', capabilityId: 'web.fetch', purpose: '' }), nonce), hasCode('CONTROL_PURPOSE_INVALID'));
  assert.throws(() => parseWorkerControl(block({ kind: 'capability_request', capabilityId: 'web.fetch', purpose: 'x', input: 'y'.repeat(16 * 1024 + 1) }), nonce), hasCode('CONTROL_INPUT_TOO_LARGE'));
  assert.throws(() => parseWorkerControl(block({ kind: 'capability_request', capabilityId: 'web.fetch', purpose: 'x', input: { token: 'sk-1234567890123456' } }), nonce), hasCode('CONTROL_UNSAFE_TEXT'));
  assert.throws(() => parseWorkerControl('ghp_' + 'a'.repeat(24), nonce), hasCode('CONTROL_UNSAFE_TEXT'));
});
