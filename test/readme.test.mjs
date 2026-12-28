import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = name => readFileSync(resolve(root, name), 'utf8');
const zh = read('README.md');
const en = read('README.en.md');
const packageJson = JSON.parse(read('package.json'));
const releasePath = `docs/releases/v${packageJson.version}.md`;

function fencedBlocks(markdown) {
  return [...markdown.matchAll(/^```([^\n]*)\n([\s\S]*?)^```\s*$/gm)].map(match => ({
    language: match[1].trim(),
    content: match[2].replace(/\r\n/g, '\n')
  }));
}

function headingLevels(markdown) {
  return [...markdown.matchAll(/^(#{1,6})[ \t]+(.+)$/gm)].map(match => match[1].length);
}

function slugifyHeading(text) {
  return text
    .replace(/<[^>]+>/g, '')
    .replace(/[`*_~]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s+/g, '-');
}

function anchors(markdown) {
  return new Set([...markdown.matchAll(/^(#{1,6})[ \t]+(.+)$/gm)].map(match => slugifyHeading(match[2])));
}

function linksOutsideCode(markdown) {
  const withoutFences = markdown.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '');
  const destinations = [];

  for (const match of withoutFences.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
    destinations.push(match[1]);
  }
  for (const match of withoutFences.matchAll(/<(?:a|img|source)\b[^>]*?\b(?:href|src|srcset)="([^"]+)"/gi)) {
    const value = match[1];
    if (/^\S+\s+\d+(?:\.\d+)?x(?:,|$)/.test(value)) {
      destinations.push(...value.split(',').map(part => part.trim().split(/\s+/)[0]));
    } else {
      destinations.push(value);
    }
  }
  return destinations;
}

test('README.md is the default Chinese page and README.en.md switches back', () => {
  assert.equal(existsSync(resolve(root, 'README.md')), true);
  assert.equal(existsSync(resolve(root, 'README.en.md')), true);
  assert.equal(existsSync(resolve(root, 'README.zh-CN.md')), false);
  assert.match(zh, /<a href="README\.en\.md">English<\/a>\s*·\s*<strong>简体中文<\/strong>/);
  assert.match(en, /<strong>English<\/strong>\s*·\s*<a href="README\.md">简体中文<\/a>/);
  assert.match(zh, /docs\/assets\/banner\.zh-CN\.svg/);
  assert.doesNotMatch(zh, /docs\/assets\/banner\.en\.svg/);
});

test('Chinese and English READMEs keep equivalent document structure', () => {
  const zhHeadings = headingLevels(zh);
  const enHeadings = headingLevels(en);
  assert.ok(zhHeadings.length >= 12);
  assert.deepEqual(zhHeadings, enHeadings);

  const zhBlocks = fencedBlocks(zh);
  const enBlocks = fencedBlocks(en);
  assert.ok(zhBlocks.length >= 3);
  assert.deepEqual(zhBlocks, enBlocks);
});

test('README local links, images, and section anchors resolve', () => {
  for (const [name, markdown] of [['README.md', zh], ['README.en.md', en]]) {
    const validAnchors = anchors(markdown);
    for (const destination of linksOutsideCode(markdown)) {
      if (destination.startsWith('#')) {
        assert.ok(validAnchors.has(destination.slice(1)), `${name}: missing anchor ${destination}`);
        continue;
      }
      if (/^(?:https?:|mailto:)/i.test(destination)) continue;

      const pathOnly = decodeURIComponent(destination.split(/[?#]/, 1)[0]);
      const target = resolve(root, pathOnly);
      assert.ok(!relative(root, target).startsWith('..'), `${name}: link escapes repository: ${destination}`);
      assert.ok(existsSync(target), `${name}: missing local target ${destination}`);
    }
  }
});

test('README diagrams are bilingual, current, and self-contained', () => {
  assert.match(zh, /docs\/assets\/delegation-flow\.zh-CN\.svg/);
  assert.match(zh, /docs\/assets\/dataflow-timeline\.zh-CN\.svg/);
  assert.match(zh, /docs\/assets\/async-doorbell\.zh-CN\.svg/);
  assert.match(en, /docs\/assets\/delegation-flow\.en\.svg/);
  assert.match(en, /docs\/assets\/dataflow-timeline\.en\.svg/);
  assert.match(en, /docs\/assets\/async-doorbell\.en\.svg/);

  for (const name of [
    'docs/assets/delegation-flow.zh-CN.svg',
    'docs/assets/delegation-flow.en.svg',
    'docs/assets/dataflow-timeline.zh-CN.svg',
    'docs/assets/dataflow-timeline.en.svg',
    'docs/assets/async-doorbell.zh-CN.svg',
    'docs/assets/async-doorbell.en.svg'
  ]) {
    const svg = read(name);
    assert.match(svg, /<svg\b[^>]*viewBox="/, `${name}: missing viewBox`);
    assert.match(svg, /<svg\b[^>]*width="1600"/, `${name}: must use the full-width layout`);
    assert.match(svg, /role="img"/, `${name}: missing image role`);
    assert.match(svg, /aria-label="/, `${name}: missing accessible label`);
    assert.doesNotMatch(svg, /stroke="(?:slate|blue|cyan|amber|red|green)"/, `${name}: semantic words are invalid SVG stroke values`);
    assert.match(svg, /markerWidth="9" markerHeight="9"/, `${name}: arrow markers should preserve short connector shafts`);
  }

  for (const name of [
    'docs/assets/delegation-flow.zh-CN.svg', 'docs/assets/delegation-flow.en.svg',
    'docs/assets/dataflow-timeline.zh-CN.svg', 'docs/assets/dataflow-timeline.en.svg'
  ]) {
    const svg = read(name);
    assert.match(svg, /stroke="#9eb9d7" stroke-width="3\.2"/, `${name}: connectors need an explicit visible stroke`);
  }

  for (const name of ['docs/assets/delegation-flow.zh-CN.svg', 'docs/assets/delegation-flow.en.svg']) {
    const svg = read(name);
    assert.equal((svg.match(/stroke-dasharray="/g) ?? []).length, 1, `${name}: retry loop must use exactly one dashed path`);
    assert.match(svg, /agent_revise/, `${name}: revise action must stay visible`);
  }

  const zhFlow = read('docs/assets/delegation-flow.zh-CN.svg');
  const enFlow = read('docs/assets/delegation-flow.en.svg');
  assert.match(zhFlow, /最多返工 2 次/);
  assert.match(enFlow, /up to 2 retries/);
  assert.match(zhFlow, /达到 3 次上限[\s\S]*?主 Agent 接管执行/);
  assert.match(enFlow, /3-attempt limit[\s\S]*?Main agent takes over/);
  assert.match(zhFlow, /#49212a/);
  assert.match(enFlow, /#49212a/);

  for (const name of ['docs/assets/dataflow-timeline.zh-CN.svg', 'docs/assets/dataflow-timeline.en.svg']) {
    const svg = read(name);
    assert.match(svg, /height="920"/, `${name}: timeline should use the bottom-legend layout`);
    assert.match(svg, /x="56" y="806" width="1488" height="52"/, `${name}: legend must be a slim bottom bar`);
    assert.match(svg, /stroke-dasharray="/, `${name}: timeline must use dashed handoffs`);
    assert.match(svg, /taskId/, `${name}: retry must preserve task identity`);
    assert.match(svg, /agent_revise/, `${name}: retry must name the revise action`);
    assert.match(svg, /agent_workflow_start/, `${name}: staged workflow boundary must remain visible`);
  }
  assert.match(read('docs/assets/dataflow-timeline.zh-CN.svg'), /最多返工 2 次/);
  assert.match(read('docs/assets/dataflow-timeline.en.svg'), /up to 2 retries/);
  for (const name of ['docs/assets/async-doorbell.zh-CN.svg', 'docs/assets/async-doorbell.en.svg']) {
    const svg = read(name);
    assert.match(svg, /width="1600" height="1040"/);
    assert.match(svg, /Doorbell|doorbell/);
    assert.match(svg, /Work Buffer/);
    assert.match(svg, /Worker/);
  }
  assert.match(zh, /delegation-flow\.zh-CN\.svg[^>]*width="100%"/);
  assert.match(en, /delegation-flow\.en\.svg[^>]*width="100%"/);
});

test('README maintenance rules require bilingual and visual-design review', () => {
  for (const [name, markdown] of [['README.md', zh], ['README.en.md', en]]) {
    assert.match(markdown, /README\.md/, `${name}: missing default README rule`);
    assert.match(markdown, /README\.en\.md/, `${name}: missing English README rule`);
    for (const reference of ['Figma', 'Canvas', 'Canva', 'Apple Human Interface Guidelines', 'Apple Design']) {
      assert.match(markdown, new RegExp(reference, 'i'), `${name}: missing ${reference}`);
    }
  }
});

test('package version, installer default, and release checklist stay synchronized', () => {
  assert.match(packageJson.version, /^\d+\.\d+\.\d+$/);
  assert.ok(packageJson.files.includes('README.md'));
  assert.ok(packageJson.files.includes('README.en.md'));
  assert.ok(!packageJson.files.includes('README.zh-CN.md'));
  assert.match(read('install.ps1'), new RegExp(`\\\$Version = 'v${packageJson.version.replaceAll('.', '\\.')}'`));
  assert.match(zh, new RegExp(`docs/releases/v${packageJson.version.replaceAll('.', '\\.')}\\.md`));
  assert.match(en, new RegExp(`docs/releases/v${packageJson.version.replaceAll('.', '\\.')}\\.md`));
  assert.equal(existsSync(resolve(root, releasePath)), true);

  const release = read(releasePath);
  for (const section of ['## Requirements', '## Validation', '## Deferred or blocked', '## Published assets']) {
    assert.ok(release.includes(section), `${releasePath}: missing ${section}`);
  }
});

test('local work notes remain ignored rather than published', () => {
  const ignore = read('.gitignore').replace(/\r\n/g, '\n').split('\n');
  assert.ok(ignore.includes('工作纪要.local.md'));
  assert.ok(ignore.includes('.local/'));
});
