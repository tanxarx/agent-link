// Boundary owner: `agent-link codex` as a person types it, in bash and zsh with a clean environment and an empty home.
// Catches: a second definition of the argument rules, a launch that opens Codex unlinked after a failure, a wrapper that
// leads back here, an identity leaked into the shared server, two servers from two launches at once, a server that is
// stopped while used or left behind, and an install that is moved off Codex's own server.
// The CLI, daemon and server manager are real; test/fixtures/codex/codex stands in for Codex. The real one is checked by
// scripts/live-launcher.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Codex } from '../dist/codex.js';
import { CodexServers, reap, serverProcesses, stopLeft } from '../dist/codex-server.js';
import { readStart } from '../dist/identity.js';
import { call, socketFits } from '../dist/ipc.js';
import { endOwn, signalOwn, signalServer } from './own.mjs';
import { chooseServer } from '../dist/launch.js';
import { acquireLock } from '../dist/lock.js';
import { Router } from '../dist/router.js';
import { Store } from '../dist/store.js';

const fake = resolve('test/fixtures/codex/codex');
async function until(what, f, ms = 20_000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = await f(); if (v) return v; } assert.fail(`timed out: ${what}`); }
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
    const p = spawn(shell[0], [...shell.slice(1), '-c', line], { cwd, env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('exit', (status, signal) => done({ status, signal, out, err }));
  });
  const record = name => { try { return JSON.parse(readFileSync(join(state, name), 'utf8')); } catch { return undefined; } }, daemon = () => record('daemon.json')?.pid;
  /** Signals the daemon or a Codex server of this test. */
  const kill = (pid, signal = 'SIGKILL') => record('daemon.json')?.pid === pid && pid !== process.pid ? signalOwn(record('daemon.json'), signal) : signalServer(record('codex-servers.json'), pid, signal);
  const first = []; // what has to end before the folder goes
  t.after(async () => { for (const end of first) await end(); endOwn([record('daemon.json')]); endOwn([...calls('server'), ...calls('background')]); rmSync(dir, { recursive: true, force: true }); });
  return { dir, state, bin, work, env, calls, run, first, kill, status: () => call(join(state, 'tools.sock'), { method: 'status' }), daemon };
}
const zsh = ['/bin/zsh', '-f'];
/** The proxy socket of the one owned server the last Codex was sent to. */
const own = s => { const at = s.calls('codex').at(-1).argv[1].slice('unix://'.length); assert.match(at.slice(s.state.length), /^\/cx-[0-9a-f]{12}$/); return at; };

test('agent-link codex: from bash and zsh it opens a linked Codex in this folder, on a server of its own', async t => {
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
    assert.deepEqual(server.argv.slice(0, 3), ['app-server', '--listen', server.argv[2]]); assert.match(server.argv[2].slice(`unix://${s.state}`.length), /^\/up-[0-9a-f]{12}$/);
    assert.deepEqual(server.argv.filter((a, i) => server.argv[i - 1] === '-c').map(a => a.split('=')[0]),
      ['command', 'args', 'env.AGENT_LINK_STATE', 'env.AGENT_LINK_SOCKET'].map(k => `mcp_servers.agent-link.${k}`), 'only where agent-link\'s tools are');
    assert.doesNotMatch(c, /approv|sandbox|hooks|bypass/i, 'no permission is decided for the user');
    assert.deepEqual(s.calls('daemon'), [], 'Codex\'s own background server is not involved');
    // The daemon must not be a child of what this process became, or a dead one would never be collected.
    assert.notEqual(s.daemon(), undefined); assert.notEqual(tui.pid, server.ppid); assert.equal(server.ppid, s.daemon());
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
  const old = await refused('version', /Codex 0\.179\.0 is not one this agent-link was tested with \(.*0\.180\.0\)/, { env: { FAKE_VERSION: '0.179.0' } }); assert.deepEqual(old.calls('server'), []);
  await refused('server', /did not start: it ended with status 3\nfake: no such model provider/, { env: { FAKE_SERVER_EXIT: '3' } });
  await refused('turned off', /Codex is turned off in .*config\.json/, { config: { codex: false, peers: false, grok: false } });
  await refused('unreadable Codex configuration', /could not read its configuration:\nError: failed to load bootstrap/, { env: { FAKE_ENTRY: 'broken' } });
  await refused('daemon', /JSON/, { before: s => writeFileSync(join(s.state, 'config.json'), '{ nope') });
  await refused('managed server failed', /'codex app-server daemon start' failed/, { env: { FAKE_ENTRY: '1', FAKE_DAEMON_EXIT: '1' } });
  await refused('managed server of another version', /Codex 0\.179\.0 is not one/, { env: { FAKE_ENTRY: '1', FAKE_MANAGED_VERSION: '0.179.0', HOME: '.' } });
  await refused('backend that is not there', /the Codex app-server behind agent-link \(\/nonexistent\/none\.sock\) does not answer/, { config: { codex: { backend: '/nonexistent/none.sock' }, peers: false, grok: false } });
  await refused('backend of another version', /Codex 0\.179\.0 is not one/, { before: s => backend(s, '0.179.0') });
  await refused('managed server that is not there', /behind agent-link \(.*app-server-control\.sock\) does not answer/, { env: { FAKE_ENTRY: '1', FAKE_DAEMON_GONE: '1', HOME: '.' } });
  await refused('no Codex', /Codex was not found on PATH\. Install it/, { before: s => rmSync(join(s.bin, 'codex')) });
});

test('agent-link codex: a state folder too long for a socket is refused by name before anything starts', async t => {
  const s = setup(t), long = join(s.dir, 'x'.repeat(60), 's');
  const r = await s.run('agent-link codex hi', { AGENT_LINK_STATE: long });
  assert.equal(r.status, 1); assert.match(r.err, /the socket path .*tools\.sock is \d+ bytes long and this system allows \d+; set AGENT_LINK_STATE to a shorter folder/);
  assert.ok(!existsSync(long)); assert.deepEqual(s.calls('codex'), []);
  const at = n => '/' + 'x'.repeat(n - 1);
  socketFits(at(103), 'darwin'); assert.throws(() => socketFits(at(104), 'darwin'), /104 bytes long and this system allows 103/);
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
    const n = s.calls('server').length, r = await s.run('agent-link codex hi', { ...extra, HOME: '.', CODEX_THREAD_ID: 'x' });
    assert.equal(r.status, 7, `${name}: ${r.err}`);
    if (want === 'own') own(s); else assert.equal(s.calls('codex')[0].argv[1], `unix://${join(s.state, 'codex.sock')}`, name);
    assert.deepEqual(s.calls('daemon').map(c => [c.argv.join(' '), c.env]), want === 'managed' ? [['app-server daemon start', {}]] : [], name);
    assert.equal(s.calls('server').length - n, want === 'own' ? 1 : 0, name);
  }
  // Another account's background server than the one the daemon is in front of.
  const s = setup(t), other = await s.run('agent-link codex hi', { FAKE_ENTRY: '1', HOME: '.', CODEX_HOME: 'other' });
  assert.equal(other.status, 1); assert.match(other.err, /Codex's background server here is .*other\/app-server-control.*may be another account/); assert.deepEqual(s.calls('codex'), []);
  const bad = setup(t, { codex: { server: 'both' }, peers: false, grok: false });
  assert.match((await bad.run('agent-link codex hi')).err, /codex\.server in .* must be "own" or "managed"/);
});

/** The processes of each recorded server. */
const recorded = s => Promise.all(JSON.parse(readFileSync(join(s.state, 'codex-servers.json'), 'utf8')).servers.map(r => serverProcesses(r.server)));
const helpers = s => execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter(l => l.includes('codex-reaper') && l.includes(s.state) && !l.includes('ps -axo'));
/** The server manager with a short unused time, in this process. */
async function manager(s, keep = 150, start = readStart(process.pid)) {
  const store = new Store(join(s.dir, `m${Math.random()}.sqlite`)), codex = new Codex(store, new Router(store), join(s.state, `m${Date.now()}.sock`), '/none', () => {});
  const record = join(s.state, 'daemon.json'); writeFileSync(record, JSON.stringify({ pid: process.pid, start: start || readStart(process.pid), owner: `m${Math.random()}`, sockets: [] }), { mode: 0o600 });
  const servers = new CodexServers(s.state, join(s.state, 'tools.sock'), codex, async () => {}, keep);
  const step = setInterval(() => servers.step(), 25); let open = true;
  const close = async () => { if (!open) return; open = false; clearInterval(step); await servers.close(); await codex.close(); store.close(); rmSync(record, { force: true }); };
  s.first.push(close);
  return { servers, codex, close,
    open: async (env = {}, more = {}) => { const { proxy } = await servers.open({ bin: fake, version: '0.180.0', home: join(s.dir, '.codex'), env: { ...s.env, ...env }, pid: 2 ** 22, ...more }); return { proxy, pid: servers.list().at(-1).pid }; } };
}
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
  await until('its sockets gone', () => !readdirSync(s.state).some(f => /^(cx|up)-/.test(f)));
});

test('owned Codex server: one that dies is started again for the TUI that reconnects', async t => {
  const s = setup(t), m = await manager(s, 2000), hold = join(s.dir, 'hold'); writeFileSync(hold, '');
  const { proxy, pid } = await m.open(), p = tui(s, proxy, hold); t.after(() => p.kill('SIGKILL'));
  await until('linked', () => m.servers.list()[0].linked === 1);
  await s.kill(pid);
  const next = await until('another server', () => { const [e] = m.servers.list(); return e?.linked === 1 && e.pid && e.pid !== pid && e; });
  assert.ok(alive(next.pid)); rmSync(hold);
});

test('owned Codex server: a later daemon takes over a used one; an unused one, and a stranger with its pid, are not kept or touched', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), loaded = join(s.dir, 'loaded'), record = join(s.state, 'codex-servers.json'); writeFileSync(hold, ''); writeFileSync(loaded, '');
  const first = await manager(s), { proxy, pid } = await first.open({ FAKE_LOADED: loaded, SECRET: 'x'.repeat(20) }), p = tui(s, proxy, hold); t.after(() => p.kill('SIGKILL'));
  await until('linked', () => first.servers.list()[0].linked === 1);
  assert.doesNotMatch(readFileSync(record, 'utf8'), /SECRET|xxxx/, 'no environment on disk');
  await first.close(); assert.ok(alive(pid), 'a daemon that stops leaves a server in use');
  const second = await manager(s); await second.servers.adopt();
  await until('the TUI is back', () => second.servers.list()[0]?.linked === 1); assert.equal(second.servers.list()[0].pid, pid);
  assert.equal((await second.open()).pid, pid, 'a launch shares it');
  rmSync(hold); rmSync(loaded); await until('ended', () => !alive(pid)); await second.close(); assert.ok(!existsSync(record));
});

/** Processes that are not agent-link's and look a little like its servers: another path, and the right path but not to listen. */
function strangers(s, up) {
  const all = [['--listen', `unix://${up.slice(0, -1)}f`], ['-f', up], ['--listen', `unix://${up}.old`], ['app-server', '--listen', `unix:///elsewhere/${basename(up)}`]].map(args => spawn('/bin/sh', ['-c', 'while :; do sleep 1; done', 'sh', ...args], { detached: true, stdio: 'ignore' }));
  s.first.push(() => { for (const p of all) p.kill('SIGKILL'); });
  return () => all.every(p => p.exitCode === null && p.signalCode === null);
}
const nameFor = (bin, version, home) => createHash('sha256').update(JSON.stringify([bin, version, home])).digest('hex').slice(0, 12);

test('only its own: other processes and a file at the recorded path survive every way that ends servers', async t => {
  const s = setup(t), record = join(s.state, 'codex-servers.json'), up = join(s.state, 'up-0123456789ab'), mine = join(s.dir, 'mine'), unharmed = strangers(s, up);
  const home = join(s.dir, '.codex'), servers = () => JSON.parse(readFileSync(record, 'utf8')).servers; writeFileSync(mine, 'mine');
  const put = () => { rmSync(up, { force: true }); symlinkSync(mine, up); writeFileSync(record, JSON.stringify({ servers: [{ n: nameFor(fake, '0.180.0', home), bin: fake, version: '0.180.0', home, windows: [], server: { up, group: 2 ** 21, link: { ino: 1, target: '/gone' } } }] })); };
  const intact = what => { assert.ok(unharmed(), what); assert.equal(readFileSync(up, 'utf8'), 'mine', what); };
  put(); await reap(s.state, 'gone', 50); intact('the reaper'); assert.deepEqual(servers(), [], 'the record of a server that does not run goes');
  for (const line of ['agent-link stop', 'agent-link stop --force']) { put(); assert.equal((await s.run(line)).status, 0); intact(line); }
  put(); const m = await manager(s); await m.servers.adopt(); intact('a new daemon'); assert.deepEqual(m.servers.list(), []); await m.close();
  // Nobody can tell: even --force signals nothing, and says so.
  const bad = join(s.dir, 'bad'); mkdirSync(bad); writeFileSync(join(bad, 'ps'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bad, 'ps'), 0o755); const PATH = `${bad}:${s.env.PATH}`;
  for (const line of ['agent-link stop', 'agent-link stop --force']) { put(); const kept = await s.run(line, { PATH }); assert.match(kept.err, /left alone: /, line); intact(line); assert.equal(servers().length, 1); }
  // Somebody quotes the whole command line, in another process group: ours is known by its group, or else nobody can tell.
  const quoting = spawn('/bin/sh', ['-c', 'while :; do sleep 1; done', 'sh', `codex app-server --listen unix://${up} -c x`], { detached: true, stdio: 'ignore' }); s.first.push(() => quoting.kill('SIGKILL'));
  assert.deepEqual(await serverProcesses({ up, group: 2 ** 21 }), []); put(); await s.run('agent-link stop --force'); assert.equal(quoting.exitCode ?? quoting.signalCode, null);
  rmSync(record);
});

test('only its own: a server behind a wrapper script is ended with it, or stays on record', async t => {
  const s = setup(t), wrapper = join(s.dir, 'wrapper'), m = await manager(s, 60_000); let i = 0;
  const behind = async start => { writeFileSync(wrapper, `#!/bin/sh\n${start} &\nwait\n`); chmodSync(wrapper, 0o755); await m.open({}, { bin: wrapper, home: join(s.dir, `h${i++}`) }); return s.calls('server').at(-1).pid; };
  const plain = await behind(`'${fake}' "$@"`), joined = await behind(`shift 2; '${fake}' app-server "--listen=$U" "$@"`.replace('shift 2;', 'U=$3; shift 3;')); assert.ok(![plain, joined].includes(m.servers.list()[0].pid), 'the wrapper is the child');
  // One whose own command line does not show the path: it answers, so it is not taken for ended.
  const hidden = await behind(`FAKE_LISTEN="$3" '${fake}' app-server --elsewhere`);
  await m.servers.close(true); await until('two ended', () => !alive(plain) && !alive(joined)); assert.ok(alive(hidden)); s.first.push(() => endOwn(s.calls('server')));
  assert.equal(JSON.parse(readFileSync(join(s.state, 'codex-servers.json'), 'utf8')).servers.length, 1, 'and it stays on record');
});

test('only its own: closing a proxy leaves a socket that somebody put at its path', async t => {
  const s = setup(t), m = await manager(s, 60_000), { proxy } = await m.open(); rmSync(proxy);
  const { createServer } = await import('node:net'); const other = createServer(); await new Promise(r => other.listen(proxy, r)); s.first.push(() => new Promise(r => other.close(r)));
  const { ino } = lstatSync(proxy); await m.close(); assert.equal(lstatSync(proxy).ino, ino);
});

test('only its own: while leftovers are ended no daemon can start, and one that runs keeps its servers', async t => {
  const s = setup(t), m = await manager(s, 60_000), a = await m.open({ FAKE_SLOW_END: '1500' }, { home: join(s.dir, 'a') }), b = await m.open({}, { home: join(s.dir, 'b') });
  const record = readFileSync(join(s.state, 'codex-servers.json')); m.servers.entries.length = 0; await m.close(); writeFileSync(join(s.state, 'codex-servers.json'), record); // as after a killed daemon
  const lock = await acquireLock(s.state), refused = await stopLeft(s.state, true).catch(String); assert.match(String(refused), /already running/); assert.ok(alive(a.pid) && alive(b.pid)); await lock.release();
  const stopping = stopLeft(s.state, false); await sleep(700); await assert.rejects(acquireLock(s.state), /already running/);
  // A launch at that moment waits for the lock instead of failing.
  const launch = s.run('agent-link codex hi'); assert.deepEqual({ ...await stopping }, { using: [], ended: 2, kept: [] }); assert.ok(!alive(a.pid) && !alive(b.pid));
  const r = await launch; assert.equal(r.status, 7, r.err);
});

test('only its own: a record in another version\'s shape is not read as something else', async t => {
  const s = setup(t), file = join(s.state, 'codex-servers.json'), home = join(s.dir, '.codex');
  const text = JSON.stringify({ servers: [{ n: nameFor(fake, '0.180.0', home), bin: fake, version: '0.180.0', home, windows: [], pid: 4321, start: 'x', up: join(s.state, 'up-0123456789ab') }] }); writeFileSync(file, text);
  assert.match((await s.run('agent-link codex hi')).err, /not a record of Codex servers that this agent-link can read/); assert.equal(readFileSync(file, 'utf8'), text);
});

test('only its own: what a server left at its path goes only if it is the recorded one', async t => {
  const s = setup(t), record = () => JSON.parse(readFileSync(join(s.state, 'codex-servers.json'), 'utf8')), m = await manager(s);
  const a = await m.open(), before = record(), { up, link } = before.servers[0].server; assert.ok(link.ino && link.target);
  await s.kill(a.pid); await until('its leftover gone', () => !lstatSync(up, { throwIfNoEntry: false })); await until('given up', () => !m.servers.list().length); await m.close();
  // The same record again, with links that somebody else put there: even one with the same target is another file.
  for (const target of ['/nowhere', link.target]) {
    symlinkSync(target, up); writeFileSync(join(s.state, 'codex-servers.json'), JSON.stringify(before));
    const next = await manager(s); await next.servers.adopt(); assert.equal(readlinkSync(up), target);
    assert.ok(alive((await next.open()).pid), 'and a launch is not held up by it'); await next.close(); assert.equal(readlinkSync(up), target); rmSync(up);
  }
});

test('only its own: a server is never shared with another Codex home, even under the same name', async t => {
  const s = setup(t), m = await manager(s, 5000), home = join(s.dir, 'a'); await m.open({}, { home });
  m.servers.entries[0].home = join(s.dir, 'b'); // as if the two names were equal
  await assert.rejects(m.open({}, { home }), e => e.code === 'CODEX_SERVER_MISMATCH' && /is for Codex 0\.180\.0 with the home .*\/b, not for 0\.180\.0 with .*\/a; it is not shared/.test(e.message));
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

test('only its own: a record file it cannot read is left as it is, and said so', async t => {
  const s = setup(t), file = join(s.state, 'codex-servers.json');
  for (const text of ['not json', '{"servers":[{"pid":1}]}', '{"mine":true}']) {
    writeFileSync(file, text); const r = await s.run('agent-link codex hi');
    assert.equal(r.status, 1); assert.match(r.err, /codex-servers\.json is not a record of Codex servers that this agent-link can read, so it was left alone/);
    const stop = await s.run('agent-link stop'); assert.equal(stop.status, 0, stop.err); assert.match(stop.err, /left alone: .*codex-servers\.json/);
    assert.equal(readFileSync(file, 'utf8'), text); assert.deepEqual(s.calls('server'), []);
  }
  symlinkSync('/nowhere', file + '.link'); renameSync(file + '.link', file); // a link to nothing is not a missing file
  assert.equal((await s.run('agent-link codex hi')).status, 1); await s.run('agent-link stop'); assert.equal(readlinkSync(file), '/nowhere');
  // Put there while a daemon runs: it is not replaced either.
  rmSync(file); const m = await manager(s, 60_000); await m.open(); writeFileSync(file, 'mine');
  await assert.rejects(m.open({}, { home: join(s.dir, 'b') }), { code: 'CODEX_RECORD_UNREADABLE' }); await m.close().catch(() => {}); assert.equal(readFileSync(file, 'utf8'), 'mine');
  endOwn(s.calls('server'));
});

test('only its own: stop does not talk to another socket at the recorded path', async t => {
  const s = setup(t); assert.equal((await s.run('agent-link codex hi')).status, 7);
  const pid = s.daemon(), path = join(s.state, 'tools.sock'); renameSync(path, path + '.moved');
  const { createServer } = await import('node:net'); let heard = 0; const other = createServer(c => { heard++; c.end('{"result":{"using":[],"servers":0}}\n'); }); await new Promise(r => other.listen(path, r)); s.first.push(() => other.close());
  const r = await s.run('agent-link stop'); assert.equal(r.status, 1); assert.match(r.err, /the socket in its record is not there any more/); assert.equal(heard, 0); assert.ok(alive(pid));
});

test('agent-link stop: refuses while a window is open, a turn runs or nobody can say; then ends the server too', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), loaded = join(s.dir, 'loaded'), mute = join(s.dir, 'mute'); writeFileSync(hold, ''); writeFileSync(loaded, '');
  const p = spawn(join(s.bin, 'agent-link'), ['codex'], { cwd: s.work, env: { ...s.env, FAKE_TUI_HOLD: hold, FAKE_LOADED: loaded, FAKE_WORKING: '1', FAKE_MUTE: mute }, stdio: 'ignore' }); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', async () => s.calls('codex').length && (await s.status()).codex_servers[0]?.linked === 1); // the window itself, not the launcher's probe before it
  const [server] = s.calls('server'), daemon = s.daemon(), refused = await s.run('agent-link stop');
  assert.equal(refused.status, 1); assert.match(refused.err, /nothing was stopped, because this is in use:\n  1 open Codex window without a session yet\nClose it and try again, or cut it off with agent-link stop --force/);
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
  await until('server gone', () => !alive(server.pid)); assert.ok(!existsSync(join(s.state, 'codex-servers.json')));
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

test('owned Codex server: after a killed daemon that nobody replaces, it ends once Codex has unloaded its sessions', async t => {
  const s = setup(t), loaded = join(s.dir, 'loaded'); writeFileSync(loaded, '');
  assert.equal((await s.run('agent-link codex hi', { FAKE_LOADED: loaded })).status, 7);
  const [server] = s.calls('server'); await s.kill(s.daemon());
  await sleep(1500); assert.ok(alive(server.pid), 'not while a session is loaded');
  rmSync(loaded); await until('ended without a daemon', () => !alive(server.pid)); await until('its socket and record gone', () => !readdirSync(s.state).some(f => f.startsWith('up-')) && !/pid/.test(readFileSync(join(s.state, 'codex-servers.json'), 'utf8')));
});

test('owned Codex server: one that runs without answering is left alone and on record, by a new daemon and by a launch', async t => {
  const s = setup(t), mute = join(s.dir, 'mute'), loaded = join(s.dir, 'loaded'); writeFileSync(loaded, '');
  const first = await manager(s), { pid, proxy } = await first.open({ FAKE_MUTE: mute, FAKE_LOADED: loaded }); await first.close(); assert.ok(alive(pid));
  writeFileSync(mute, '');
  const second = await manager(s); await second.servers.adopt();
  assert.deepEqual(second.servers.list(), []); assert.ok(alive(pid)); assert.equal((await recorded(s)).length, 1);
  await assert.rejects(second.open(), /does not answer, and it may still be working, so it was left alone/); assert.ok(alive(pid));
  rmSync(mute); assert.deepEqual([(await second.open()).pid, proxy], [pid, proxy], 'and used again once it answers');
  rmSync(loaded);
  await until('ended', () => !alive(pid)); await until('no helper left', () => !helpers(s).length);
});

test('owned Codex server: when ps fails or its proxy cannot be opened, a takeover waits and nothing is forgotten', async t => {
  const s = setup(t), loaded = join(s.dir, 'loaded'), record = async () => (await recorded(s)).flat(); writeFileSync(loaded, '');
  const first = await manager(s), { pid, proxy } = await first.open({ FAKE_LOADED: loaded }); await first.close();
  const daemonStart = readStart(process.pid), bad = join(s.dir, 'bad'), { PATH } = process.env; mkdirSync(bad); writeFileSync(join(bad, 'ps'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bad, 'ps'), 0o755);
  writeFileSync(proxy, 'in the way');
  process.env.PATH = `${bad}:${PATH}`; s.first.push(() => { process.env.PATH = PATH; });
  const second = await manager(s, 150, daemonStart); await second.servers.adopt(); await sleep(400);
  assert.deepEqual(second.servers.list(), []); assert.ok(alive(pid));
  process.env.PATH = PATH; assert.deepEqual(await record(), [pid]); await sleep(600); assert.deepEqual([second.servers.list(), await record()], [[], [pid]], 'the proxy path is taken');
  await assert.rejects(second.open(), /left alone/); assert.equal(readFileSync(proxy, 'utf8'), 'in the way');
  rmSync(proxy); await until('taken over', () => second.servers.list()[0]?.pid === pid); assert.ok(lstatSync(proxy).isSocket());
  rmSync(loaded); await until('ended', () => !alive(pid));
});

test('owned Codex server: one that crashed and was given up can be started again', async t => {
  const s = setup(t), m = await manager(s), a = await m.open(); await s.kill(a.pid);
  await until('given up', () => !m.servers.list().length); const b = await m.open(); assert.ok(alive(b.pid)); assert.equal(b.proxy, a.proxy);
  await m.close(); await until('ended', () => !alive(b.pid));
});

test('owned Codex server: after a takeover, one that dies is still started again for its open window', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), keep = { ...process.env }; writeFileSync(hold, ''); Object.assign(process.env, { FAKE_LOG: s.env.FAKE_LOG }); s.first.push(() => { if (!keep.FAKE_LOG) delete process.env.FAKE_LOG; });
  const first = await manager(s), { proxy, pid } = await first.open(), p = tui(s, proxy, hold); s.first.push(() => p.kill('SIGKILL'));
  await until('linked', () => first.servers.list()[0].linked === 1); await first.close();
  const second = await manager(s, 3000); await second.servers.adopt(); await until('the TUI is back', () => second.servers.list()[0]?.linked === 1);
  await s.kill(pid); await until('another server for it', () => { const [e] = second.servers.list(); return e?.linked === 1 && e.pid && e.pid !== pid; }); rmSync(hold);
});

test('owned Codex server: one that is ending stays on record until it has ended', async t => {
  const s = setup(t), m = await manager(s, 60_000), a = await m.open({}, { home: join(s.dir, 'a') }), b = await m.open({}, { home: join(s.dir, 'b') });
  const pids = async () => (await recorded(s)).flat().sort(); let go; const gate = new Promise(r => { go = r; }), { unlisten } = m.codex;
  m.codex.unlisten = async function (path) { await gate; return unlisten.call(this, path); };
  const dropped = m.servers.drop(m.servers.entries[0]); await m.open({}, { home: join(s.dir, 'b') });
  assert.ok(alive(a.pid)); assert.deepEqual(await pids(), [a.pid, b.pid].sort()); go(); await dropped; assert.ok(!alive(a.pid)); assert.deepEqual(await pids(), [b.pid]);
});

test('owned Codex server: a daemon that ends normally leaves a used one, which still ends when nobody uses it', async t => {
  const s = setup(t), loaded = join(s.dir, 'loaded'); writeFileSync(loaded, '');
  assert.equal((await s.run('agent-link codex hi', { FAKE_LOADED: loaded })).status, 7); const [server] = s.calls('server'), pid = s.daemon();
  await s.kill(pid, 'SIGTERM'); await until('the daemon ended', () => !alive(pid)); await sleep(700); assert.ok(alive(server.pid));
  rmSync(loaded); await until('its server ended', () => !alive(server.pid));
});

test('owned Codex server: one that cannot be put on record does not stay, and the next launch tries again', async t => {
  const s = setup(t), m = await manager(s, 60_000), { persist } = m.servers;
  m.servers.persist = async () => { throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }); };
  await assert.rejects(m.open(), { code: 'ENOSPC' }); assert.deepEqual(s.calls('server'), [], 'none was started');
  m.servers.persist = persist; const { pid } = await m.open(); assert.ok(alive(pid)); assert.deepEqual(await recorded(s), [[pid]]);
});

test('owned Codex server: closing a daemon inside a longer-lived process still gets its server ended', async t => {
  const s = setup(t), loaded = join(s.dir, 'loaded'), m = await manager(s); writeFileSync(loaded, '');
  const { pid } = await m.open({ FAKE_LOADED: loaded }); await m.close(); assert.ok(alive(pid)); // this process goes on
  await until('the helper watches', () => helpers(s).length); await sleep(500); assert.ok(alive(pid)); rmSync(loaded);
  await until('its server ended', () => !alive(pid)); await until('no helper left', () => !helpers(s).length);
});

test('owned Codex server: one that a dying daemon had only just started is found by its path and ended', async t => {
  const s = setup(t), m = await manager(s, 60_000), { persist } = m.servers; let writes = 0, go; const stuck = new Promise(r => { go = r; }); s.first.unshift(() => go());
  m.servers.persist = (...args) => ++writes === 1 ? persist(...args) : stuck; // the daemon gets no further than its first record
  m.open().catch(() => {}); const [server] = await until('started', () => s.calls('server').length && s.calls('server')); await sleep(200);
  const [only] = JSON.parse(readFileSync(join(s.state, 'codex-servers.json'), 'utf8')).servers; assert.deepEqual(Object.keys(only.server), ['up']);
  rmSync(join(s.state, 'daemon.json')); await reap(s.state, 'gone', 50); await until('ended', () => !alive(server.pid));
});

test('owned Codex server: a failed look at the record starts nothing, for none of two launches at once', async t => {
  const s = setup(t), m = await manager(s, 60_000), { persist } = m.servers; let failed = 0;
  m.servers.persist = (...args) => failed++ ? persist(...args) : Promise.reject(Object.assign(new Error('i/o error'), { code: 'EIO' }));
  const both = await Promise.allSettled([m.open(), m.open()]); assert.ok(both.some(r => r.status === 'rejected'));
  for (const pid of s.calls('server').map(c => c.pid).filter(alive)) assert.ok((await recorded(s)).flat().includes(pid), 'whatever runs is on record');
});

test('owned Codex server: a window that cannot be identified is an error, not a gap in the record', async t => {
  const s = setup(t), m = await manager(s), bad = join(s.dir, 'bad'), { PATH } = process.env; mkdirSync(bad); writeFileSync(join(bad, 'ps'), '#!/bin/sh\nexit 1\n'); chmodSync(join(bad, 'ps'), 0o755);
  process.env.PATH = `${bad}:${PATH}`; try { await assert.rejects(m.open({}, { pid: process.pid }), { code: 'WINDOW_UNKNOWN' }); } finally { process.env.PATH = PATH; }
  assert.deepEqual(s.calls('server'), []);
});

test('owned Codex server: a new daemon with Codex turned off still ends what the last one left', async t => {
  const s = setup(t), loaded = join(s.dir, 'loaded'); writeFileSync(loaded, '');
  assert.equal((await s.run('agent-link codex hi', { FAKE_LOADED: loaded })).status, 7); const [server] = s.calls('server'); await s.kill(s.daemon());
  writeFileSync(join(s.state, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  const daemon = spawn(process.execPath, ['dist/daemon.js'], { env: s.env, stdio: 'ignore' }); s.first.push(() => { daemon.kill(); return new Promise(r => daemon.once('exit', r)); });
  await until('the new daemon', async () => (await s.status().catch(() => undefined))); await sleep(1500); assert.ok(alive(server.pid), 'not while a session is loaded');
  assert.match((await s.run('agent-link codex hi')).err, /Codex is turned off/);
  rmSync(loaded); await until('ended', () => !alive(server.pid));
});

test('owned Codex server: one that died while no daemon ran is started again for its open window', async t => {
  const s = setup(t), hold = join(s.dir, 'hold'), was = process.env.FAKE_LOG; writeFileSync(hold, ''); process.env.FAKE_LOG = s.env.FAKE_LOG; s.first.push(() => { if (was === undefined) delete process.env.FAKE_LOG; });
  const window = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }); s.first.push(() => window.kill('SIGKILL'));
  const first = await manager(s), { pid, proxy } = await first.open({}, { pid: window.pid }); await first.close(); assert.ok(alive(pid)); await s.kill(pid); await until('dead', () => !alive(pid));
  const second = await manager(s, 60_000); await second.servers.adopt(); assert.ok(lstatSync(proxy).isSocket(), 'the window finds its proxy'); assert.deepEqual(await second.servers.using(), ['1 open Codex window']);
  const p = tui(s, proxy, hold); s.first.push(() => p.kill('SIGKILL')); await until('a server for it', () => second.servers.list()[0]?.linked === 1); rmSync(hold);
});

test('owned Codex server: its name follows account and version', async t => {
  const s = setup(t), m = await manager(s), of = home => m.open({}, { home });
  const a = await of('/home/a'), b = await of('/home/b'); assert.notEqual(a.proxy, b.proxy);
  await until('both ended', () => !m.servers.list().length && !alive(a.pid) && !alive(b.pid));
  // Started in the other order, each account finds its own name again: a TUI that reconnects by path cannot change accounts.
  assert.equal((await of('/home/b')).proxy, b.proxy); assert.equal((await of('/home/a')).proxy, a.proxy);
  await until('both ended', () => !m.servers.list().length); await until('sockets gone', () => !readdirSync(s.state).some(f => /^(cx|up)-/.test(f)));
});

test('agent-link ensure: waits for a daemon that another launch has only just started', async t => {
  const s = setup(t); let asked = 0;
  const { createServer } = await import('node:net');
  const starting = createServer(c => c.once('data', () => c.end(JSON.stringify(asked++ ? { result: { proxy: '/the/proxy' } } : { error: { code: 'STARTING', message: 'daemon is starting' } }) + '\n')));
  await new Promise(r => starting.listen(join(s.state, 'tools.sock'), r)); s.first.push(() => starting.close());
  const r = await s.run('agent-link ensure'); assert.deepEqual([r.status, r.out], [0, '/the/proxy\n'], r.err); assert.equal(asked, 2);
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
