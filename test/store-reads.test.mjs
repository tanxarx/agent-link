// Boundary owner: the Store's mailbox reads (build 4). Each read is compared with the JavaScript filter over the whole
// history that callers used before, on the same data, and its query plan is checked on a large delivered history.
// Catches: a read that drops or adds a row the old filter had, a changed order, a read that scans the whole history on
// the tick, and an existing Grok token that no longer authenticates. No wall-clock thresholds.
import './sockets.cjs';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store, READS } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Grok } from '../dist/grok.js';
import { open, read, write } from './sqlite.mjs';

const runtime = t => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); const dir = mkdtempSync(resolve('.build/runtime/sr-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const NOW = 1_800_000_000_000;
let serial = 0;
const msg = (o = {}) => ({ id: `msg_${String(++serial).padStart(7, '0')}`, conversation_id: 'conv', in_reply_to: null, kind: 'notification',
  from_id: 'ep_a', from_gen: 1, to_id: 'ep_b', to_gen: 1, body: 'x', hop: 0, created: NOW - 1000, expires_at: NOW + 600_000,
  state: 'queued', reason: null, turn_id: null, request_state: null, ...o });
/** Each test store's database file, for the test's own connection (the Store's handle is private). */
const files = new WeakMap();
const opened = (t, file) => { const store = new Store(file); files.set(store, file); t.after(() => store.close()); return store; };
const pending = (store, id) => write(files.get(store), "INSERT INTO attempts VALUES (?,?,?,'pending',NULL)", `attempt_${id}`, id, NOW);

// Build the delivered history once per test process. Keep the real schema, indexes and event triggers.
// Close the last SQLite connection to checkpoint the WAL before copying. Each test has its own writable file.
const seedDir = runtime({ after });
let seed;
function history() {
  if (seed) return seed;
  const file = join(seedDir, 'history.sqlite');
  const store = new Store(file);
  try {
    store.transaction(() => {
      for (let i = 0; i < 50_000; i++)
        store.insert(msg({ state: 'delivered', created: NOW - 10_000_000 + i, expires_at: NOW - 5_000_000 + i,
          from_id: i % 2 ? 'ep_a' : 'ep_c', to_id: i % 3 ? 'ep_b' : 'ep_d' }));
    });
  } finally { store.close(); }
  seed = file;
  return file;
}

/** Only the old delivered rows are shared. Add live rows after opening so restart recovery cannot settle them. */
function large(t) {
  const file = join(runtime(t), 'mail.sqlite');
  copyFileSync(history(), file);
  const [{ count }] = read(file, 'SELECT COUNT(*) AS count FROM messages');
  assert.equal(count, 50_000);
  const store = opened(t, file);
  store.transaction(() => {
    // Live: equal `created` (arrival-order ties), other generations, expired, in flight, open requests (due and not).
    for (const o of [{ created: NOW - 50 }, { created: NOW - 50 }, { created: NOW - 50, to_gen: 2 }, { created: NOW - 40, expires_at: NOW - 1 },
      { created: NOW - 30, id: 'msg_inflight' }, { created: NOW - 20 }, { created: NOW - 20, to_id: 'ep_d' },
      { created: NOW - 10, state: 'delivered', kind: 'request', request_state: 'open', expires_at: NOW - 5 },
      { created: NOW - 10, state: 'delivered', kind: 'request', request_state: 'open', expires_at: NOW + 5 },
      { created: NOW - 5, state: 'unknown' }, { created: NOW - 4, state: 'failed', request_state: 'open', kind: 'request', expires_at: NOW - 3 }])
      store.insert(msg(o));
  });
  // Preserve the original event order: every message first, then the historical attempts in insertion order.
  const result = write(file, "INSERT INTO attempts SELECT 'attempt_'||id,id,created,'delivered',NULL FROM messages ORDER BY rowid LIMIT ?", count);
  assert.equal(result.changes, count);
  pending(store, 'msg_inflight');
  return store;
}
/** The plan of the exact SQL the Store runs for a read (READS), never a copy of it. */
const plan = (store, name, ...args) => read(files.get(store), `EXPLAIN QUERY PLAN ${READS[name]}`, ...args).map(r => r.detail).join(' | ');
const ids = rows => rows.map(m => m.id);

test('reads: queued messages on a 50,000-message delivered history use the queue index and match the old filter', t => {
  const store = large(t);
  const old = store.messages().filter(m => m.state === 'queued');
  assert.deepEqual(ids(store.queued()), ids(old), 'same rows, same order (created, then rowid)');
  const p = plan(store, 'queued');
  assert.match(p, /USING INDEX queue \(state=\?\)/, p); assert.doesNotMatch(p, /SCAN messages/, p);
  assert.doesNotMatch(p, /TEMP B-TREE/, `the index gives the order: ${p}`);
});

test('reads: inbox batch and remaining match the old slice, with ties, generations, expiry and in-flight rows', t => {
  const store = large(t);
  const pendingIds = new Set(read(files.get(store), "SELECT message_id FROM attempts WHERE outcome='pending'").map(r => r.message_id));
  const inFlight = id => pendingIds.has(id);
  const all = store.messages();
  for (const [gen, limit] of [[1, 1], [1, 2], [1, 3], [1, 50], [2, 1]]) {
    const waiting = all.filter(m => m.to_id === 'ep_b' && m.to_gen === gen && m.state === 'queued' && m.expires_at > NOW && !inFlight(m.id));
    const got = store.inboxBatch('ep_b', gen, NOW, limit);
    assert.deepEqual(ids(got.rows), ids(waiting.slice(0, limit)), `gen ${gen} limit ${limit}`);
    assert.equal(got.remaining, waiting.length - Math.min(limit, waiting.length), `gen ${gen} limit ${limit}`);
  }
  assert.ok(!ids(store.inboxBatch('ep_b', 1, NOW, 50).rows).includes('msg_inflight'), 'in-flight left to its submission');
  for (const [read, args] of [['inbox', ['ep_b', 1, NOW, 5]], ['inboxCount', ['ep_b', 1, NOW]]]) {
    const p = plan(store, read, ...args);
    assert.match(p, /USING INDEX queue/, p); assert.match(p, /attempt_message/, p); assert.doesNotMatch(p, /SCAN (m|a)\b/, p);
  }
});

test('reads: expiry, counts, pair window, sentBetween, kill targets and notices match the old filters and use indexes', t => {
  const store = large(t);
  const all = store.messages();
  // The rows the expiry walk can act on, in its order; the rest of the history (delivered, failed, ...) it always skipped.
  assert.deepEqual(ids(store.live()), ids(all.filter(m => m.state === 'queued' || m.request_state === 'open')));
  let p = plan(store, 'live');
  assert.match(p, /USING INDEX due/, p); assert.doesNotMatch(p, /SCAN messages(?! USING)/, p);
  assert.deepEqual(store.counts(), { queued: all.filter(m => m.state === 'queued').length, unknown: all.filter(m => m.state === 'unknown').length });
  // Pair window: strictly after `since`, either direction.
  for (const since of [NOW - 10_000_000, NOW - 10_000_000 + 1, NOW - 9_999_000, NOW - 60, NOW - 50, NOW]) {
    const old = all.filter(m => m.created > since && ((m.from_id === 'ep_a' && m.to_id === 'ep_b') || (m.from_id === 'ep_b' && m.to_id === 'ep_a'))).length;
    assert.equal(store.recentPairCount('ep_a', 'ep_b', since), old, `since ${since}`);
  }
  p = plan(store, 'pair', 'ep_a', 'ep_b', NOW); assert.match(p, /USING COVERING INDEX pair/, p);
  p = plan(store, 'sentSince', 'ep_a', 'ep_b', NOW); assert.match(p, /USING COVERING INDEX pair/, p);
  p = plan(store, 'sentBetween', 'ep_a', 'ep_b', NOW, NOW); assert.match(p, /USING COVERING INDEX pair/, p);
  for (const state of ['queued', 'unknown']) { p = plan(store, 'count', state); assert.match(p, /USING COVERING INDEX queue/, p); }
  p = plan(store, 'queuedCount', 'ep_b'); assert.match(p, /USING (COVERING )?INDEX queue_target \(to_id=\?\)/, p);
  // sentBetween: [since, until), and an infinite upper bound.
  for (const [since, until] of [[NOW - 50, NOW - 40], [NOW - 49, NOW - 40], [NOW - 60, NOW - 50], [NOW - 20, Infinity], [NOW, Infinity]]) {
    const old = all.some(m => m.from_id === 'ep_a' && m.to_id === 'ep_b' && m.created >= since && m.created < until);
    assert.equal(store.sentBetween('ep_a', 'ep_b', since, until), old, `[${since}, ${until})`);
  }
  for (const target of ['ep_b', 'ep_d']) {
    assert.deepEqual(ids(store.forTarget(target)), ids(all.filter(m => m.to_id === target && (m.state === 'queued' || m.request_state === 'open'))), target);
    assert.equal(store.queuedCount(target), all.filter(m => m.to_id === target && m.state === 'queued').length, target);
  }
  p = plan(store, 'forTarget', 'ep_b');
  assert.match(p, /USING INDEX due/, p);
  assert.equal(store.inFlight('msg_inflight'), true); assert.equal(store.inFlight(ids(all)[0]), false);
  p = plan(store, 'inFlight', 'x');
  assert.match(p, /USING COVERING INDEX attempt_message/, p);
  // Notices: unsent ones in rowid order, through the partial index.
  for (const m of all.slice(-3).reverse()) store.notice(m, 'r');
  write(files.get(store), "UPDATE notices SET sent=1 WHERE rowid=(SELECT MIN(rowid) FROM notices)");
  // Today's unordered read came back in rowid order (a table scan); the read states that order explicitly.
  assert.deepEqual(store.unsentNotices().map(n => n.id), read(files.get(store), 'SELECT id FROM notices NOT INDEXED WHERE sent=0').map(n => n.id));
  p = plan(store, 'unsent');
  assert.match(p, /USING (COVERING )?INDEX unsent/, p); assert.doesNotMatch(p, /TEMP B-TREE/, p);
});

test('expire: busy targets keep queued messages, delivered requests become unanswered, in-flight requests keep their window', t => {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const limits = { pair: 20, window: 600_000, hop: 6, ttl: 600_000 };
  const router = new Router(store, limits);
  const join_ = (native, activity) => store.join({ native, harness: 'claude', name: native, cwd: '/', binding: native, seen: Date.now(), activity });
  const a = join_('a', 'idle'), busy = join_('busy', 'busy'), idle = join_('idle', 'idle');
  const past = Date.now() - 1;
  const m = o => { const row = msg({ from_id: a.id, to_gen: 1, created: Date.now() - 100, expires_at: past, ...o }); store.insert(row); return row; };
  const waiting = m({ to_id: busy.id }), lapsed = m({ to_id: idle.id });
  const asked = m({ to_id: idle.id, state: 'delivered', kind: 'request', request_state: 'open' });
  const sending = m({ to_id: idle.id, state: 'unknown', kind: 'request', request_state: 'open' }); pending(store, sending.id);
  const answered = m({ to_id: idle.id, state: 'delivered', kind: 'request', request_state: 'answered' });
  router.expire();
  const now = id => store.message(id);
  assert.equal(now(waiting.id).state, 'queued'); assert.ok(now(waiting.id).expires_at > Date.now(), 'a busy joined target extends the deadline');
  assert.equal(now(lapsed.id).state, 'failed'); assert.equal(now(lapsed.id).reason, 'expired');
  assert.equal(now(asked.id).request_state, 'unanswered', 'a delivered request still becomes unanswered');
  assert.equal(now(sending.id).request_state, 'open', 'a submission in flight keeps the answer window');
  assert.equal(now(answered.id).request_state, 'answered');
  assert.deepEqual(store.unsentNotices().map(n => [n.message_id, n.reason]).sort(), [[asked.id, 'request expired unanswered'], [lapsed.id, 'expired before delivery']].sort());
});

test('grok tokens: a token written by the current release authenticates after the change', async t => {
  const dir = runtime(t), file = join(dir, 'mail.sqlite');
  // The previous release: its Store's tables, then the Grok adapter's own table and insert, exactly as it ran them.
  new Store(file).close();
  const old = new DatabaseSync(file);
  old.exec('CREATE TABLE IF NOT EXISTS grok_tokens (native TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE)');
  const token = 'T'.repeat(43);
  old.prepare('INSERT INTO grok_tokens VALUES (?,?)').run('grok-session-1', token);
  old.close();
  const store = new Store(file); t.after(() => store.close());
  const e = store.join({ native: 'grok-session-1', harness: 'grok', name: 'g', cwd: '/', binding: 'b', seen: Date.now() });
  const grok = new Grok(store, new Router(store), { mcpScript: '/fixture/mcp.mjs', toolSocket: join(dir, 'tools.sock'), leaderSockets: [join(dir, 'none.sock')], registry: join(dir, 'none.json') });
  t.after(() => grok.close());
  assert.deepEqual(grok.authenticate(token), { id: e.id, generation: e.generation });
  assert.equal(store.grokToken('grok-session-1'), token); assert.equal(grok.authenticate('U'.repeat(43)), undefined);
});

test('reads: an endpoint writing to itself counts once against the pair budget (20 accepted, the 21st refused)', t => {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const router = new Router(store);
  const self = store.join({ native: 'self', harness: 'claude', name: 'self', cwd: '/', binding: 'b', seen: Date.now() });
  for (let i = 0; i < 20; i++) router.send(self.id, `k${i}`, { to: self.id, kind: 'notification', body: `n${i}` });
  assert.throws(() => router.send(self.id, 'k20', { to: self.id, kind: 'notification', body: 'n20' }), /pair budget exceeded/);
  assert.equal(store.recentPairCount(self.id, self.id, 0), 20);
});

test('expire: a deadline that passes while the pass runs is handled in that pass, as with the whole-history walk', t => {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const router = new Router(store);
  const a = store.join({ native: 'a', harness: 'claude', name: 'a', cwd: '/', binding: 'a', seen: Date.now(), activity: 'idle' });
  const b = store.join({ native: 'b', harness: 'claude', name: 'b', cwd: '/', binding: 'b', seen: Date.now(), activity: 'busy' });
  // A clock that advances 1 ms on every read. The first row (queued for a busy target) is handled by reading the clock
  // twice: due check, then the extended deadline. The old walk then checked the second row at clock+3, already due.
  const real = Date.now; let clock = real.call(Date); t.after(() => { Date.now = real; });
  const first = msg({ from_id: a.id, to_id: b.id, created: clock - 10, expires_at: clock + 1 });
  const second = msg({ from_id: a.id, to_id: b.id, created: clock - 5, expires_at: clock + 3, state: 'delivered', kind: 'request', request_state: 'open' });
  store.insert(first); store.insert(second);
  Date.now = () => ++clock;
  router.expire();
  Date.now = real;
  assert.equal(store.message(first.id).state, 'queued'); assert.ok(store.message(first.id).expires_at > clock, 'a busy target extends the deadline');
  assert.equal(store.message(second.id).request_state, 'unanswered', 'fell due during the pass: handled in it');
});

test('reads: tracing one message finds its owner actions through indexes, on either side of a resend', t => {
  const store = large(t);
  const resent = read(files.get(store), 'SELECT id FROM messages ORDER BY created,rowid LIMIT 1')[0].id;
  const db = open(files.get(store), { write: true });
  db.exec('BEGIN');
  const action = db.prepare('INSERT INTO owner_actions VALUES (?,?,?,?,?,?,?)');
  for (let i = 0; i < 5_000; i++) action.run(`oa_${i}`, `msg_x${i}`, 'drop', NOW + i, null, 'failed', 0);
  action.run('oa_resend', 'msg_inflight', 'resend', NOW, resent, 'unknown', 1);
  db.exec('COMMIT'); db.close();
  assert.deepEqual(store.trace(resent).owner_actions.map(a => a.id), ['oa_resend'], 'the resend that created it');
  assert.deepEqual(store.trace('msg_inflight').owner_actions.map(a => a.id), ['oa_resend']);
  const p = plan(store, 'traceActions', 'msg_inflight', 'msg_inflight');
  assert.match(p, /owner_action_message/, p); assert.match(p, /owner_action_resend/, p); assert.doesNotMatch(p, /SCAN owner_actions/, p);
  for (const read of ['traceAttempts', 'traceNotices', 'noticesFor']) assert.doesNotMatch(plan(store, read, 'x'), /SCAN (attempts|notices)/, read);
});

/** Requests (or queued rows) in arrival order with given deadlines, a clock that advances 1 ms per read, one expire pass;
 * returns each row's request state and the notices in the order they were raised. */
function pass(t, rows) {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const router = new Router(store);
  const a = store.join({ native: 'a', harness: 'claude', name: 'a', cwd: '/', binding: 'a', seen: Date.now(), activity: 'idle' });
  const b = store.join({ native: 'b', harness: 'claude', name: 'b', cwd: '/', binding: 'b', seen: Date.now(), activity: 'idle' });
  const real = Date.now; let clock = 1000; t.after(() => { Date.now = real; });
  const made = rows.map((deadline, i) => { const m = msg({ from_id: a.id, to_id: b.id, created: 100 + i, expires_at: deadline, state: 'delivered', kind: 'request', request_state: 'open' }); store.insert(m); return m; });
  Date.now = () => ++clock;
  router.expire();
  Date.now = real;
  const order = store.unsentNotices().map(n => made.findIndex(m => m.id === n.message_id));
  return { states: made.map(m => store.message(m.id).request_state), order };
}

test('expire: the walk keeps the whole-history order and clock: later rows fall due as it reaches them, earlier ones wait', t => {
  // Review F2: the first row is not due; the second falls due by the time the walk reaches it.
  assert.deepEqual(pass(t, [1100, 1002]), { states: ['open', 'unanswered'], order: [1] });
  // Review F4: an older request that falls due only after the walk passed it waits for the next pass (no second notice).
  assert.deepEqual(pass(t, [1003, 1001]), { states: ['open', 'unanswered'], order: [1] });
  // Review F5: A and C due at the start, B falls due while A is handled: notices in arrival order A, B, C.
  assert.deepEqual(pass(t, [1001, 1002, 1000]), { states: ['unanswered', 'unanswered', 'unanswered'], order: [0, 1, 2] });
});

/** A store whose endpoints are mostly history: 3,000 left Claude sessions interleaved with joined ones of every harness. */
function endpointHistory(t) {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const harnesses = ['claude', 'pi', 'codex', 'grok'];
  store.transaction(() => {
    for (let i = 0; i < 3_000; i++) {
      const harness = i % 50 === 0 ? harnesses[(i / 50) % 4] : 'claude';
      const e = store.join({ native: `n${i}`, harness, name: `e${i}`, cwd: '/', binding: `b${i}`, seen: NOW, activity: 'idle', pid: i + 1 });
      if (i % 50 !== 0) store.leave(e.id);
    }
  });
  return store;
}
const endpointPlan = (store, name) => read(files.get(store), `EXPLAIN QUERY PLAN ${READS[name]}`, ...{ endpointById: ['x'], endpointByNative: ['claude', 'x'], joinedEndpoints: [] }[name])
  .map(r => r.detail).join(' | ');

test('reads: endpoint lookups by id, by native session and joined-only use an index and match the whole-table filter', t => {
  const store = endpointHistory(t);
  const all = store.endpoints();
  assert.equal(all.length, 3_000);
  const joined = all.filter(e => e.joined);
  assert.equal(joined.length, 60);
  assert.deepEqual(store.joinedEndpoints(), joined, 'same rows, same order, same shape (joined is a boolean)');
  for (const e of [all[0], all[1], all[2_999], joined[7]]) {
    assert.deepEqual(store.findEndpoint(e.id), e);
    assert.deepEqual(store.endpoint(e.id), e);
    assert.deepEqual(store.endpointFor(e.harness, e.native), all.find(o => o.harness === e.harness && o.native === e.native));
  }
  assert.equal(store.findEndpoint('ep_missing'), undefined);
  assert.throws(() => store.endpoint('ep_missing'), /unknown endpoint/);
  assert.equal(store.endpointFor('codex', all[1].native), undefined, 'a native id is looked up within its harness');
  // Joining again finds the left row by its native session: same id, next generation (a new binding).
  const again = store.join({ native: all[1].native, harness: 'claude', name: 'back', cwd: '/', binding: 'new', seen: NOW });
  assert.equal(again.id, all[1].id); assert.equal(again.generation, all[1].generation + 1);
  for (const name of ['endpointById', 'endpointByNative', 'joinedEndpoints']) {
    const p = endpointPlan(store, name);
    assert.doesNotMatch(p, /SCAN endpoints/, `${name}: ${p}`); assert.doesNotMatch(p, /TEMP B-TREE/, `${name}: ${p}`);
  }
  assert.match(endpointPlan(store, 'joinedEndpoints'), /USING (COVERING )?INDEX endpoints_joined \(joined=\?\)/);
});

import { LIVE_WORKER } from '../dist/store.js';

/** The full listing's order for rows held in memory: `created`, then insertion order (sort is stable). */
const arrival = rows => rows.toSorted((a, b) => a.created - b.created);

/** 3,000 ended workers under 30 reused names; every live one is added by its test. */
function workerHistory(t) {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const add = (id, name, state, created, request_id = null) => store.insertWorker({ id, name, request_id, state, cwd: '/', created, updated: created, hang_minutes: 20 });
  store.transaction(() => { for (let i = 0; i < 3_000; i++) add(`wk_${i}`, `old${i % 30}`, ['exited', 'failed', 'killed'][i % 3], NOW - 10_000 + i, `req_${i}`); });
  return { store, add };
}

test('plan: live workers are read through workers_live', t => {
  const { store, add } = workerHistory(t);
  assert.deepEqual(store.liveWorkers(), []);
  // Out of `created` order, with a tie, and one that is older than the whole history.
  add('wk_c', 'c', 'ready', NOW); add('wk_a', 'a', 'spawning', NOW - 5); add('wk_b', 'b', 'starting', NOW); add('wk_z', 'z', 'ready', NOW - 20_000);
  assert.deepEqual(ids(store.liveWorkers()), ['wk_z', 'wk_a', 'wk_c', 'wk_b'], 'created, then rowid');
  assert.deepEqual(store.liveWorkers(), store.workers().filter(w => LIVE_WORKER.includes(w.state)), 'same rows, order and columns as the old filter');
  store.updateWorker('wk_c', { state: 'exited' });
  assert.deepEqual(ids(store.liveWorkers()), ['wk_z', 'wk_a', 'wk_b'], 'an ended worker leaves the index');
  const p = plan(store, 'liveWorkers');
  assert.match(p, /USING INDEX workers_live/, p); assert.doesNotMatch(p, /SCAN workers(?! USING INDEX workers_live)/, p);
  assert.doesNotMatch(p, /TEMP B-TREE/, p);
});

test('plan: a worker is found by name through workers_name, by request id through its unique index and by id through the primary key', t => {
  const { store, add } = workerHistory(t);
  // Today's lookup over the whole table: the last live row with that name or id, else the last row.
  const old = value => { const rows = store.workers().filter(w => w.name === value || w.id === value); return rows.findLast(w => LIVE_WORKER.includes(w.state)) ?? rows.at(-1); };
  const found = (value, id) => { assert.equal(store.findWorker(value)?.id, id, value); assert.deepEqual(store.findWorker(value), old(value), value); };
  found('old7', 'wk_2977'); found('wk_7', 'wk_7'); found('missing', undefined);
  assert.equal(store.findWorker(undefined), undefined); assert.equal(store.findWorker(7), undefined);
  // One name in several states: the live one, not the most recent; then, none live, the most recent.
  add('wk_exited', 'w', 'exited', NOW); add('wk_live', 'w', 'starting', NOW + 1, 'req_live'); add('wk_failed', 'w', 'failed', NOW + 2);
  found('w', 'wk_live');
  add('wk_live2', 'w', 'ready', NOW + 1); found('w', 'wk_live2'); // two live with equal `created`: the later row
  store.updateWorker('wk_live2', { state: 'killed' }); found('w', 'wk_live');
  store.updateWorker('wk_live', { state: 'exited' }); found('w', 'wk_failed');
  add('wk_tie', 'w', 'exited', NOW + 2); found('w', 'wk_tie');
  add('wk_early', 'w', 'exited', NOW - 1); found('w', 'wk_tie'); // the last row inserted is not the most recent
  // A value that is one worker's id and another's name: the same order decides, whichever way they match.
  add('both', 'x1', 'exited', NOW + 10); add('wk_n1', 'both', 'exited', NOW + 9); found('both', 'both');
  add('wk_n2', 'both', 'exited', NOW + 10); found('both', 'wk_n2');
  store.updateWorker('both', { state: 'ready' }); found('both', 'both');
  assert.deepEqual(store.workerById('wk_7'), store.workers().find(w => w.id === 'wk_7')); assert.equal(store.workerById('old7'), undefined);
  assert.equal(store.workerByRequest('req_live').id, 'wk_live', 'also when that worker has ended');
  assert.deepEqual(store.workerByRequest('req_7'), store.workerById('wk_7')); assert.equal(store.workerByRequest('wk_7'), undefined);
  const byName = plan(store, 'workerByName', 'w', 'w', 'w', 'w', 'w'), byRequest = plan(store, 'workerByRequest', 'x', 'x'), byId = plan(store, 'workerById', 'x');
  // SQLite's own indexes: the first is the TEXT primary key, the second UNIQUE(request_id).
  assert.match(byName, /USING (COVERING )?INDEX workers_name \(name=\?\)/, byName); assert.match(byName, /INDEX sqlite_autoindex_workers_1 \(id>\? AND id<\?\)/, byName);
  assert.match(byName, /USING (COVERING )?INDEX workers_name \(name>\? AND name<\?\)/, byName);
  assert.match(byRequest, /SEARCH workers USING INDEX sqlite_autoindex_workers_2 \(request_id>\? AND request_id<\?\)/, byRequest);
  assert.match(byId, /SEARCH workers USING INDEX sqlite_autoindex_workers_1 \(id=\?\)/, byId);
  for (const p of [byName, byRequest, byId]) assert.doesNotMatch(p, /SCAN workers/, p);
});

test('plan: joined aliases read only joined endpoints', t => {
  const store = endpointHistory(t);
  const aliases = value => read(files.get(store), READS.joinedAliases, value, value, value, value).map(e => e.id);
  const old = value => ids(store.endpoints().filter(e => e.joined && (e.name === value || e.native === value)));
  const joined = store.joinedEndpoints(), left = store.endpoints().find(e => !e.joined);
  const [first, second, third] = joined;
  assert.deepEqual(aliases(first.name), [first.id], 'by name'); assert.deepEqual(aliases(first.native), [first.id], 'by native id');
  assert.deepEqual(aliases(left.name), []); assert.deepEqual(aliases(left.native), [], 'a departed endpoint is no candidate either way');
  // One value that is a joined name, another's native id and a departed name: the joined two, in rowid order.
  store.rename(third.id, first.native); store.rename(left.id, first.native);
  assert.deepEqual(aliases(first.native), [first.id, third.id]);
  for (const value of [first.name, first.native, second.native, third.native, left.name, left.native, 'missing']) assert.deepEqual(aliases(value), old(value), value);
  const p = plan(store, 'joinedAliases', 'x', 'x', 'x', 'x');
  assert.match(p, /SEARCH endpoints USING INDEX endpoints_joined \(joined=\?\)/, p);
  assert.doesNotMatch(p, /SCAN endpoints/, p); assert.doesNotMatch(p, /TEMP B-TREE/, p);
  // resolve() over those rows: the results and the error texts of the filter over every joined endpoint.
  const refused = (value, message) => assert.throws(() => store.resolve(value), e => { assert.equal(e.message, message); return true; });
  assert.deepEqual(store.resolve(first.id), first); assert.deepEqual(store.resolve(first.name), first); assert.deepEqual(store.resolve(second.native), second);
  refused(first.native, `ambiguous target: ${first.name} (${first.id}), ${first.native} (${third.id})`);
  store.rename(second.id, first.id); assert.equal(store.resolve(first.id).id, first.id, 'an exact id wins over a name');
  for (const value of [left.id, left.native, 'missing', `${left.id}@${left.generation}`, 'ep_missing@1', 7, undefined, null]) refused(value, `no joined target: ${value}`);
  assert.deepEqual(store.resolve([`${first.id}@1`]), first, 'the token is recognised in any value whose text is one');
  assert.deepEqual(store.resolve(`${first.id}@1`), first);
  const again = store.join({ ...first, binding: 'restarted' });
  assert.equal(again.generation, 2); assert.equal(store.resolve(`${first.id}@2`).id, first.id);
  refused(`${first.id}@1`, `target ${first.id} restarted (now generation 2, not 1); it may not know this conversation`);
  refused([`${first.id}@1`], `target ${first.id} restarted (now generation 2, not 1); it may not know this conversation`);
});

test('plan: queue heads walk recipients through queue_target', t => {
  const store = large(t);
  // On top of the delivered history: 40 recipients with 25 queued each, inserted out of `created` order, many ties
  // (within a recipient and between recipients), and other generations.
  store.transaction(() => { for (let i = 0; i < 1_000; i++) store.insert(msg({ to_id: `ep_q${String(i * 7 % 40).padStart(2, '0')}`, to_gen: 1 + i % 2, created: NOW - 100 + i * 13 % 9 })); });
  const heads = () => { const seen = new Set(); return store.queued().filter(m => !seen.has(m.to_id) && seen.add(m.to_id)); };
  const got = store.queueHeads();
  assert.equal(got.length, 42, 'ep_b, ep_d and the 40'); assert.equal(new Set(got.map(m => m.to_id)).size, 42);
  assert.ok(new Set(got.map(m => m.created)).size < got.length, 'heads with equal `created` are ordered by rowid');
  assert.deepEqual(got, heads(), 'the oldest of each recipient, whole rows, in global (created, rowid) order');
  for (const m of got) assert.deepEqual(m, store.queueHead(m.to_id));
  // Two messages of one recipient with equal `created`: the first inserted, then the other.
  const tie = [msg({ to_id: 'ep_tie', created: NOW - 200 }), msg({ to_id: 'ep_tie', created: NOW - 200 })];
  for (const m of tie) store.insert(m);
  assert.equal(store.queueHeads()[0].id, tie[0].id);
  store.patch(tie[0].id, { state: 'delivered' }); assert.equal(store.queueHeads()[0].id, tie[1].id);
  store.patch(tie[1].id, { state: 'failed' }); assert.deepEqual(store.queueHeads(), got, 'a recipient with no queued mail has no head');
  const p = plan(store, 'queueHeads');
  assert.match(p, /SEARCH messages USING (COVERING )?INDEX queue_target \(to_id>\?\)/, `the next recipient is a search: ${p}`);
  assert.match(p, /SEARCH messages USING (COVERING )?INDEX queue_target \(to_id=\?/, `each first row is a search: ${p}`);
  assert.match(p, /SEARCH m USING INTEGER PRIMARY KEY \(rowid=\?\)/, p);
  assert.doesNotMatch(p, /SCAN (messages|m)\b/, p);
  const empty = opened(t, join(runtime(t), 'empty.sqlite')); assert.deepEqual(empty.queueHeads(), []);
});

test('plan: the per-recipient inbox read uses queue_target', t => {
  const store = large(t);
  // A long queue for others, and one recipient's mail inserted out of `created` order, with two equal.
  store.transaction(() => { for (let i = 0; i < 2_000; i++) store.insert(msg({ to_id: `ep_o${i % 10}`, created: NOW - 500 + i % 7 })); });
  const mail = [30, 20, 20, 10].map(age => msg({ to_id: 'ep_in', created: NOW - age })).reverse();
  for (const m of [...mail, msg({ to_id: 'ep_in', to_gen: 2, created: NOW - 40 }), msg({ to_id: 'ep_in', created: NOW - 40, expires_at: NOW }),
    msg({ to_id: 'ep_in', created: NOW - 40, state: 'delivered' })]) store.insert(m);
  const want = ids(arrival(mail));
  for (const limit of [1, 2, 3, 4, 5, 50]) // more than the limit, exactly the limit, and fewer
    assert.deepEqual((({ rows, remaining }) => ({ rows: ids(rows), remaining }))(store.inboxBatch('ep_in', 1, NOW, limit)),
      { rows: want.slice(0, limit), remaining: Math.max(0, 4 - limit) }, `limit ${limit}`);
  assert.deepEqual(store.inboxBatch('ep_none', 1, NOW, 5), { rows: [], remaining: 0 });
  for (const [name, args] of [['inbox', ['ep_in', 1, NOW, 5]], ['inboxCount', ['ep_in', 1, NOW]]]) {
    const p = plan(store, name, ...args);
    assert.match(p, /SEARCH m USING (COVERING )?INDEX queue_target \(to_id=\?\)/, `${name}: ${p}`);
    assert.doesNotMatch(p, /SCAN (messages|m|a)\b/, `${name}: ${p}`); assert.doesNotMatch(p, /TEMP B-TREE/, `${name}: ${p}`);
  }
  // Expiry's narrower rows: the six columns of exactly the rows of live(), in its order.
  assert.deepEqual(store.expiryRows().map(m => ({ ...m })), store.live().map(({ id, to_id, to_gen, expires_at, state, request_state }) => ({ id, to_id, to_gen, expires_at, state, request_state })));
});

// The lookups before the narrow reads: strict comparison of the values read back from the whole table. SQLite's own
// comparison differs for a lone surrogate (bound as U+FFFD) and for text with a NUL, which Node 22 reads back only up to
// it and Node 26 whole. Nothing below expects one or the other: the reference runs in the same process, and what a
// fixture is meant to show is asserted for the behaviour CUT found.
const before = {
  resolve(store, value) {
    const peers = store.endpoints().filter(e => e.joined);
    const at = /^(ep_[^@\s]+)@(\d+)$/.exec(value);
    if (at) {
      const e = peers.find(e => e.id === at[1]);
      if (!e) throw new Error(`no joined target: ${value}`);
      if (e.generation !== Number(at[2])) throw new Error(`target ${at[1]} restarted (now generation ${e.generation}, not ${at[2]}); it may not know this conversation`);
      return e;
    }
    let hits = peers.filter(e => e.id === value);
    if (!hits.length) hits = peers.filter(e => e.name === value || e.native === value);
    if (hits.length !== 1) throw new Error(hits.length ? `ambiguous target: ${hits.map(e => `${e.name} (${e.id})`).join(', ')}` : `no joined target: ${value}`);
    return hits[0];
  },
  findWorker(store, value) {
    const rows = store.workers().filter(w => w.name === value || w.id === value);
    return rows.findLast(w => LIVE_WORKER.includes(w.state)) ?? rows.at(-1);
  },
  workerByRequest: (store, value) => store.workers().find(w => w.request_id === value),
};
const outcome = run => { try { return { value: run() }; } catch (error) { return { error: error.message }; } };
/** Whether this Node reads a stored text only up to its first NUL. */
const CUT = (() => { const db = new DatabaseSync(':memory:'); try { return db.prepare('SELECT ? AS v').get('rex\0y').v === 'rex'; } finally { db.close(); } })();
/** Check the Store's answer against the lookup it replaced; returns the reference's own answer. */
const same = (store, lookup, value) => {
  const want = outcome(() => before[lookup](store, value));
  assert.deepEqual(outcome(() => store[lookup](value)), want, `${lookup} ${JSON.stringify(value)}`);
  return want;
};
const TEXTS = ['', 'rex', 'rex\0', 'rex\0y', 'rex\0z', 'rex\u0001', 'rexy', 're', 'Rex', 'a\uFFFD', 'a\uD800', 'a\uDC00', 'a\uFFFD\0y', 'a\u{1F600}', '\0', '\0y', '\uFEFFrex'];

test('lookups: resolve() matches the strict comparison for NUL suffixes, lone surrogates and array-wrapped tokens', t => {
  const store = opened(t, join(runtime(t), 'mail.sqlite'));
  const add = (name, native, harness = 'codex') => store.join({ native, harness, name, cwd: '/', binding: 'b', seen: NOW });
  const rex = add('rex', 'n1');
  assert.equal(same(store, 'resolve', 'rex').value.id, rex.id);
  const suffixed = add('rex\0y', 'n2');
  assert.deepEqual(same(store, 'resolve', 'rex'), CUT ? { error: `ambiguous target: rex (${rex.id}), rex (${suffixed.id})` } : { value: rex });
  same(store, 'resolve', 'rex\0y');
  store.leave(rex.id); same(store, 'resolve', 'rex'); same(store, 'resolve', 'rex\0y');
  // A name and a native id that differ only by a NUL suffix, either way round.
  const named = add('tom', 'n3'), native = add('other', 'tom\0x');
  assert.deepEqual(same(store, 'resolve', 'tom'), CUT ? { error: `ambiguous target: tom (${named.id}), other (${native.id})` } : { value: named });
  const named2 = add('ann\0x', 'n4'), native2 = add('other', 'ann');
  assert.deepEqual(same(store, 'resolve', 'ann'), CUT ? { error: `ambiguous target: ann (${named2.id}), other (${native2.id})` } : { value: native2 });
  same(store, 'resolve', 'tom\0x'); same(store, 'resolve', 'ann\0x');
  // A lone surrogate is not the replacement character that SQLite would compare it as.
  const replaced = add('a\uFFFD', 'n\uFFFD');
  assert.equal(same(store, 'resolve', 'a\uFFFD').value.id, replaced.id); assert.equal(same(store, 'resolve', 'n\uFFFD').value.id, replaced.id);
  assert.match(same(store, 'resolve', 'a\uD800').error, /^no joined target/); assert.match(same(store, 'resolve', 'n\uDC00').error, /^no joined target/);
  // The token is matched on the raw value: an array holding one is read as that token, current or stale.
  assert.equal(same(store, 'resolve', [`${named.id}@1`]).value.id, named.id);
  store.join({ ...named, binding: 'restarted' });
  assert.match(same(store, 'resolve', [`${named.id}@1`]).error, /restarted \(now generation 2, not 1\)/);
  assert.equal(same(store, 'resolve', [`${named.id}@2`]).value.id, named.id);
  for (const value of [[named.id], ['tom'], [`${rex.id}@1`], `${named.id}\0@2`, `${named.id}\uD800@2`, `${named.id}\0`, `${named.id}\uD800`, 7, null, undefined, {}, []]) same(store, 'resolve', value);
  // Every pair of a stored name and a looked-up value, then the same texts as native ids.
  TEXTS.forEach((text, i) => { add(text, `t${i}`); if (i % 3 === 0) add(text, `u${i}`, 'claude'); });
  for (const value of TEXTS) same(store, 'resolve', value);
  for (const e of store.joinedEndpoints()) store.leave(e.id);
  for (const text of ['rex\0y', 'a\uFFFD', '\uFEFFrex', '', 'rex\u0001']) add('x', text);
  for (const value of TEXTS) same(store, 'resolve', value);
});

test('lookups: workers by name, id and request id match the strict comparison for NUL suffixes and lone surrogates', t => {
  const { store, add } = workerHistory(t);
  add('wk_job', 'w', 'exited', NOW, 'job\0x');
  assert.equal(same(store, 'workerByRequest', 'job').value?.id, CUT ? 'wk_job' : undefined);
  assert.equal(same(store, 'workerByRequest', 'job\0x').value?.id, CUT ? undefined : 'wk_job');
  // The plain request id after a suffixed one that is older: the first candidate is not the match on every runtime.
  add('wk_job2', 'w', 'exited', NOW + 1, 'job'); assert.equal(same(store, 'workerByRequest', 'job').value.id, CUT ? 'wk_job' : 'wk_job2');
  add('wk_rep', 'w', 'exited', NOW, 'r\uFFFD');
  assert.equal(same(store, 'workerByRequest', 'r\uFFFD').value.id, 'wk_rep'); assert.equal(same(store, 'workerByRequest', 'r\uD800').value, undefined);
  // Names and ids, ended: the most recent match, also when a more recent candidate reads back as another name.
  const rex = (cut, whole) => { assert.equal(same(store, 'findWorker', 'rex').value.id, CUT ? cut : whole); same(store, 'findWorker', 'rex\0y'); };
  add('wk_r1', 'rex', 'exited', NOW); rex('wk_r1', 'wk_r1');
  add('wk_r2', 'rex\0y', 'exited', NOW); rex('wk_r2', 'wk_r1'); // equal `created`: the suffixed row is the later one
  add('wk_r3', 'rex', 'failed', NOW + 1); rex('wk_r3', 'wk_r3');
  add('rex\0first', 'other', 'exited', NOW + 2); assert.equal(same(store, 'findWorker', 'rex').value.name, CUT ? 'other' : 'rex');
  add('wk_r6', 'rex\0y', 'killed', NOW + 3); add('wk_r7', 'rex\0z', 'killed', NOW + 4); rex('wk_r7', 'wk_r3');
  add('wk_r4', 'rex\0z', 'starting', NOW - 9); rex('wk_r4', 'wk_r3'); // a live one wins where it matches
  add('wk_r5', 'a\uFFFD', 'exited', NOW);
  assert.equal(same(store, 'findWorker', 'a\uFFFD').value.id, 'wk_r5'); assert.equal(same(store, 'findWorker', 'a\uD800').value, undefined);
  // Each stored text against each looked-up value, with ended and then live rows, in mixed `created` order. Texts that
  // SQLite stores as the same bytes (lone surrogates) cannot both be a unique request id.
  const unique = TEXTS.filter(text => text.isWellFormed());
  TEXTS.forEach((text, i) => { add(`wk_t${i}`, text, 'exited', NOW + i * 7 % 5); add(`wk_u${i}`, text, 'failed', NOW + i * 3 % 5); });
  unique.forEach((text, i) => add(`${text}id`, `n${i}`, 'exited', NOW + i % 3, text));
  unique.forEach((text, i) => { if (text) add(text, `m${i}`, 'killed', NOW + i % 4); });
  const lookups = () => { for (const value of [...TEXTS, 7, null, undefined, ['rex']]) same(store, 'findWorker', value); };
  lookups(); for (const value of TEXTS) same(store, 'workerByRequest', value);
  add('wk_l1', 'rex\0y', 'ready', NOW); add('wk_l2', 'a\uFFFD\0y', 'spawning', NOW); lookups();
});
