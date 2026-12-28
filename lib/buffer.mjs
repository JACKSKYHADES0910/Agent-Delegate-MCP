import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync
} from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { assertSafeText } from './materials.mjs';

export const bufferLimits = Object.freeze({
  maxEntryBytes: 256 * 1024,
  maxSessionBytes: 2 * 1024 * 1024,
  maxEntries: 200,
  maxPlanItems: 100,
  maxPlanBytes: 64 * 1024,
  maxReportBytes: 64 * 1024,
  maxReports: 20,
  reportRetentionMs: 30 * 24 * 60 * 60_000,
  defaultTtlMs: 24 * 60 * 60_000,
  maxContextBytes: 128 * 1024
});

export const planStatusIcons = Object.freeze({
  completed: '✅',
  pending: '⏳',
  in_progress: '🔄',
  review: '👀',
  blocked: '⚠️',
  failed: '❌',
  skipped: '⏭️'
});

const statusLabels = Object.freeze({
  completed: '已完成',
  pending: '待处理',
  in_progress: '进行中',
  review: '待验收',
  blocked: '已阻塞',
  skipped: '已跳过',
  accepted: '已验收',
  main_takeover: '主 Agent 接管',
  awaiting_main: '待验收',
  cancelled: '已取消',
  failed: '失败',
  interrupted: '已中断',
  expired: '已过期'
});

const owners = new Set(['main', 'worker', 'both']);
const actors = new Set(['main', 'worker', 'system']);
const visibilities = new Set(['shared', 'assignment', 'main']);
const planStatuses = new Set(Object.keys(planStatusIcons));
const finalStatuses = new Set(['completed', 'cancelled', 'failed', 'interrupted', 'expired']);
const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const entryIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const kindPattern = /^[a-z][a-z0-9_-]{0,39}$/;

const sha256 = value => createHash('sha256').update(value).digest('hex');
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const cmpPath = value => process.platform === 'win32' ? value.toLowerCase() : value;

function samePath(left, right) {
  return !!left && !!right && cmpPath(resolve(left)) === cmpPath(resolve(right));
}

function isInside(parent, child) {
  const rel = relative(parent, child);
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function canonicalExisting(path, label) {
  let info;
  try { info = lstatSync(path); } catch { throw Error(label + ' 不存在。'); }
  if (info.isSymbolicLink()) throw Error(label + ' 不能是符号链接或目录联接。');
  if (!info.isDirectory()) throw Error(label + ' 必须是目录。');
  return realpathSync.native(path);
}

function assertSafeProject(project) {
  if (typeof project !== 'string' || !project || !isAbsolute(project) || /^[/\\]{2}/.test(project) || project.includes('\0'))
    throw Error('Work Buffer 需要本地绝对项目路径。');
  const root = canonicalExisting(project, '项目根目录');
  const home = canonicalExisting(homedir(), '用户主目录');
  if (parse(root).root === root || samePath(root, home)) throw Error('Work Buffer 不能放在磁盘根目录或用户主目录。');
  return root;
}

function ensureSafeDirectory(parent, name) {
  const target = join(parent, name);
  if (existsSync(target)) {
    const info = lstatSync(target);
    if (info.isSymbolicLink() || !info.isDirectory()) throw Error('.agent-delegate 目录结构不安全。');
  } else mkdirSync(target, { mode: 0o700 });
  const real = realpathSync.native(target);
  if (!isInside(parent, real)) throw Error('.agent-delegate 目录越出项目。');
  return real;
}

function ensureGitExclude(projectRoot) {
  const git = join(projectRoot, '.git');
  if (!existsSync(git)) return;
  let info;
  try { info = lstatSync(git); } catch { return; }
  if (info.isSymbolicLink() || !info.isDirectory()) return;
  const realGit = realpathSync.native(git);
  if (!isInside(projectRoot, realGit)) return;
  const infoDir = ensureSafeDirectory(realGit, 'info');
  const exclude = join(infoDir, 'exclude');
  let current = '';
  if (existsSync(exclude)) {
    const excludeInfo = lstatSync(exclude);
    if (excludeInfo.isSymbolicLink() || !excludeInfo.isFile()) return;
    current = readFileSync(exclude, 'utf8');
  }
  if (!current.split(/\r?\n/).includes('.agent-delegate/')) {
    const next = (current && !current.endsWith('\n') ? current + '\n' : current) + '.agent-delegate/\n';
    writeAtomic(exclude, next);
  }
}

function ensureRoots(projectRoot) {
  const delegate = ensureSafeDirectory(projectRoot, '.agent-delegate');
  const ignore = join(delegate, '.gitignore');
  if (!existsSync(ignore)) writeAtomic(ignore, '*\n');
  else {
    const info = lstatSync(ignore);
    if (info.isSymbolicLink() || !info.isFile()) throw Error('.agent-delegate/.gitignore 不安全。');
  }
  ensureGitExclude(projectRoot);
  const buffers = ensureSafeDirectory(delegate, 'buffer');
  const reports = ensureSafeDirectory(delegate, 'reports');
  const cleanup = ensureSafeDirectory(delegate, 'cleanup');
  return { delegate, buffers, reports, cleanup };
}

function writeAtomic(file, content, mode = 0o600) {
  const temp = join(dirname(file), '.' + basename(file) + '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temp, content, { encoding: 'utf8', mode, flag: 'wx' });
    renameSync(temp, file);
    try { chmodSync(file, mode); } catch { /* Windows ACLs remain authoritative. */ }
  } finally {
    if (existsSync(temp)) rmSync(temp, { force: true });
  }
}

function writeJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

function readJson(file) {
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > bufferLimits.maxSessionBytes) throw Error();
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  }
  catch { throw Error('Work Buffer 元数据损坏。'); }
}

function localIdentity() {
  const { uid, username } = userInfo();
  return sha256(JSON.stringify([hostname(), uid, username, homedir()]));
}

function ownerName() {
  return 'owner-' + process.pid + '-' + randomUUID();
}

function nextOwnerClaim(dir) {
  const names = new Set(readdirSync(dir).filter(name => name.startsWith('owner-')));
  const base = [...names].find(name => /^owner-[1-9]\d{0,9}-[0-9a-f-]{36}$/.test(name));
  if (!base || !lstatSync(join(dir, base)).isFile())
    throw Error('Work Buffer 所有权记录无效。');
  for (let i = 1; i < names.size; i++) {
    if (!names.has(base + '.' + i)) throw Error('Work Buffer 所有权记录不连续。');
  }
  const pid = names.size === 1 ? Number(base.split('-')[1])
    : readJson(join(dir, base + '.' + (names.size - 1))).pid;
  if (!Number.isSafeInteger(pid) || pid < 1 || pid > 0x7fffffff) throw Error('Work Buffer 所有权记录无效。');
  try { process.kill(pid, 0); }
  catch (error) { if (error.code === 'ESRCH') return base + '.' + names.size; }
  throw Error('Work Buffer 仍由其他进程占用或无法确认其已退出。');
}

function removeSessionFiles(dir) {
  const known = /^(?:manifest\.json|recovery\.json|plan\.(?:json|md)|events\.jsonl|owner-\d+-[a-f0-9-]{36}(?:\.[1-9]\d*)?|agent-delegate-[a-f0-9-]{36}\.(?:diff|txt))$/;
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    const info = lstatSync(file);
    if (name === 'entries' && info.isDirectory()) {
      for (const child of readdirSync(file)) {
        if (!/^\d{6}-[a-f0-9-]{36}\.json$/.test(child) || !lstatSync(join(file, child)).isFile())
          throw Error('条目目录包含未知文件，请人工检查。');
      }
    } else if (!known.test(name) || !info.isFile()) throw Error('缓存目录包含未知文件，请人工检查。');
  }
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 75 });
}

function assertSessionId(sessionId) {
  if (typeof sessionId !== 'string' || !sessionIdPattern.test(sessionId))
    throw Error('需要有效的 sessionId。');
}

function assertEntryId(entryId) {
  if (typeof entryId !== 'string' || !entryIdPattern.test(entryId))
    throw Error('需要有效的 entryId。');
}

function textField(value, name, { min = 1, max = 4000, maxBytes, required = true } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.length < min || (required && !value.trim()))
    throw Error(`${name} 必须是 ${min} 至 ${max} 字符的文本。`);
  assertSafeText(value);
  if (maxBytes !== undefined && Buffer.byteLength(value) > maxBytes)
    throw Error(`${name} 超过 ${Math.floor(maxBytes / 1024)} KiB 上限。`);
  if (value.length > max)
    throw Error(`${name} 必须是 ${min} 至 ${max} 字符的文本。`);
  return value;
}

function publicManifest(session) {
  const m = session.manifest;
  return {
    schemaVersion: m.schemaVersion,
    sessionId: m.sessionId,
    title: m.title,
    status: m.status,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    expiresAt: m.expiresAt,
    bytes: m.bytes,
    pinnedBytes: m.pinnedBytes,
    entryCount: m.entryCount,
    planRevision: m.planRevision,
    relativeBufferDir: `.agent-delegate/buffer/${m.sessionId}`
  };
}

function publicEntry(entry) {
  const { content, relativePath, ...meta } = entry;
  return meta;
}

function renderPlan(plan, embedded = false) {
  if (!plan) return '';
  const lines = [
    (embedded ? '### ' : '# ') + plan.title + '（第 ' + plan.revision + ' 版）',
    '',
    '| 状态 | 计划项 | 负责方 | 分派 | 验收条件 | 证据 | 备注 |',
    '| --- | --- | --- | --- | --- | --- | --- |'
  ];
  const ownerText = { main: '主 Agent', worker: 'Worker', both: '主 Agent + Worker' };
  const cell = value => String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
  for (const item of plan.items) {
    const cells = [planStatusIcons[item.status] + ' ' + statusLabels[item.status], item.title, ownerText[item.owner],
      item.assignmentIds.join(', '), item.acceptance, item.evidenceRefs.join(', '), item.note];
    lines.push('| ' + cells.map(cell).join(' | ') + ' |');
  }
  return lines.join('\n') + '\n';
}

function normalizePlan(input) {
  if (!isObject(input)) throw Error('计划表必须是对象。');
  const allowed = new Set(['title', 'items', 'expectedRevision']);
  if (Object.keys(input).some(key => !allowed.has(key))) throw Error('计划表包含未知字段。');
  const title = textField(input.title ?? '本次任务计划', '计划表标题', { max: 200 });
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > bufferLimits.maxPlanItems)
    throw Error('计划表需要 1 至 100 个项目。');
  const ids = new Set();
  const items = input.items.map((raw, index) => {
    if (!isObject(raw)) throw Error(`计划项 ${index + 1} 必须是对象。`);
    const fields = new Set(['id', 'title', 'owner', 'acceptance', 'status', 'assignmentIds', 'evidenceRefs', 'note']);
    if (Object.keys(raw).some(key => !fields.has(key))) throw Error(`计划项 ${index + 1} 包含未知字段。`);
    const id = textField(raw.id, '计划项 id', { max: 32 });
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id) || ids.has(id)) throw Error('计划项 id 无效或重复。');
    ids.add(id);
    if (!owners.has(raw.owner)) throw Error('计划项 owner 无效。');
    if (!planStatuses.has(raw.status)) throw Error('计划项 status 无效。');
    const list = (value, name) => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.length > 16 || new Set(value).size !== value.length ||
          !value.every(item => typeof item === 'string' && item.length >= 1 && item.length <= 64))
        throw Error(name + ' 必须是 16 个以内的不重复字符串。');
      for (const ref of value) assertSafeText(ref);
      return [...value];
    };
    return {
      id,
      title: textField(raw.title, '计划项标题', { max: 200 }),
      owner: raw.owner,
      acceptance: textField(raw.acceptance, '验收条件', { max: 1000 }),
      status: raw.status,
      assignmentIds: list(raw.assignmentIds, 'assignmentIds'),
      evidenceRefs: list(raw.evidenceRefs, 'evidenceRefs'),
      note: textField(raw.note ?? '', '计划备注', { min: 0, max: 1000, required: false })
    };
  });
  let expectedRevision;
  if (input.expectedRevision !== undefined) {
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)
      throw Error('expectedRevision 必须是非负整数。');
    expectedRevision = input.expectedRevision;
  }
  return { title, items, expectedRevision };
}

function preparePlan(sessionId, input, currentRevision, updatedAt) {
  const normalized = normalizePlan(input);
  if (normalized.expectedRevision !== undefined && normalized.expectedRevision !== currentRevision)
    throw Error(`计划表修订号冲突：当前为 ${currentRevision}。`);
  const plan = {
    sessionId,
    revision: currentRevision + 1,
    title: normalized.title,
    items: normalized.items,
    updatedAt
  };
  const markdown = renderPlan(plan);
  const bytes = Buffer.byteLength(JSON.stringify(plan)) + Buffer.byteLength(markdown);
  if (bytes > bufferLimits.maxPlanBytes) throw Error('计划表超过 64 KiB 上限，请精简。');
  return { plan, markdown, bytes };
}

function redactReportText(value, { project, projectRoot }) {
  let text = String(value);
  const escape = part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // On Windows the caller can supply an 8.3 alias while realpath returns the long name.
  const spellings = new Set([project, resolve(project), projectRoot]);
  for (const root of [...spellings].sort((a, b) => b.length - a.length)) {
    const pattern = process.platform === 'win32'
      ? root.split(/[\\/]+/).map(escape).join('[\\\\/]+') : escape(root);
    text = text.replace(new RegExp(pattern, process.platform === 'win32' ? 'gi' : 'g'), '<project>');
  }
  text = text.replace(/\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s`'"<>]+/gi, '<user-home>');
  text = text.replace(/(^|[\s`'"(])\/(?:Users|home)\/[^/\s`'"<>]+/g, '$1<user-home>');
  return text;
}

function markdownBullets(value) {
  const clean = value.trim();
  if (!clean) return '- 无';
  return clean.split(/\r?\n/).map(line => line.startsWith('- ') ? line : '- ' + line).join('\n');
}

function formatJob(job) {
  if (!isObject(job)) return '- Worker 记录无效';
  const state = statusLabels[job.reviewState] ?? statusLabels[job.status] ?? job.status ?? '未知';
  const bits = [job.assignmentId ?? job.id ?? job.jobId ?? '任务', state];
  const route = job.route ?? job;
  if (route.model) bits.push(route.model);
  if (job.attempt > 1) bits.push('尝试 ' + job.attempt + ' 次');
  if (job.rounds !== undefined) bits.push('调用 ' + job.rounds + ' 轮');
  if (job.usage?.totalTokens !== undefined) bits.push(job.usage.totalTokens + ' tokens');
  if (job.elapsedMs !== undefined) bits.push((job.elapsedMs / 1000).toFixed(1) + ' 秒');
  let line = '- ' + bits.join(' · ');
  if (typeof job.resultSummary === 'string' && job.resultSummary.trim()) line += ' · ' + job.resultSummary.trim().slice(0, 240);
  if (typeof job.error === 'string' && job.error.trim()) line += ' · error=' + job.error.trim().slice(0, 200);
  return line;
}

function formatCapabilities(audit) {
  if (!Array.isArray(audit) || !audit.length) return '- 未处理外部能力请求。';
  const decisions = { approve: '已批准', deny: '已拒绝', takeover: '主 Agent 接管' };
  return audit.map(item => {
    if (!isObject(item)) return '- 能力记录无效';
    return `- ${item.capabilityId ?? item.id ?? '能力'} · ${item.kind ?? '未知'} · ${decisions[item.decision] ?? item.decision ?? '已记录'}`;
  }).join('\n');
}

export function createBufferStore({
  now = Date.now,
  ttlMs = bufferLimits.defaultTtlMs,
  maxSessions = 8
} = {}) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) throw Error('ttlMs 必须是正整数。');
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1) throw Error('maxSessions 必须是正整数。');
  const sessions = new Map();

  function current(sessionId) {
    assertSessionId(sessionId);
    const session = sessions.get(sessionId);
    if (!session) throw Error('Work Buffer 会话不存在、已结束或 MCP 进程已重启。');
    if (!samePath(canonicalExisting(session.projectRoot, '项目根目录'), session.projectRoot))
      throw Error('Work Buffer 项目目录被替换。');
    const info = lstatSync(session.dir);
    const realDir = info.isSymbolicLink() || !info.isDirectory() ? null : realpathSync.native(session.dir);
    const roots = ensureRoots(session.projectRoot);
    if (!realDir || !samePath(realDir, session.dir) || !isInside(roots.buffers, realDir) ||
        (session.owner && !lstatSync(join(realDir, session.owner)).isFile()))
      throw Error('Work Buffer 会话目录被替换或越出项目。');
    return session;
  }

  function touch(session) {
    const updatedAt = now();
    const next = { ...session.manifest, updatedAt, expiresAt: updatedAt + session.ttlMs };
    writeJson(join(session.dir, 'manifest.json'), next);
    session.manifest = next;
  }

  function entriesDir(session) {
    const dir = join(session.dir, 'entries');
    const info = lstatSync(dir);
    const realDir = info.isSymbolicLink() || !info.isDirectory() ? null : realpathSync.native(dir);
    if (!realDir || !isInside(session.dir, realDir)) throw Error('Work Buffer 条目目录不安全。');
    return realDir;
  }

  function entryFiles(session) {
    const dir = entriesDir(session);
    if (!existsSync(dir)) return [];
    const names = readdirSync(dir).filter(name => name.endsWith('.json')).sort();
    if (names.length > bufferLimits.maxEntries) throw Error('Work Buffer 条目数量异常。');
    return names;
  }

  function readEntry(session, name) {
    const entry = readJson(join(entriesDir(session), name));
    if (entry.sessionId !== session.manifest.sessionId) throw Error('Work Buffer 条目归属异常。');
    if (typeof entry.content !== 'string' || entry.bytes !== Buffer.byteLength(entry.content) ||
        entry.bytes > bufferLimits.maxEntryBytes || entry.digest !== sha256(entry.content))
      throw Error('Work Buffer 条目校验失败。');
    return entry;
  }

  function loadEntries(session, withContent = false) {
    const entries = [];
    let bytes = 0;
    for (const name of entryFiles(session)) {
      const entry = readEntry(session, name);
      bytes += entry.bytes;
      if (bytes > bufferLimits.maxSessionBytes) throw Error('Work Buffer 条目超限。');
      entries.push({ ...entry, relativePath: `.agent-delegate/buffer/${session.manifest.sessionId}/entries/${name}` });
    }
    return withContent ? entries : entries.map(publicEntry);
  }

  function findEntry(session, entryId) {
    assertEntryId(entryId);
    const match = entryFiles(session).find(name => name.endsWith('-' + entryId + '.json'));
    if (!match) throw Error('Work Buffer 条目不存在。');
    const entry = readEntry(session, match);
    if (entry.id !== entryId) throw Error('Work Buffer 条目归属异常。');
    return { entry, relativePath: `.agent-delegate/buffer/${session.manifest.sessionId}/entries/${match}` };
  }

  function getPlanInternal(session) {
    const file = join(session.dir, 'plan.json');
    if (!existsSync(file)) return null;
    const info = lstatSync(file);
    if (info.isSymbolicLink() || !info.isFile()) throw Error('计划表文件类型不安全。');
    const plan = readJson(file);
    return { ...plan, markdown: renderPlan(plan) };
  }

  function pruneReports(roots) {
    const entries = readdirSync(roots.reports)
      .filter(name => /^\d{8}-\d{6}Z-[A-Za-z0-9][A-Za-z0-9._-]{0,63}\.md$/.test(name))
      .map(name => {
        const file = join(roots.reports, name);
        let info;
        try { info = lstatSync(file); } catch { return null; }
        if (info.isSymbolicLink() || !info.isFile()) return null;
        return { file, mtimeMs: statSync(file).mtimeMs };
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const cutoff = now() - bufferLimits.reportRetentionMs;
    for (const [index, report] of entries.entries()) {
      if (index >= bufferLimits.maxReports || report.mtimeMs < cutoff) rmSync(report.file, { force: true });
    }
  }

  function retryCleanup(projectRoot, roots) {
    for (const name of readdirSync(roots.cleanup).filter(item => item.endsWith('.json'))) {
      const markerFile = join(roots.cleanup, name);
      try {
        if (!lstatSync(markerFile).isFile()) continue;
        const marker = readJson(markerFile);
        assertSessionId(marker.sessionId);
        if (name !== marker.sessionId + '.json' || sessions.has(marker.sessionId) ||
            marker.projectDigest !== sha256(projectRoot)) continue;
        const sessionDir = join(roots.buffers, marker.sessionId);
        if (existsSync(sessionDir)) {
          if (!samePath(canonicalExisting(sessionDir, '会话目录'), sessionDir)) continue;
          const manifestPath = join(sessionDir, 'manifest.json');
          if (!lstatSync(manifestPath).isFile()) continue;
          const manifest = readJson(manifestPath);
          if (manifest.sessionId !== marker.sessionId || manifest.projectDigest !== marker.projectDigest ||
              manifest.createdAt !== marker.sessionCreatedAt || !finalStatuses.has(manifest.status) ||
              (manifest.schemaVersion === 2 && manifest.identity !== localIdentity()) ||
              !/^\d{8}-\d{6}Z$/.test(manifest.reportStamp)) continue;
          const report = join(roots.reports, manifest.reportStamp + '-' + marker.sessionId + '.md');
          const info = lstatSync(report);
          if (!info.isFile() || info.nlink !== 1 || info.size > bufferLimits.maxReportBytes ||
              sha256(readFileSync(report)) !== manifest.reportDigest) continue;
          removeSessionFiles(sessionDir);
        }
        rmSync(markerFile, { force: true });
      } catch { /* Retry again on the next prune. */ }
    }
    pruneReports(roots);
  }

  function finalize(sessionId, options = {}) {
    const session = current(sessionId);
    if (!isObject(options)) throw Error('finalize 参数必须是对象。');
    const status = options.status ?? 'completed';
    if (!finalStatuses.has(status)) throw Error('任务结束状态无效。');
    const summary = textField(options.summary, '任务总结', { max: 4000 });
    const sections = isObject(options.sections) ? options.sections : {};
    const completed = textField(options.completed ?? sections.completed ?? '', '已完成内容', { min: 0, max: 16000, required: false });
    const verification = textField(options.verification ?? sections.verification ?? '', '验证结果', { min: 0, max: 16000, required: false });
    const risks = textField(options.risks ?? sections.risks ?? '', '风险与未完成项', { min: 0, max: 8000, required: false });
    const plan = getPlanInternal(session);
    const entries = loadEntries(session, true);
    const jobs = Array.isArray(options.jobs) ? options.jobs : [];
    const capabilityAudit = Array.isArray(options.capabilityAudit) ? options.capabilityAudit : [];
    const roots = ensureRoots(session.projectRoot);
    const timestamp = new Date(now()).toISOString();
    const report = [
      '# 任务记录',
      '',
      `- 状态：${planStatusIcons[status === 'completed' ? 'completed' : status === 'cancelled' || status === 'failed' ? 'failed' : 'blocked']} ${statusLabels[status]}`,
      `- 任务：${session.manifest.title}`,
      `- 生成时间：${timestamp}`,
      `- 迭代条目：${entries.length}`,
      '',
      '## 结果摘要',
      '',
      summary.trim(),
      '',
      '## 计划与验收',
      '',
      plan ? renderPlan(plan, true).trim() : '本次任务未建立计划表。',
      '',
      '## 已完成内容',
      '',
      markdownBullets(completed),
      '',
      '## 验证结果',
      '',
      markdownBullets(verification),
      '',
      '## 未完成项与风险',
      '',
      markdownBullets(risks),
      '',
      '## Worker 执行摘要',
      '',
      jobs.length ? jobs.map(formatJob).join('\n') : '- 无异步 Worker 记录。',
      '',
      '## 能力授权摘要',
      '',
      formatCapabilities(capabilityAudit),
      '',
      '> 本记录只保留计划、验收结果和必要的执行摘要。',
      ''
    ].join('\n');
    const safeReport = redactReportText(report, session);
    assertSafeText(safeReport);
    const bytes = Buffer.byteLength(safeReport);
    if (bytes > bufferLimits.maxReportBytes) throw Error('最终任务记录超过 64 KiB 上限，请精简总结或分节。');
    const stamp = timestamp.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z').replace('T', '-');
    const reportFile = join(roots.reports, `${stamp}-${sessionId}.md`);
    writeAtomic(reportFile, safeReport);
    // A cleanup marker alone is never proof that a different process finished a session.
    writeJson(join(session.dir, 'manifest.json'), {
      ...session.manifest, status, reportStamp: stamp, reportDigest: sha256(safeReport)
    });

    let cleanupPending = false;
    try {
      removeSessionFiles(session.dir);
    } catch {
      cleanupPending = true;
      writeJson(join(roots.cleanup, sessionId + '.json'), {
        sessionId, projectDigest: session.manifest.projectDigest, sessionCreatedAt: session.manifest.createdAt
      });
    }
    sessions.delete(sessionId);
    if (status === 'expired') session.onExpired?.();
    try { pruneReports(roots); } catch { /* Retry retention on the next session. */ }
    return {
      sessionId,
      status,
      summary: redactReportText(summary.trim(), session),
      reportFile,
      relativeReportPath: `.agent-delegate/reports/${basename(reportFile)}`,
      reportBytes: bytes,
      reportDigest: sha256(safeReport),
      cleanupPending,
      entriesRemoved: cleanupPending ? 0 : entries.length,
      planItems: plan?.items.length ?? 0
    };
  }

  function readSession(sessionId, entryId) {
    const session = current(sessionId);
    if (entryId !== undefined) {
      const { entry, relativePath } = findEntry(session, entryId);
      touch(session);
      return { session: publicManifest(session), entry: { ...entry, relativePath } };
    }
    const plan = getPlanInternal(session);
    const entries = loadEntries(session, false);
    touch(session);
    return { session: publicManifest(session), plan, entries };
  }

  function prune() {
    const finalized = [];
    for (const [id, session] of [...sessions]) {
      if (session.manifest.expiresAt > now()) continue;
      try {
        finalized.push(finalize(id, {
          status: 'expired',
          summary: 'Work Buffer 会话超过保留时间，未完成内容已生成过期记录并清理。'
        }));
      } catch { /* Keep an unreadable session visible for diagnostics. */ }
    }
    return finalized;
  }

  // Discovery is explicit and read-only. Never create roots, prune or trust paths from disk here.
  function recoveryRoot(project) {
    const projectRoot = assertSafeProject(project);
    const delegate = join(projectRoot, '.agent-delegate');
    const buffers = join(delegate, 'buffer');
    for (const dir of [delegate, buffers, join(delegate, 'reports')]) {
      if (!existsSync(dir)) return null;
      if (!samePath(canonicalExisting(dir, 'Work Buffer'), dir)) throw Error('Work Buffer 路径不安全。');
    }
    return { project, projectRoot, buffers, reports: join(delegate, 'reports') };
  }

  function inspect(root, sessionId, authorize) {
    assertSessionId(sessionId);
    const dir = join(root.buffers, sessionId);
    if (!samePath(canonicalExisting(dir, '会话目录'), dir)) throw Error('会话目录不安全。');
    const manifest = readJson(join(dir, 'manifest.json'));
    if (manifest.schemaVersion !== 2 || manifest.status !== 'active' || manifest.sessionId !== sessionId ||
        manifest.projectDigest !== sha256(root.projectRoot) || manifest.identity !== localIdentity() ||
        !Number.isSafeInteger(manifest.expiresAt) || manifest.expiresAt <= now() ||
        !Array.isArray(manifest.routes) || !manifest.routes.length || manifest.routes.length > 8 ||
        !authorize(manifest.routes, root.projectRoot))
      throw Error('会话已过期、未获授权或不支持安全恢复。');
    const owner = nextOwnerClaim(dir);
    if (readdirSync(root.reports).some(name => name.endsWith('-' + sessionId + '.md')))
      throw Error('会话已有报告，请先核对归档，禁止重复恢复。');
    const { state, digest } = readJson(join(dir, 'recovery.json'));
    if (state?.sessionId !== sessionId || state.createdAt !== manifest.createdAt ||
        digest !== checkpointDigest(manifest, state)) throw Error('恢复记录校验失败。');
    return { dir, owner, manifest, state, project: root.project, projectRoot: root.projectRoot };
  }

  function checkpointDigest(manifest, state) {
    return sha256(JSON.stringify([manifest.projectDigest, manifest.identity, manifest.routes, state]));
  }

  return {
    checkpoint(sessionId, state) {
      const session = current(sessionId);
      const { manifest } = session;
      const record = { ...state, sessionId, createdAt: manifest.createdAt };
      const text = JSON.stringify({ state: record, digest: checkpointDigest(manifest, record) });
      if (Buffer.byteLength(text) > bufferLimits.maxSessionBytes) throw Error('恢复记录超限。');
      assertSafeText(text);
      writeAtomic(join(session.dir, 'recovery.json'), text);
    },

    discover(project, authorize) {
      const root = recoveryRoot(project);
      const available = [];
      if (root) for (const id of readdirSync(root.buffers)) {
        try {
          const session = inspect(root, id, authorize);
          available.push({ ...publicManifest(session), kind: session.state.kind });
        } catch { /* Omit active, unreadable, legacy and unauthorized sessions. */ }
      }
      return { sessions: available };
    },

    recover(project, sessionId, authorize, restore, onExpired) {
      const root = recoveryRoot(project);
      if (!root) throw Error('项目没有可恢复的 Work Buffer。');
      if (sessions.has(sessionId) || sessions.size >= maxSessions) throw Error('会话已占用或达到容量上限。');
      const session = inspect(root, sessionId, authorize);
      const { manifest, dir, owner, state } = session;
      const entries = loadEntries(session, true);
      const plan = getPlanInternal(session);
      if (plan) {
        if (plan.sessionId !== sessionId || !Number.isSafeInteger(plan.revision) || plan.revision < 1)
          throw Error('计划表归属或修订号异常。');
        preparePlan(sessionId, { title: plan.title, items: plan.items }, plan.revision - 1, plan.updatedAt);
      }
      if ((plan?.revision ?? 0) < manifest.planRevision || entries.length < manifest.entryCount ||
          entries.some((entry, index) => entry.sequence !== index + 1 ||
            !entry.relativePath.endsWith('/' + String(entry.sequence).padStart(6, '0') + '-' + entry.id + '.json')))
        throw Error('恢复记录缺失计划或证据。');
      // A crash can occur after an entry or plan rename but before the manifest update.
      manifest.bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
      manifest.pinnedBytes = entries.reduce((sum, entry) => sum + (entry.pinned ? entry.bytes : 0), 0);
      manifest.entryCount = entries.length;
      manifest.nextSeq = entries.length + 1;
      manifest.planRevision = plan?.revision ?? 0;
      // All contenders for a generation must exclusively create the same file.
      // Retain earlier claims until finalization so a delayed contender cannot reuse a slot.
      writeFileSync(join(dir, owner), JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
      try {
        session.ttlMs = ttlMs;
        session.onExpired = onExpired;
        delete session.state;
        touch(session);
        sessions.set(sessionId, session);
        return restore(state, publicManifest(session), manifest.routes, entries);
      } catch (error) {
        sessions.delete(sessionId);
        rmSync(join(dir, owner));
        throw error;
      }
    },

    openSession(input, initialize) {
      if (!isObject(input)) throw Error('openSession 参数必须是对象。');
      const { sessionId, project, title = '未命名任务', ttlMs: lifetime = ttlMs } = input;
      if (!Number.isSafeInteger(lifetime) || lifetime < 1) throw Error('ttlMs 必须是正整数。');
      assertSessionId(sessionId);
      const initialPlan = input.plan === undefined ? null : preparePlan(sessionId, input.plan, 0, now());
      if (sessions.has(sessionId)) throw Error('Work Buffer 会话已存在。');
      prune();
      if (sessions.size >= maxSessions) throw Error('活跃 Work Buffer 会话已达上限，请先完成或取消旧任务。');
      const projectRoot = assertSafeProject(project);
      const roots = ensureRoots(projectRoot);
      retryCleanup(projectRoot, roots);
      const safeTitle = textField(title, '任务标题', { max: 200 });
      const dir = join(roots.buffers, sessionId);
      if (existsSync(dir)) throw Error('Work Buffer 会话目录已存在。');
      mkdirSync(dir, { mode: 0o700 });
      const stamp = now();
      const manifest = {
        schemaVersion: input.routes ? 2 : 1,
        ...(input.routes ? { routes: input.routes, identity: localIdentity() } : {}),
        sessionId,
        title: safeTitle,
        projectDigest: sha256(projectRoot),
        status: 'active',
        createdAt: stamp,
        updatedAt: stamp,
        expiresAt: stamp + lifetime,
        bytes: 0,
        pinnedBytes: 0,
        entryCount: 0,
        nextSeq: 1,
        planRevision: initialPlan?.plan.revision ?? 0
      };
      const session = { project, projectRoot, dir, manifest, ttlMs: lifetime, onExpired: input.onExpired };
      try {
        mkdirSync(join(dir, 'entries'), { mode: 0o700 });
        if (input.routes) {
          session.owner = ownerName();
          writeFileSync(join(dir, session.owner), '', { flag: 'wx', mode: 0o600 });
        }
        if (initialPlan) {
          writeJson(join(dir, 'plan.json'), initialPlan.plan);
          writeAtomic(join(dir, 'plan.md'), initialPlan.markdown);
        }
        writeJson(join(dir, 'manifest.json'), manifest);
        sessions.set(sessionId, session);
        // The goal and initial recovery record belong to the same synchronous startup.
        initialize?.();
      } catch (error) {
        sessions.delete(sessionId);
        removeSessionFiles(dir);
        throw error;
      }
      return publicManifest(session);
    },

    append(sessionId, input) {
      const session = current(sessionId);
      if (!isObject(input)) throw Error('Buffer 条目必须是对象。');
      const kind = input.kind;
      if (typeof kind !== 'string' || !kindPattern.test(kind)) throw Error('Buffer kind 无效。');
      const actor = input.actor ?? 'main';
      if (!actors.has(actor)) throw Error('Buffer actor 无效。');
      const visibility = input.visibility ?? 'shared';
      if (!visibilities.has(visibility)) throw Error('Buffer visibility 无效。');
      const assignmentId = input.assignmentId ?? null;
      if (assignmentId !== null && (typeof assignmentId !== 'string' || !sessionIdPattern.test(assignmentId)))
        throw Error('Buffer assignmentId 无效。');
      if (visibility === 'assignment' && !assignmentId) throw Error('assignment 可见条目需要 assignmentId。');
      const title = textField(input.title, '条目标题', { max: 200 });
      const content = textField(input.content, '条目正文', { max: bufferLimits.maxEntryBytes, maxBytes: bufferLimits.maxEntryBytes });
      const bytes = Buffer.byteLength(content);
      if (bytes > bufferLimits.maxEntryBytes) throw Error('单条 Buffer 内容超过 256 KiB 上限。');
      const summary = textField(input.summary ?? '', '条目摘要', { min: 0, max: 1000, required: false });
      if (session.manifest.entryCount >= bufferLimits.maxEntries) throw Error('会话 Buffer 已达到 200 条上限。');
      if (session.manifest.bytes + bytes > bufferLimits.maxSessionBytes) throw Error('会话 Buffer 已达到 2 MiB 上限。');
      const refs = input.refs ?? [];
      if (!Array.isArray(refs) || refs.length > 16 || new Set(refs).size !== refs.length ||
          !refs.every(item => typeof item === 'string' && item.length >= 1 && item.length <= 64))
        throw Error('refs 必须是 16 个以内的不重复字符串。');
      if (input.pinned !== undefined && typeof input.pinned !== 'boolean') throw Error('pinned 必须是布尔值。');
      const pinned = input.pinned ?? false;
      const entryId = randomUUID();
      const sequence = session.manifest.nextSeq;
      const entry = {
        id: entryId,
        sequence,
        sessionId,
        assignmentId,
        kind,
        actor,
        visibility,
        title,
        summary,
        content,
        digest: sha256(content),
        bytes,
        pinned,
        refs: [...refs],
        createdAt: now()
      };
      const name = String(sequence).padStart(6, '0') + '-' + entryId + '.json';
      writeJson(join(entriesDir(session), name), entry);
      session.manifest.nextSeq += 1;
      session.manifest.entryCount += 1;
      session.manifest.bytes += bytes;
      if (pinned) session.manifest.pinnedBytes += bytes;
      touch(session);
      return { ...publicEntry(entry), relativePath: `.agent-delegate/buffer/${sessionId}/entries/${name}` };
    },

    read: readSession,

    draftDirectory(sessionId) {
      return current(sessionId).dir;
    },

    list(sessionId) {
      if (sessionId === undefined) {
        prune();
        return [...sessions.values()]
          .sort((a, b) => b.manifest.updatedAt - a.manifest.updatedAt)
          .map(publicManifest);
      }
      return readSession(sessionId);
    },

    setPlan(sessionId, input) {
      const session = current(sessionId);
      const currentRevision = session.manifest.planRevision;
      const { plan, markdown, bytes } = preparePlan(sessionId, input, currentRevision, now());
      const previous = getPlanInternal(session);
      const mdPath = join(session.dir, 'plan.md');
      const jsonPath = join(session.dir, 'plan.json');
      writeAtomic(mdPath, markdown);
      try {
        writeJson(jsonPath, plan);
        session.manifest.planRevision = plan.revision;
        touch(session);
      } catch (error) {
        session.manifest.planRevision = currentRevision;
        if (previous) {
          const { markdown: oldMarkdown, ...oldPlan } = previous;
          writeAtomic(mdPath, oldMarkdown);
          writeJson(jsonPath, oldPlan);
        } else {
          rmSync(mdPath, { force: true });
          if (lstatSync(jsonPath, { throwIfNoEntry: false })?.isFile()) rmSync(jsonPath);
        }
        throw error;
      }
      return { ...plan, markdown, bytes };
    },

    getPlan(sessionId) {
      return getPlanInternal(current(sessionId));
    },

    hasPlan(sessionId) {
      const plan = getPlanInternal(current(sessionId));
      return !!plan?.items?.length;
    },

    contextPack(input, maybeOptions = {}) {
      const options = typeof input === 'string' ? { ...maybeOptions, sessionId: input } : input;
      if (!isObject(options)) throw Error('contextPack 参数必须是对象。');
      const session = current(options.sessionId);
      const assignmentId = options.assignmentId ?? null;
      if (assignmentId !== null && (typeof assignmentId !== 'string' || !sessionIdPattern.test(assignmentId)))
        throw Error('contextPack assignmentId 无效。');
      const requested = options.maxBytes ?? bufferLimits.maxContextBytes;
      if (!Number.isSafeInteger(requested) || requested < 0 || requested > 768 * 1024)
        throw Error('contextPack maxBytes 必须在 0 至 768 KiB 之间。');
      const loaded = loadEntries(session, true).filter(entry => !options.excludeIds?.includes(entry.id));
      const visible = loaded.filter(entry =>
        entry.visibility === 'shared' || (entry.visibility === 'assignment' && entry.assignmentId === assignmentId));
      const ordered = [...visible].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.sequence - a.sequence);
      const plan = options.includePlan === false ? null : getPlanInternal(session);
      const included = [];
      const omitted = [];
      let text = '';
      const reserve = Math.min(180, requested);
      const contentBudget = Math.max(0, requested - reserve);
      const appendWithinBudget = block => {
        const next = text ? text + '\n\n' + block : block;
        if (Buffer.byteLength(next) <= contentBudget) {
          text = next;
          return true;
        }
        return false;
      };
      if (plan) {
        const block = `## 当前计划\n\n${plan.markdown.trim()}`;
        if (appendWithinBudget(block)) included.push({ kind: 'plan', revision: plan.revision, items: plan.items.length });
        else omitted.push({ kind: 'plan', revision: plan.revision, title: plan.title, bytes: Buffer.byteLength(block) });
      }
      for (const entry of ordered) {
        const block = `### [${entry.sequence}] ${entry.title}\n- id: ${entry.id}\n- kind: ${entry.kind} · actor: ${entry.actor} · digest: ${entry.digest}\n- summary: ${entry.summary || '(none)'}\n\n${entry.content}`;
        if (appendWithinBudget(block)) {
          included.push({ id: entry.id, sequence: entry.sequence, kind: entry.kind, digest: entry.digest, bytes: entry.bytes, pinned: entry.pinned });
        } else omitted.push({ id: entry.id, sequence: entry.sequence, kind: entry.kind, title: entry.title, digest: entry.digest, bytes: entry.bytes, pinned: entry.pinned });
      }
      const hidden = loaded.length - visible.length;
      if (omitted.length || hidden) {
        const summary = `\n\n## 已省略引用\n\n- omittedCount: ${omitted.length}\n- hiddenByVisibility: ${hidden}\n` +
          omitted.map(item => `- ${item.id ?? 'plan'} · ${item.kind} · ${item.title ?? ''} · ${item.digest ?? ''} · ${item.bytes}B`).join('\n');
        const candidate = text + summary;
        if (Buffer.byteLength(candidate) <= requested) text = candidate;
        else {
          const compact = `\n\n## 已省略引用\n\n- omittedCount: ${omitted.length}\n- hiddenByVisibility: ${hidden}`;
          if (Buffer.byteLength(text + compact) <= requested) text += compact;
        }
      }
      touch(session);
      return {
        text,
        bytes: Buffer.byteLength(text),
        included,
        omitted,
        hidden,
        truncated: omitted.length > 0 || hidden > 0
      };
    },

    recordEvent(sessionId, event) {
      const session = current(sessionId);
      if (!isObject(event)) throw Error('事件必须是对象。');
      const serialized = JSON.stringify(event);
      if (!serialized || Buffer.byteLength(serialized) > 16 * 1024) throw Error('事件记录超过 16 KiB 上限。');
      assertSafeText(serialized);
      const file = join(session.dir, 'events.jsonl');
      if (existsSync(file)) {
        const info = lstatSync(file);
        if (info.isSymbolicLink() || !info.isFile()) throw Error('事件日志类型不安全。');
      }
      const currentText = existsSync(file) ? readFileSync(file, 'utf8') : '';
      writeAtomic(file, currentText + serialized + '\n');
      touch(session);
      return { recorded: true, bytes: Buffer.byteLength(serialized) };
    },

    finalize,
    prune,

    summary(sessionId) {
      const session = current(sessionId);
      return {
        ...publicManifest(session),
        plan: getPlanInternal(session),
        entries: loadEntries(session, false)
      };
    }
  };
}
