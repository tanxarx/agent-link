// Boundary owner: `agent-link codex` as a person types it, in bash and zsh with a clean environment and an empty home.
// Catches: a second definition of the argument rules, a launch that opens Codex unlinked after a failure, a wrapper that
// leads back here, an identity leaked into the shared server, two servers from two launches at once, a server that is
// stopped while used or left behind, and an install that is moved off Codex's own server.
// The CLI, daemon and server manager are real; test/fixtures/codex/codex stands in for Codex. The real one is checked by
// scripts/live-launcher.mjs.
import './sockets.cjs';
import { ownCodexHome } from './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Codex } from '../dist/codex.js';
import { CodexServers } from '../dist/codex-server.js';
import { readStart } from '../dist/identity.js';
import { call, createFile, listen, openSocket, removeMade, socketFits } from '../dist/ipc.js';
import { endOwn, signalOwn } from './own.mjs';
import { linux, notOnLinux } from './platform.mjs';
import { chooseServer } from '../dist/launch.js';
import { acquireLock } from '../dist/lock.js';
import { Router } from '../dist/router.js';
import { Store } from '../dist/store.js';

const fake = resolve('test/fixtures/codex/codex');
async function until(what, f, ms = 20_000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = await f(); if (v) return v; } assert.fail(`timed out: ${what}`); }
/** The keepers of a state directory, by their command line. */
const keepers = state => execFileSync('ps', ['-axwwo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter(l => /codex-keeper\.js/.test(l) && l.includes(basename(join(state, '..')))).map(l => Number.parseInt(l, 10));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

function setup(t, config = { peers: false, grok: false }) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = realpathSync(mkdtempSync(resolve('.build/runtime/la-'))), state = join(dir, 's é'), bin = join(dir, 'bin'), work = join(dir, "my 'work' $x");
  for (const d of [state, bin, work]) mkdirSync(d, { mode: 0o700 });
  if (config) writeFileSync(join(state, 'config.json'), JSON.stringify(config));
  symlinkSync(resolve('dist/cli.js'), join(bin, 'agent-link')); chmodSync('dist/cli.js', 0o755);
  symlinkSync(process.execPath, join(bin, 'node')); symlinkSync(fake, join(bin, 'codex'));
  const log = join(dir, 'log'), env = { HOME: dir, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, AGENT_LINK_STATE: state, FAKE_LOG: log };
  const calls = kind => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []).filter(c => !kind || c.kind === kind);
  const run = (line, extra = {}, shell = ['/bin/bash', '--norc', '--noprofile'], cwd = work) => new Promise(done => {
    const p = spawn(shell[0], [...shell.slice(1), '-c', line], { cwd, env: ownCodexHome({ ...env, ...extra }, cwd), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('exit', (status, signal) => done({ status, signal, out, err }));
  });
  const record = name => { try { return JSON.parse(readFileSync(join(state, name), 'utf8')); } catch { return undefined; } }, daemon = () => record('daemon.json')?.pid;
  /** Signals the daemon, a Codex server or a keeper of this test. A server records its own start; a keeper is its parent. */
  const kill = (pid, signal = 'SIGKILL') => {
    const server = calls('server').find(c => c.pid === pid || c.ppid === pid);
    signalOwn(server?.pid === pid ? server : server && keepers(state).includes(pid) ? { pid, start: readStart(pid) } : { ...record('daemon.json'), pid }, signal);
  };
  const first = []; // what has to end before the folder goes
  t.after(async () => { for (const end of first) await end(); endOwn([record('daemon.json')]); endOwn([...calls('server'), ...calls('background')]); rmSync(dir, { recursive: true, force: true }); });
  return { dir, state, bin, work, env, calls, run, first, kill, status: () => call(join(state, 'tools.sock'), { method: 'status' }), daemon };
}
/** Codex's background socket lies deep below the Codex home, too deep for a test's folder. So here that home is named from the folder that everything
 * runs in, and stays so: agent-link would make it a full path. */
const near = { HOME: '.', NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent("import p from 'node:path'; import { syncBuiltinESMExports } from 'node:module'; const full = p.resolve; p.resolve = (...a) => a.length === 1 && ['.codex', 'other'].includes(a[0]) ? a[0] : full(...a); syncBuiltinESMExports();")}` };
const zsh = linux ? undefined : ['/bin/zsh', '-f']; // undefined: bash, where zsh is not the default shell
/** The proxy socket of the one owned server the last Codex was sent to. */
const own = s => { const at = s.calls('codex').at(-1).argv[1].slice('unix://'.length); assert.match(at.slice(s.state.length), /^\/cx-[0-9a-f]{12}$/); return at; };

test('agent-link codex: from bash and zsh it opens a linked Codex in this folder, on a server of its own', async t => {
  if (linux) t.diagnostic('checked with bash only: zsh is the default shell on macOS, not here');
  for (const [name, shell, extra] of [['bash', undefined, {}], ['zsh', zsh, {}],
    // Node before 22.15 cannot replace its process: Codex runs as a child, with the same result.
    ['no execve', zsh, { NODE_OPTIONS: '--import=data:text/javascript,process.execve=undefined' }]]) {
    const s = setup(t), ids = { CLAUDE_CODE_SESSION_ID: 'c', CODEX_THREAD_ID: 'x', PI_SESSION_ID: 'p', SUPERSET_TERMINAL_ID: 't', PARADEV_PANE_ID: 'v', MARK: 'kept' };
    const r = await s.run('agent-link codex -m o3 "say \'hi\'"', { ...ids, ...extra }, shell);
    assert.equal(r.status, 7, `${name}: Codex's own exit status\n${r.err}`); assert.equal(r.err, '', name);
    const proxy = own(s), [server] = s.calls('server'), [tui] = s.calls('codex');
    assert.deepEqual(tui.argv, ['--remote', `unix://${proxy}`, '-C', s.work, '-m', 'o3', "say 'hi'"]);
    assert.equal(tui.cwd, s.work); assert.deepEqual(tui.env, ids, 'the terminal\'s own Codex keeps its environment');
    assert.deepEqual(server.env, { MARK: 'kept' }, 'the shared server gets no session or pane identity');
    const c = JSON.stringify(server.argv);
    assert.deepEqual(server.argv.slice(0, 3), ['app-server', '--listen', server.argv[2]]); assert.match(server.argv[2].slice(`unix://${s.state}`.length), /^\/u[0-9a-f]{6}\w{6}\/s$/);
    assert.deepEqual(server.argv.filter((a, i) => server.argv[i - 1] === '-c').map(a => a.split('=')[0]),
      ['command', 'args', 'env.AGENT_LINK_STATE', 'env.AGENT_LINK_SOCKET'].map(k => `mcp_servers.agent-link.${k}`), 'only where agent-link\'s tools are');
    assert.doesNotMatch(c, /approv|sandbox|hooks|bypass/i, 'no permission is decided for the user');
    assert.deepEqual(s.calls('daemon'), [], 'Codex\'s own background server is not involved');
    // The daemon must not be a child of what this process became, or a dead one would never be collected.
    assert.notEqual(s.daemon(), undefined); assert.notEqual(tui.pid, server.ppid); assert.deepEqual(keepers(s.state), [server.ppid], 'the server is its keeper\'s child');
    assert.deepEqual(readdirSync(s.dir).filter(f => f.startsWith('.')), [], 'nothing is written to the home folder');
  }
});

test('agent-link codex: a lone SIGTERM to the launcher ends Codex too, whichever way it runs', async t => {
  for (const extra of [{}, { NODE_OPTIONS: '--import=data:text/javascript,process.execve=undefined' }]) {
    const s = setup(t), hold = join(s.dir, 'hold'); writeFileSync(hold, '');
    const p = spawn(join(s.bin, 'agent-link'), ['codex'], { cwd: s.work, env: { ...s.env, ...extra, FAKE_TUI_HOLD: hold }, stdio: 'ignore' }), exit = new Promise(r => p.once('exit', (c, sig) => r([c, sig])));
    const [tui] = await until('the TUI', () => s.calls('codex').length && s.calls('codex'));
    if (!extra.NODE_OPTIONS && process.execve) assert.equal(tui.pid, p.pid, 'Codex took the process over');
    p.kill('SIGTERM'); await exit; await until('Codex gone', () => !alive(tui.pid));
  }
});

/** An app-server of the owner's own, named in config.json. */
async function backend(s, version = '0.180.0') {
  const socket = join(s.state, 'up.sock'); writeFileSync(join(s.state, 'config.json'), JSON.stringify({ codex: { backend: socket }, peers: false, grok: false }));
  const p = spawn(fake, ['app-server', '--listen', `unix://${socket}`], { env: { ...s.env, FAKE_VERSION: version }, stdio: 'ignore' });
  s.first.push(() => p.kill('SIGKILL')); await until('the backend', () => existsSync(socket)); return p;
}

test('agent-link codex: what is not a linked session runs as typed, and says so', async t => {
  const s = setup(t);
  const exec = await s.run('agent-link codex exec "do it" -p work');
  assert.equal(exec.status, 7); assert.match(exec.err, /^agent-link: running Codex as typed, not linked to agent-link \(exec\)\.\n$/);
  assert.match((await s.run('agent-link codex --no-daemon hi')).err, /not linked to agent-link \(--no-daemon\)/);
  const info = await s.run('agent-link codex --version'); assert.deepEqual([info.status, info.out, info.err], [0, 'codex-cli 0.180.0\n', '']);
  assert.deepEqual(s.calls().map(c => c.argv), [['exec', 'do it', '-p', 'work'], ['--no-daemon', 'hi']]); assert.equal(s.daemon(), undefined, 'and starts nothing');
});

test('agent-link codex: a session that cannot be linked is an error with its reason, never an unlinked Codex', async t => {
  const refused = async (name, reason, { config, env = {}, line = 'agent-link codex hi', before } = {}) => {
    const s = setup(t, config); await before?.(s);
    const r = await s.run(line, env);
    assert.equal(r.status, 1, name); assert.match(r.err, reason, name); assert.match(r.err, /agent-link: Codex was not opened\.\n$/, name);
    assert.deepEqual(s.calls('codex'), [], `${name}: no Codex opened`); return s;
  };
  await refused('profile', /does not apply a profile \(-p work\) to a linked session/, { line: 'agent-link codex -p work hi' });
  const old = await refused('version', /Codex 0\.179\.0 is outside the tested .*0\.180\.0 range of agent-link .*Codex itself keeps working.*npm install -g @openai\/codex@[^]*To open this Codex without agent-link, run codex/, { env: { FAKE_VERSION: '0.179.0' } }); assert.deepEqual(old.calls('server'), []);
  await refused('server', /did not start: it ended with status 3\nfake: no such model provider/, { env: { FAKE_SERVER_EXIT: '3' } });
  await refused('turned off', /Codex is turned off in .*config\.json/, { config: { codex: false, peers: false, grok: false } });
  await refused('unreadable Codex configuration', /could not read its configuration:\nError: failed to load bootstrap/, { env: { FAKE_ENTRY: 'broken' } });
  await refused('daemon', /JSON/, { before: s => writeFileSync(join(s.state, 'config.json'), '{ nope') });
  await refused('managed server failed', /'codex app-server daemon start' failed/, { env: { FAKE_ENTRY: '1', FAKE_DAEMON_EXIT: '1' } });
  await refused('managed server of another version', /Codex 0\.179\.0 is outside the tested/, { env: { FAKE_ENTRY: '1', FAKE_MANAGED_VERSION: '0.179.0', ...near } });
  await refused('backend that is not there', /the Codex app-server behind agent-link \(\/nonexistent\/none\.sock\) does not answer/, { config: { codex: { backend: '/nonexistent/none.sock' }, peers: false, grok: false } });
  await refused('backend of another version', /Codex 0\.179\.0 is outside the tested/, { before: s => backend(s, '0.179.0') });
  await refused('managed server that is not there', /behind agent-link \(.*app-server-control\.sock\) does not answer/, { env: { FAKE_ENTRY: '1', FAKE_DAEMON_GONE: '1', ...near } });
  await refused('no Codex', /Codex was not found on PATH\. Install it/, { before: s => rmSync(join(s.bin, 'codex')) });
});

test('agent-link codex: a state folder too long for a socket is refused by name before anything starts', async t => {
  const s = setup(t), long = join(s.dir, 'x'.repeat(60), 's');
  const r = await s.run('agent-link codex hi', { AGENT_LINK_STATE: long });
  assert.equal(r.status, 1); assert.match(r.err, /socket path is \d+ bytes and this system allows \d+: .*tools\.sock; use a shorter folder \(AGENT_LINK_STATE/);
  assert.ok(!existsSync(long)); assert.deepEqual(s.calls('codex'), []);
  const at = n => '/' + 'x'.repeat(n - 1);
  socketFits(at(103), 'darwin'); assert.throws(() => socketFits(at(104), 'darwin'), /104 bytes and this system allows 103/);
  socketFits(at(107), 'linux'); assert.throws(() => socketFits(at(108), 'linux'), /allows 107/);
});

test('agent-link codex: finds Codex past a wrapper or function that leads back here, and past other programs', async t => {
  const s = setup(t), front = join(s.dir, 'front'), other = join(s.dir, 'other'); mkdirSync(front); mkdirSync(other);
  writeFileSync(join(front, 'codex'), '#!/bin/sh\nexec agent-link codex "$@"\n'); chmodSync(join(front, 'codex'), 0o755);
  writeFileSync(join(other, 'codex'), '#!/bin/sh\necho "codex, a different tool"\n'); chmodSync(join(other, 'codex'), 0o755);
  const PATH = `${front}:${other}:${s.env.PATH}`;
  for (const line of ['agent-link codex hi', 'codex hi', 'codex() { agent-link codex "$@"; }; codex hi']) {
    const n = s.calls('codex').length, r = await s.run(line, { PATH });
    assert.equal(r.status, 7, r.err); assert.equal(s.calls('codex').length, n + 1, `${line}: opened once`);
    assert.equal(s.calls('codex').at(-1).env.AGENT_LINK_CODEX_PROBE, undefined);
  }
  rmSync(join(s.bin, 'codex'));
  const none = await s.run('agent-link codex hi', { PATH });
  assert.equal(none.status, 1); assert.match(none.err, /not found on PATH\. Passed over:\n .*front\/codex: agent-link: this codex leads back to agent-link\n .*other\/codex: did not answer/);
});

test('agent-link codex: launches at the same moment share one server and one daemon', async t => {
  const s = setup(t), all = await Promise.all([1, 2, 3, 4].map(i => s.run(`agent-link codex "launch ${i}"`, {}, i % 2 ? zsh : undefined)));
  for (const r of all) assert.equal(r.status, 7, r.err);
  assert.equal(s.calls('server').length, 1); assert.equal(new Set(s.calls('codex').map(c => c.argv[1])).size, 1);
  // Another account's home or another version is not the same server.
  const [first] = (await s.status()).codex_servers;
  assert.equal((await s.run('agent-link codex hi', { CODEX_HOME: join(s.dir, 'second') })).status, 7);
  assert.equal((await s.run('agent-link codex hi', { FAKE_VERSION: '0.178.0' })).status, 7);
  const both = await Promise.all(['third', 'fourth'].map(h => s.run('agent-link codex hi', { CODEX_HOME: join(s.dir, h) }))); assert.deepEqual(both.map(r => r.status), [7, 7], both.map(r => r.err).join('')); // two new servers at once
  const now = (await s.status()).codex_servers.slice(0, 3);
  assert.deepEqual(now.map(x => [x.version, x.home]), [['0.180.0', join(s.dir, '.codex')], ['0.180.0', join(s.dir, 'second')], ['0.178.0', join(s.dir, '.codex')]]);
  assert.equal(now[0].pid, first.pid); assert.equal(new Set(now.map(x => x.pid)).size, 3);
});

test('agent-link codex: an install set up for Codex\'s own server stays on it, and config.json decides otherwise', async t => {
  const cases = [
    ['an entry in config.toml', {}, { FAKE_ENTRY: '1' }, 'managed'], ['none', {}, {}, 'own'],
    ['server: managed', { codex: { server: 'managed' } }, {}, 'managed'], ['server: own', { codex: { server: 'own' } }, { FAKE_ENTRY: '1' }, 'own'],
    ['a backend of the owner\'s', { codex: { backend: 'up.sock' } }, {}, 'backend'],
  ];
  for (const [name, config, extra, want] of cases) {
    const s = setup(t, { peers: false, grok: false, ...config });
    if (want === 'backend') await backend(s);
    // Codex's own server has a long fixed path; a home named `.` keeps it inside the limit from any checkout.
    const n = s.calls('server').length, r = await s.run('agent-link codex hi', { ...extra, ...near, CODEX_THREAD_ID: 'x' });
    assert.equal(r.status, 7, `${name}: ${r.err}`);
    if (want === 'own') own(s); else assert.equal(s.calls('codex')[0].argv[1], `unix://${join(s.state, 'codex.sock')}`, name);
    assert.deepEqual(s.calls('daemon').map(c => [c.argv.join(' '), c.env]), want === 'managed' ? [['app-server daemon start', {}]] : [], name);
    assert.equal(s.calls('server').length - n, want === 'own' ? 1 : 0, name);
  }
  // Another account's background server than the one the daemon is in front of.
  const s = setup(t); assert.equal((await s.run('agent-link ensure --daemon-only', near)).status, 0);
  const other = await s.run('agent-link codex hi', { FAKE_ENTRY: '1', ...near, CODEX_HOME: 'other' });
  assert.equal(other.status, 1); assert.match(other.err, /Codex's background server here is .*other\/app-server-control.*may be another account/); assert.deepEqual(s.calls('codex'), []);
  assert.equal((await s.run('agent-link stop')).status, 0); assert.equal((await s.run('agent-link codex hi', { FAKE_ENTRY: '1', ...near, CODEX_HOME: 'other' })).status, 7, 'a daemon started with that home is in front of its server');
  const bad = setup(t, { codex: { server: 'both' }, peers: false, grok: false });
  assert.match((await bad.run('agent-link codex hi')).err, /codex\.server in .* must be "own" or "managed"/);
});

/** The server manager with a short unused time, in this process. */
async function manager(s, keep = 150, log = () => {}) {
  const store = new Store(join(s.dir, `m${Math.random()}.sqlite`)), codex = new Codex(store, new Router(store), join(s.state, `m${Date.now()}.sock`), '/none', log);
  const servers = new CodexServers(s.state, join(s.state, 'tools.sock'), codex, async path => { assert.ok(!existsSync(path), 'a socket is on record before it appears'); }, keep);
  const step = setInterval(() => servers.step(), 25); let open = true;
  const close = async () => { if (!open) return; open = false; clearInterval(step); await servers.close(); await codex.close(); store.close(); };
  s.first.push(close);
  return { servers, codex, close,
    open: async (env = {}, more = {}) => { const { proxy } = await servers.open({ bin: fake, version: '0.180.0', home: join(s.dir, '.codex'), env: { ...s.env, ...env }, pid: 2 ** 22, ...more }); return { proxy, pid: servers.list().at(-1).pid }; } };
}
/** What servers and proxies leave in the state directory while they exist. */
const sockets = s => readdirSync(s.state).filter(f => /^(cx-|u)[0-9a-f]{6}/.test(f));
const windows = s => JSON.parse(readFileSync(join(s.state, 'codex-windows.json'), 'utf8')).windows;
/** A process that stands for an open terminal window. */
const terminal = s => { const p = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }); s.first.push(() => p.kill('SIGKILL')); return p; };
/** A restored server gets the daemon's environment, here this process's. */
const daemonEnv = (s, env = {}) => { const was = { ...process.env }; Object.assign(process.env, { FAKE_LOG: s.env.FAKE_LOG, ...env }); s.first.push(() => { for (const k of ['FAKE_LOG', ...Object.keys(env)]) if (k in was) process.env[k] = was[k]; else delete process.env[k]; }); };
const tui = (s, proxy, hold) => spawn(fake, ['--remote', `unix://${proxy}`], { env: { ...s.env, FAKE_TUI_HOLD: hold }, stdio: 'ignore' });

test('owned Codex server: it runs while a TUI is connected or a thread is loaded, and then ends without a trace', async t => {
  const s = setup(t), m = await manager(s), loaded = join(s.dir, 'loaded'), hold = join(s.dir, 'hold');
  writeFileSync(loaded, ''); writeFileSync(hold, '');
  const { proxy, pid } = await m.open({ FAKE_LOADED: loaded }), p = tui(s, proxy, hold);
  await until('linked', () => m.servers.list()[0].linked === 1);
  rmSync(loaded); await sleep(700); assert.ok(alive(pid), 'a connected TUI keeps it');
  writeFileSync(loaded, ''); rmSync(hold); await new Promise(r => p.once('exit', r));
  await sleep(700); assert.ok(alive(pid), 'a loaded thread keeps it: a turn may still run');
  rmSync(loaded); await until('ended', () => !m.servers.list().length && !alive(pid));
  // The launcher becomes the window: while it lives, connected or not yet, the server stays.
  const window = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }), next = await m.open({}, { pid: window.pid });
  await sleep(700); assert.ok(alive(next.pid)); assert.deepEqual(await m.servers.using(), ['1 open Codex window']);
  window.kill('SIGKILL'); await until('ended', () => !m.servers.list().length && !alive(next.pid));
  await until('its sockets gone', () => !sockets(s).length);
});

test('owned Codex server: one that dies is started again for the TUI that reconnects, once for all of them', async t => {
  const s = setup(t), m = await manager(s, 2000), hold = join(s.dir, 'hold'); writeFileSync(hold, '');
  const { proxy, pid } = await m.open(), all = [1, 2, 3].map(() => tui(s, proxy, hold)); t.after(() => { for (const p of all) p.kill('SIGKILL'); });
  await until('linked', () => m.servers.list()[0].linked === 3);
  await s.kill(pid);
  const next = await until('another server', () => { const [e] = m.servers.list(); return e?.linked === 3 && e.pid && e.pid !== pid && e; });
  assert.ok(alive(next.pid)); assert.equal(s.calls('server').length, 2, 'three windows that come back at once get one server');
  assert.equal(sockets(s).filter(f => f.startsWith('u')).length, 1, 'the killed one\'s folder is cleared'); rmSync(hold);
});

test('daemon restart: the keeper lets a running turn finish, and only then an open window gets a new server', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), loaded = join(s.dir, 'loaded'), window = terminal(s); writeFileSync(hold, ''); writeFileSync(loaded, ''); daemonEnv(s);
  const first = await manager(s), { proxy, pid } = await first.open({ FAKE_LOADED: loaded, FAKE_WORKING: '1', SECRET: 'x'.repeat(20) }, { pid: window.pid }), p = tui(s, proxy, hold); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', () => first.servers.list()[0].linked === 1);
  assert.doesNotMatch(readFileSync(join(s.state, 'codex-windows.json'), 'utf8'), /SECRET|xxxx/, 'no environment on disk');
  await first.close(); const second = await manager(s, 2000); await second.servers.restore(); assert.ok(lstatSync(proxy).isSocket(), 'the window finds its proxy');
  await sleep(2500); assert.ok(alive(pid), 'the turn runs'); assert.equal(second.servers.list()[0].linked, 0); assert.equal(s.calls('server').length, 1, 'no second server that would be refused the session');
  assert.deepEqual(await second.servers.using(), ['1 open Codex window']);
  await assert.rejects(second.open(), { code: 'CODEX_SERVER_ENDING' }); // nor for a new window: it would be the same server
  rmSync(loaded); await until('the old server ended', () => !alive(pid));
  await until('the window is back', () => second.servers.list()[0]?.linked === 1); const next = second.servers.list()[0].pid; assert.notEqual(next, pid); assert.equal((await second.open()).pid, next, 'a launch shares it');
  rmSync(hold); window.kill('SIGKILL'); await until('ended', () => !alive(next) && !keepers(s.state).length); await until('no trace', () => !sockets(s).length); assert.deepEqual(windows(s), []);
});

test('daemon restart: without a running turn the keeper ends the server at once, also for a killed daemon that nobody replaces', async t => {
  // A turn that waits for a person has nobody to answer it any more.
  for (const [what, signal, env] of [['idle', 'SIGKILL', {}], ['idle', 'SIGTERM', {}], ['asking', 'SIGKILL', { FAKE_WORKING: 'asks' }]]) {
    const s = setup(t), loaded = join(s.dir, 'loaded'); writeFileSync(loaded, '');
    assert.equal((await s.run('agent-link codex hi', { FAKE_LOADED: loaded, ...env })).status, 7);
    const [server] = s.calls('server'); assert.ok(alive(server.pid)); await s.kill(s.daemon(), signal);
    await until(`${what}: ended without a daemon`, () => !alive(server.pid) && !keepers(s.state).length, 5000); assert.deepEqual(sockets(s).filter(f => f.startsWith('u')), [], what);
  }
});

test('daemon restart: a turn that does not end, and a server that does not answer, are ended when their time is up', async t => {
  for (const env of [{ FAKE_WORKING: '1' }, { FAKE_MUTE: 'mute' }]) {
    const s = setup(t), loaded = join(s.dir, 'loaded'), m = await manager(s); writeFileSync(loaded, '');
    const { pid } = await m.open({ FAKE_LOADED: loaded, ...env, FAKE_MUTE: join(s.dir, 'mute'), AGENT_LINK_LINGER_MS: '4000' }); if (env.FAKE_MUTE) writeFileSync(join(s.dir, 'mute'), '');
    await m.close(); await sleep(2000); assert.ok(alive(pid)); await until('ended', () => !alive(pid) && !keepers(s.state).length, 12_000);
  }
});

test('daemon restart: one while the server is still starting leaves nothing', async t => {
  const s = setup(t), m = await manager(s), opening = m.open({ FAKE_SLOW_START: '1500' }).catch(String); await until('started', () => s.calls('server').length);
  await m.close(); await until('ended', () => !alive(s.calls('server')[0].pid) && !keepers(s.state).length); await opening; assert.deepEqual(sockets(s).filter(f => f.startsWith('u')), []);
});

test('only its own: a server behind a wrapper script is ended with it; what does not end is left alone and named', async t => {
  const s = setup(t), wrapper = join(s.dir, 'wrapper'), m = await manager(s, 60_000); let i = 0;
  const behind = async start => { writeFileSync(wrapper, `#!/bin/sh\n${start}\n`); chmodSync(wrapper, 0o755); await m.open({}, { bin: wrapper, home: join(s.dir, `h${i++}`) }); return s.calls('server').at(-1).pid; };
  const passes = await behind(`'${fake}' "$@" & trap "kill $!" TERM; wait; wait`), replaced = await behind(`exec '${fake}' "$@"`);
  const keeps = await behind(`'${fake}' "$@" & wait`); // ends alone when it is told to: its Codex is no child of the keeper's, so nothing proves whose it is
  await m.servers.close(true); await until('two ended', () => !alive(passes) && !alive(replaced)); assert.ok(alive(keeps)); s.first.push(() => endOwn(s.calls('server')));
  assert.equal(m.servers.left.length, 1); assert.match(m.servers.left[0], /which still answers/);
});

test('only its own: a server whose keeper was killed is used while it answers, never signalled, and named', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), loaded = join(s.dir, 'loaded'); writeFileSync(hold, ''); writeFileSync(loaded, '');
  const p = spawn(join(s.bin, 'agent-link'), ['codex'], { cwd: s.work, env: { ...s.env, FAKE_TUI_HOLD: hold, FAKE_LOADED: loaded }, stdio: 'ignore' }); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', async () => s.calls('codex').length && (await s.status()).codex_servers[0]?.linked === 1);
  const [{ pid, ppid }] = s.calls('server'); await s.kill(ppid); await until('no keeper', () => !keepers(s.state).length); await sleep(500);
  assert.deepEqual((await s.status()).codex_servers.map(e => [e.pid, e.linked]), [[pid, 1]]); assert.equal((await s.run('agent-link codex hi')).status, 7); assert.equal(s.calls('server').length, 1);
  const r = await s.run('agent-link stop --force'); assert.equal(r.status, 0, r.err); assert.match(r.err, new RegExp(`left alone: the Codex server with process ${pid}`)); assert.doesNotMatch(r.out, /Stopped \d+ Codex server/);
  assert.ok(alive(pid)); assert.match(readFileSync(join(s.state, 'daemon.log'), 'utf8'), new RegExp(`the keeper of the Codex server with process ${pid} ended before it`));
  // The next daemon has nothing to do with it either, once it holds no session.
  rmSync(loaded); assert.equal((await s.run('agent-link codex hi')).status, 7); assert.ok(alive(pid)); assert.equal(s.calls('server').length, 2);
});

test('only its own: closing a proxy leaves a socket that somebody put at its path, or at the name it was bound to', async t => {
  const { createServer } = await import('node:net');
  for (const where of ['path', 'bound']) {
    const s = setup(t), m = await manager(s, 60_000), { proxy } = await m.open(), at = where === 'path' ? proxy : m.codex.extra.get(proxy).bound;
    assert.ok(at.startsWith(s.state + '/'), 'bound inside the state directory'); if (where === 'path') rmSync(proxy); else mkdirSync(join(at, '..'), { mode: 0o700 });
    const other = createServer(); await new Promise(r => other.listen(at, r)); s.first.push(() => new Promise(r => other.close(r)));
    const { ino } = lstatSync(at); await m.close(); assert.equal(lstatSync(at).ino, ino, where); if (where === 'bound') assert.ok(!existsSync(proxy));
  }
});

test('only its own: a proxy socket that cannot be put on record leaves a file that somebody put at its name', async t => {
  const s = setup(t), m = await manager(s); let at;
  await assert.rejects(m.codex.listen(join(s.state, 'cx-0'), async () => '', async () => {
    at = join(s.state, readdirSync(s.state).find(f => f.startsWith('.')), 's'); rmSync(at); writeFileSync(at, 'mine'); throw new Error('no space');
  }), /no space/);
  assert.equal(readFileSync(at, 'utf8'), 'mine'); assert.ok(!existsSync(join(s.state, 'cx-0')));
});

test('agent-link codex: a server that starts and does not answer is said to be that', async t => {
  const s = setup(t), mute = join(s.dir, 'mute'); writeFileSync(mute, ''); const r = await s.run('agent-link codex hi', { FAKE_MUTE: mute });
  assert.equal(r.status, 1); assert.match(r.err, /app-server \(.*\) started and did not answer/); assert.deepEqual(s.calls('codex'), []);
  await until('ended', () => !alive(s.calls('server')[0].pid) && !keepers(s.state).length);
  const next = await s.run('agent-link codex hi'); assert.equal(next.status, 7, `the next launch is not stuck with it: ${next.err}`);
});

test('owned Codex server: a proxy needs no more than a state directory it can write to', async t => {
  const s = setup(t), m = await manager(s); chmodSync(s.dir, 0o500);
  try { await m.codex.listen(join(s.state, 'cx-0'), async () => ''); } finally { chmodSync(s.dir, 0o700); }
  await m.codex.unlisten(join(s.state, 'cx-0')); assert.deepEqual(readdirSync(s.state).filter(f => f.startsWith('.')), []);
});

test('only its own: a keeper clears the link of a killed server, and nothing that somebody else put in its folder', async t => {
  const s = setup(t), m = await manager(s, 60_000), folder = () => join(s.state, sockets(s).find(f => f.startsWith('u')));
  const a = await m.open(); await s.kill(a.pid); await until('cleared', () => !sockets(s).some(f => f.startsWith('u')));
  await sleep(200); const b = await m.open(), at = join(folder(), 's'), target = readlinkSync(at); assert.notEqual(a.pid, b.pid);
  rmSync(at); symlinkSync(target, at); // another file, though it points to the same place
  await s.kill(b.pid); await until('its keeper ended', () => !keepers(s.state).length); assert.equal(readlinkSync(at), target);
  // An empty folder in place of its own.
  const c = await m.open({}, { home: join(s.dir, 'c') }), its = join(s.state, sockets(s).find(f => f.startsWith('u') && join(s.state, f) !== join(at, '..')));
  rmSync(its, { recursive: true }); mkdirSync(its); await s.kill(c.pid); await until('its keeper ended', () => !keepers(s.state).length); assert.ok(existsSync(its));
});

test('only its own: a server is never shared with another Codex home, even under the same name', async t => {
  const s = setup(t), m = await manager(s, 5000), home = join(s.dir, 'a'); await m.open({}, { home });
  [...m.servers.entries.values()][0].home = join(s.dir, 'b'); // as if the two names were equal
  await assert.rejects(m.open({}, { home }), e => e.code === 'CODEX_SERVER_MISMATCH' && /is for Codex 0\.180\.0 with the home .*\/b, not for 0\.180\.0 with .*\/a; it is not shared/.test(e.message));
});

test('agent-link codex: with a server of its own it does not touch another one, and a server path that is too long reaches none', async t => {
  const { createServer } = await import('node:net');
  const heard = async (s, path) => { let n = 0; const other = createServer(c => { n++; c.destroy(); }); await new Promise(r => other.listen(path, r)); s.first.push(() => other.close()); return () => n; };
  const s = setup(t, null), theirs = join(s.dir, 'b.sock'), n = await heard(s, theirs); writeFileSync(join(s.state, 'config.json'), JSON.stringify({ codex: { server: 'own', backend: theirs }, peers: false, grok: false }));
  assert.equal((await s.run('agent-link codex hi')).status, 7); assert.equal(n(), 0);
  // The system would cut the path short, to one that exists.
  const l = setup(t, null), max = linux ? 107 : 103, long = join(l.dir, 'y'.repeat(140 - l.dir.length)), cut = await heard(l, long.slice(0, max));
  writeFileSync(join(l.state, 'config.json'), JSON.stringify({ codex: { backend: long }, peers: false, grok: false }));
  const r = await l.run('agent-link codex hi'); assert.equal(r.status, 1); assert.match(r.err, /the Codex server cannot be reached: socket path is 141 bytes and this system allows \d+/); assert.equal(cut(), 0); assert.deepEqual(l.calls('codex'), []);
});

test('chooseServer: says which server a launch uses and what decided it', async t => {
  const s = setup(t), was = { ...process.env }; s.first.push(() => { for (const k of ['AGENT_LINK_STATE', 'FAKE_LOG', 'FAKE_ENTRY']) if (k in was) process.env[k] = was[k]; else delete process.env[k]; });
  Object.assign(process.env, { AGENT_LINK_STATE: s.state, FAKE_LOG: s.env.FAKE_LOG });
  const choice = (codex, entry) => { if (entry) process.env.FAKE_ENTRY = entry; else delete process.env.FAKE_ENTRY; writeFileSync(join(s.state, 'config.json'), JSON.stringify(codex === undefined ? {} : { codex })); return chooseServer(fake); };
  assert.deepEqual(await choice(), { server: 'own', because: 'no entry' });
  assert.deepEqual(await choice(undefined, '1'), { server: 'managed', because: 'entry' });
  assert.deepEqual(await choice({ backend: '/b' }), { server: 'managed', because: 'codex.backend', backend: '/b' });
  assert.deepEqual(await choice({ server: 'managed' }), { server: 'managed', because: 'codex.server' });
  assert.deepEqual(await choice({ server: 'own', backend: '/b' }, '1'), { server: 'own', because: 'codex.server' });
  await assert.rejects(choice(false), /turned off/); assert.equal(s.daemon(), undefined, 'asking starts nothing');
});

test('codex.serve: takes the launcher\'s pid and answers with the proxy only', async t => {
  const s = setup(t), m = await manager(s), request = { bin: fake, version: '0.180.0', home: join(s.dir, '.codex'), env: s.env, pid: 2 ** 22 };
  assert.deepEqual(Object.keys(await m.servers.open(request)), ['proxy']);
  for (const key of Object.keys(request)) await assert.rejects(m.servers.open({ ...request, [key]: undefined }), { code: 'INVALID_ARGUMENT' }, key);
});

test('agent-link codex: a codex.backend changed under a running daemon is refused, not ignored', async t => {
  const s = setup(t); await backend(s); assert.equal((await s.run('agent-link codex hi')).status, 7);
  const daemon = s.daemon(), n = s.calls('codex').length; writeFileSync(join(s.state, 'config.json'), JSON.stringify({ codex: { backend: '/new/server.sock' }, peers: false, grok: false }));
  const r = await s.run('agent-link codex hi');
  assert.equal(r.status, 1); assert.match(r.err, /now names the Codex server \/new\/server\.sock \(codex\.backend\), but the running agent-link daemon still uses .*up\.sock\. The daemon reads .*config\.json when it starts: close linked sessions, run agent-link stop, and try again/);
  assert.equal(s.calls('codex').length, n); assert.equal(s.daemon(), daemon, 'nothing was restarted');
});

test('only its own: a file at the place of its list of windows that is not that list is left as it is', async t => {
  const s = setup(t), file = join(s.state, 'codex-windows.json'), window = terminal(s), log = () => readFileSync(join(s.state, 'daemon.log'), 'utf8');
  for (const text of ['not json', '{"windows":[{"pid":1}]}', '{"mine":true}']) {
    // A window that cannot be recorded would not come back after a restart, so it is not opened.
    writeFileSync(file, text); const r = await s.run('agent-link codex hi'); assert.equal(r.status, 1); assert.match(r.err, /could not write .*codex-windows\.json.*another file is there/); assert.deepEqual(s.calls('server'), []);
    assert.match(log(), /codex-windows\.json is not a list of windows that this agent-link can read, so it was left alone/);
    assert.equal((await s.run('agent-link stop')).status, 0); assert.equal(readFileSync(file, 'utf8'), text);
  }
  symlinkSync('/nowhere', file + '.link'); renameSync(file + '.link', file); await s.run('agent-link codex hi'); await s.run('agent-link stop'); assert.equal(readlinkSync(file), '/nowhere');
  // Put there while a daemon runs.
  rmSync(file); const m = await manager(s, 60_000); await m.servers.restore(); await m.open({}, { pid: window.pid }); assert.deepEqual(windows(s).map(w => w.pid), [window.pid]);
  rmSync(file); writeFileSync(file, 'mine'); await assert.rejects(m.open({}, { pid: terminal(s).pid }), { code: 'CODEX_WINDOW_UNSAVED' }); await m.close(); assert.equal(readFileSync(file, 'utf8'), 'mine');
  assert.deepEqual(readdirSync(s.state).filter(f => f.startsWith('codex-windows.json.')), []);
});

test('only its own: stop does not talk to another socket at the recorded path', async t => {
  const s = setup(t); assert.equal((await s.run('agent-link codex hi')).status, 7);
  const pid = s.daemon(), path = join(s.state, 'tools.sock'); renameSync(path, path + '.moved');
  const { createServer } = await import('node:net'); let heard = 0; const other = createServer(c => { heard++; c.end('{"result":{"using":[],"servers":0}}\n'); }); await new Promise(r => other.listen(path, r)); s.first.push(() => other.close());
  // Also when it was given the recorded one's inode number again, as Linux does.
  const record = join(s.state, 'daemon.json'), kept = JSON.parse(readFileSync(record, 'utf8')), again = structuredClone(kept); again.sockets[0].inode = lstatSync(path).ino;
  for (const content of [kept, again]) {
    writeFileSync(record, JSON.stringify(content)); const r = await s.run('agent-link stop'); assert.equal(r.status, 1);
    assert.match(r.err, /the socket in its record is not there any more/); assert.equal(heard, 0); assert.ok(alive(pid));
  }
});

test('only its own: stop --force leaves a file that somebody put in place of the daemon\'s socket', async t => {
  const s = setup(t); assert.equal((await s.run('agent-link codex hi')).status, 7);
  const pid = s.daemon(), path = join(s.state, 'tools.sock'); renameSync(path, path + '.moved'); writeFileSync(path, 'mine');
  const r = await s.run('agent-link stop --force'); assert.equal(r.status, 0, r.err); assert.ok(!alive(pid)); assert.equal(readFileSync(path, 'utf8'), 'mine');
});

test('daemon restart: the daemon\'s own socket is on record before it appears', async t => {
  const s = setup(t), path = join(s.state, 'tools.sock'); let recorded;
  const open = await listen(path, async () => 'ok', undefined, async (at, made) => { recorded = made; assert.equal(at, path); assert.ok(!existsSync(path)); });
  assert.equal(lstatSync(path).ino, recorded.ino); assert.equal(await call(path, { method: 'x' }), 'ok'); await open.shut(); await open.over; assert.deepEqual(readdirSync(s.state).filter(f => f !== 'config.json'), []);
});

test('only its own: a socket that is replaced while it is made is not published, changed or removed', async t => {
  const { createServer } = await import('node:net');
  for (const when of ['listening', 'recording']) {
    const s = setup(t), path = join(s.state, 'x.sock'), server = createServer(); let at;
    const replace = () => { at = join(s.state, readdirSync(s.state).find(f => f.startsWith('.')), 's'); rmSync(at); writeFileSync(at, 'mine', { mode: 0o644 }); };
    if (when === 'listening') server.prependOnceListener('listening', replace);
    await assert.rejects(openSocket(server, path, async () => { if (when === 'recording') replace(); }), /is not agent-link's socket any more/, when);
    assert.equal(readFileSync(at, 'utf8'), 'mine'); assert.equal(lstatSync(at).mode & 0o777, 0o644); assert.ok(!existsSync(path));
  }
});

test('agent-link codex: a socket setting whose folder leaves too little room is refused by name, one that just fits works', async t => {
  const s = setup(t), max = linux ? 107 : 103, at = n => { const d = join(s.dir, 'd'.repeat(n - s.dir.length - 1)); mkdirSync(d, { mode: 0o700 }); return join(d, 't'); };
  const fits = at(max - 10), over = at(max - 9);
  const no = await s.run('agent-link codex hi', { AGENT_LINK_SOCKET: over }); assert.equal(no.status, 1); assert.deepEqual([s.calls('codex'), readdirSync(join(over, '..')), s.daemon()], [[], [], undefined]);
  assert.match(no.err, new RegExp(`socket path is ${max - 7} bytes, and its folder leaves too little room: this system allows ${max}`));
  const r = await s.run('agent-link codex hi', { AGENT_LINK_SOCKET: fits }); assert.equal(r.status, 7, r.err); assert.equal(lstatSync(fits).mode & 0o777, 0o600);
  assert.equal((await s.run('agent-link stop')).status, 0); assert.deepEqual(readdirSync(join(fits, '..')), []);
});

test('agent-link stop: names a window that is not connected beside one that is', async t => {
  const s = setup(t), m = await manager(s, 60_000), hold = join(s.dir, 'hold'); writeFileSync(hold, '');
  const { proxy } = await m.open({}, { pid: terminal(s).pid }), p = tui(s, proxy, hold); s.first.push(() => p.kill('SIGKILL')); await m.open({}, { pid: p.pid });
  await until('linked', () => m.servers.list()[0].linked === 1); await until('named', async () => (await m.servers.using()).join() === '1 open Codex window');
  // A window that was started from inside another one, which is not connected: two windows.
  const n = setup(t), k = await manager(n, 60_000), keep = join(n.dir, 'hold'); writeFileSync(keep, ''); const first = await k.open({}, { pid: terminal(n).pid });
  const outer = spawn('/bin/sh', ['-c', `'${fake}' --remote 'unix://${first.proxy}' & echo $!; wait`], { env: { ...n.env, FAKE_TUI_HOLD: keep }, stdio: ['ignore', 'pipe', 'ignore'] }); n.first.push(() => { rmSync(keep, { force: true }); outer.kill('SIGKILL'); });
  const inner = Number(await new Promise(r => outer.stdout.once('data', d => r(String(d))))); for (const pid of [outer.pid, inner]) await k.open({}, { pid });
  await until('linked', () => k.servers.list()[0].linked === 1); await until('the terminal and the outer one', async () => (await k.servers.using()).join() === '2 open Codex windows'); await sleep(300); assert.deepEqual(await k.servers.using(), ['2 open Codex windows']);
  // Codex as the launcher's child, as with an older Node: one window, not two.
  const child = setup(t), held = join(child.dir, 'hold'); writeFileSync(held, '');
  const q = spawn(join(child.bin, 'agent-link'), ['codex'], { cwd: child.work, env: { ...child.env, FAKE_TUI_HOLD: held, NODE_OPTIONS: '--import=data:text/javascript,process.execve=undefined' }, stdio: 'ignore' }); child.first.push(() => { rmSync(held, { force: true }); return new Promise(r => q.exitCode === null ? q.once('exit', r) : r()); });
  await until('linked', async () => child.calls('codex').length && (await child.status()).codex_servers[0]?.linked === 1);
  const using = async () => (await call(join(child.state, 'tools.sock'), { method: 'daemon.usage' })).using; await until('one', async () => (await using()).join() === '1 open Codex window without a session yet');
});

test('agent-link stop: refuses while a window is open, a turn runs or nobody can say; then ends the server too', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), loaded = join(s.dir, 'loaded'), mute = join(s.dir, 'mute'); writeFileSync(hold, ''); writeFileSync(loaded, '');
  const p = spawn(join(s.bin, 'agent-link'), ['codex'], { cwd: s.work, env: { ...s.env, FAKE_TUI_HOLD: hold, FAKE_LOADED: loaded, FAKE_WORKING: '1', FAKE_MUTE: mute }, stdio: 'ignore' }); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', async () => s.calls('codex').length && (await s.status()).codex_servers[0]?.linked === 1); // the window itself, not the launcher's probe before it
  const [server] = s.calls('server'), daemon = s.daemon(), refused = await s.run('agent-link stop');
  assert.equal(refused.status, 1); assert.match(refused.err, /nothing was stopped, because this is in use:\n  1 open Codex window without a session yet\n  1 running Codex turn without a window\nClose it and try again, or cut it off with agent-link stop --force/);
  assert.match((await s.run('agent-link stop --now')).err, /unknown stop option/);
  rmSync(hold); await until('its window closed', async () => (await s.status()).codex_linked === 0);
  await until('the process gone', () => p.exitCode !== null || p.signalCode !== null);
  assert.match((await s.run('agent-link stop')).err, /in use:\n  1 running Codex turn without a window/);
  // While the daemon looks (a mute server takes it seconds), nothing new gets in; afterwards it works as before.
  writeFileSync(mute, ''); const looking = s.run('agent-link stop'); await sleep(1500);
  const n = s.calls('codex').length, late = await s.run('agent-link codex late'); assert.equal(late.status, 1); assert.match(late.err, /the daemon is being stopped; try again/); assert.equal(s.calls('codex').length, n);
  assert.match((await looking).err, /in use:\n  a Codex server \(process \d+\) that does not answer/); rmSync(mute);
  assert.equal((await s.run('agent-link codex after')).status, 7);
  assert.equal(s.daemon(), daemon); assert.ok(alive(server.pid) && alive(daemon));
  rmSync(loaded); const r = await s.run('agent-link stop');
  assert.equal(r.status, 0, r.err); assert.match(r.out, /^Stopped the agent-link daemon /);
  await until('server gone', () => !alive(server.pid)); assert.deepEqual([keepers(s.state), sockets(s), windows(s)], [[], [], []]);
});

test('agent-link stop: a daemon that does not answer counts as in use', async t => {
  const s = setup(t); assert.equal((await s.run('agent-link codex hi')).status, 7);
  const pid = s.daemon(); await s.kill(pid, 'SIGSTOP'); s.first.push(() => s.kill(pid, 'SIGCONT'));
  const r = await s.run('agent-link stop'); await s.kill(pid, 'SIGCONT');
  assert.equal(r.status, 1); assert.match(r.err, /in use:\n  the daemon \(process \d+\) does not say what it is doing/); assert.ok(alive(pid));
});

test('agent-link stop --force: names what it cuts off, and ends the daemon and its server', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'); writeFileSync(hold, '');
  const p = spawn(join(s.bin, 'agent-link'), ['codex'], { cwd: s.work, env: { ...s.env, FAKE_TUI_HOLD: hold }, stdio: 'ignore' }); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', async () => s.calls('codex').length && (await s.status()).codex_servers[0]?.linked === 1); // the window itself, not the launcher's probe before it
  const [server] = s.calls('server'), pid = s.daemon();
  assert.deepEqual(await call(join(s.state, 'tools.sock'), { method: 'daemon.usage' }), { using: ['1 open Codex window without a session yet'] }); assert.ok(alive(pid), 'asking stops nothing');
  const r = await s.run('agent-link stop --force');
  assert.equal(r.status, 0, r.err); assert.match(r.out, new RegExp(`^Cut off:\n  1 open Codex window without a session yet\nStopped the agent-link daemon \\(process ${pid}\\).*\nStopped 1 Codex server`));
  await until('both gone', () => !alive(server.pid) && !alive(pid)); assert.ok(alive(p.pid), 'the window itself is the user\'s');
});

test('owned Codex server: one that crashed and was given up can be started again', async t => {
  const s = setup(t), m = await manager(s), a = await m.open(); await s.kill(a.pid);
  await until('given up', () => !m.servers.list().length); const b = await m.open(); assert.ok(alive(b.pid)); assert.equal(b.proxy, a.proxy);
  await m.close(); await until('ended', () => !alive(b.pid));
});

test('owned Codex server: a launch waits for one that is ending, and gets a new one', async t => {
  const s = setup(t), m = await manager(s, 60_000), a = await m.open({ FAKE_SLOW_END: '800' }), dropped = m.servers.drop([...m.servers.entries.values()][0]);
  const b = await m.open(); await dropped; assert.ok(!alive(a.pid) && alive(b.pid)); assert.equal(b.proxy, a.proxy);
});

test('owned Codex server: a window that cannot be identified is an error, not a gap in the list', notOnLinux('it makes `ps` fail, and agent-link reads /proc there'), async t => {
  const s = setup(t), m = await manager(s), bad = join(s.dir, 'bad'), { PATH } = process.env; mkdirSync(bad); writeFileSync(join(bad, 'ps'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bad, 'ps'), 0o755);
  process.env.PATH = `${bad}:${PATH}`; try { await assert.rejects(m.open({}, { pid: process.pid }), { code: 'WINDOW_UNKNOWN' }); } finally { process.env.PATH = PATH; }
  assert.deepEqual(s.calls('server'), []);
});

test('owned Codex server: after an update of Codex a window keeps its release, and never gets an untested one', async t => {
  const s = setup(t), said = [], window = terminal(s), m = await manager(s, 300, text => said.push(text)), link = join(s.dir, 'at', 'codex'), hold = join(s.dir, 'hold'); writeFileSync(hold, ''); mkdirSync(join(s.dir, 'at'));
  const release = v => { const d = join(s.dir, v); mkdirSync(d); writeFileSync(join(d, 'codex'), `#!/bin/sh\nFAKE_VERSION=${v} exec '${fake}' "$@"\n`); chmodSync(join(d, 'codex'), 0o755); return join(d, 'codex'); };
  symlinkSync(release('0.178.0'), link); const { proxy, pid } = await m.open({}, { bin: link, version: '0.178.0', pid: window.pid }), p = tui(s, proxy, hold); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', () => m.servers.list()[0].linked === 1); rmSync(link); symlinkSync(release('9.9.9'), link);
  await s.kill(pid); const next = await until('its own release again', () => { const [e] = m.servers.list(); return e.linked === 1 && e.pid && e.pid !== pid && e; }); assert.equal(next.version, '0.178.0');
  rmSync(join(s.dir, '0.178.0'), { recursive: true }); await s.kill(next.pid);
  await sleep(4000); assert.equal(s.calls('server').length, 2, 'the untested one is not started'); assert.equal(m.servers.list()[0].linked, 0);
  // The window itself only shows Codex's own words, so agent-link says why, and what to do, while it is open.
  const rows = m.codex.store.candidates(); assert.deepEqual(rows.map(r => [r.code, r.observed, r.suggested]), [['UNTESTED_VERSION', '9.9.9', '0.180.0']]); assert.deepEqual(rows.map(r => r.pid), windows(s).map(w => w.pid));
  assert.match(rows[0].reason, /^Codex 9\.9\.9 is outside the tested .*codex was Codex 0\.178\.0 when this window was opened and has been replaced since.*Close the window and open its session again.*agent-link codex resume.*codex resume, without agent-link\.$/);
  assert.equal(said.filter(l => /has been replaced since/.test(l)).length, 1, 'once in the log');
  await assert.rejects(m.open({}, { bin: link, version: '0.178.0' }), { code: 'UNTESTED_VERSION' }); p.kill('SIGKILL');
  window.kill('SIGKILL'); await until('its row goes with it', () => !m.codex.store.candidates().length);
});

test('owned Codex server: a script that names a tested release and runs another one lets nobody in, and is not started over and over', async t => {
  for (const [name, start, left] of [['ends', `FAKE_VERSION=9.9.9 exec '${fake}' "$@"`, 0], ['does not end', `FAKE_VERSION=9.9.9 '${fake}' "$@" & wait`, 1]]) {
    const s = setup(t), script = join(s.dir, 'codex'), m = await manager(s, 60_000), hold = join(s.dir, 'hold'); writeFileSync(hold, '');
    const says = run => { writeFileSync(script, `#!/bin/sh\n[ "$1" = --version ] && exec '${fake}' "$@"\n${run}\n`); chmodSync(script, 0o755); };
    says(`exec '${fake}' "$@"`); const { proxy, pid } = await m.open({}, { bin: script, pid: terminal(s).pid }), p = tui(s, proxy, hold); s.first.push(() => p.kill('SIGKILL')); s.first.push(() => endOwn(s.calls('server')));
    await until('linked', () => m.servers.list()[0].linked === 1); says(start); await s.kill(pid);
    await until('tried', () => s.calls('server').length > 1); await until('refused', () => m.servers.left.length === left && !keepers(s.state).length); await sleep(left ? 4500 : 500);
    assert.equal(m.servers.list()[0].linked, 0, name); if (left) assert.equal(s.calls('server').length, 2, 'one that stays is not joined by more');
    await assert.rejects(m.open({}, { bin: script }), { code: 'UNTESTED_VERSION' });
  }
});

test('daemon restart: also with a socket setting outside the state directory', async t => {
  // Absolute, relative to the folder it is started in, and up from behind a link, which is not the folder the link is in.
  for (const path of [s => join(s.dir, 't.sock'), () => './t.sock', s => { mkdirSync(join(s.dir, 'far', 'in'), { recursive: true, mode: 0o700 }); chmodSync(join(s.dir, 'far'), 0o700); symlinkSync(join(s.dir, 'far', 'in'), join(s.dir, 'link')); return `${s.dir}/link/../t.sock`; }]) {
    const s = setup(t), at = { AGENT_LINK_SOCKET: path(s) }; assert.equal((await s.run('agent-link codex hi', at)).status, 7);
    await s.kill(s.daemon()); const r = await s.run('agent-link codex hi', at); assert.equal(r.status, 7, r.err);
  }
});

test('only its own: a new file is known by itself, not by what is at its path a moment later', async t => {
  const s = setup(t), file = join(s.dir, 'f'), making = createFile(file, 'x'.repeat(48 << 20)); // long enough to get in between
  while (!existsSync(file)) await new Promise(r => setImmediate(r)); renameSync(file, file + '.moved'); writeFileSync(file, 'mine');
  const made = await making; assert.equal(made.ino, lstatSync(file + '.moved').ino); assert.equal(await removeMade(file, made), false); assert.equal(readFileSync(file, 'utf8'), 'mine');
});

test('only its own: a daemon does not write over a record that somebody else put in place of its own', async t => {
  const s = setup(t), file = join(s.state, 'daemon.json'), lock = await acquireLock(s.state); rmSync(file); writeFileSync(file, 'mine');
  await assert.rejects(lock.socket(join(s.state, 'x'), { ino: 1, birthtimeMs: 1 }), /not this daemon's record any more/); await lock.release();
  assert.equal(readFileSync(file, 'utf8'), 'mine'); assert.deepEqual(readdirSync(s.state).filter(f => f.endsWith('.tmp')), []);
  // A link to the record is not the record.
  rmSync(file); s.first.push(() => rmSync(file, { force: true })); const next = await acquireLock(s.state); renameSync(file, file + '.moved'); symlinkSync(file + '.moved', file);
  await assert.rejects(next.socket(join(s.state, 'x'), { ino: 1, birthtimeMs: 1 }), /not this daemon's record any more/); await next.release(); assert.equal(readlinkSync(file), file + '.moved'); rmSync(file); // it names this process
});

test('owned Codex server: its name follows account and version', async t => {
  const s = setup(t), m = await manager(s), of = home => m.open({}, { home });
  const a = await of('/home/a'), b = await of('/home/b'); assert.notEqual(a.proxy, b.proxy);
  await until('both ended', () => !m.servers.list().length && !alive(a.pid) && !alive(b.pid));
  // Started in the other order, each account finds its own name again: a TUI that reconnects by path cannot change accounts.
  assert.equal((await of('/home/b')).proxy, b.proxy); assert.equal((await of('/home/a')).proxy, a.proxy);
  await until('both ended', () => !m.servers.list().length); await until('sockets gone', () => !sockets(s).length);
});

test('agent-link ensure: waits for a daemon that another launch has only just started', async t => {
  const s = setup(t); let asked = 0;
  const { createServer } = await import('node:net');
  const starting = createServer(c => c.once('data', () => c.end(JSON.stringify(asked++ ? { result: { proxy: '/the/proxy' } } : { error: { code: 'STARTING', message: 'daemon is starting' } }) + '\n')));
  await new Promise(r => starting.listen(join(s.state, 'tools.sock'), r)); s.first.push(() => starting.close());
  const r = await s.run('agent-link ensure'); assert.deepEqual([r.status, r.out], [0, '/the/proxy\n'], r.err); assert.equal(asked, 3, 'STARTING, the answer, and which server is behind it');
});

test('agent-link codex: in a home with settings of its own it changes none of them, and writes only its state and its entry for Claude', async t => {
  const s = setup(t, null), home = join(s.dir, 'h'), files = { '.zshrc': 'a', '.bashrc': 'b', '.codex/config.toml': 'model = "mine"\n', '.codex/auth.json': '{}', '.claude/settings.json': '{}' };
  for (const [name, text] of Object.entries(files)) { mkdirSync(join(home, name, '..'), { recursive: true }); writeFileSync(join(home, name), text); }
  mkdirSync(join(s.dir, 't', 'cc-socks'), { recursive: true, mode: 0o700 }); mkdirSync(join(s.dir, 't'), { recursive: true });
  const r = await s.run('agent-link codex hi', { HOME: home, TMPDIR: join(s.dir, 't') }); assert.equal(r.status, 7, r.err);
  for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(join(home, name), 'utf8'), text, name);
  const found = readdirSync(home, { recursive: true }).filter(f => !Object.keys(files).some(k => k === f || k.startsWith(f + '/')));
  assert.deepEqual(found.filter(f => !/^\.claude\/sessions(\/\d+\.json)?$/.test(f)), [], 'agent-link\'s own state is elsewhere here (AGENT_LINK_STATE)');
});

test('agent-link codex: a relative socket setting means one place for every program, whatever folder it runs in (#54, #56)', async t => {
  // A folder whose full socket path just fits. Codex starts agent-link's tools from `/`: what it hands them has to say where the daemon is.
  const s = setup(t), max = linux ? 107 : 103, at = n => { const d = join(s.dir, 'd'.repeat(n - s.dir.length - 1)); mkdirSync(d, { mode: 0o700 }); return d; };
  const fits = at(max - 10), deep = at(max + 5), from = cwd => s.run('agent-link codex hi', { AGENT_LINK_SOCKET: './t' }, undefined, cwd);
  const r = await from(fits); assert.equal(r.status, 7, r.err);
  const env = Object.fromEntries(s.calls('server')[0].argv.filter(a => a.startsWith('mcp_servers.agent-link.env.')).map(a => [a.slice('mcp_servers.agent-link.env.'.length).split('=')[0], JSON.parse(a.slice(a.indexOf('=') + 1))]));
  assert.equal(resolve(env.AGENT_LINK_SOCKET), join(fits, 't')); assert.ok(env.AGENT_LINK_SOCKET.startsWith('/'));
  assert.equal((await call(env.AGENT_LINK_SOCKET, { method: 'status' })).paused, false);
  assert.equal((await s.run('agent-link stop', { AGENT_LINK_SOCKET: './t' }, undefined, fits)).status, 0); assert.equal(s.daemon(), undefined);
  // Before, this one started, and `agent-link stop` could not reach it.
  const no = await from(deep); assert.equal(no.status, 1); assert.match(no.err, /socket path is \d+ bytes and this system allows/); assert.deepEqual([readdirSync(deep), s.daemon()], [[], undefined]);
  // Set to nothing is not set.
  assert.equal((await s.run('agent-link codex hi', { AGENT_LINK_SOCKET: '', CODEX_HOME: '' })).status, 7); assert.ok(existsSync(join(s.state, 'tools.sock')));
});

test('daemon: its defaults for Codex\'s background server and Claude\'s session list follow CODEX_HOME and CLAUDE_CONFIG_DIR, and config.json wins', async t => {
  const s = setup(t, { grok: false }), homes = { CODEX_HOME: join(s.dir, 'co dex'), CLAUDE_CONFIG_DIR: join(s.dir, 'cl ä') };
  const start = async () => { const r = await s.run('agent-link ensure --daemon-only', { ...homes, TMPDIR: s.dir }); assert.equal(r.status, 0, r.err); return s.status(); };
  mkdirSync(join(homes.CLAUDE_CONFIG_DIR, 'sessions'), { recursive: true, mode: 0o700 }); mkdirSync(join(s.dir, 'cc-socks'), { mode: 0o700 }); // not /tmp's
  const list = at => readdirSync(at).filter(f => f.endsWith('.json'));
  const proxy = join(s.state, 'codex.sock');
  let status = await start(); assert.equal(status.codex_backend, join(homes.CODEX_HOME, 'app-server-control', 'app-server-control.sock')); assert.equal(status.managed_backend, true);
  // A Codex session gets its entry for Claude there, and none in the home.
  const ws = await import('ws'), { appServer, tui } = await import('./app-server.mjs'), open = async backend => {
    const server = await appServer(ws, backend, '0.180.0'); t.after(() => server.close()); const w = await tui(ws, proxy); t.after(() => w.close()); await w.open('0.180.0');
  };
  const other = join(s.dir, 'b.sock'), registry = join(s.dir, 'reg'); mkdirSync(registry, { mode: 0o700 });
  writeFileSync(join(s.state, 'config.json'), JSON.stringify({ grok: false, codex: { backend: other }, peers: { registry } }));
  assert.equal((await s.run('agent-link stop')).status, 0);
  status = await start(); assert.equal(status.codex_backend, other); assert.equal(status.managed_backend, false);
  await open(other); await until('an entry in the configured list', () => list(registry).length);
  assert.deepEqual(list(join(homes.CLAUDE_CONFIG_DIR, 'sessions')), []); assert.equal(existsSync(join(s.dir, '.claude')), false);
  assert.equal((await s.run('agent-link stop --force')).status, 0);
  writeFileSync(join(s.state, 'config.json'), JSON.stringify({ grok: false, codex: { backend: other } }));
  await start(); { const w = await tui(ws, proxy); t.after(() => w.close()); await w.open('0.180.0'); }
  await until('an entry in the list under CLAUDE_CONFIG_DIR', () => list(join(homes.CLAUDE_CONFIG_DIR, 'sessions')).length); assert.equal(existsSync(join(s.dir, '.claude')), false);
});
