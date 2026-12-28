import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tag = 'v' + pkg.version;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', ...options });
  if (result.status !== 0) throw Error(command + ' failed: ' + (result.stderr || result.stdout || result.status));
  return result;
}

const requirementsFile = join(root, 'docs', 'releases', tag + '.md');
if (!existsSync(requirementsFile)) throw Error('Release requirements file is missing: ' + requirementsFile);
const status = run('git', ['status', '--porcelain']).stdout.trim();
if (status) throw Error('Commit all release changes before building.\n' + status);
const exactTag = run('git', ['describe', '--tags', '--exact-match', 'HEAD']).stdout.trim();
if (exactTag !== tag) throw Error('HEAD must be tagged ' + tag + ', found ' + exactTag);
run(process.execPath, ['scripts/check-privacy.mjs']);

const dist = resolve(root, 'dist');
if (relative(root, dist) !== 'dist') throw Error('Unexpected dist path.');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const zipName = 'Agent-Delegate-MCP-' + pkg.version + '.zip';
const zipPath = join(dist, zipName);
run('git', ['archive', '--format=zip', '--prefix=Agent-Delegate-MCP-' + pkg.version + '/', tag, '-o', zipPath]);
// Only pack files from the tagged tree, even when npm's globs match ignored files.
const staging = mkdtempSync(join(tmpdir(), 'agent-delegate-release-'));
try {
  run('git', ['checkout-index', '--all', '--prefix=' + staging.replaceAll('\\', '/') + '/']);
  const bundledNpm = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const args = ['pack', '--ignore-scripts', '--pack-destination', dist];
  if (existsSync(bundledNpm)) run(process.execPath, [bundledNpm, ...args], { cwd: staging });
  else run('npm', args, { cwd: staging, shell: process.platform === 'win32' });
  copyFileSync(join(staging, 'install.ps1'), join(dist, 'install.ps1'));
} finally {
  if (dirname(staging) === resolve(tmpdir())) rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
}
const tgzName = pkg.name + '-' + pkg.version + '.tgz';
const tgzPath = join(dist, tgzName);
if (!existsSync(tgzPath)) throw Error('npm pack output missing: ' + tgzName);

const assets = [zipName, tgzName, 'install.ps1'];
const lines = assets.map(name => {
  const hash = createHash('sha256').update(readFileSync(join(dist, name))).digest('hex');
  return hash + '  ' + name;
});
writeFileSync(join(dist, 'SHA256SUMS.txt'), lines.join('\n') + '\n', 'utf8');
console.log(lines.join('\n'));
