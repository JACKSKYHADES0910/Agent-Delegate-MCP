import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const storePath = join(process.env.DSH_HOME || join(homedir(), '.dsh'), '.credentials.yaml');

// Mirror Desktop's installed dsh.cmd without cmd.exe interpolation or an orphaned shell.
export function desktop(pathOverride) {
  const folders = (process.env.PATH || '').split(';').map(p => p.replace(/^"|"$/g, ''));
  const shim = pathOverride || folders.filter(isAbsolute).map(p => join(p, 'dsh.cmd')).find(existsSync);
  if (!shim || !isAbsolute(shim) || !existsSync(shim)) throw new Error('找不到 dsh.cmd，请在 DeepSeek Harness 桌面端安装 dsh 命令。');
  const base = resolve(dirname(shim), '../../../..');
  const exe = join(base, 'DeepSeek Harness.exe');
  const cli = join(base, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  if (!existsSync(exe) || !existsSync(join(base, 'resources', 'app.asar')) || !readFileSync(shim, 'utf8').includes('dsh-desktop-host'))
    throw new Error('需要官方 DeepSeek Harness Desktop 的 dsh.cmd，请重新安装桌面端命令。');
  return { exe, cli, shim };
}

function failure(code, usage, limit) {
  const messages = {
    OUTPUT_LIMIT: '已达到输出上限，丢弃不完整结果，请由主 Agent 接管或缩小补丁范围。',
    OUTPUT_TRUNCATED: 'Harness 输出被截断，已丢弃不完整结果。',
    RESPONSE_TOO_LARGE: 'Harness 事件流超过 4 MiB，已停止。',
    TIMEOUT: 'Harness 任务超时，已停止。',
    CANCELLED: '已取消任务。',
    HARNESS_START: '无法启动 DeepSeek Harness。',
    HARNESS_EXIT: 'Harness 进程异常退出。',
    SESSION_MISMATCH: 'Harness 会话标识缺失或不匹配。',
    MISSING_FINAL: 'Harness 事件流没有最终答复。',
    EMPTY_FINAL: 'Harness 最终答复为空。',
    INCOMPLETE: 'Harness 未确认正常完成，具体原因未知。请核对用量并接管。'
  };
  let tag = typeof code === 'string' && /^[A-Z0-9_]{2,45}$/.test(code) ? code : 'DSH_ERROR';
  let message;
  if (Object.hasOwn(messages, tag)) message = messages[tag];
  else if (/AUTH|CREDENTIAL|LOGIN|UNAUTHORIZED|FORBIDDEN|SIGN_IN/.test(tag)) message = '请检查 Harness 桌面端登录状态。';
  else if (/TRANSPORT|NETWORK|CONNECT/.test(tag)) message = '无法连接 DeepSeek，检查网络或当前沙箱限制。';
  else if (/BALANCE|PAYMENT|QUOTA|RATE_LIMIT/.test(tag)) message = '请检查 DeepSeek 额度或限流情况。';
  else { tag = 'DSH_ERROR'; message = 'Harness 没有正常交付。'; }
  if (usage?.outputTokens !== undefined) message += ' 已报告输出 ' + usage.outputTokens + ' tokens。';
  if (limit) message += ' 请求输出上限 ' + limit + ' tokens。';
  return Object.assign(Error(tag + '：' + message), { code: tag, usage });
}

export function parseRun(stdout, exitCode, limit) {
  const lines = stdout.trim().split(/\r?\n/);
  let id, final, error, usage;
  for (const line of lines) {
    let e;
    try { e = JSON.parse(line); } catch { throw new Error('Harness 事件流损坏。'); }
    if (final || e.type === 'tool_call' || e.type === 'tool_result') throw new Error('收到非预期事件，放弃结果。');
    if (e.type === 'session') {
      if (id || typeof e.sessionId !== 'string' || !e.sessionId) throw Error('Harness 会话标识无效。');
      id = e.sessionId;
    }
    if (e.type === 'error') error = e.code || 'DSH_ERROR';
    if (e.type === 'status' && e.phase === 'step_end' && e.usage) {
      usage ??= {};
      for (const k of ['inputTokens', 'outputTokens', 'totalTokens'])
        if (Number.isSafeInteger(e.usage[k]) && e.usage[k] >= 0) usage[k] = (usage[k] || 0) + e.usage[k];
    }
    if (e.type === 'final') final = e;
  }
  const failed = code => failure(code, usage, limit);
  if (error || final?.reason?.error?.code) throw failed(final?.reason?.error?.code || error);
  if (!final) throw failed('MISSING_FINAL');
  if (!id || final.sessionId !== id) throw failed('SESSION_MISMATCH');
  if (final.truncated) throw failed('OUTPUT_TRUNCATED');
  if (['max-tokens', 'max_tokens', 'length'].includes(final.reason?.kind)) throw failed('OUTPUT_LIMIT');
  if (final.reason?.kind !== 'completed') throw failed('INCOMPLETE');
  if (exitCode !== 0) throw failed('HARNESS_EXIT');
  if (typeof final.text !== 'string' || !final.text.trim()) throw failed('EMPTY_FINAL');
  return { text: final.text, usage };
}

export const harness = {
  fields: ['dshCmd'],
  validate(profile) {
    if (profile.dshCmd !== undefined &&
        (typeof profile.dshCmd !== 'string' || !isAbsolute(profile.dshCmd) || /^[/\\]{2}/.test(profile.dshCmd)))
      throw Error('dshCmd 必须是本地 dsh.cmd 的绝对路径。');
  },
  status(profile, { shim }) {
    let installed = false;
    try { desktop(profile.dshCmd || shim); installed = true; } catch { /* Report the missing dependency offline. */ }
    const loginFilePresent = existsSync(storePath);
    return { provider: 'deepseek-account', desktop: installed, loginFilePresent, ready: installed && loginFilePresent };
  },
  run: runHarness
};

async function runHarness(job, profile, { shim, signal, timeoutMs = 360000 } = {}) {
  const { exe, cli } = desktop(profile.dshCmd || shim);
  if (!existsSync(storePath)) throw failure('MISSING_CREDENTIAL');
  const dir = mkdtempSync(join(tmpdir(), 'agent-delegate-dsh-'));
  const start = Date.now();
  try {
    const env = {};
    for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'USERPROFILE', 'HOME', 'APPDATA',
                       'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'USERNAME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'])
      if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', DSH_HOME: dir, CODEX_DSH_STORE: storePath,
      TEMP: dir, TMP: dir, TMPDIR: dir,
      AGENT_DELEGATE_MODEL: profile.model,
      AGENT_DELEGATE_OUTPUT_LIMIT: job.mode === 'report' ? '8192' : '32768' });
    const args = ['--expose-internals', cli, '--profile', 'headless', '--patch', join(here, 'worker.yml'),
      '--permission-mode', 'read-only', '--approval-policy', 'never', '--json', '-'];
    const run = await new Promise((accept, reject) => {
      signal?.throwIfAborted();
      const child = spawn(exe, args, { cwd: dir, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
      const chunks = [];
      let length = 0, stopped;
      const stop = code => {
        if (stopped) return;
        stopped = code;
        child.kill();
      };
      const abort = () => stop('CANCELLED');
      const timer = setTimeout(() => stop('TIMEOUT'), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      child.stdin.on('error', () => {}); // Early exits are handled by close.
      child.on('error', () => { stopped ??= 'HARNESS_START'; });
      child.stdout.on('data', b => {
        length += b.length;
        if (length > 4 * 1024 * 1024) stop('RESPONSE_TOO_LARGE');
        else chunks.push(b);
      });
      child.once('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        const limit = Number(env.AGENT_DELEGATE_OUTPUT_LIMIT);
        if (stopped) return reject(failure(stopped, undefined, limit));
        try { accept(parseRun(Buffer.concat(chunks).toString('utf8'), code, limit)); } catch (err) { reject(err); }
      });
      child.stdin.end(job.prompt, 'utf8');
    });
    return { ...run, elapsedMs: Date.now() - start };
  } catch (error) {
    error.elapsedMs = Date.now() - start;
    throw error;
  } finally {
    if (dirname(dir) === resolve(tmpdir()) && basename(dir).startsWith('agent-delegate-dsh-'))
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 125 });
  }
}
