// Boundary owner: process identity for destructive decisions (pid + start time). The observation, the daemon lock and
// stopTrees, against a failing `ps` (an injected probe, or a failing `ps` first on PATH for a real daemon process).
// Catches: a failed `ps` read as "process gone", a live pid taken as proof of identity, a lock or socket removed for a
// daemon that may still run, and KILL sent to a pid that no longer is the process TERM was meant for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, lstatSync, existsSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { observe, observeAll, readStart, systemProbe, validStart } from '../dist/identity.js';
import { acquireLock } from '../dist/lock.js';
import { stopTrees, snapshot } from '../dist/procs.js';
import { notOnLinux, otherStart } from './platform.mjs';

const node = process.execPath;
const A = 'Wed Dec  9 05:05:42 2026', B = 'Wed Dec  9 06:00:00 2026';
/** A probe with fixed answers: `presence` by pid (default present), `starts` by pid (missing = not listed). */
const probe = (starts = {}, presence = {}) => ({
  presence: pid => presence[pid] ?? 'present',
  starts: pids => new Map(pids.filter(p => starts[p] !== undefined).map(p => [p, starts[p]])),
});
const failingPs = { presence: systemProbe.presence, starts: () => new Map() };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
// Inside the checkout, with a short name: Unix socket paths are limited to 104 bytes.
const runtime = prefix => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); return mkdtempSync(resolve(`.build/runtime/${prefix}`)); };

test('identity: same, different, absent and unknown from positive evidence only', () => {
  assert.equal(observe({ pid: 10, start: A }, probe({ 10: A })), 'same');
  assert.equal(observe({ pid: 10, start: A }, probe({ 10: B })), 'different', 'a reused pid');
  assert.equal(observe({ pid: 10, start: A }, probe({}, { 10: 'absent' })), 'absent', 'ESRCH');
  assert.equal(observe({ pid: 10, start: A }, probe({})), 'unknown', 'ps listed nothing and the pid is still there: ps failed');
  assert.equal(observe({ pid: 10, start: A }, probe({ 10: 'garbage' })), 'unknown', 'an unparseable start');
  assert.equal(observe({ pid: 10, start: null }, probe({ 10: A })), 'unknown', 'a live pid with no baseline');
  assert.equal(observe({ pid: 10, start: undefined }, probe({}, { 10: 'absent' })), 'absent', 'no baseline, but the pid is free');
  assert.equal(observe({ pid: 10, start: 'not a start' }, probe({ 10: A })), 'unknown', 'an unparseable expected start');
  // EPERM only rules out absent; the start decides.
  assert.equal(observe({ pid: 10, start: A }, probe({ 10: A }, { 10: 'present' })), 'same');
  assert.equal(observe({ pid: 10, start: A }, probe({}, { 10: 'unknown' })), 'unknown');
  // Gone between the presence check and ps: the second presence check says ESRCH.
  let calls = 0;
  const racing = { presence: () => (++calls === 1 ? 'present' : 'absent'), starts: () => new Map() };
  assert.equal(observe({ pid: 10, start: A }, racing), 'absent');
  assert.deepEqual(observeAll([{ pid: 10, start: A }, { pid: 11, start: A }, { pid: 0, start: A }], probe({ 10: A, 11: B })), ['same', 'different', 'unknown']);
});

test('identity: the real probe reads this process and a gone child', async () => {
  const start = readStart(process.pid);
  assert.ok(start, 'this process has a start');
  assert.equal(observe({ pid: process.pid, start }), 'same');
  assert.equal(start, snapshot().starts.get(process.pid), 'the tree snapshot reads the same start string');
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  const childStart = readStart(child.pid);
  assert.equal(observe({ pid: child.pid, start: start === childStart ? otherStart : start }), 'different');
  child.kill('SIGKILL'); await new Promise(r => child.once('exit', r));
  assert.equal(observe({ pid: child.pid, start: childStart }), 'absent');
  assert.equal(readStart(process.pid, failingPs), undefined, 'a failed ps gives no start');
});

test('identity: start times read the same under any locale of the caller (en_GB, de_DE print day and month differently)', async t => {
  const prior = { LC_ALL: process.env.LC_ALL, LANG: process.env.LANG, LC_TIME: process.env.LC_TIME };
  t.after(() => { for (const [k, v] of Object.entries(prior)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  delete process.env.LC_ALL; delete process.env.LC_TIME; delete process.env.LANG;
  const reference = readStart(process.pid);
  assert.ok(reference);
  for (const locale of ['en_GB.UTF-8', 'de_DE.UTF-8']) {
    for (const key of ['LC_ALL', 'LANG', 'LC_TIME']) {
      delete process.env.LC_ALL; delete process.env.LANG; delete process.env.LC_TIME; process.env[key] = locale;
      assert.equal(readStart(process.pid), reference, `${key}=${locale}: the start read`);
      assert.equal(snapshot().starts.get(process.pid), reference, `${key}=${locale}: the tree snapshot`);
      assert.equal(observe({ pid: process.pid, start: reference }), 'same', `${key}=${locale}`);
    }
  }
  // And a tree can still be stopped from such a caller.
  process.env.LC_ALL = 'en_GB.UTF-8';
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  assert.deepEqual(await stopTrees([child.pid]), { stopped: [child.pid], alive: [], unknown: [] });
});

test('identity: only a real moment in the C layout is a start; anything else is no evidence', () => {
  assert.equal(validStart(A), true); assert.equal(validStart('Tue Feb 29 00:00:00 2028'), true);
  for (const bad of ['Wed Dec 99 88:77:66 2026', 'Thu Dec  9 05:05:42 2026', 'Wed Feb 30 05:05:42 2026', 'Wed Dec  9 24:00:00 2026',
    'Wed Dec  9 05:60:42 2026', 'Wed  9 Dec 05:05:42 2026', '', null, undefined])
    assert.equal(validStart(bad), false, String(bad));
  assert.equal(observe({ pid: 10, start: A }, probe({ 10: 'Wed Dec 99 88:77:66 2026' })), 'unknown', 'an impossible read is not proof of reuse');
  assert.equal(readStart(10, probe({ 10: 'Wed Dec 99 88:77:66 2026' })), undefined);
});

test('identity: starts are compared as moments; a start on record that is not a valid C-layout start has no baseline', () => {
  assert.equal(observe({ pid: 10, start: 'Wed Dec  9 05:05:42 2026' }, probe({ 10: 'Wed Dec 09 05:05:42 2026' })), 'same', 'padding is not another process');
  assert.equal(observe({ pid: 10, start: 'Wed Dec 09 05:05:42 2026' }, probe({ 10: 'Wed Dec  9 05:05:43 2026' })), 'different');
  // A previous release's record under a non-C locale, or garbage: a live pid is unknown, a gone pid absent.
  for (const start of ['Mi.  9 Dez. 05:05:42 2026', '2026년 12월  9일 수요일 05시 05분 42초', 'garbage', '']) {
    assert.equal(observe({ pid: 10, start }, probe({ 10: A })), 'unknown', `live: ${start}`);
    assert.equal(observe({ pid: 10, start }, probe({}, { 10: 'absent' })), 'absent', `gone: ${start}`);
  }
});

test('identity: a ps that fails after printing a row gives no start (no partial output is evidence)', notOnLinux('starts are read from /proc, never from ps (test/linux.test.mjs)'), async t => {
  const bin = runtime('ps-'); t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, 'ps'), `#!/bin/sh\necho "${process.pid} Tue Dec  8 01:02:03 2026"\nexit 2\n`); chmodSync(join(bin, 'ps'), 0o755);
  const real = readStart(process.pid); const prior = process.env.PATH;
  t.after(() => { process.env.PATH = prior; });
  process.env.PATH = `${bin}:${prior}`;
  assert.equal(readStart(process.pid), undefined);
  assert.equal(observe({ pid: process.pid, start: real }), 'unknown', 'not different');
});

test('procs: the thread-process scan is best effort when ps cannot run, and never throws (kill and the reaper go on)', () => {
  // `ulimit -u 1`: this child cannot fork, so every `ps` it runs fails (EAGAIN), with no switch in the code under test.
  const script = "import('./dist/procs.js').then(p => { const out = p.threadProcesses('t-1'); console.log(JSON.stringify(out)); })";
  const out = execFileSync('/bin/sh', ['-c', 'ulimit -u 1; exec "$0" "$@"', node, '--input-type=module', '-e', script], { encoding: 'utf8' });
  assert.equal(out.trim(), '[]');
});

/** A state directory holding a recorded daemon (pid, start) with one live recorded socket. */
async function recorded(t, record) {
  const dir = runtime('lk-');
  const sock = join(dir, 'tools.sock'); const server = createServer();
  await new Promise(r => server.listen(sock, r));
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  const body = JSON.stringify({ ...record, owner: 'old-owner', sockets: [{ path: sock, inode: lstatSync(sock).ino }] });
  writeFileSync(join(dir, 'daemon.json'), body, { mode: 0o600 });
  return { dir, sock, body, untouched() { assert.equal(readFileSync(join(dir, 'daemon.json'), 'utf8'), body, 'the lock is untouched'); assert.ok(lstatSync(sock).isSocket(), 'the socket is still there'); } };
}

test('lock: only absent or different recovers; same and unknown leave the lock and sockets alone', async t => {
  const self = { [process.pid]: A }; const old = 4242;
  // Failed self-start capture: refused before the stale record is looked at.
  let s = await recorded(t, { pid: old, start: B });
  await assert.rejects(acquireLock(s.dir, probe({}, { [old]: 'absent' })), /could not read its own process start time.*try again/);
  s.untouched();
  // same: already running.
  s = await recorded(t, { pid: old, start: B });
  await assert.rejects(acquireLock(s.dir, probe({ ...self, [old]: B })), /already running/);
  s.untouched();
  // unknown with a baseline: retryable.
  s = await recorded(t, { pid: old, start: B });
  await assert.rejects(acquireLock(s.dir, probe(self)), /could not confirm whether the recorded daemon \(pid 4242\).*left alone, try again/);
  s.untouched();
  // No usable start on record (missing, garbage, or a previous release's non-C layout) and a live pid: decided from the
  // record alone, never "try again"; names the pid and the file; the recorded pid is read once.
  for (const start of [undefined, 'garbage', 'Mi.  9 Dez. 06:00:00 2026']) {
    s = await recorded(t, start === undefined ? { pid: old } : { pid: old, start });
    let reads = 0; const counting = probe({ ...self, [old]: B });
    await assert.rejects(acquireLock(s.dir, { ...counting, starts: pids => { if (pids.includes(old)) reads++; return counting.starts(pids); } }), e => {
      assert.match(e.message, /has no usable start time/); assert.match(e.message, /pid 4242/); assert.ok(e.message.includes(join(s.dir, 'daemon.json')));
      assert.doesNotMatch(e.message, /try again/); return true;
    }, String(start));
    assert.equal(reads, 1, 'no reread');
    s.untouched();
  }
  // A valid start whose read fails now: "try again", also decided without a reread.
  s = await recorded(t, { pid: old, start: B });
  let reads = 0; const failing = probe(self);
  await assert.rejects(acquireLock(s.dir, { ...failing, starts: pids => { if (pids.includes(old)) reads++; return failing.starts(pids); } }), /try again/);
  assert.equal(reads, 1, 'no reread');
  s.untouched();
  // A stale record whose pid is now this daemon's own: decided from the one self read, never read again.
  // A different valid start recovers; this process's own start is already running; no usable start has no baseline.
  for (const [record, expect] of [[{ pid: process.pid, start: B }, 'recover'], [{ pid: process.pid }, 'no baseline'], [{ pid: process.pid, start: 'garbage' }, 'no baseline'], [{ pid: process.pid, start: A }, 'running']]) {
    s = await recorded(t, record);
    let selfReads = 0; const base = probe(self);
    const once = { ...base, starts: pids => { if (pids.includes(process.pid) && ++selfReads > 1) return new Map(); return base.starts(pids); } };
    if (expect === 'running') { await assert.rejects(acquireLock(s.dir, once), /already running/); s.untouched(); }
    else if (expect === 'no baseline') {
      await assert.rejects(acquireLock(s.dir, once), e => { assert.match(e.message, /has no usable start time/); assert.match(e.message, new RegExp(`pid ${process.pid}`)); assert.doesNotMatch(e.message, /try again/); return true; });
      s.untouched();
    } else { await (await acquireLock(s.dir, once)).release(); assert.equal(existsSync(s.sock), false, `recovered: ${JSON.stringify(record)}`); }
    assert.equal(selfReads, 1, 'one read of its own pid');
  }
  // A previous release's non-C record whose daemon is gone: recovered like any absent one.
  s = await recorded(t, { pid: old, start: 'Mi.  9 Dez. 06:00:00 2026' });
  await (await acquireLock(s.dir, probe(self, { [old]: 'absent' }))).release();
  assert.equal(existsSync(s.sock), false);
  // absent (also with no baseline) and different: the recorded sockets are removed and a new record is written with a start.
  for (const [record, seen] of [[{ pid: old, start: B }, probe(self, { [old]: 'absent' })], [{ pid: old }, probe(self, { [old]: 'absent' })], [{ pid: old, start: B }, probe({ ...self, [old]: A })]]) {
    s = await recorded(t, record);
    const lock = await acquireLock(s.dir, seen);
    assert.equal(existsSync(s.sock), false, 'the dead daemon\'s socket is removed');
    const now = JSON.parse(readFileSync(join(s.dir, 'daemon.json'), 'utf8'));
    assert.equal(now.pid, process.pid); assert.equal(now.start, A);
    await lock.release();
  }
});

/** A child that ignores SIGTERM, so stopTrees must decide about KILL. */
async function stubborn(t) {
  const child = spawn(node, ['-e', "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise(r => child.stdout.once('data', r));
  t.after(() => child.kill('SIGKILL')); // through the ChildProcess: a no-op once it has exited, never a reused pid
  return child.pid;
}
/** The system probe, except that from the `from`-th start read on, `pid` reads as `answer` ('different' or 'unreadable'). */
function changing(pid, from, answer) {
  let reads = 0;
  return { presence: systemProbe.presence, starts(pids) {
    const real = systemProbe.starts(pids);
    if (++reads >= from) { if (answer === 'different') real.set(pid, otherStart); else real.delete(pid); }
    return real;
  } };
}

test('stopTrees: identity rechecked before TERM and KILL; a reused pid is stopped, an unreadable one unknown', async t => {
  // Plain case: TERM stops it.
  const plain = spawn('sleep', ['30'], { stdio: 'ignore' });
  assert.deepEqual(await stopTrees([plain.pid]), { stopped: [plain.pid], alive: [], unknown: [] });
  // Three independent processes and probes. Overlap the real TERM grace periods, keeping every KILL check.
  const [reused, unreadable, same] = await Promise.all([stubborn(t), stubborn(t), stubborn(t)]);
  const [changed, unknown, stopped] = await Promise.all([
    stopTrees([reused], changing(reused, 2, 'different')),
    stopTrees([unreadable], changing(unreadable, 2, 'unreadable')),
    stopTrees([same]),
  ]);
  assert.deepEqual(changed, { stopped: [reused], alive: [], unknown: [] });
  assert.equal(alive(reused), true, 'KILL was not sent to the reused pid');
  assert.deepEqual(unknown, { stopped: [], alive: [], unknown: [unreadable] });
  assert.equal(alive(unreadable), true, 'KILL was not sent to the unreadable pid');
  assert.deepEqual(stopped, { stopped: [same], alive: [], unknown: [] });
  assert.equal(alive(same), false);
  // Unreadable before TERM: nothing is signalled.
  let pid = await stubborn(t);
  assert.deepEqual(await stopTrees([pid], changing(pid, 1, 'unreadable')), { stopped: [], alive: [], unknown: [pid] });
  assert.equal(alive(pid), true);
  // A root with a recorded identity that the snapshot shows as another process: neither it nor its tree is signalled.
  pid = await stubborn(t);
  const now = readStart(pid);
  let r = await stopTrees([pid], systemProbe, { recorded: [{ pid, start: now === B ? A : B }] });
  assert.deepEqual(r, { stopped: [pid], alive: [], unknown: [] }, 'the recorded process is gone');
  assert.equal(alive(pid), true, 'the process now at that pid was not signalled');
  const quiet = spawn('sleep', ['30'], { stdio: 'ignore' });
  r = await stopTrees([quiet.pid], systemProbe, { recorded: [{ pid: quiet.pid, start: readStart(quiet.pid) }] });
  assert.deepEqual(r, { stopped: [quiet.pid], alive: [], unknown: [] }); assert.equal(alive(quiet.pid), false);
  r = await stopTrees([pid], systemProbe, { recorded: [{ pid, start: null }] });
  assert.deepEqual(r, { stopped: [], alive: [], unknown: [pid] }, 'a recorded root with no start is unknown'); assert.equal(alive(pid), true);
  // The tree itself cannot be read: every live root is unknown, a gone one is not listed, nothing is signalled.
  const gone = spawn('sleep', ['30'], { stdio: 'ignore' }); gone.kill('SIGKILL'); await new Promise(r => gone.once('exit', r));
  r = await stopTrees([pid, gone.pid], systemProbe, { read: () => { throw new Error('ps failed'); } });
  assert.deepEqual(r, { stopped: [], alive: [], unknown: [pid] });
  assert.equal(alive(pid), true);
});
