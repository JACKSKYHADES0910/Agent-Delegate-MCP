import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { bufferLimits, createBufferStore, planStatusIcons } from '../lib/buffer.mjs';

function scratch(t, git = true) {
  const root = mkdtempSync(join(resolve(tmpdir()), 'agent-delegate-buffer-'));
  const project = join(root, 'project');
  mkdirSync(project);
  if (git) execFileSync('git', ['init', '-q'], { cwd: project });
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  return project;
}

function open(store, project, title = '测试任务') {
  const sessionId = randomUUID();
  const manifest = store.openSession({ sessionId, project, title });
  return { sessionId, manifest };
}

test('session storage is self-ignored, atomic, and keeps a Git project clean', t => {
  const project = scratch(t);
  const store = createBufferStore();
  const { sessionId, manifest } = open(store, project);
  assert.equal(manifest.relativeBufferDir, `.agent-delegate/buffer/${sessionId}`);
  assert.equal(readFileSync(join(project, '.agent-delegate', '.gitignore'), 'utf8'), '*\n');
  assert.match(readFileSync(join(project, '.git', 'info', 'exclude'), 'utf8'), /^\.agent-delegate\/$/m);
  store.append(sessionId, {
    kind: 'brief', actor: 'main', visibility: 'shared', title: '需求', content: '实现异步任务'
  });
  store.recordEvent(sessionId, { type: 'test', status: 'pending' });
  const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: project, encoding: 'utf8' });
  assert.equal(status, '');
  assert.throws(() => store.openSession({ sessionId, project }), /已存在/);
});

test('buffer entries enforce safety, quotas, metadata, and full-content reads', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  const entry = store.append(sessionId, {
    kind: 'design', actor: 'worker', visibility: 'assignment', assignmentId: 'a1',
    title: '设计草案', summary: '第一版', content: 'design body', pinned: true, refs: []
  });
  assert.equal(entry.content, undefined);
  assert.equal(entry.bytes, 11);
  const listed = store.list(sessionId);
  assert.equal(listed.entries.length, 1);
  assert.equal(listed.entries[0].content, undefined);
  assert.equal(store.read(sessionId, entry.id).entry.content, 'design body');

  assert.throws(() => store.append(sessionId, { kind: 'x', title: 't', content: 'password=1234567890' }), /凭据/);
  assert.throws(() => store.append(sessionId, { kind: 'x', title: 't', content: 'x'.repeat(bufferLimits.maxEntryBytes + 1) }), /256 KiB/);
  assert.throws(() => store.append(sessionId, { kind: 'x', visibility: 'assignment', title: 't', content: 'body' }), /assignmentId/);
  assert.throws(() => store.append(sessionId, { kind: 'x', title: 't', content: 'body', refs: ['a', 'a'] }), /refs/);

  const bytesSession = open(store, project, '字节配额');
  for (let i = 0; i < 8; i += 1) {
    store.append(bytesSession.sessionId, {
      kind: 'chunk', title: `chunk-${i}`, content: 'x'.repeat(bufferLimits.maxEntryBytes)
    });
  }
  assert.throws(() => store.append(bytesSession.sessionId, { kind: 'chunk', title: 'overflow', content: 'x' }), /2 MiB/);

  const countSession = open(store, project, '条数配额');
  for (let i = 0; i < bufferLimits.maxEntries; i += 1) {
    store.append(countSession.sessionId, { kind: 'note', title: `note-${i}`, content: 'x' });
  }
  assert.throws(() => store.append(countSession.sessionId, { kind: 'note', title: 'overflow', content: 'x' }), /200 条/);
});

test('plan table has revision control, deterministic icons, and renders evidence', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  assert.equal(store.hasPlan(sessionId), false);
  const statuses = Object.keys(planStatusIcons);
  const plan = store.setPlan(sessionId, {
    title: '实施计划',
    expectedRevision: 0,
    items: statuses.map((status, index) => ({
      id: `P${index + 1}`,
      title: `步骤 ${status}`,
      owner: 'main',
      acceptance: `验收 ${status}`,
      status,
      assignmentIds: index === 0 ? ['a1'] : [],
      evidenceRefs: index === 0 ? ['entry-1'] : []
    }))
  });
  assert.equal(plan.revision, 1);
  assert.equal(store.hasPlan(sessionId), true);
  assert.equal(store.getPlan(sessionId).items.length, statuses.length);
  for (const status of statuses) assert.match(plan.markdown, new RegExp(planStatusIcons[status]));
  assert.match(plan.markdown, /entry-1/);
  assert.throws(() => store.setPlan(sessionId, {
    expectedRevision: 0,
    items: [{ id: 'P1', title: 'x', owner: 'main', acceptance: 'x', status: 'pending' }]
  }), /修订号冲突/);
  assert.throws(() => store.setPlan(sessionId, {
    items: [{ id: 'P1', title: 'x', owner: 'nobody', acceptance: 'x', status: 'pending' }]
  }), /owner/);
  assert.throws(() => store.setPlan(sessionId, {
    items: [{ id: 'P1', title: 'x', owner: 'main', acceptance: 'x', status: 'unknown' }]
  }), /status/);
});

test('context pack prioritizes pinned/shared/own assignment data and isolates sibling Workers', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  store.setPlan(sessionId, { items: [{ id: 'P1', title: '共享计划', owner: 'both', acceptance: '全部通过', status: 'in_progress' }] });
  store.append(sessionId, { kind: 'brief', actor: 'main', visibility: 'shared', title: '共享需求', content: 'SHARED-REQ', pinned: true });
  store.append(sessionId, { kind: 'note', actor: 'worker', visibility: 'assignment', assignmentId: 'a1', title: 'A 私有', content: 'ASSIGNMENT-A' });
  store.append(sessionId, { kind: 'note', actor: 'worker', visibility: 'assignment', assignmentId: 'a2', title: 'B 私有', content: 'ASSIGNMENT-B' });
  store.append(sessionId, { kind: 'note', actor: 'main', visibility: 'main', title: '仅主 Agent', content: 'MAIN-ONLY' });

  const pack = store.contextPack({ sessionId, assignmentId: 'a1', maxBytes: 4096 });
  assert.ok(pack.bytes <= 4096);
  assert.match(pack.text, /SHARED-REQ/);
  assert.match(pack.text, /ASSIGNMENT-A/);
  assert.match(pack.text, /共享计划/);
  assert.doesNotMatch(pack.text, /ASSIGNMENT-B/);
  assert.doesNotMatch(pack.text, /MAIN-ONLY/);
  assert.equal(pack.hidden, 2);

  const tight = store.contextPack({ sessionId, assignmentId: 'a1', maxBytes: 260 });
  assert.ok(tight.bytes <= 260);
  assert.equal(tight.truncated, true);
  assert.ok(tight.omitted.length > 0);
});

test('finalize writes one concise report, redacts project paths, and only then cleans the buffer', t => {
  const project = scratch(t, false);
  let time = Date.now();
  const store = createBufferStore({ now: () => time });
  const { sessionId } = open(store, project, '生成报告');
  store.setPlan(sessionId, { items: [{ id: 'P1', title: '实现', owner: 'worker', acceptance: '测试通过', status: 'completed', evidenceRefs: ['e1'] }] });
  store.append(sessionId, { kind: 'result', actor: 'worker', visibility: 'assignment', assignmentId: 'a1', title: '结果', content: 'RAW-ITERATION-CONTENT' });
  store.recordEvent(sessionId, { type: 'job_result', eventId: 'e1' });
  const sessionDir = join(project, '.agent-delegate', 'buffer', sessionId);
  const result = store.finalize(sessionId, {
    status: 'completed',
    summary: '项目 ' + project + ' 已完成。',
    completed: '核心功能完成',
    verification: '49 项测试通过',
    risks: '无',
    jobs: [{ assignmentId: 'a1', status: 'completed', profile: 'default', model: 'm', attempt: 1, rounds: 2, usage: { totalTokens: 42 }, resultSummary: '完成核心功能' }],
    capabilityAudit: [{ capabilityId: 'docs.read', kind: 'mcp', decision: 'approved' }]
  });
  assert.equal(result.cleanupPending, false);
  assert.equal(existsSync(sessionDir), false);
  assert.match(result.relativeReportPath, /^\.agent-delegate\/reports\/.+\.md$/);
  const report = readFileSync(result.reportFile, 'utf8');
  assert.match(report, /✅/);
  assert.match(report, /49 项测试通过/);
  assert.match(report, /docs\.read/);
  assert.doesNotMatch(report, /RAW-ITERATION-CONTENT/);
  assert.equal(report.includes(project), false);
  assert.match(report, /<project>/);
  t.after(() => rmSync(result.reportFile, { force: true }));
  assert.throws(() => store.read(sessionId), /不存在/);
});

test('report errors preserve the iterative buffer', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  store.append(sessionId, { kind: 'brief', title: '需求', content: 'keep me until report succeeds' });
  const sessionDir = join(project, '.agent-delegate', 'buffer', sessionId);
  assert.throws(() => store.finalize(sessionId, { summary: 'password=1234567890' }), /凭据/);
  assert.equal(existsSync(sessionDir), true);
  assert.equal(store.read(sessionId).entries.length, 1);
  assert.throws(() => store.finalize(sessionId, {
    summary: 'too large',
    completed: '汉'.repeat(16000),
    verification: '字'.repeat(16000)
  }), /64 KiB/);
  assert.equal(existsSync(sessionDir), true);
});

test('expiration creates an incomplete report and active-session capacity stays bounded', t => {
  const project = scratch(t, false);
  let time = Date.now();
  const store = createBufferStore({ now: () => time, ttlMs: 100, maxSessions: 1 });
  const first = open(store, project, '会过期');
  assert.throws(() => open(store, project, '超出容量'), /上限/);
  time += 101;
  const pruned = store.prune();
  assert.equal(pruned.length, 1);
  assert.equal(pruned[0].status, 'expired');
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', first.sessionId)), false);
  assert.equal(existsSync(pruned[0].reportFile), true);
  t.after(() => rmSync(pruned[0].reportFile, { force: true }));
  const second = open(store, project, '容量恢复');
  assert.equal(store.list().length, 1);
  store.finalize(second.sessionId, { status: 'cancelled', summary: '用户取消' });
});

test('project safety rejects relative paths, files, home, and symlinked delegate directories', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  assert.throws(() => store.openSession({ sessionId: randomUUID(), project: 'relative', title: 'x' }), /绝对/);
  const file = join(project, 'file.txt');
  writeFileSync(file, 'x');
  assert.throws(() => store.openSession({ sessionId: randomUUID(), project: file, title: 'x' }), /目录/);
  assert.throws(() => store.openSession({ sessionId: randomUUID(), project: homedir(), title: 'x' }), /用户主目录/);
});

test('reports are pruned to the configured retention count', t => {
  const project = scratch(t, false);
  let time = Date.now();
  const store = createBufferStore({ now: () => time });
  const reports = [];
  for (let i = 0; i < bufferLimits.maxReports + 2; i += 1) {
    time += 1000;
    const session = open(store, project, `报告 ${i}`);
    const result = store.finalize(session.sessionId, { summary: `第 ${i} 次` });
    reports.push(result.reportFile);
  }
  const remaining = readdirSync(join(project, '.agent-delegate', 'reports')).filter(name => name.endsWith('.md'));
  assert.equal(remaining.length, bufferLimits.maxReports);
});

test('cleanup cannot follow a stale project path or delete an active session', t => {
  const project = scratch(t, false);
  const other = scratch(t, false);
  const store = createBufferStore();
  const own = open(store, project);
  const foreign = open(store, other);
  for (const [projectRoot, sessionId] of [[other, foreign.sessionId], [project, own.sessionId]]) {
    writeFileSync(join(project, '.agent-delegate', 'cleanup', sessionId + '.json'),
      JSON.stringify({ projectRoot, sessionId }));
  }
  open(store, project);
  for (const { sessionId } of [own, foreign]) assert.equal(store.summary(sessionId).status, 'active');
});

test('a matching stale cleanup marker cannot delete another process active buffer', t => {
  const project = scratch(t, false);
  const owner = createBufferStore();
  const { sessionId } = open(owner, project);
  const root = join(project, '.agent-delegate');
  const manifest = JSON.parse(readFileSync(join(root, 'buffer', sessionId, 'manifest.json')));
  writeFileSync(join(root, 'cleanup', sessionId + '.json'), JSON.stringify({
    sessionId, projectDigest: manifest.projectDigest, sessionCreatedAt: manifest.createdAt
  }));
  open(createBufferStore(), project);
  assert.equal(owner.summary(sessionId).status, 'active');
});

test('finalization and cleanup retries preserve unrelated files in a session directory', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  const path = join(project, '.agent-delegate', 'buffer', sessionId, 'my-notes.md');
  writeFileSync(path, 'keep');
  const report = store.finalize(sessionId, { summary: 'done' });
  assert.equal(report.cleanupPending, true);
  assert.equal(existsSync(report.reportFile), true);
  open(createBufferStore(), project);
  assert.equal(readFileSync(path, 'utf8'), 'keep');
  rmSync(path);
  open(createBufferStore(), project);
  assert.equal(existsSync(join(project, '.agent-delegate', 'buffer', sessionId)), false);
});

test('failed plan publication cannot advance the revision or open the coding gate', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  const dir = join(project, '.agent-delegate', 'buffer', sessionId);
  mkdirSync(join(dir, 'plan.md'));
  const items = [{ id: 'a', title: 'Prepare', owner: 'main', acceptance: 'review', status: 'pending' }];
  assert.throws(() => store.setPlan(sessionId, { items }));
  assert.equal(store.hasPlan(sessionId), false);
  assert.equal(store.summary(sessionId).planRevision, 0);
  assert.throws(() => store.setPlan(sessionId, { items: [{ ...items[0], evidenceRefs: ['password=1234567'] }] }), /凭据/);
});

test('retention never prunes unrelated Markdown documents', t => {
  const project = scratch(t, false);
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  const dir = join(project, '.agent-delegate', 'reports');
  for (let i = 0; i <= bufferLimits.maxReports; i++) writeFileSync(join(dir, 'notes-' + i + '.md'), 'keep');
  store.finalize(sessionId, { summary: 'done' });
  assert.equal(readdirSync(dir).length, bufferLimits.maxReports + 2);
});

test('reports redact the supplied project spelling and the canonical path', t => {
  const root = scratch(t, false);
  const project = root + '/../project';
  const store = createBufferStore();
  const { sessionId } = open(store, project);
  const report = store.finalize(sessionId, {
    summary: 'alias ' + project + ' normalized ' + root.replaceAll('\\', '/') + ' canonical ' + realpathSync.native(root)
  });
  const text = readFileSync(report.reportFile, 'utf8');
  assert.match(text, /alias <project> normalized <project>/);
  assert.equal(report.summary, 'alias <project> normalized <project> canonical <project>');
  assert.doesNotMatch(text, /agent-delegate-buffer-/);
});
