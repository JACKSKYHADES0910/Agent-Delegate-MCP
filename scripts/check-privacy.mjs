#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const rules = [
  { id: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { id: 'service-token', pattern: /\b(?:sk-(?:proj-)?[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_[a-z0-9_]{20,}|AKIA[A-Z0-9]{16}|xox[baprs]-[a-z0-9-]{12,})\b/i },
  { id: 'credential-assignment', pattern: /(?:api[_-]?key|token|password|passwd|client[_-]?secret|secret[_-]?key|private[_-]?key|cookie)\b["']?\s*[:=]\s*["']?[^\s"'$,;)}]{6,}/i },
  { id: 'windows-user-path', pattern: /\b[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s`'"<>]+/i },
  { id: 'unix-user-path', pattern: /(?:^|[\s`'"(])\/(?:Users|home)\/[^/\s`'"<>]+/ },
  { id: 'personal-email', pattern: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i, allow: value => /^(?:(?:test|user)@example\.com|git@github\.com)$/i.test(value) },
  { id: 'mobile-number', pattern: /(?<![0-9A-Za-z])1[3-9]\d{9}(?![0-9A-Za-z])/ }
];

export function auditMarkdownText(text, file = '<inline>') {
  const issues = [];
  for (const [index, line] of String(text).replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    for (const rule of rules) {
      const matches = line.match(new RegExp(rule.pattern.source, rule.pattern.flags + 'g'));
      if (!matches?.some(value => !rule.allow?.(value))) continue;
      issues.push({ file, line: index + 1, rule: rule.id });
    }
  }
  return issues;
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function archiveFiles(cwd, dir = '') {
  return readdirSync(join(cwd, dir), { withFileTypes: true }).flatMap(entry => {
    const file = dir + entry.name;
    if (entry.isDirectory() && !['.git', 'node_modules', '.agent-delegate', '.local'].includes(entry.name))
      return archiveFiles(cwd, file + '/');
    return entry.isFile() && /\.md$/i.test(file) ? [file] : [];
  });
}

export function markdownFiles(cwd = root) {
  if (!existsSync(join(cwd, '.git'))) return archiveFiles(cwd);
  const list = git(cwd, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(icase)*.md');
  return [...new Set(list.split('\0').filter(Boolean))];
}

export function auditRepository(cwd = root) {
  const staged = existsSync(join(cwd, '.git'))
    ? git(cwd, 'diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRT', '--', ':(icase)*.md').split('\0')
    : [];
  return markdownFiles(cwd).flatMap(file => {
    const path = join(cwd, file);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isFile()) return [{ file, line: 1, rule: 'not-regular-file' }];
    const body = info ? readFileSync(path, 'utf8') : '';
    const issues = auditMarkdownText(body, file);
    if (staged.includes(file)) {
      const indexed = git(cwd, 'show', ':' + file);
      if (indexed !== body) issues.push(...auditMarkdownText(indexed, file + ' (staged)'));
    }
    return issues;
  });
}

function main() {
  const issues = auditRepository(root);
  if (!issues.length) {
    console.log('Markdown privacy check passed: ' + markdownFiles(root).length + ' files.');
    return;
  }
  for (const issue of issues) console.error(`${issue.file}:${issue.line}: ${issue.rule}`);
  console.error(`Markdown privacy check failed with ${issues.length} issue(s).`);
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

export { rules };
