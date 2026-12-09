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
import { observe, observeAll, readStart, systemProbe, validStart, legacyMatch } from '../dist/identity.js';
import { acquireLock } from '../dist/lock.js';
import { stopTrees, snapshot } from '../dist/procs.js';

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
  assert.equal(observe({ pid: child.pid, start: start === childStart ? B : start }), 'different');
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

test('identity: starts are compared as moments; a legacy record matches only real lstart text for that moment', () => {
  assert.equal(observe({ pid: 10, start: 'Wed Dec  9 05:05:42 2026' }, probe({ 10: 'Wed Dec 09 05:05:42 2026' })), 'same', 'padding is not another process');
  assert.equal(observe({ pid: 10, start: 'Wed Dec 09 05:05:42 2026' }, probe({ 10: 'Wed Dec  9 05:05:43 2026' })), 'different');
  const legacy = (read, value) => ({ ...probe({ 10: read }), legacyStart: () => value });
  assert.equal(observe({ pid: 10, start: 'garbage' }, legacy(A, 'garbage')), 'unknown', 'equal text alone is not a start');
  assert.equal(observe({ pid: 10, start: 'Mi.  9 Dez. 05:05:42 2026' }, legacy(A, 'Mi.  9 Dez. 05:05:42 2026')), 'same');
  assert.equal(observe({ pid: 10, start: 'Mi.  9 Dez. 05:05:42 2026' }, legacy(B, 'Mi.  9 Dez. 05:05:42 2026')), 'unknown', 'the C read is another moment');
  assert.equal(observe({ pid: 10, start: 'Mi.  9 Dez. 05:05:42 2026' }, legacy(A, undefined)), 'unknown', 'legacy read failed');
  // The moment's numbers must all be there: year, h m s in order, day of month (A is Wed Dec 9 05:05:42 2026).
  for (const text of ['x05:05:42 2026', 'Mi.  8 Dez. 05:05:42 2026', 'Mi.  9 Dez. 05:42:05 2026', 'Mi.  9 Dez. 05:05:42 2025', 'garbage'])
    assert.equal(legacyMatch(A, text, text), false, text);
  for (const text of ['Mi.  9 Dez. 05:05:42 2026', '2026년 12월  9일 수요일 05시 05분 42초', '水 12/ 9 05:05:42 2026', 'mer.  9 déc. 05:05:42 2026'])
    assert.equal(legacyMatch(A, text, text), true, text);
  assert.equal(legacyMatch(A, 'Mi.  9 Dez. 05:05:42 2026', 'Mi.  9 Dez. 05:05:43 2026'), false, 'ps must print exactly the record');
});

test('identity: a ps that fails after printing a row gives no start (no partial output is evidence)', async t => {
  const bin = runtime('ps-'); t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, 'ps'), `#!/bin/sh\necho "${process.pid} Tue Dec  8 01:02:03 2026"\nexit 2\n`); chmodSync(join(bin, 'ps'), 0o755);
  const real = readStart(process.pid); const prior = process.env.PATH;
  t.after(() => { process.env.PATH = prior; });
  process.env.PATH = `${bin}:${prior}`;
  assert.equal(readStart(process.pid), undefined);
  assert.equal(observe({ pid: process.pid, start: real }), 'unknown', 'not different');
});

test('identity: a start on record in another locale layout (previous release) still matches as before; a mismatch is unknown', async t => {
  const prior = process.env.LC_ALL;
  t.after(() => { if (prior === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = prior; });
  const installed = execFileSync('locale', ['-a'], { encoding: 'utf8' }).split('\n');
  for (const locale of ['de_DE.UTF-8', 'en_GB.UTF-8', 'fr_FR.UTF-8', 'ko_KR.UTF-8', 'ja_JP.UTF-8', 'zh_CN.UTF-8'].filter(l => installed.includes(l))) {
    process.env.LC_ALL = locale;
    const legacy = execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim();
    assert.equal(validStart(legacy), false, `${locale} prints another layout: ${legacy}`);
    assert.equal(observe({ pid: process.pid, start: legacy }), 'same', `${locale}: ${legacy}`);
    assert.equal(observe({ pid: process.pid, start: legacy.replace(/2026/, '1999') }), 'unknown', `${locale}: cannot tell reuse from layout`);
  }
  process.env.LC_ALL = 'de_DE.UTF-8';
  // stopTrees takes a legacy record too.
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  const childLegacy = execFileSync('ps', ['-o', 'lstart=', '-p', String(child.pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim();
  assert.deepEqual(await stopTrees([child.pid], systemProbe, { recorded: [{ pid: child.pid, start: childLegacy }] }), { stopped: [child.pid], alive: [], unknown: [] });
  assert.equal(alive(child.pid), false);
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
  // A legacy-layout start whose read fails now: retryable too, not the manual path.
  s = await recorded(t, { pid: old, start: 'Mi.  9 Dez. 06:00:00 2026' });
  await assert.rejects(acquireLock(s.dir, { ...probe(self), legacyStart: () => undefined }), /could not confirm whether the recorded daemon \(pid 4242\).*try again/);
  s.untouched();
  // A malformed start, with both reads working: retrying cannot repair it; the owner is told to check.
  s = await recorded(t, { pid: old, start: 'garbage' });
  await assert.rejects(acquireLock(s.dir, { ...probe({ ...self, [old]: B }), legacyStart: () => 'Wed  9 Dec 06:00:00 2026' }), e => {
    assert.match(e.message, /\("garbage"\) that cannot be compared/); assert.match(e.message, /pid 4242/); assert.ok(e.message.includes(join(s.dir, 'daemon.json')));
    assert.doesNotMatch(e.message, /try again/); return true;
  });
  s.untouched();
  // unknown without a baseline (a record from a daemon that started while ps failed): says so, names pid and file.
  s = await recorded(t, { pid: old });
  await assert.rejects(acquireLock(s.dir, probe({ ...self, [old]: B })), e => {
    assert.match(e.message, /has no start time to compare/); assert.match(e.message, /pid 4242/); assert.ok(e.message.includes(join(s.dir, 'daemon.json')));
    assert.doesNotMatch(e.message, /try again/); return true;
  });
  s.untouched();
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
    if (++reads >= from) { if (answer === 'different') real.set(pid, B === real.get(pid) ? A : B); else real.delete(pid); }
    return real;
  } };
}

test('stopTrees: identity rechecked before TERM and KILL; a reused pid is stopped, an unreadable one unknown', async t => {
  // Plain case: TERM stops it.
  const plain = spawn('sleep', ['30'], { stdio: 'ignore' });
  assert.deepEqual(await stopTrees([plain.pid]), { stopped: [plain.pid], alive: [], unknown: [] });
  // Identity changes between TERM and KILL to another process: no KILL, counted as stopped.
  let pid = await stubborn(t);
  let r = await stopTrees([pid], changing(pid, 2, 'different'));
  assert.deepEqual(r, { stopped: [pid], alive: [], unknown: [] });
  assert.equal(alive(pid), true, 'KILL was not sent to it');
  // Identity unreadable before KILL: no KILL, reported unknown, not stopped.
  pid = await stubborn(t);
  r = await stopTrees([pid], changing(pid, 2, 'unreadable'));
  assert.deepEqual(r, { stopped: [], alive: [], unknown: [pid] });
  assert.equal(alive(pid), true, 'KILL was not sent to it');
  // Unchanged identity: KILL after TERM.
  pid = await stubborn(t);
  assert.deepEqual(await stopTrees([pid]), { stopped: [pid], alive: [], unknown: [] });
  assert.equal(alive(pid), false);
  // Unreadable before TERM: nothing is signalled.
  pid = await stubborn(t);
  assert.deepEqual(await stopTrees([pid], changing(pid, 1, 'unreadable')), { stopped: [], alive: [], unknown: [pid] });
  assert.equal(alive(pid), true);
  // A root with a recorded identity that the snapshot shows as another process: neither it nor its tree is signalled.
  pid = await stubborn(t);
  const now = readStart(pid);
  r = await stopTrees([pid], systemProbe, { recorded: [{ pid, start: now === B ? A : B }] });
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
