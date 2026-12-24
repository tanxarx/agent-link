// Boundary owner: the Store's mailbox reads (build 4). Each read is compared with the JavaScript filter over the whole
// history that callers used before, on the same data, and its query plan is checked on a large delivered history.
// Catches: a read that drops or adds a row the old filter had, a changed order, a read that scans the whole history on
// the tick, and an existing Grok token that no longer authenticates. No wall-clock thresholds.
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
  const db = open(file, { write: true });
  try {
    db.exec("INSERT INTO attempts SELECT 'attempt_'||id,id,created,'delivered',NULL FROM messages ORDER BY rowid");
  } finally { db.close(); }
  seed = file;
  return file;
}

/** Only the old delivered rows are shared. Add live rows after opening so restart recovery cannot settle them. */
function large(t) {
  const file = join(runtime(t), 'mail.sqlite');
  copyFileSync(history(), file);
  const [counts] = read(file, 'SELECT (SELECT COUNT(*) FROM messages) AS messages, (SELECT COUNT(*) FROM attempts) AS attempts');
  assert.equal(counts.messages, 50_000);
  assert.equal(counts.attempts, 50_000);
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
  p = plan(store, 'queuedCount', 'ep_b'); assert.match(p, /USING INDEX queue/, p);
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
