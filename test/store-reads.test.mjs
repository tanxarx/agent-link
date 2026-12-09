// Boundary owner: the Store's mailbox reads (build 4). Each read is compared with the JavaScript filter over the whole
// history that callers used before, on the same data, and its query plan is checked on a large delivered history.
// Catches: a read that drops or adds a row the old filter had, a changed order, a read that scans the whole history on
// the tick, and an existing Grok token that no longer authenticates. No wall-clock thresholds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Grok } from '../dist/grok.js';

const runtime = t => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); const dir = mkdtempSync(resolve('.build/runtime/sr-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const NOW = 1_800_000_000_000;
let serial = 0;
const msg = (o = {}) => ({ id: `msg_${String(++serial).padStart(7, '0')}`, conversation_id: 'conv', in_reply_to: null, kind: 'notification',
  from_id: 'ep_a', from_gen: 1, to_id: 'ep_b', to_gen: 1, body: 'x', hop: 0, created: NOW - 1000, expires_at: NOW + 600_000,
  state: 'queued', reason: null, turn_id: null, request_state: null, ...o });
const pending = (store, id) => store.db.prepare("INSERT INTO attempts VALUES (?,?,?,'pending',NULL)").run(`attempt_${id}`, id, NOW);

/** A store with 50,000 delivered messages (old history) and a small live set that exercises every read. */
function large(t) {
  const store = new Store(join(runtime(t), 'mail.sqlite')); t.after(() => store.close());
  store.transaction(() => {
    for (let i = 0; i < 50_000; i++) {
      const m = msg({ state: 'delivered', created: NOW - 10_000_000 + i, expires_at: NOW - 5_000_000 + i, from_id: i % 2 ? 'ep_a' : 'ep_c', to_id: i % 3 ? 'ep_b' : 'ep_d' });
      store.insert(m);
      store.db.prepare("INSERT INTO attempts VALUES (?,?,?,'delivered',NULL)").run(`attempt_${m.id}`, m.id, m.created);
    }
    // Live: equal `created` (arrival-order ties), other generations, expired, in flight, open requests (due and not).
    for (const o of [{ created: NOW - 50 }, { created: NOW - 50 }, { created: NOW - 50, to_gen: 2 }, { created: NOW - 40, expires_at: NOW - 1 },
      { created: NOW - 30, id: 'msg_inflight' }, { created: NOW - 20 }, { created: NOW - 20, to_id: 'ep_d' },
      { created: NOW - 10, state: 'delivered', kind: 'request', request_state: 'open', expires_at: NOW - 5 },
      { created: NOW - 10, state: 'delivered', kind: 'request', request_state: 'open', expires_at: NOW + 5 },
      { created: NOW - 5, state: 'unknown' }, { created: NOW - 4, state: 'failed', request_state: 'open', kind: 'request', expires_at: NOW - 3 }])
      store.insert(msg(o));
    pending(store, 'msg_inflight');
  });
  return store;
}
const plan = (store, sql, ...args) => store.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args).map(r => r.detail).join(' | ');
const ids = rows => rows.map(m => m.id);

test('reads: queued messages on a 50,000-message delivered history use the queue index and match the old filter', t => {
  const store = large(t);
  const old = store.messages().filter(m => m.state === 'queued');
  assert.deepEqual(ids(store.queued()), ids(old), 'same rows, same order (created, then rowid)');
  const p = plan(store, "SELECT * FROM messages WHERE state='queued' ORDER BY created,rowid");
  assert.match(p, /USING INDEX queue \(state=\?\)/, p); assert.doesNotMatch(p, /SCAN messages/, p);
  assert.doesNotMatch(p, /TEMP B-TREE/, `the index gives the order: ${p}`);
});

test('reads: inbox batch and remaining match the old slice, with ties, generations, expiry and in-flight rows', t => {
  const store = large(t);
  const inFlight = id => !!store.db.prepare("SELECT 1 FROM attempts WHERE message_id=? AND outcome='pending'").get(id);
  for (const [gen, limit] of [[1, 1], [1, 2], [1, 3], [1, 50], [2, 1]]) {
    const waiting = store.messages().filter(m => m.to_id === 'ep_b' && m.to_gen === gen && m.state === 'queued' && m.expires_at > NOW && !inFlight(m.id));
    const got = store.inboxBatch('ep_b', gen, NOW, limit);
    assert.deepEqual(ids(got.rows), ids(waiting.slice(0, limit)), `gen ${gen} limit ${limit}`);
    assert.equal(got.remaining, waiting.length - Math.min(limit, waiting.length), `gen ${gen} limit ${limit}`);
  }
  assert.ok(!ids(store.inboxBatch('ep_b', 1, NOW, 50).rows).includes('msg_inflight'), 'in-flight left to its submission');
  const p = plan(store, `SELECT m.* FROM messages m WHERE m.state='queued' AND m.to_id=? AND m.to_gen=? AND m.expires_at>?
    AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.message_id=m.id AND a.outcome='pending') ORDER BY m.created,m.rowid LIMIT ?`, 'ep_b', 1, NOW, 5);
  assert.match(p, /USING INDEX queue/, p); assert.match(p, /attempt_message/, p); assert.doesNotMatch(p, /SCAN (m|a)\b/, p);
});

test('reads: expiry, counts, pair window, sentBetween, kill targets and notices match the old filters and use indexes', t => {
  const store = large(t);
  const all = store.messages();
  assert.deepEqual(ids(store.dueForExpiry(NOW)), ids(all.filter(m => m.expires_at <= NOW && (m.state === 'queued' || m.request_state === 'open'))));
  let p = plan(store, "SELECT * FROM messages WHERE (state='queued' OR request_state='open') AND expires_at<=? ORDER BY created,rowid", NOW);
  assert.match(p, /USING INDEX due/, p); assert.doesNotMatch(p, /SCAN messages(?! USING)/, p);
  assert.deepEqual(store.counts(), { queued: all.filter(m => m.state === 'queued').length, unknown: all.filter(m => m.state === 'unknown').length });
  // Pair window: strictly after `since`, either direction.
  for (const since of [NOW - 10_000_000, NOW - 10_000_000 + 1, NOW - 9_999_000, NOW - 60, NOW - 50, NOW]) {
    const old = all.filter(m => m.created > since && ((m.from_id === 'ep_a' && m.to_id === 'ep_b') || (m.from_id === 'ep_b' && m.to_id === 'ep_a'))).length;
    assert.equal(store.recentPairCount('ep_a', 'ep_b', since), old, `since ${since}`);
  }
  p = plan(store, 'SELECT COUNT(*) FROM messages WHERE from_id=? AND to_id=? AND created>?', 'ep_a', 'ep_b', NOW);
  assert.match(p, /USING COVERING INDEX pair/, p);
  // sentBetween: [since, until), and an infinite upper bound.
  for (const [since, until] of [[NOW - 50, NOW - 40], [NOW - 49, NOW - 40], [NOW - 60, NOW - 50], [NOW - 20, Infinity], [NOW, Infinity]]) {
    const old = all.some(m => m.from_id === 'ep_a' && m.to_id === 'ep_b' && m.created >= since && m.created < until);
    assert.equal(store.sentBetween('ep_a', 'ep_b', since, until), old, `[${since}, ${until})`);
  }
  for (const target of ['ep_b', 'ep_d']) {
    assert.deepEqual(ids(store.forTarget(target)), ids(all.filter(m => m.to_id === target && (m.state === 'queued' || m.request_state === 'open'))), target);
    assert.equal(store.queuedCount(target), all.filter(m => m.to_id === target && m.state === 'queued').length, target);
  }
  p = plan(store, "SELECT * FROM messages WHERE (state='queued' OR request_state='open') AND to_id=? ORDER BY created,rowid", 'ep_b');
  assert.match(p, /USING INDEX due/, p);
  assert.equal(store.inFlight('msg_inflight'), true); assert.equal(store.inFlight(ids(all)[0]), false);
  p = plan(store, "SELECT 1 FROM attempts WHERE message_id=? AND outcome='pending'", 'x');
  assert.match(p, /USING COVERING INDEX attempt_message/, p);
  // Notices: unsent ones in rowid order, through the partial index.
  for (const m of all.slice(-3).reverse()) store.notice(m, 'r');
  store.db.prepare("UPDATE notices SET sent=1 WHERE rowid=(SELECT MIN(rowid) FROM notices)").run();
  // Today's unordered read came back in rowid order (a table scan); the read states that order explicitly.
  assert.deepEqual(store.unsentNotices().map(n => n.id), store.db.prepare('SELECT id FROM notices NOT INDEXED WHERE sent=0').all().map(n => n.id));
  p = plan(store, 'SELECT * FROM notices WHERE sent=0 ORDER BY rowid');
  assert.match(p, /USING (COVERING )?INDEX unsent/, p); assert.doesNotMatch(p, /TEMP B-TREE/, p);
});

test('expire: busy targets keep queued messages, delivered requests become unanswered, in-flight requests keep their window', t => {
  const store = new Store(join(runtime(t), 'mail.sqlite')); t.after(() => store.close());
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
