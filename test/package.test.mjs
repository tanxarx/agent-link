// Boundary owner: what `npm pack` ships and what version it says it is, checked on the built files without a network.
// Catches: maintainer code or evidence in the package, a shipped module whose import is not shipped, a version written in
// two places, and a command that does nothing when npm starts it through a symlink.
// test/packed.mjs installs the real tarball; CI runs that one in its own jobs.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { blocks, section } from './docs.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const scratch = t => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); const dir = realpathSync(mkdtempSync(resolve('.build/runtime/pk-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test('package: ships the runtime, instructions, notices and user documents, and nothing else', t => {
  const cache = scratch(t);
  const [{ files, name }] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, npm_config_cache: cache } }));
  const shipped = files.map(f => f.path).filter(f => f !== 'commit.json').sort(); // commit.json exists only while packing
  assert.equal(name, '@tanxarx/agent-link');
  // Every module the commands and the daemon's helper processes reach, followed from their entry files.
  const runtime = new Set(), reach = file => {
    if (runtime.has(file)) return; runtime.add(file);
    for (const [, next] of readFileSync(file, 'utf8').matchAll(/(?:from |import |import\(|new URL\()'\.\/([\w-]+\.js)'/g)) reach(`dist/${next}`);
  };
  for (const entry of [...Object.values(pkg.bin), 'dist/pane-session.js']) reach(entry); // the launcher starts pane-session
  assert.ok(runtime.has('dist/anchor.js') && runtime.has('dist/store.js'));
  // Each file by name: a folder or a pattern would also ship whatever else lies there when someone packs.
  for (const entry of pkg.files) assert.match(entry, /^[\w./-]+\.(js|md|json)$/, entry);
  assert.deepEqual(shipped, [...runtime, 'CHANGELOG.md', 'LICENSE', 'README.md', 'THIRD_PARTY.md', 'package.json',
    'docs/compatibility.md', 'docs/configuration.md', 'docs/daemon.md', 'docs/launcher.md', 'docs/optional-agents.md', 'docs/owner-api.md', 'docs/platforms.md', 'docs/protocol.md', 'docs/setup.md', 'docs/spawn.md', 'docs/troubleshooting.md', 'docs/wsl2-check.md', 'skills/agent-link/SKILL.md'].sort());
});

test('package: is public, licensed, and runs nothing when it is installed', () => {
  assert.equal(pkg.private, undefined); assert.equal(pkg.license, 'MIT');
  assert.match(readFileSync('LICENSE', 'utf8'), /^MIT License\n\nCopyright \(c\) 2026 Tanuj Sharma\n/);
  assert.match(readFileSync('THIRD_PARTY.md', 'utf8'), /Copyright \(c\) 2026 alonw0/);
  for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) assert.equal(pkg.scripts[hook], undefined, hook);
});

test('version: package.json is the only source for the CLI, the MCP server, hello, the lockfile, the changelog and the README', async t => {
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  assert.deepEqual([lock.name, lock.version, lock.packages[''].version], [pkg.name, pkg.version, pkg.version]);
  assert.equal(/^## (\d+\.\d+\.\d+)$/m.exec(readFileSync('CHANGELOG.md', 'utf8'))[1], pkg.version);
  assert.match(blocks(section('README.md', '## Install'))[0], new RegExp(`tanxarx-agent-link-${pkg.version.replaceAll('.', '\\.')}\\.tgz`));
  assert.equal(execFileSync(process.execPath, ['dist/cli.js', '--version'], { encoding: 'utf8' }).split(/[ \n]/)[0], pkg.version);
  const client = new Client({ name: 'version-check', version: '1' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['dist/mcp.js'], stderr: 'ignore' }));
  assert.equal(client.getServerVersion().version, pkg.version);
  const { ownerRead } = await import('../dist/owner.js');
  assert.equal(ownerRead({ seq: () => 0 }, { limits: {} }, { method: 'hello' }, { admitted: '/nonexistent' }).version, pkg.version);
});

test('version: a build names its commit unless it is exactly the tagged release', t => {
  const root = join(scratch(t), 'copy'); mkdirSync(join(root, 'dist'), { recursive: true });
  for (const file of ['package.json', 'dist/version.js']) copyFileSync(file, join(root, file));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: root, encoding: 'utf8', env }).trim();
  const says = () => execFileSync(process.execPath, ['-e', 'import(process.argv[1]).then(v => console.log(v.describeVersion()))', join(root, 'dist/version.js')], { encoding: 'utf8', env }).trim();
  // This folder is inside a repository, but is not one: the outer commit is not its own.
  assert.equal(says(), `${pkg.version} (development, commit unknown)`);
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'one');
  const commit = git('rev-parse', 'HEAD'), short = commit.slice(0, 12);
  assert.equal(says(), `${pkg.version} (development, ${short})`);
  git('tag', 'v0.0.1'); assert.equal(says(), `${pkg.version} (development, ${short})`, 'another version\'s tag');
  git('tag', `v${pkg.version}`); assert.equal(says(), pkg.version);
  writeFileSync(join(root, 'added.ts'), ''); assert.equal(says(), `${pkg.version} (development, ${short}, modified)`, 'a file git does not know');
  rmSync(join(root, 'added.ts')); assert.equal(says(), pkg.version);
  // More added files than one answer from git may hold (1 MiB): still this commit, and not the release.
  for (let i = 0; i < 5200; i++) writeFileSync(join(root, `${'x'.repeat(220)}-${i}`), '');
  assert.equal(says(), `${pkg.version} (development, ${short}, modified)`);
  git('clean', '-qfd'); assert.equal(says(), pkg.version);
  writeFileSync(join(root, 'package.json'), readFileSync('package.json', 'utf8') + '\n');
  assert.equal(says(), `${pkg.version} (development, ${short}, modified)`);
  // Installed: no .git, and the record that packing left.
  rmSync(join(root, '.git'), { recursive: true });
  writeFileSync(join(root, 'commit.json'), JSON.stringify({ release: false, commit, modified: false })); assert.equal(says(), `${pkg.version} (development, ${short})`);
  writeFileSync(join(root, 'commit.json'), JSON.stringify({ release: true, commit, modified: false })); assert.equal(says(), pkg.version);
});

test('commands: started through a symlink, each program with an entry check still runs', t => {
  const dir = scratch(t), state = join(dir, 'state');
  mkdirSync(state, { mode: 0o700 }); writeFileSync(join(state, 'config.json'), '{ not json');
  const run = (file, ...args) => {
    const link = join(dir, 'link-' + file); if (!existsSync(link)) symlinkSync(resolve('dist', file), link);
    return spawnSync(process.execPath, [link, ...args], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, AGENT_LINK_STATE: state } });
  };
  const daemon = run('daemon.js');
  assert.equal(daemon.status, 1); assert.match(daemon.stderr, /JSON/); assert.ok(!existsSync(join(state, 'daemon.json')));
  assert.equal(run('pane-session.js').status, 2);
  assert.match(run('codex-watch.js', '--reset', '9.9.9').stdout, /9\.9\.9: status cleared/);
  // Importing one starts nothing, whatever the importing process was given as arguments.
  const imported = spawnSync(process.execPath, ['-e', 'import(process.argv[2])', 'not-a-file', resolve('dist/daemon.js')], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, AGENT_LINK_STATE: state } });
  assert.equal(imported.status, 0, imported.stderr);
});
