// Boundary owner: the real process behind one stub's PID, from spawnAnchor() to its exit.
// Catches the wrong executable or label per platform, a shared PID, and anchors that outlive a closed pipe,
// SIGTERM or a SIGKILLed daemon. Stub tests see only registry entries and sockets, not what holds the PID.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { spawnAnchor } from '../dist/stubs.js';
import { processStart } from '../dist/peers.js';

const LIMIT = 5000;
const helper = fileURLToPath(new URL('../dist/anchor.js', import.meta.url));
const ps = (pid, ...args) => execFileSync('ps', [...args, '-p', String(pid)], { encoding: 'utf8' }).trim();
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; } };
const running = child => child.exitCode === null && child.signalCode === null;
const stop = child => { if (running(child)) child.kill('SIGKILL'); };
async function start(t, ...args) {
  const child = spawnAnchor(...args); t.after(() => stop(child));
  await once(child, 'spawn', { signal: AbortSignal.timeout(LIMIT) });
  return child;
}
const exited = child => once(child, 'exit', { signal: AbortSignal.timeout(LIMIT) });
function assertNodeHelper(child) {
  assert.equal(child.spawnfile, process.execPath);
  assert.deepEqual(child.spawnargs, [process.execPath, helper]);
}

test('anchor: the default is cat labelled agent-link-anchor on macOS and the Node helper elsewhere', async t => {
  const anchor = await start(t);
  if (process.platform === 'darwin') {
    assert.equal(anchor.spawnfile, '/bin/cat');
    assert.equal(ps(anchor.pid, '-o', 'ucomm='), 'cat');
    assert.equal(ps(anchor.pid, '-o', 'args='), 'agent-link-anchor');
  } else assertNodeHelper(anchor);
  assert.equal(anchor.stdin.writable, true);
  assert.equal(anchor.stdout, null); assert.equal(anchor.stderr, null);
  assert.ok(processStart(anchor.pid), 'the registry entry needs a start time for the anchor');
});

test('anchor: other platforms run dist/anchor.js under Node, which exits 0 when its pipe ends', async t => {
  const anchor = await start(t, 'linux');
  assertNodeHelper(anchor);
  const exit = exited(anchor); anchor.stdin.end();
  assert.deepEqual(await exit, [0, null]);
});

test('anchor: each has its own PID, and ending one pipe ends only that anchor', async t => {
  const one = await start(t), two = await start(t);
  assert.notEqual(one.pid, two.pid);
  const exit = exited(one); one.stdin.end();
  assert.deepEqual(await exit, [0, null]);
  assert.ok(running(two) && alive(two.pid), 'the other anchor keeps running');
});

test('anchor: SIGTERM ends it while its pipe is still open', async t => {
  const anchor = await start(t);
  const exit = exited(anchor); assert.equal(anchor.kill('SIGTERM'), true);
  await exit;
  assert.equal(alive(anchor.pid), false);
});

test('anchor: it is gone after the process that owns its pipe is killed with SIGKILL', async t => {
  // An absolute URL: a relative specifier in -e code resolves against the working directory.
  const stubs = new URL('../dist/stubs.js', import.meta.url).href;
  const owner = spawn(process.execPath, ['--input-type=module', '-e',
    `import { spawnAnchor } from ${JSON.stringify(stubs)}; console.log(spawnAnchor().pid); setInterval(() => {}, 1000);`],
  { stdio: ['ignore', 'pipe', 'inherit'] });
  let pid, started;
  // The orphan is not our child, so its PID can be reused: signal it only while it is provably still the anchor.
  const orphaned = () => pid && started && processStart(pid) === started && (process.platform !== 'darwin' || ps(pid, '-o', 'args=') === 'agent-link-anchor');
  t.after(() => { stop(owner); try { if (orphaned()) process.kill(pid, 'SIGKILL'); } catch { /* it exited between the check and the signal */ } });
  const [line] = await once(owner.stdout.setEncoding('utf8'), 'data', { signal: AbortSignal.timeout(LIMIT) });
  pid = Number(line); assert.ok(Number.isInteger(pid) && pid > 0, `the helper printed ${line}`);
  started = processStart(pid); assert.ok(started, 'the anchor is running before its owner is killed');
  assert.equal(alive(pid), true);
  const exit = exited(owner); owner.kill('SIGKILL');
  assert.deepEqual(await exit, [null, 'SIGKILL']);
  const deadline = Date.now() + LIMIT;
  while (alive(pid) && Date.now() < deadline) await sleep(20);
  assert.equal(alive(pid), false, `anchor ${pid} outlived its owner`);
  pid = undefined; // seen gone: from here the number may belong to another process
});
