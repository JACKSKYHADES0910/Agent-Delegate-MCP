#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { deliver } from './lib/materials.mjs';
import { loadConfig, createRouter } from './lib/profiles.mjs';
import { createReviewer, maxAttempts } from './lib/review.mjs';
import { createWorkflow } from './lib/workflow.mjs';
import { createBufferStore } from './lib/buffer.mjs';
import { createDoorbell } from './lib/doorbell.mjs';
import { createJobManager } from './lib/jobs.mjs';
import { tools } from './lib/tool-definitions.mjs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
const command = process.argv[2];
const shim = command?.startsWith('--') ? undefined : command;

let config;
try { config = loadConfig(); }
catch (error) { console.error(error.message); process.exit(1); }

const send = value => process.stdout.write(JSON.stringify(value) + '\n');
let phase = 'new';
const logLevels = ['debug', 'info', 'notice', 'warning', 'error', 'critical', 'alert', 'emergency'];
let logLevel = 'info';
const active = new Map();
const legacyTools = { dsh_delegate: 'agent_delegate', dsh_revise: 'agent_revise', dsh_status: 'agent_status' };

const router = createRouter(config, shim);
const reviewer = createReviewer({ run: router.run, deliver });
const bufferStore = createBufferStore();
const doorbell = createDoorbell();
const capabilityCatalog = router.capabilityCatalog?.() ?? [];
const jobs = createJobManager({
  router, bufferStore, doorbell, capabilityCatalog,
  onDoorbell(notice) {
    if (phase === 'ready' && logLevels.indexOf(logLevel) <= logLevels.indexOf('info')) {
      send({
        jsonrpc: '2.0',
        method: 'notifications/message',
        params: { level: 'info', logger: 'agent-delegate-doorbell', data: notice }
      });
    }
  }
});
const workflow = createWorkflow({ router, deliver, bufferStore });

async function call(name, input, signal) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('参数必须是对象。');
  const tool = tools.find(item => item.name === name);
  if (!tool || Object.keys(input).some(key => !Object.hasOwn(tool.inputSchema.properties, key)))
    throw Error('未知工具或参数。');
  switch (name) {
    case 'agent_revise':
      return reviewer.revise(input.taskId, input.feedback, signal);
    case 'agent_workflow_start':
      signal?.throwIfAborted();
      return workflow.start(input);
    case 'agent_workflow_step':
      return workflow.step(input.runId, input, signal);
    case 'agent_workflow_status':
      return workflow.status(input.runId);
    case 'agent_workflow_cancel':
      return workflow.cancel(input.runId);
    case 'agent_job_start':
      return jobs.start(input);
    case 'agent_job_status':
      return jobs.status(input);
    case 'agent_job_wait':
      return jobs.wait(input, signal);
    case 'agent_job_reply':
      return jobs.reply(input);
    case 'agent_job_cancel':
      return jobs.cancel(input);
    case 'agent_capability_catalog':
      return jobs.catalog();
    case 'agent_work_buffer':
      return jobs.buffer(input);
    case 'agent_plan_update':
      return jobs.planUpdate(input);
    case 'agent_work_finalize':
      return jobs.finalize(input);
    case 'agent_status': {
      if ('live' in input && typeof input.live !== 'boolean') throw Error('live 必须是布尔值。');
      const status = { version, maxAttempts, ...router.status(input.profile), live: 'untested' };
      if (!input.live) return status;
      const a = randomInt(111, 900), b = randomInt(11, 99);
      const job = router.prepare({ profile: status.profile, task: '联网自检，只输出 ' + a + ' + ' + b + ' 的十进制计算结果，不加单位、标点或说明。' });
      const response = await router.run(job, signal, 90000);
      if (response.text.trim() !== String(a + b)) throw Error('收到模型答复，但未通过随机算术校验。');
      return { ...status, live: 'passed', usage: response.usage, elapsedMs: response.elapsedMs };
    }
    default: {
      const job = router.prepare(input);
      if (command === '--job') return deliver(job, await router.run(job, signal));
      return reviewer.start(job, signal);
    }
  }
}

function describe(error) {
  if (error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return '文件不是有效 UTF-8，未发送。';
  if (error?.code && /^E[A-Z0-9]+$/.test(error.code)) return '本地操作失败（' + error.code + '），请检查文件路径与权限。';
  return error?.message || '任务失败。';
}

const protocol = '2025-11-25';
async function dispatch(message) {
  const { method, id, params } = message;
  const error = (code, text) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message: text } });
  const result = value => send({ jsonrpc: '2.0', id, result: value });
  if (message.jsonrpc !== '2.0' || typeof method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) return error(-32600, 'Invalid request');
  if (id === undefined) {
    if (method === 'notifications/initialized' && phase === 'initializing') phase = 'ready';
    if (method === 'notifications/cancelled') active.get(params?.requestId)?.abort();
    return;
  }
  if (method === 'initialize') {
    if (phase !== 'new') return error(-32600, 'Already initialized');
    const requested = params?.protocolVersion;
    if (typeof requested !== 'string') return error(-32602, 'Missing protocolVersion');
    phase = 'initializing';
    return result({
      protocolVersion: [protocol, '2025-06-18', '2025-03-26', '2024-11-05'].includes(requested) ? requested : protocol,
      capabilities: { tools: { listChanged: false }, logging: {} },
      serverInfo: { name: 'agent-delegate-mcp', version }
    });
  }
  if (method === 'ping') return result({});
  if (phase !== 'ready') return error(-32002, 'Not initialized');
  if (method === 'logging/setLevel') {
    if (!logLevels.includes(params?.level)) return error(-32602, 'Invalid log level');
    const muted = logLevels.indexOf(logLevel) > logLevels.indexOf('info');
    logLevel = params.level;
    if (muted && logLevels.indexOf(logLevel) <= logLevels.indexOf('info')) jobs.replayNotices();
    return result({});
  }
  if (method === 'tools/list') return result({ tools });
  if (method !== 'tools/call') return error(-32601, 'Method not found');
  const toolName = Object.hasOwn(legacyTools, params?.name) ? legacyTools[params.name] : params?.name;
  if (!tools.some(tool => tool.name === toolName)) return error(-32602, 'Unknown tool');
  const reply = (text, isError = false) => result({ content: [{ type: 'text', text }], isError });
  const controller = new AbortController();
  active.set(id, controller);
  try {
    const data = await call(toolName, params.arguments ?? {}, controller.signal);
    if (!controller.signal.aborted) reply(JSON.stringify(data));
  } catch (errorValue) {
    if (!controller.signal.aborted) reply(describe(errorValue), true);
  } finally {
    active.delete(id);
  }
}

if (command === '--check' || command === '--live' || command === '--job') {
  try {
    if (command === '--job') {
      let input = '';
      process.stdin.setEncoding('utf8');
      for await (const chunk of process.stdin) {
        input += chunk;
        if (input.length > 1024 * 1024) throw Error('JSON 参数超限。');
      }
      send(await call('agent_delegate', JSON.parse(input.replace(/^\uFEFF/, ''))));
    } else {
      const status = await call('agent_status', { live: command === '--live', profile: process.argv[3] });
      send(status);
      if (!status.ready) process.exitCode = 1;
    }
  } catch (errorValue) {
    console.error(errorValue instanceof SyntaxError ? '请输入合法的 JSON 参数。' : describe(errorValue));
    process.exitCode = 1;
  }
} else if (command?.startsWith('--')) {
  console.error('Usage: node server.mjs [--check [profile] | --live [profile] | --job]');
  process.exitCode = 1;
} else {
  const cleanup = setInterval(() => {
    workflow.pruneExpired();
    bufferStore.prune();
    doorbell.prune();
  }, 60_000).unref();
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', line => {
    let message;
    try { message = JSON.parse(line); }
    catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    void dispatch(message || {});
  });
  const stop = () => {
    clearInterval(cleanup);
    workflow.shutdown();
    jobs.shutdown();
    for (const controller of active.values()) controller.abort();
  };
  lines.on('close', stop);
  function close() {
    stop();
    lines.close();
    process.stdin.destroy();
  }
  process.stdout.on('error', close);
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}
