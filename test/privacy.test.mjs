import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditMarkdownText, auditRepository } from '../scripts/check-privacy.mjs';

test('repository Markdown files contain no detected personal or credential data', () => {
  assert.deepEqual(auditRepository(), []);
});

test('privacy audit flags personal paths, emails, phone numbers and service tokens', () => {
  const text = [
    'C:\\Users\\alice\\project',
    'alice@example.org',
    '13800138000',
    'ghp_abcdefghijklmnopqrstuvwx123456',
    'password=1234567890'
  ].join('\n');
  const ids = new Set(auditMarkdownText(text).map(issue => issue.rule));
  for (const id of ['windows-user-path', 'personal-email', 'mobile-number', 'service-token', 'credential-assignment']) {
    assert.equal(ids.has(id), true, `missing privacy rule ${id}`);
  }
});

test('privacy audit allows documented examples and public repository syntax', () => {
  const text = [
    'Example: D:\\Project\\Example',
    'test@example.com',
    'git@github.com:owner/repository.git',
    'JACKSKYHADES0910'
  ].join('\n');
  assert.deepEqual(auditMarkdownText(text), []);
});

test('allowed examples do not hide another address or an escaped home path', () => {
  const issues = auditMarkdownText('test@example.com then alice@example.org\nC:\\\\Users\\\\alice\\\\project');
  assert.deepEqual(issues.map(issue => issue.rule), ['personal-email', 'windows-user-path']);
});

test('privacy scan handles UTF-8 paths, staged-only edits, deleted files and extracted packages', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'delegate-privacy-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  const file = join(cwd, '说明 文档.MD');
  writeFileSync(file, 'alice@example.org');
  assert.equal(auditRepository(cwd).length, 1);
  git('init', '-q');
  git('add', '--', '.');
  writeFileSync(file, 'clean');
  assert.equal(auditRepository(cwd).length, 1);
  git('add', '--', '.');
  rmSync(file);
  assert.deepEqual(auditRepository(cwd), []);
  writeFileSync(join(cwd, '本地.md'), 'alice@example.org');
  assert.equal(auditRepository(cwd)[0].file, '本地.md');
});
