#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { createInterface } from 'node:readline';
import { deliver } from './lib/materials.mjs';
import { loadConfig, createRouter } from './lib/profiles.mjs';
import { createReviewer, maxAttempts } from './lib/review.mjs';
import { createWorkflow } from './lib/workflow.mjs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
const profile = { type: 'string', description: 'Named subscription from agent_status. Omit for the configured default. Never send credentials.' };

const tools = [
  {
    name: 'agent_delegate',
    description: 'Delegate a simple one-off text task to an authorized model profile. For the staged development process use agent_workflow_start. Sends the task and selected files to that provider. Never send secrets or unauthorized data. Independently verify the result before using it. Revise using the same taskId.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['task'], properties: {
      profile,
      task: { type: 'string', minLength: 1, maxLength: 12000, description: 'Self-contained task, constraints and acceptance criteria, without chat history.' },
      project: { type: 'string', description: 'Exact absolute project root authorized for this profile. Required with files unless defaultProject is set.' },
      files: { type: 'array', maxItems: 160, items: { type: 'string' }, description: 'Explicit UTF-8 project-relative file names. No glob, secrets or hidden paths. Up to 768 KiB encoded per call.' },
      mode: { type: 'string', enum: ['report', 'draft', 'patch'], description: 'report (default) returns findings. draft returns one complete file, patch a proposed git diff. Long output and drafts go to temporary files for local review.' }
    } },
    annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: true, idempotentHint: false }
  },
  {
    name: 'agent_revise',
    description: 'Correct a specific failed check on the original profile using the same taskId and input snapshot. Up to two corrections. Stop on unchanged results or failure. No project writes.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['taskId', 'feedback'], properties: {
      taskId: { type: 'string', description: 'Task ID from agent_delegate in this MCP session.' },
      feedback: { type: 'string', minLength: 1, maxLength: 4000, description: 'Failed criterion, concise sanitized evidence, and expected correction. No new materials or private context.' }
    } },
    annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: true, idempotentHint: false }
  },
  {
    name: 'agent_status',
    description: 'List subscription names and check local readiness. live=true sends a small billable arithmetic challenge to the selected profile.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { profile, live: { type: 'boolean', default: false } } },
    annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: true, idempotentHint: false }
  },
  {
    name: 'agent_workflow_start',
    description: 'Start the optional development workflow. The main agent performs client stages and owns file edits, commands, verification and acceptance. The worker only runs declared worker stages with the selected profile. Use agent_workflow_step to advance.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['task'], properties: {
      task: { type: 'string', minLength: 1, maxLength: 12000, description: 'Self-contained task and acceptance context. The input snapshot is fixed for the run.' },
      workflow: { type: 'string', enum: ['development'], default: 'development', description: 'Workflow definition. Version 2.1.0 supports development.' },
      profile: { type: 'string', description: 'Worker subscription locked for the whole run. Omit for defaultProfile.' },
      project: { type: 'string', description: 'Exact absolute project root authorized for this profile when files are supplied.' },
      files: { type: 'array', maxItems: 160, items: { type: 'string' }, description: 'Explicit UTF-8 project-relative files captured once at start. Up to 768 KiB encoded.' }
    } },
    annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: false, idempotentHint: false }
  },
  {
    name: 'agent_workflow_step',
    description: 'Advance an active workflow. At a client stage, submit verdict and the required artifact or feedback. At a worker stage, call with only runId to execute that stage once. A failed worker attempt consumes one of three stage attempts.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['runId'], properties: {
      runId: { type: 'string', minLength: 1, maxLength: 64, description: 'Run ID returned by agent_workflow_start.' },
      verdict: { type: 'string', maxLength: 64, description: 'Client-stage decision shown in the current stage verdicts. Omit to use defaultVerdict. Rejected on worker stages.' },
      artifact: { type: 'string', maxLength: 262144, description: 'Client-stage evidence or artifact. Required by brief, alignment, verification and integration stages. Rejected on worker stages.' },
      feedback: { type: 'string', maxLength: 4000, description: 'Review or repair instruction. Required for every non-passing client verdict. Rejected on worker stages.' }
    } },
    annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: true, idempotentHint: false }
  },
  {
    name: 'agent_workflow_status',
    description: 'Inspect one workflow run or list recent runs. Returns stage, owner, allowed verdicts, attempts, artifact summaries and transition summaries. Does not send model requests.',
    inputSchema: { type: 'object', additionalProperties: false, properties: {
      runId: { type: 'string', maxLength: 64, description: 'Omit to list recent run summaries in this MCP process.' }
    } },
    annotations: { destructiveHint: false, readOnlyHint: true, openWorldHint: false, idempotentHint: true }
  },
  {
    name: 'agent_workflow_cancel',
    description: 'Cancel an idle workflow run. Use MCP notifications/cancelled to abort a worker call already in progress.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['runId'], properties: {
      runId: { type: 'string', minLength: 1, maxLength: 64, description: 'Run ID to close without further model calls.' }
    } },
    annotations: { destructiveHint: false, readOnlyHint: false, openWorldHint: false, idempotentHint: true }
  }
];

const command = process.argv[2];
const shim = command?.startsWith('--') ? undefined : command;
let config;
try { config = loadConfig(); }
catch (err) { console.error(err.message); process.exit(1); }

const router = createRouter(config, shim);
const reviewer = createReviewer({ run: router.run, deliver });
const workflow = createWorkflow({ router, deliver });
const active = new Map();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');

const legacyTools = { dsh_delegate: 'agent_delegate', dsh_revise: 'agent_revise', dsh_status: 'agent_status' };

async function call(name, input, signal) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('参数必须是对象。');
  const tool = tools.find(t => t.name === name);
  if (!tool || Object.keys(input).some(key => !Object.hasOwn(tool.inputSchema.properties, key)))
    throw Error('未知工具或参数。');
  if (name === 'agent_revise') return reviewer.revise(input.taskId, input.feedback, signal);
  if (name === 'agent_workflow_start') { signal?.throwIfAborted(); return workflow.start(input); }
  if (name === 'agent_workflow_step') return workflow.step(input.runId, input, signal);
  if (name === 'agent_workflow_status') return workflow.status(input.runId);
  if (name === 'agent_workflow_cancel') return workflow.cancel(input.runId);
  if (name === 'agent_status') {
    if ('live' in input && typeof input.live !== 'boolean') throw Error('live 必须是布尔值。');
    const status = { version, maxAttempts, ...router.status(input.profile), live: 'untested' };
    if (!input.live) return status;
    const a = randomInt(111, 900), b = randomInt(11, 99);
    const job = router.prepare({ profile: status.profile, task: '联网自检，只输出 ' + a + ' + ' + b + ' 的十进制计算结果，不加单位、标点或说明。' });
    const response = await router.run(job, signal, 90000);
    if (response.text.trim() !== String(a + b)) throw Error('收到模型答复，但未通过随机算术校验。');
    return { ...status, live: 'passed', usage: response.usage, elapsedMs: response.elapsedMs };
  }
  const job = router.prepare(input);
  if (command === '--job') return deliver(job, await router.run(job, signal));
  return reviewer.start(job, signal);
}

function describe(error) {
  if (error?.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') return '文件不是有效 UTF-8，未发送。';
  if (error?.code) return '本地操作失败（' + error.code + '），请检查文件路径与权限。';
  return error?.message || '任务失败。';
}

const protocol = '2025-11-25';
let phase = 'new';
async function dispatch(msg) {
  const { method, id, params } = msg;
  const error = (code, message) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  const result = value => send({ jsonrpc: '2.0', id, result: value });
  if (msg.jsonrpc !== '2.0' || typeof method !== 'string' ||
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
      capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'agent-delegate-mcp', version }
    });
  }
  if (method === 'ping') return result({});
  if (phase !== 'ready') return error(-32002, 'Not initialized');
  if (method === 'tools/list') return result({ tools });
  if (method !== 'tools/call') return error(-32601, 'Method not found');
  const toolName = Object.hasOwn(legacyTools, params?.name) ? legacyTools[params.name] : params?.name;
  if (!tools.some(t => t.name === toolName)) return error(-32602, 'Unknown tool');
  const reply = (text, isError = false) => result({ content: [{ type: 'text', text }], isError });
  if (active.size) return reply('已有任务在运行，请等待完成再分派。', true);
  const controller = new AbortController();
  active.set(id, controller);
  try {
    const data = await call(toolName, params.arguments ?? {}, controller.signal);
    if (!controller.signal.aborted) reply(JSON.stringify(data));
  } catch (err) {
    if (!controller.signal.aborted) reply(describe(err), true);
  } finally { active.delete(id); }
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
  } catch (err) {
    console.error(err instanceof SyntaxError ? '请输入合法的 JSON 参数。' : describe(err));
    process.exitCode = 1;
  }
} else if (command?.startsWith('--')) {
  console.error('Usage: node server.mjs [--check [profile] | --live [profile] | --job]');
  process.exitCode = 1;
} else {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', line => {
    let msg;
    try { msg = JSON.parse(line); }
    catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    void dispatch(msg || {});
  });
  const stop = () => { for (const job of active.values()) job.abort(); };
  lines.on('close', stop);
  function close() { stop(); lines.close(); process.stdin.destroy(); }
  process.stdout.on('error', close);
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
}
