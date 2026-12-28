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

function failure(code) {
  const tag = /^[A-Z0-9_]{2,45}$/.test(code) ? code : 'DSH_ERROR';
  if (/AUTH|CREDENTIAL|LOGIN|UNAUTHORIZED|FORBIDDEN|SIGN_IN/.test(tag)) return new Error(tag + '：请在 Harness 桌面端重新登录并运行联网自检。');
  if (/TRANSPORT|NETWORK|TIMEOUT|CONNECT/.test(tag)) return new Error(tag + '：无法连接 DeepSeek，检查网络或当前沙箱限制。');
  if (/BALANCE|PAYMENT|QUOTA|RATE_LIMIT/.test(tag)) return new Error(tag + '：请检查 DeepSeek 额度或限流情况。');
  if (tag === 'OUTPUT_TRUNCATED') return new Error(tag + '：Harness 输出被截断，已丢弃不完整结果。');
  if (tag === 'MISSING_FINAL') return new Error(tag + '：Harness 事件流没有最终答复。');
  if (tag === 'EMPTY_FINAL') return new Error(tag + '：Harness 最终答复为空。');
  return new Error(tag + '：Harness 没有正常交付，请运行自检。');
}

export function parseRun(stdout, exitCode) {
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
        if (Number.isSafeInteger(e.usage[k])) usage[k] = (usage[k] || 0) + e.usage[k];
    }
    if (e.type === 'final') final = e;
  }
  if (error || final?.reason?.error?.code) throw failure(final?.reason?.error?.code || error);
  if (!final) throw failure('MISSING_FINAL');
  if (final.truncated) throw failure('OUTPUT_TRUNCATED');
  if (exitCode !== 0 || !id || final.sessionId !== id || final.reason?.kind !== 'completed')
    throw failure('INCOMPLETE');
  if (typeof final.text !== 'string' || !final.text.trim()) throw failure('EMPTY_FINAL');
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
    for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA',
                       'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'USERNAME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'])
      if (process.env[key]) env[key] = process.env[key];
    Object.assign(env, { ELECTRON_RUN_AS_NODE: '1', DSH_HOME: dir, CODEX_DSH_STORE: storePath,
      AGENT_DELEGATE_MODEL: profile.model,
      AGENT_DELEGATE_OUTPUT_LIMIT: job.mode === 'report' ? '8192' : '32768' });
    const args = ['--expose-internals', cli, '--profile', 'headless', '--patch', join(here, 'worker.yml'),
      '--permission-mode', 'read-only', '--approval-policy', 'never', '--json', '-'];
    const run = await new Promise((accept, reject) => {
      signal?.throwIfAborted();
      const child = spawn(exe, args, { cwd: dir, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
      const chunks = [];
      let length = 0, stopped;
      const stop = () => { stopped = signal?.aborted ? '已取消任务。' : '任务超时或输出超限。'; child.kill(); };
      const timer = setTimeout(stop, timeoutMs);
      signal?.addEventListener('abort', stop, { once: true });
      child.stdin.on('error', () => {}); // Early exits are handled by close.
      child.on('error', () => { stopped = '无法启动 DeepSeek Harness。'; });
      child.stdout.on('data', b => {
        length += b.length;
        if (length > 4 * 1024 * 1024) stop();
        else chunks.push(b);
      });
      child.once('close', code => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
        if (stopped) return reject(new Error(stopped));
        try { accept(parseRun(Buffer.concat(chunks).toString('utf8'), code)); } catch (err) { reject(err); }
      });
      child.stdin.end(job.prompt, 'utf8');
    });
    return { ...run, elapsedMs: Date.now() - start };
  } finally {
    if (dirname(dir) === resolve(tmpdir()) && basename(dir).startsWith('agent-delegate-dsh-'))
      rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 125 });
  }
}
