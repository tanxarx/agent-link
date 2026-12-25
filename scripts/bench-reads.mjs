// Time of the reads that run on every scheduler step, owner call or send, over a long history and a backlog, on a given build.
// Real: SQLite (a file in WAL mode, as the daemon opens it), Store, Router, Workers and the owner API's ownerRead.
// Stand-ins: the Codex adapter (its probe always answers busy) and the notifier (it only counts). There is no daemon.
// Synthetic only: it takes no mailbox path and opens only the database it creates, in a private directory under
// .build/runtime that is removed at the end. No row names a process, terminal or Codex thread, and starting or signalling
// a process is blocked and counted.
//   node scripts/bench-reads.mjs [DIST]
// DIST: the compiled build to measure (default ../dist); an older build works too.
// Fixture: 10,000 finished workers and 1 starting, 10,000 departed endpoints and 50 joined, 5,000 queued messages of 256
// bytes for 10 busy recipients. Each operation runs 3 times to warm up, then 31 times; the median is in milliseconds:
//   workersTick     one pass of the worker monitor
//   ownerEndpoints  the owner API's `endpoints` call
//   resolve         one send target, by id
//   expire          the expiry pass
//   tick            the delivery sweep alone, without expiry, until its probes have answered
//   step            a scheduler step: prune, workersTick, expire, drain, tick, drain (the daemon does not await the tick)
// Prints one JSON object; on any failure exits 1 and prints none.
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FINISHED = 10_000, LEFT = 10_000, JOINED = 50, QUEUED = 5_000, RECIPIENTS = 10, PER_PAIR = 20;
const SAMPLES = 31, WARMUPS = 3;
if (process.argv.length > 3) { console.error('usage: node scripts/bench-reads.mjs [DIST]'); process.exit(2); }
const root = resolve(process.argv[2] ?? fileURLToPath(new URL('../dist', import.meta.url)));

// Before the build is loaded, so its own imports of these functions are the blocked ones.
const processCalls = [];
const block = name => () => { processCalls.push(name); throw new Error(`the bench must not call ${name}`); };
for (const name of ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync']) childProcess[name] = block(name);
syncBuiltinESMExports();
process.kill = block('process.kill');

let stopped;
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { stopped = new Error(`stopped by ${signal}`); });

/** Fills the empty mailbox in one transaction. */
function build(store) {
  const now = Date.now();
  const peer = (native, harness = 'codex') => store.join({ native, name: native, harness, binding: native, cwd: '/', seen: now });
  const peers = (prefix, n) => Array.from({ length: n }, (_, i) => peer(`${prefix}${i}`));
  return store.transaction(() => {
    const service = peer('agent-link-status', 'service');
    for (const e of peers('left', LEFT)) store.leave(e.id);
    for (let i = 0; i <= FINISHED; i++) {
      store.insertWorker({ id: `wk_${i}`, name: `w${i}`, state: i < FINISHED ? 'exited' : 'starting', cwd: '/', created: i, updated: i, hang_minutes: 20 });
    }
    // As many senders as the pair budget (20 messages per sender and recipient) needs.
    const senders = peers('sender', QUEUED / RECIPIENTS / PER_PAIR), recipients = peers('recipient', RECIPIENTS);
    peers('other', JOINED - 1 - senders.length - recipients.length);
    for (let i = 0; i < QUEUED; i++) {
      const from = senders[Math.floor(i / RECIPIENTS / PER_PAIR)], to = recipients[i % RECIPIENTS];
      store.insert({ id: `msg_${i}`, conversation_id: `conv_${i}`, in_reply_to: null, kind: 'notification',
        from_id: from.id, from_gen: from.generation, to_id: to.id, to_gen: to.generation, body: 'x'.repeat(256), hop: 0,
        created: now - QUEUED + i, expires_at: now + 86_400_000, state: 'queued', reason: null, turn_id: null, request_state: null });
    }
    return { service, recipients };
  });
}

/** What the database holds, counted on a connection of its own, with everything a run must leave unchanged. */
function inspect(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const n = sql => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get().n);
    return {
      fixture: {
        finished_workers: n("workers WHERE state NOT IN ('spawning','starting','ready')"),
        starting_workers: n("workers WHERE state='starting'"),
        other_live_workers: n("workers WHERE state IN ('spawning','ready')"),
        left_endpoints: n('endpoints WHERE joined=0'),
        joined_endpoints: n('endpoints WHERE joined=1'),
        queued: n("messages WHERE state='queued'"),
        recipients: n("(SELECT DISTINCT to_id FROM messages WHERE state='queued')"),
      },
      workers: db.prepare('SELECT * FROM workers ORDER BY rowid').all(),
      messages: n('messages'), deadlines: db.prepare('SELECT MIN(expires_at) AS first, MAX(expires_at) AS last FROM messages').get(),
      attempts: n('attempts'), notices: n('notices'),
    };
  } finally { db.close(); }
}

async function measure(state) {
  const load = name => import(pathToFileURL(join(root, `${name}.js`)).href);
  const { Store } = await load('store');
  const { Router } = await load('router');
  const { Workers } = await load('workers');
  const { ownerRead } = await load('owner');
  const file = join(state, 'mail.sqlite');
  const store = new Store(file);
  try {
    const { service, recipients } = build(store);
    const before = inspect(file);
    assert.deepEqual(before.fixture, { finished_workers: FINISHED, starting_workers: 1, other_live_workers: 0,
      left_endpoints: LEFT, joined_endpoints: JOINED, queued: QUEUED, recipients: RECIPIENTS }, 'the fixture is not as designed');
    const { id, name, state: live, cwd, created, updated, hang_minutes, ...rest } = before.workers.find(w => w.state === 'starting');
    // tmux_tag and the like too: every other column of the live worker is empty.
    for (const [column, value] of Object.entries(rest)) assert.equal(value, null, `the starting worker has a ${column}`);

    let probed = [], deliveries = 0, notifications = 0;
    const router = new Router(store);
    router.adapters.set('codex', { async probe(e) { probed.push(e.id); return 'busy'; },
      async deliver() { deliveries++; throw new Error('unexpected delivery'); } });
    const workers = new Workers(store, router, undefined, service, {}, () => { notifications++; });

    const expected = recipients.map(e => e.id).sort();
    const swept = () => { assert.deepEqual(probed.sort(), expected, 'a sweep probes each recipient once'); assert.equal(deliveries, 0); };
    // The monitor runs at most every 500 ms; a pass that ran has set its clock again.
    const due = () => { workers.last = 0; };
    const ran = () => assert.ok(workers.last > 0, 'the worker monitor skipped its pass');
    const joined = store.endpoints().filter(e => e.joined).map(e => e.id);
    const operations = {
      workersTick: { prepare: due, run: () => workers.tick(), check: ran },
      ownerEndpoints: { run: () => ownerRead(store, router, { method: 'endpoints' }),
        check: rows => assert.deepEqual(rows.map(e => e.id), joined, 'the joined endpoints') },
      resolve: { run: () => store.resolve(expected[0]), check: e => assert.equal(e.id, expected[0]) },
      expire: { run: () => router.expire() },
      tick: { run: () => router.tick({ expire: false }), check: swept },
      step: { prepare: due, check: () => { ran(); swept(); }, async run() {
        store.pruneEvents(); workers.tick(); router.expire(); router.drainNotices(service);
        await router.tick({ expire: false });
        router.drainNotices(service);
      } },
    };
    const ops = {};
    for (const [name, { prepare, run, check }] of Object.entries(operations)) {
      const times = [];
      for (let i = -WARMUPS; i < SAMPLES; i++) {
        probed = []; prepare?.();
        const start = performance.now();
        let value = run();
        if (value instanceof Promise) value = await value;
        const time = performance.now() - start;
        check?.(value);
        if (i >= 0) times.push(time);
        await nextTurn(); // lets a signal in
        if (stopped) throw stopped;
      }
      ops[name] = { median: times.sort((a, b) => a - b)[(SAMPLES - 1) / 2] };
    }

    await router.settle();
    assert.equal(notifications, 0, 'the owner was notified');
    assert.equal(deliveries, 0, 'a message was submitted');
    assert.deepEqual(processCalls, [], 'a process was started or signalled');
    assert.deepEqual(inspect(file), before, 'the run changed a worker, an endpoint, or the state or deadline of a message');
    assert.deepEqual([before.attempts, before.notices], [0, 0]);
    return { root, node: process.version, unit: 'ms', fixture: before.fixture, ops };
  } finally { store.close(); }
}

let result, error;
const runtime = fileURLToPath(new URL('../.build/runtime', import.meta.url));
mkdirSync(runtime, { recursive: true, mode: 0o700 });
const state = mkdtempSync(join(runtime, 'reads-'));
try { result = await measure(state); } catch (e) { error = e; }
finally { rmSync(state, { recursive: true, force: true }); }
if (error) { console.error(error); process.exit(1); }
process.stdout.write(JSON.stringify(result) + '\n');
