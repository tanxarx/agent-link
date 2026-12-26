// The real package, installed the way a user installs it: one tarball, npm's own dependency resolution, an empty prefix and
// home. Run with `npm run test:package`; not part of `npm test`, because it needs the npm registry.
// AGENT_LINK_TARBALL  the tarball to test (CI: the one file every machine gets). Without it, one is packed from an unbuilt copy.
// AGENT_LINK_PACK_DIR an absolute folder for everything it writes; it must not exist. Default .build/p.
// AGENT_LINK_COMMIT   the commit the tarball must name. AGENT_LINK_RELEASE=1: it must be a release, which names none.
// Catches: files missing from the package, dependencies found only through a checkout around it (every module that is loaded
// is recorded and must lie inside the install), commands that do nothing through npm's symlinks, and a daemon that cannot
// start, refuse a second one, or stop. No Codex, Claude or model is involved.
import './sockets.cjs';
import './codex-home.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { appServer, published, tui } from './app-server.mjs';
import { blocks, section } from './docs.mjs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let dir = resolve(process.env.AGENT_LINK_PACK_DIR ?? '.build/p');
let home, prefix, installed, state, env, trace, commit = process.env.AGENT_LINK_COMMIT;
// Never spawnSync: the daemon is this process's child, and a stopped one would linger as a zombie.
const run = (command, args = [], { input = '', ...options } = {}) => new Promise(done => {
  const child = execFile(command, args, { env, cwd: home, timeout: 180_000, maxBuffer: 1 << 26, ...options }, (error, stdout, stderr) =>
    done({ status: error ? error.code ?? error.signal : 0, stdout, stderr }));
  child.stdin.on('error', () => {}); child.stdin.end(input);
});
const ok = async (command, args = [], options) => { const r = await run(command, args, options); assert.equal(r.status, 0, `${command} ${args}: ${r.status}\n${r.stdout}\n${r.stderr}`); return r.stdout; };
/** Every module file loaded since the last call; fails on one from outside the installed package. */
function loaded() {
  const files = existsSync(trace) ? [...new Set(readFileSync(trace, 'utf8').trim().split('\n'))].filter(f => f !== join(dir, 'trace.mjs')) : [];
  rmSync(trace, { force: true });
  for (const file of files) assert.ok(file.startsWith(installed + '/'), `loaded from outside the install: ${file}`);
  return files.map(f => f.slice(installed.length + 1));
}
async function daemon() {
  const child = spawn('agent-linkd', [], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
  const exit = new Promise(done => child.once('exit', (code, signal) => done({ code, signal })));
  for (let i = 0; i < 200 && !out.includes('listening on') && child.exitCode === null; i++) await sleep(50);
  return { child, exit, out: () => out, err: () => err };
}

before(() => {
  mkdirSync(dirname(dir), { recursive: true }); mkdirSync(dir, { mode: 0o700 }); dir = realpathSync(dir);
  home = join(dir, 'h'); prefix = join(dir, 'prefix'); trace = join(dir, 'trace.log'); state = join(home, '.local/state/agent-link');
  installed = join(prefix, 'lib/node_modules', pkg.name);
  for (const d of ['h', 'prefix', 'src', 't/cc-socks']) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
  // Records what Node resolves, in ES modules and in CommonJS dependencies.
  writeFileSync(join(dir, 'trace.mjs'), `import Module, { register } from 'node:module';
import { appendFileSync } from 'node:fs';
const log = ${JSON.stringify(trace)}, find = Module._resolveFilename;
Module._resolveFilename = function (...a) { const f = find.apply(this, a); if (f.startsWith('/')) appendFileSync(log, f + '\\n'); return f; };
register('data:text/javascript,' + encodeURIComponent('import { appendFileSync } from "node:fs"; import { fileURLToPath } from "node:url";' +
  'export async function resolve(s, c, next) { const r = await next(s, c); if (r.url.startsWith("file:")) appendFileSync(' + JSON.stringify(log) + ', fileURLToPath(r.url) + "\\\\n"); return r; }'));
`);
  const { PATH } = process.env;
  env = { PATH: `${join(prefix, 'bin')}:${dirname(process.execPath)}:${PATH}`, HOME: home, TMPDIR: join(dir, 't'), LANG: 'en_US.UTF-8',
    npm_config_prefix: prefix, npm_config_cache: join(dir, 'cache'), npm_config_update_notifier: 'false', GIT_CONFIG_GLOBAL: '/dev/null' };
});
after(async () => {
  if (existsSync(join(prefix, 'bin/agent-link'))) await run('agent-link', ['stop', '--force'], { env: { ...env, NODE_OPTIONS: '' } });
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('packed: the README\'s install commands work on an unbuilt copy, and leave the home folder empty', async () => {
  const src = join(dir, 'src'), commands = blocks(section('README.md', '## Install'))[0].trim().split('\n').slice(3);
  assert.deepEqual(commands.map(c => c.replace(/\d+\.\d+\.\d+/, 'V')), ['npm pack', 'npm install -g ./tanxarx-agent-link-V.tgz', 'agent-link --version']);
  const file = commands[1].split('./')[1];
  if (process.env.AGENT_LINK_TARBALL) { copyFileSync(process.env.AGENT_LINK_TARBALL, join(src, file)); commands.shift(); }
  else {
    for (const path of execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(p => p && existsSync(p))) cpSync(path, join(src, path));
    const git = (...args) => ok('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: src });
    await git('init', '-q'); await git('add', '.'); await git('commit', '-qm', 'copy'); commit = (await git('rev-parse', 'HEAD')).trim();
    await ok('npm', ['ci', '--no-audit', '--no-fund'], { cwd: src });
    assert.ok(!existsSync(join(src, 'dist')), 'not built yet');
  }
  const out = await ok('/bin/bash', ['-e'], { cwd: src, input: commands.join('\n') + '\n' });
  const build = process.env.AGENT_LINK_RELEASE ? '' : ` \\(development, ${commit ? commit.slice(0, 12) : '[0-9a-f]{12}'}\\)`;
  assert.match(out, new RegExp(`^${pkg.version.replaceAll('.', '\\.')}${build}$`, 'm'));
  assert.deepEqual(readdirSync(home), [], 'installing wrote nothing to the home folder');
  assert.ok(!existsSync(join(src, 'commit.json')), 'packing left no record behind');
  assert.equal(realpathSync(installed), installed, 'a real copy, not a link to the source');
  env.NODE_OPTIONS = `--import=${pathToFileURL(join(dir, 'trace.mjs')).href}`;
});

test('packed: agent-linkd starts, answers, refuses a second start and stops cleanly', async () => {
  const first = await daemon();
  assert.match(first.out(), new RegExp(`^agent-linkd listening on ${join(state, 'tools.sock')}$`, 'm'), first.err());
  assert.equal(JSON.parse(await ok('agent-link', ['hello'])).version, pkg.version);
  const status = JSON.parse(await ok('agent-link', ['status']));
  assert.equal(status.proxy, join(state, 'codex.sock')); assert.ok(existsSync(status.proxy));
  const second = await run('agent-linkd');
  assert.equal(second.status, 1); assert.match(second.stderr, /already/);
  assert.match(await ok('agent-link', ['stop']), /^Stopped the agent-link daemon/);
  assert.deepEqual(await first.exit, { code: 0, signal: null }, first.err());
  assert.deepEqual(readdirSync(state).filter(f => /sock|daemon\.json/.test(f)), []);
  assert.match(await ok('agent-link', ['stop']), /^No agent-link daemon is running/);
  const files = loaded();
  for (const part of ['dist/daemon.js', 'dist/cli.js', 'node_modules/ws/']) assert.ok(files.some(f => f.startsWith(part)), part);
});

test('packed: agent-linkd says why it cannot start', async () => {
  const config = join(state, 'config.json');
  writeFileSync(config, '{ not json');
  const r = await run('agent-linkd');
  assert.equal(r.status, 1); assert.match(r.stderr, /SyntaxError.*JSON/); assert.ok(!existsSync(join(state, 'tools.sock')));
  writeFileSync(config, '{ "grok": false }');
});

test('packed: agent-link starts the daemon itself, and its templates point into the install', async () => {
  assert.equal(await ok('agent-link', ['ensure']), join(state, 'codex.sock') + '\n');
  assert.deepEqual(JSON.parse(await ok('agent-link', ['status'])).readiness, { codex: true, peers: true, grok: false });
  await ok('agent-link', ['templates', join(home, 'files')]);
  const out = join(home, 'files'), names = readdirSync(out).sort();
  assert.deepEqual(names, ['agent-link-codex.zsh', 'codex-mcp.toml', 'grok-config.toml', 'local.agent-link.daemon.plist', 'superset-preset.json'], 'no job for the watcher, which is not shipped');
  const paths = names.flatMap(n => readFileSync(join(out, n), 'utf8').match(/\/[^'"<>\s]*\/dist\/[\w-]+\.js/g) ?? []);
  assert.equal(new Set(paths).size, 4, 'mcp, daemon, cli and pane-session');
  for (const path of paths) { assert.ok(path.startsWith(installed + '/dist/')); assert.ok(existsSync(path), path); }
  await ok('agent-link', ['stop']);
  loaded();
});

test('packed: agent-link codex opens a linked Codex from the shells this system has', async () => {
  // The stand-in Codex runs without the module trace: it is not part of the install.
  const at = join(dir, 'codex-bin'), log = join(dir, 'codex.log'), work = join(home, 'a project'); mkdirSync(at); mkdirSync(work);
  symlinkSync(resolve('test/fixtures/codex/codex'), join(at, 'codex'));
  const shells = [['/bin/bash', '--norc', '--noprofile', '-c'], ['/bin/zsh', '-f', '-c'], ['/bin/sh', '-c']].filter(([s]) => existsSync(s));
  for (const [shell, ...flags] of shells) {
    rmSync(log, { force: true });
    const r = await run(shell, [...flags, 'agent-link codex "hello there"'], { cwd: work, env: { ...env, NODE_OPTIONS: '', PATH: `${at}:${env.PATH}`, FAKE_LOG: log } });
    assert.equal(r.status, 7, `${shell}: ${r.stderr}`); // the stand-in's own exit status
    const tui = readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)).find(c => c.kind === 'codex');
    assert.deepEqual([tui.cwd, tui.argv.toSpliced(1, 1)], [work, ['--remote', '-C', work, 'hello there']]); assert.match(tui.argv[1], new RegExp(`^unix://${state}/cx-[0-9a-f]{12}$`));
  }
  assert.equal(JSON.parse(await ok('agent-link', ['status'])).codex_servers.length, 1, 'one server for all of them');
  assert.match(await ok('agent-link', ['stop']), /^Stopped the agent-link daemon/);
  loaded();
});

test('packed: on this empty home the installed daemon accepts the releases that its own page lists, and says what to do about others', async () => {
  const page = join(installed, 'docs/compatibility.md'), { rows, accepts } = published(page), config = join(state, 'config.json'), up = join(dir, 'up.sock');
  const releases = [...new Set(rows.flatMap(r => { const [major, minor, patch] = r.split('.'); return [r.replace('x', '0'), `${major}.${minor}.${patch === 'x' ? 7 : Number(patch) + 1}`, `${major}.${Number(minor) + 1}.0`]; }))];
  const next = releases[2]; // one minor past the newest listed one, which the page has first
  const kept = readFileSync(config, 'utf8'), ws = createRequire(join(installed, 'dist/cli.js'))('ws'), server = await appServer(ws, up, next);
  writeFileSync(config, JSON.stringify({ ...JSON.parse(kept), codex: { backend: up } }));
  const running = await daemon(), open = [];
  try {
    assert.match(running.out(), /listening on/, running.err()); assert.ok(!existsSync(join(state, 'codex-admitted.json')));
    for (const release of releases) { const t = await tui(ws, join(state, 'codex.sock')); open.push(t); await t.open(release); }
    const native = async (...command) => new Map(JSON.parse(await ok('agent-link', command)).filter(e => e.harness === 'codex').map(e => [e.native.slice('session-'.length), e]));
    const joined = await native('endpoints'), refused = await native('candidates');
    assert.deepEqual([...joined.keys()].sort(), releases.filter(accepts).sort()); assert.deepEqual([...refused.keys()].sort(), releases.filter(r => !accepts(r)).sort());
    const newest = refused.get(next)
    assert.equal(newest.code, 'UNTESTED_VERSION'); assert.ok(accepts(newest.suggested));
    for (const part of [`Codex ${next} `, `agent-link ${pkg.version}`, `@openai/codex@${newest.suggested}`]) assert.ok(newest.reason.includes(part), part);
    const said = await run('agent-link', ['ensure']);
    assert.equal(said.status, 0); assert.equal(said.stdout, join(state, 'codex.sock') + '\n'); assert.ok(said.stderr.includes(newest.reason), said.stderr);
  } finally { for (const t of open) t.close(); running.child.kill('SIGTERM'); await running.exit; await server.close(); writeFileSync(config, kept); }
  loaded();
});

test('packed: agent-link doctor runs from the install on this empty home, without a daemon and with one', async () => {
  const doctor = async () => { const r = await run('agent-link', ['doctor', '--json'], { env: { ...env, PATH: `${join(prefix, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin` } }); assert.equal(r.status, 1, r.stderr); assert.ok(!r.stdout.includes(home)); return JSON.parse(r.stdout); };
  const codes = r => r.checks.map(c => c.code), before = readdirSync(state).sort(), without = await doctor();
  assert.ok(codes(without).includes('DAEMON_NOT_RUNNING')); assert.deepEqual(readdirSync(state).sort(), before, 'it created nothing');
  await ok('agent-link', ['ensure']); const now = await doctor();
  assert.equal(now.daemon.version, pkg.version); for (const code of ['DAEMON_RUNNING', 'NO_AGENTS']) assert.ok(codes(now).includes(code), `${code}: ${codes(now)}`);
  await ok('agent-link', ['restart']); await ok('agent-link', ['stop']);
  assert.ok(existsSync(join(installed, 'docs/troubleshooting.md'))); loaded();
});

test('packed: agent-link-mcp answers over stdio with the package\'s version and its five tools', async () => {
  const send = (id, method, params = {}) => JSON.stringify({ jsonrpc: '2.0', ...(id ? { id } : {}), method, params }) + '\n';
  const out = await ok('agent-link-mcp', [], { input: send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }) +
    send(0, 'notifications/initialized') + send(2, 'tools/list') });
  const [hello, tools] = out.trim().split('\n').map(l => JSON.parse(l).result);
  assert.deepEqual(hello.serverInfo, { name: 'agent-link', version: pkg.version });
  assert.deepEqual(tools.tools.map(t => t.name).sort(), ['inbox', 'list_agents', 'message_status', 'reply', 'send']);
  assert.ok(loaded().some(f => f.startsWith('node_modules/@modelcontextprotocol/sdk/')));
});

test('packed: agent-link setup links the package\'s instructions, a second run changes nothing, and uninstall leaves the rest', async () => {
  const at = join(dir, 'agents-bin'), PATH = `${at}:${env.PATH}`, link = agent => join(home, agent, 'skills/agent-link'), all = () => readdirSync(home, { recursive: true }).filter(f => !/mail\.sqlite/.test(f)).sort(), before = all(), kept = readFileSync(join(state, 'config.json'), 'utf8');
  mkdirSync(at); for (const [name, says] of [['codex', 'codex-cli 0.180.0'], ['claude', '2.1.358 (Claude Code)']]) writeFileSync(join(at, name), `#!/bin/sh\necho "${says}"\n`, { mode: 0o755 });
  assert.match(await ok('agent-link', ['setup', '--dry-run'], { env: { ...env, PATH } }), /Nothing was changed \(--dry-run\)/); assert.deepEqual(all(), before);
  assert.equal((await run('agent-link', ['setup'], { env: { ...env, PATH } })).status, 1); assert.deepEqual(all(), before);
  await ok('agent-link', ['setup', '--yes'], { env: { ...env, PATH } });
  for (const agent of ['.claude', '.agents']) assert.equal(realpathSync(join(link(agent), 'SKILL.md')), join(installed, 'skills/agent-link/SKILL.md'));
  const once = all(); assert.match(await ok('agent-link', ['setup', '--yes'], { env: { ...env, PATH } }), /Nothing to change/); assert.deepEqual(all(), once);
  assert.match(await ok('agent-link', ['uninstall', '--yes']), /npm uninstall -g @tanxarx\/agent-link/); assert.deepEqual(all(), before); assert.equal(readFileSync(join(state, 'config.json'), 'utf8'), kept); assert.ok(existsSync(join(state, 'mail.sqlite')));
  loaded();
});

test('packed: the skill, linked as docs/setup.md says, finds the installed CLI', async () => {
  const links = blocks(section(join(installed, 'docs/setup.md'), '## The instructions for agents'))[0];
  for (let i = 0; i < 2; i++) await ok('/bin/bash', ['-e'], { input: links, env: { ...env, NODE_OPTIONS: '' } });
  const find = blocks(section(join(installed, 'skills/agent-link/SKILL.md'), '## The `agent-link` command'))[0];
  for (const agent of ['.claude', '.agents'])
    assert.equal(await ok('/bin/sh', ['-c', find.replace('<folder of this SKILL.md>', join(home, agent, 'skills/agent-link'))]), join(installed, 'dist/cli.js') + '\n');
  // A copied skill falls back to the command on PATH, which it recognises by its help.
  assert.match(await ok('/bin/sh', ['-c', 'command -v agent-link && agent-link help']), /bin\/agent-link\n[^]*\| candidates \|/);
  loaded();
});

test('packed: control, a dependency missing from the install is noticed even with a checkout around it', async () => {
  const ws = join(installed, 'node_modules/ws'), away = join(dir, 'ws');
  renameSync(ws, away);
  try {
    const d = await daemon(); d.child.kill('SIGTERM');
    const { code } = await d.exit;
    if (code === 0 || d.out().includes('listening')) assert.throws(loaded, /loaded from outside the install/);
    else assert.match(d.err(), /Cannot find package 'ws'/);
  } finally { renameSync(away, ws); rmSync(trace, { force: true }); }
});
