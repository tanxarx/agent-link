// Boundary owner: the rules that differ on Linux, checked on every system: recorded /proc files instead of `ps`, where Claude
// Code puts its sockets, how long a socket path may be, and a spawn that is refused where a worker could never be bound.
// Catches: a running daemon taken for another process after the clock was set, or a dead one for running after a restart; a
// socket in a folder Claude does not use; Node cutting a long path short; a refused spawn that left something behind.
// test/messaging.test.mjs runs the whole thing on the real system.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { judge, linuxProbe, observe, probeFor, readStat, startSource, validStart } from '../dist/identity.js';
import { checkSocketLength, checkSocketPath, listen, removeOwnedSocket } from '../dist/ipc.js';
import { acquireLock } from '../dist/lock.js';
import { chooseSocketDir, claudeSocketDirs, processStart } from '../dist/peers.js';
import { workerSupport } from '../dist/peer-pid.js';
import { claudeStart, linux } from './platform.mjs';

const scratch = t => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); const dir = mkdtempSync(resolve('.build/runtime/lx-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const BOOT = '3f0c7a52-9d6e-4b1b-8a53-0d3c1be0f6a1', NEXT = 'b7e1d0c4-2f65-4c57-9a0e-6f5b7c8d9e10';
/** /proc/<pid>/stat as Ubuntu 24.04 writes it; the command is the kernel's, which may hold spaces and parentheses. */
const stat = (pid, command, parent, ticks) => `${pid} (${command}) S ${parent} ${pid} ${pid} 0 -1 4194560 9172 0 12 0 41 9 0 0 20 0 11 0 ${ticks} 1318252544 15043 18446744073709551615 4194304 87295117 140727706354640 0 0 0 0 16781312 134235650 0 0 0 17 2 0 0 0 0 0 129560144 129685152 1056718848 140727706362311 140727706362341 140727706362341 140727706365902 0\n`;
function proc(dir, boot, processes) {
  mkdirSync(join(dir, 'sys/kernel/random'), { recursive: true }); writeFileSync(join(dir, 'sys/kernel/random/boot_id'), boot + '\n');
  for (const [pid, ...rest] of processes) { mkdirSync(join(dir, String(pid)), { recursive: true }); writeFileSync(join(dir, String(pid), 'stat'), stat(pid, ...rest)); }
  return dir;
}

test('linux identity: a process is its boot and its start in kernel ticks, read from /proc without ps', t => {
  const dir = proc(scratch(t), BOOT, [[812, 'node', 1, 4711], [813, 'tmux: server (1) x) S 9', 812, 5000]]), probe = { ...linuxProbe(dir), presence: () => 'present' };
  assert.deepEqual(readStat(813, dir), { parent: 812, ticks: '5000' }, 'fields are counted from the last parenthesis');
  const start = `boot ${BOOT} +4711`;
  assert.deepEqual(probe.starts([812, 999]), new Map([[812, start]])); assert.equal(validStart(start), true);
  assert.deepEqual(probe.all(), { parents: new Map([[812, 1], [813, 812]]), starts: new Map([[812, start], [813, `boot ${BOOT} +5000`]]) });
  assert.equal(observe({ pid: 812, start }, probe), 'same');
  assert.equal(observe({ pid: 813, start }, probe), 'different', 'a reused pid');
  // A restart: the same pid at the same tick is still another process.
  proc(dir, NEXT, []); assert.equal(observe({ pid: 812, start }, probe), 'different');
  // A start of the other kind, or an unreadable /proc, proves nothing.
  assert.equal(judge(start, 'Wed Dec  9 05:05:42 2026'), 'unknown'); assert.equal(judge('Wed Dec  9 05:05:42 2026', start), 'unknown');
  rmSync(join(dir, 'sys'), { recursive: true }); assert.equal(observe({ pid: 812, start }, probe), 'unknown'); assert.throws(() => probe.all());
  for (const bad of [`boot ${BOOT} +`, `boot ${BOOT} +12x`, 'boot  +12', `${start}\n${start}`]) assert.equal(validStart(bad), false, bad);
  assert.match(startSource('linux'), /\/proc/); assert.match(startSource('darwin'), /ps/); assert.notEqual(probeFor('linux'), probeFor('darwin'));
});

test('linux identity: a record from an earlier build, which held a ps date, still names its running daemon', async t => {
  const date = 'Wed Dec  9 05:05:42 2026', dir = proc(scratch(t), BOOT, [[812, 'node', 1, 4711], [process.pid, 'node', 1, 9000]]);
  const probe = dates => ({ ...linuxProbe(dir), presence: () => 'present', dates: () => new Map(dates) });
  assert.equal(observe({ pid: 812, start: date }, probe([[812, date]])), 'same');
  assert.equal(observe({ pid: 812, start: date }, probe([[812, 'Wed Dec  9 05:05:43 2026']])), 'unknown', 'the clock may have been set: not proof of another process');
  assert.equal(observe({ pid: 812, start: date }, probe([])), 'unknown', 'no ps');
  const state = scratch(t); writeFileSync(join(state, 'daemon.json'), JSON.stringify({ pid: 812, start: date, owner: 'old', sockets: [] }));
  await assert.rejects(acquireLock(state, probe([[812, date]])), /already running/);
  await assert.rejects(acquireLock(state, probe([])), e => { assert.match(e.message, /check pid 812/); assert.doesNotMatch(e.message, /try again/); return true; });
  if (!linux) return t.diagnostic('the real /proc and ps are compared on Linux');
  const real = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
  assert.equal(observe({ pid: process.pid, start: real }), 'same');
});

test('linux identity: the start recorded for this process is the one Claude Code would write', () => {
  assert.equal(processStart(process.pid), claudeStart(process.pid));
  if (linux) assert.match(processStart(process.pid), /^\d+$/);
});

test('socket folder: agent-link looks where Claude Code puts its sockets, and puts its own beside them', async t => {
  const uid = process.getuid(), root = scratch(t), run = join(root, 'run'), tmp = join(root, 'tmp'), own = `/tmp/cc-socks-${uid}`;
  mkdirSync(run, { mode: 0o700 }); mkdirSync(join(tmp, 'cc-socks'), { recursive: true, mode: 0o700 });
  // WSL sets the variable with a slash at the end.
  assert.deepEqual(claudeSocketDirs({ XDG_RUNTIME_DIR: '/run/user/1000/' }, '/tmp', 1000, 'linux'), ['/run/user/1000/cc-socks', '/tmp/cc-socks', '/tmp/cc-socks-1000']);
  assert.deepEqual(claudeSocketDirs({}, '/tmp', 1000, 'linux'), ['/tmp/cc-socks', '/run/user/1000/cc-socks', '/tmp/cc-socks-1000'], 'a daemon without the variable still finds a session that has it');
  assert.deepEqual(claudeSocketDirs({}, '/var/T', 501, 'darwin'), ['/var/T/cc-socks', '/tmp/cc-socks', '/tmp/cc-socks-501'], 'macOS as before');
  assert.deepEqual(claudeSocketDirs({ XDG_RUNTIME_DIR: 'relative', CLAUDE_CODE_TMPDIR: '/data' }, '/tmp', 1, 'darwin').slice(0, 2), ['/data/cc-socks', '/tmp/cc-socks']);
  const choose = env => chooseSocketDir(env, claudeSocketDirs(env, tmp, uid), uid), runtime = { XDG_RUNTIME_DIR: run + '/' };
  assert.equal(await choose({}), join(tmp, 'cc-socks'), 'the first that is there and private');
  assert.equal(await choose(runtime), join(run, 'cc-socks'), 'the runtime folder, also before Claude has made it');
  mkdirSync(join(run, 'cc-socks'), { mode: 0o700 }); assert.equal(await choose(runtime), join(run, 'cc-socks'));
  chmodSync(join(run, 'cc-socks'), 0o755); assert.equal(await choose(runtime), join(tmp, 'cc-socks'), 'not one that others can enter');
  rmSync(join(run, 'cc-socks'), { recursive: true }); symlinkSync(tmp, join(run, 'cc-socks')); assert.equal(await choose(runtime), join(tmp, 'cc-socks'), 'not a link');
  rmSync(join(run, 'cc-socks')); chmodSync(run, 0o755); assert.equal(await choose(runtime), join(tmp, 'cc-socks'), 'never made in a folder others can enter');
  const long = join(root, 'x'.repeat(60)); mkdirSync(long, { mode: 0o700 });
  assert.equal(await choose({ XDG_RUNTIME_DIR: long }), join(tmp, 'cc-socks'), 'a path that would not fit is left, as Claude leaves it');
  assert.equal(await chooseSocketDir({}, [join(root, 'none')], uid), own);
});

test('socket path: one that is too long is refused by name and size, and creates nothing', async t => {
  for (const [platform, max] of [['darwin', 103], ['linux', 107]]) {
    checkSocketPath('/' + 'x'.repeat(max - 1), platform);
    assert.throws(() => checkSocketPath('/' + 'é'.repeat(max / 2 | 0) + 'x', platform), new RegExp(`socket path is ${max + 1} bytes and this system allows ${max}: /é`), platform);
  }
  // A socket that agent-link makes needs room beside it: 10 bytes after the folder, whatever its name.
  for (const [platform, max] of [['darwin', 103], ['linux', 107]]) {
    const folder = n => '/' + 'x'.repeat(n - 1); checkSocketPath(`${folder(max - 10)}/t`, platform); checkSocketPath(`${folder(max - 10)}/123456789`, platform);
    assert.throws(() => checkSocketPath(`${folder(max - 9)}/t`, platform), new RegExp(`socket path is ${max - 7} bytes, and its folder leaves too little room: this system allows ${max}, .* so the folder may have ${max - 10} and has ${max - 9}: /x`), platform);
    checkSocketLength(`${folder(max - 2)}/t`, platform); // somebody else's only has to be reachable
    // The default state directory and the names in it, for a user name of 32 characters.
    for (const name of ['tools.sock', 'codex.sock', 'cx-0123456789ab']) checkSocketPath(`/Users/${'u'.repeat(32)}/.local/state/agent-link/${name}`, platform);
  }
  // The longest path this system allows really works, and a daemon whose folder is too deep says so and leaves no trace.
  const root = scratch(t), max = linux ? 107 : 103, longest = join(root, 'y'.repeat(max - root.length - 1));
  const server = await listen(longest, async () => 'ok'); assert.ok(lstatSync(longest).isSocket()); await server.shut(); await server.over;
  const state = join(root, 'z'.repeat(80));
  const r = await new Promise(done => execFile(process.execPath, ['dist/daemon.js'], { env: { ...process.env, HOME: root, AGENT_LINK_STATE: state } }, (error, out, err) => done({ code: error?.code, err })));
  assert.equal(r.code, 1); assert.match(r.err, /socket path is \d+ bytes and this system allows \d+/); assert.equal(existsSync(state), false);
  assert.deepEqual(readdirSync(root), []);
});

test('recorded sockets: a new file that got the old inode number is not taken for the recorded socket', async t => {
  const dir = scratch(t), sock = join(dir, 'tools.sock'), server = createServer(); await new Promise(r => server.listen(sock, r));
  t.after(() => new Promise(r => server.close(r)));
  const { ino, birthtimeMs } = lstatSync(sock);
  await removeOwnedSocket(sock, ino, birthtimeMs - 1); assert.ok(existsSync(sock), 'same number, made at another time');
  // The daemon's record carries the time, and recovery uses it.
  const probe = { presence: pid => pid === process.pid ? 'present' : 'absent', starts: () => new Map([[process.pid, 'Wed Dec  9 05:05:42 2026']]) };
  const lock = await acquireLock(dir, probe); await lock.socket(sock);
  const file = join(dir, 'daemon.json'), record = JSON.parse(readFileSync(file, 'utf8')); assert.deepEqual(record.sockets, [{ path: sock, inode: ino, born: birthtimeMs }]);
  writeFileSync(file, JSON.stringify({ ...record, pid: 4242, sockets: [{ ...record.sockets[0], born: birthtimeMs - 1 }] }));
  await (await acquireLock(dir, probe)).release(); assert.ok(existsSync(sock));
  writeFileSync(file, JSON.stringify({ ...record, pid: 4242 }), { mode: 0o600 });
  await (await acquireLock(dir, probe)).release(); assert.equal(existsSync(sock), false, 'control: the recorded one is removed');
});

test('spawn: refused at once where a worker\'s process cannot be proven, before anything is started, reserved or created', async t => {
  assert.deepEqual(workerSupport('darwin'), { supported: true }); assert.equal(workerSupport('linux').supported, false); assert.equal(workerSupport('win32').supported, false);
  const root = scratch(t), state = join(root, 's'), bin = join(root, 'bin'), calls = join(root, 'calls'), repo = join(root, 'repo');
  mkdirSync(bin); mkdirSync(repo); execFileSync('git', ['init', '-q', repo]);
  // Working stand-ins for everything a spawn needs, so nothing but the refusal can stop it. Each records that it was run.
  for (const name of ['tmux', 'codex', 'git', 'ps', 'lsof']) { writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> '${calls}'\n`); chmodSync(join(bin, name), 0o755); }
  // On a Mac, the same program told that it runs on Linux.
  const pretend = linux ? [] : ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})'];
  const run = (...args) => new Promise(done => { const from = Date.now(); execFile(process.execPath, [...pretend, 'dist/cli.js', ...args], { timeout: 20_000,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, AGENT_LINK_STATE: state } }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr, ms: Date.now() - from })); });
  const r = await run('spawn', 'codex', '--name', 'w1', '--cwd', repo, '--worktree', join(root, 'tree'), '--json');
  assert.equal(r.code, 1, r.stderr); assert.ok(r.ms < 5000, `${r.ms} ms`);
  const { reason, ...rest } = JSON.parse(r.stdout); assert.deepEqual(rest, { state: 'unsupported', name: 'w1', code: 'WORKERS_UNSUPPORTED' });
  assert.match(reason, /worker spawning is macOS-only for now/); assert.match(reason, /Messaging between sessions is unaffected/);
  assert.equal(existsSync(calls), false, 'no tmux, git or codex was run'); assert.deepEqual(readdirSync(root).sort(), ['bin', 'repo'], 'no state directory, daemon or worktree');
  // Where the CLI describes itself, it says the same.
  assert.ok((await run('help')).stdout.includes(`On this machine: messaging; ${reason}.`));
});
