// Time from sending a message to an idle Codex recipient until its delivery is recorded, on a given build.
// Real: the daemon at its default 300 ms cadence, the unix tool socket and its client, SQLite, the Router and the Codex
// adapter. Stand-ins: the adapter's native tunnel (always idle, each call answered after NATIVE_MS) and the `ps` start
// times. Peers and Grok are off, and the state is a private directory under .build/runtime, removed at the end.
//   NATIVE_MS=5 node scripts/bench-send.mjs [DIST]
// DIST: the compiled daemon to measure (default ../dist); an older build works too. NATIVE_MS: default 0.
// After 3 warm-ups it sends 31 notifications of 256 bytes, each from a new sender, at phases spread evenly over the
// interval. Milliseconds from the start of the send: ack (the sender has its response), entry (turn/start reached the
// tunnel), done (delivery recorded). Prints one JSON object; on any failure, or after 60 s, exits 1 and prints none.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const INTERVAL = 300, SENDS = 31, WARMUPS = 3;
const root = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)));
const nativeMs = Number(process.env.NATIVE_MS ?? 0);
if (!Number.isFinite(nativeMs) || nativeMs < 0) { console.error('NATIVE_MS must be a number of milliseconds (>= 0)'); process.exit(2); }

const load = name => import(pathToFileURL(join(root, `${name}.js`)).href);
const { systemProbe } = await load('identity');
const { Codex } = await load('codex');
const { startDaemon } = await load('daemon');
const { call } = await load('ipc');

// Anything that ends the run early goes through fail(), so the cleanup below always runs.
let error, fail;
const failed = new Promise((_, reject) => { fail = e => { error ??= e; reject(e); }; });
failed.catch(() => {});
const timeout = setTimeout(() => fail(new Error('timed out after 60 s')), 60_000);
process.on('uncaughtException', fail);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => fail(new Error(`stopped by ${signal}`)));

const runtime = fileURLToPath(new URL('../.build/runtime', import.meta.url));
mkdirSync(runtime, { recursive: true, mode: 0o700 });
const state = mkdtempSync(join(runtime, 'send-'));
const socket = join(state, 'tools.sock');

let codex, starting, turns = 0, onTurn = () => {}, onTick = () => {};
const tunnel = {
  alive: true, current: 'target', close() {}, upstream: { terminate() {} }, downstream: { terminate() {} },
  async call(method) {
    const at = performance.now();
    if (method !== 'thread/read' && method !== 'turn/start') fail(new Error(`unexpected native call ${method}`));
    if (method === 'turn/start') onTurn(at);
    if (nativeMs) await sleep(nativeMs);
    return method === 'thread/read' ? { thread: { status: { type: 'idle' } } } : { turn: { id: `turn_${++turns}` } };
  },
};
systemProbe.starts = pids => new Map(pids.map(pid => [pid, 'Tue Dec  1 09:00:00 2026']));
Codex.prototype.start = async function () {
  codex = this;
  this.tunnels.add(tunnel);
  writeFileSync(join(state, 'codex.sock'), '', { flag: 'wx' }); // the daemon records this path's inode
};

async function measure() {
  assert.ok(Buffer.byteLength(socket) < 104, `unix socket path is too long: ${socket}`);
  writeFileSync(join(state, 'config.json'), JSON.stringify({ peers: false, grok: false }));
  // No tickMs, as in the daemon's own entry point. Both paths are explicit, so the environment cannot redirect them.
  starting = startDaemon({ state, socket });
  const { store, router, settings } = await starting;
  assert.equal(settings.tickMs, INTERVAL);
  const tick = router.tick;
  router.tick = function (...args) { onTick(performance.now()); return tick.apply(this, args); };
  const joined = native => store.join({ native, name: native, harness: 'codex', binding: native, cwd: '/', seen: Date.now() });
  const target = joined('target');
  const rows = [];
  for (let i = -WARMUPS; i < SENDS; i++) {
    const sender = joined(`sender${i}`);
    // The middle of each of 31 equal slices of the interval, in a mixed order so that drift does not follow the phase.
    const phase = Math.round((((i + SENDS) * 13) % SENDS + 0.5) * INTERVAL / SENDS);
    const request = { method: 'tool', tool: 'send', meta: { 'x-codex-turn-metadata': { thread_id: sender.native }, callId: `call${i}` },
      args: { to: target.id, kind: 'notification', body: 'x'.repeat(256) } };
    const turnStart = new Promise(resolve => { onTurn = resolve; });
    const ticked = await new Promise(resolve => { onTick = resolve; });
    await sleep(phase);
    const start = performance.now();
    const { id } = await call(socket, request);
    const ack = performance.now() - start;
    const entry = await turnStart - start;
    await router.settle();
    const done = performance.now() - start;
    assert.equal(store.message(id).state, 'delivered');
    assert.equal(store.trace(id).attempts.length, 1);
    codex.event(tunnel, { method: 'turn/completed', params: { threadId: tunnel.current, turn: { id: `turn_${turns}`, status: 'completed' } } });
    await nextTurn(); // the adapter flushes a finished turn in an immediate; the last one must run before close()
    if (i >= 0) rows.push({ phase, observedPhase: start - ticked, ack, entry, done });
  }
  assert.equal(turns, WARMUPS + SENDS, 'one turn/start per message');
  const summary = {};
  for (const name of ['ack', 'entry', 'done']) {
    const sorted = rows.map(row => row[name]).sort((a, b) => a - b);
    summary[name] = { median: sorted[15], p95: sorted[29] };
  }
  return { root, node: process.version, nativeMs, unit: 'ms', summary, rows };
}

let result;
try { result = await Promise.race([measure(), failed]); } catch (e) { fail(e); }
clearTimeout(timeout);
try {
  // Bounded, so a daemon that cannot close still loses its state directory. A failed start has closed itself.
  const closed = Promise.resolve(starting).then(daemon => daemon?.close(), () => {});
  await Promise.race([closed, sleep(5000).then(() => { throw new Error('the daemon did not close within 5 s'); })]);
} catch (e) { fail(e); }
finally { rmSync(state, { recursive: true, force: true }); }
if (error) { console.error(error); process.exit(1); }
process.stdout.write(JSON.stringify(result, null, 2) + '\n', () => process.exit(0));
