// Boundary owner: the Store's lifecycle transitions (build 5). Each compound write happens whole or not at all: a
// temporary trigger, created through the test's own connection, fails its last statement, and none of its effects may
// remain. Also: savepoint frames, refused async bodies, the private handle, the thrown-submission path and the
// daemon step's single expiry pass. No test-only production switches.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store, READS } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { open, read } from './sqlite.mjs';

function setup(t) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/sw-')), file = join(dir, 'mail.sqlite');
  const store = new Store(file), router = new Router(store);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const peer = n => store.join({ native: n, name: n, harness: 'claude', cwd: '/', binding: n, seen: Date.now(), activity: 'idle' });
  const a = peer('a'), b = peer('b');
  const send = (kind = 'request', key = `k${Math.random()}`) => store.message(router.send(a.id, key, { to: b.id, kind, body: 'x' }).id);
  /** A trigger that fails `event` on `table` until the returned function drops it. */
  const fail = (table, event = 'INSERT') => {
    // In the schema, not TEMP: a temporary trigger would exist only on the test's own connection.
    const db = open(file, { write: true });
    db.exec(`CREATE TRIGGER t_fail BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`);
    db.close();
    return () => { const d = open(file, { write: true }); d.exec('DROP TRIGGER IF EXISTS t_fail'); d.close(); };
  };
  const rows = (sql, ...args) => read(file, sql, ...args);
  return { store, router, file, a, b, send, fail, rows };
}
const snapshot = f => ({ messages: f.rows('SELECT * FROM messages ORDER BY rowid'), attempts: f.rows('SELECT * FROM attempts ORDER BY rowid'),
  notices: f.rows('SELECT * FROM notices ORDER BY rowid'), invocations: f.rows('SELECT * FROM invocations ORDER BY rowid'),
  owner_actions: f.rows('SELECT * FROM owner_actions ORDER BY rowid'), workers: f.rows('SELECT * FROM workers ORDER BY rowid') });

test('store: the handle is unreachable at run time', t => {
  const f = setup(t);
  assert.equal('db' in f.store, false); assert.ok(!Object.getOwnPropertyNames(f.store).includes('db'));
});

test('store: a nested frame is a savepoint — an inner throw caught by the outer body leaves none of the inner writes; the outer commits', t => {
  const f = setup(t);
  const outer = f.send('notification', 'outer'), inner = f.send('notification', 'inner');
  f.store.transaction(() => {
    f.store.patch(outer.id, { reason: 'outer write' });
    assert.throws(() => f.store.transaction(() => { f.store.patch(inner.id, { reason: 'inner write' }); throw new Error('inner fails'); }), /inner fails/);
    f.store.patch(outer.id, { turn_id: 'after the caught failure' });
  });
  assert.equal(f.store.message(outer.id).reason, 'outer write'); assert.equal(f.store.message(outer.id).turn_id, 'after the caught failure');
  assert.equal(f.store.message(inner.id).reason, null, 'the inner frame rolled back');
  // An inner frame that succeeds is part of the outer commit; an outer failure undoes both.
  assert.throws(() => f.store.transaction(() => { f.store.transaction(() => f.store.patch(inner.id, { reason: 'kept?' })); throw new Error('outer fails'); }));
  assert.equal(f.store.message(inner.id).reason, null);
});

test('store: a transaction body that returns a promise is refused, and its synchronous writes are rolled back', async t => {
  const f = setup(t);
  const m = f.send('notification');
  // A plain function that returns a promise: what it wrote before returning is rolled back.
  assert.throws(() => f.store.transaction(() => { f.store.patch(m.id, { reason: 'async' }); return Promise.resolve(); }), /must be synchronous/);
  assert.equal(f.store.message(m.id).reason, null);
  // The store is usable afterwards (no frame left open).
  f.store.transaction(() => f.store.patch(m.id, { reason: 'after' }));
  assert.equal(f.store.message(m.id).reason, 'after');
});

test('transitions: each compound write is whole or absent when a statement inside it fails', async t => {
  const f = setup(t);
  const check = (name, table, event, act) => {
    const before = snapshot(f);
    const drop = f.fail(table, event);
    try { assert.throws(act, /forced failure/, name); } finally { drop(); }
    assert.deepEqual(snapshot(f), before, `${name}: nothing of it remains`);
  };
  // beginSubmission: the attempt insert, then the message patch (fails).
  let m = f.send();
  check('beginSubmission', 'messages', 'UPDATE', () => f.store.beginSubmission(m.id));
  // finishSubmission: the attempt, the message, then the notice (fails); also the thrown-error branch.
  const attempt = f.store.beginSubmission(m.id);
  check('finishSubmission', 'notices', 'INSERT', () => f.store.finishSubmission(attempt, m.id, { outcome: 'failed', message: { state: 'failed', reason: 'r' }, notice: 'r' }));
  check('finishSubmission (thrown error)', 'notices', 'INSERT', () => f.store.finishSubmission(attempt, m.id, { outcome: 'unknown', message: { state: 'unknown', reason: 'boom' }, notice: 'native submission uncertain; not retried' }));
  check('finishSubmission (delivered with deadline)', 'messages', 'UPDATE', () => f.store.finishSubmission(attempt, m.id, { outcome: 'delivered', message: { state: 'delivered', reason: null, turn_id: 't' }, deadline: Date.now() + 1e6 }));
  // failMessage and expireRequest: the patch, then the notice (fails).
  m = f.send();
  check('failMessage', 'notices', 'INSERT', () => f.store.failMessage(m.id, 'expired', 'expired before delivery'));
  check('expireRequest', 'notices', 'INSERT', () => f.store.expireRequest(m.id, 'request expired unanswered'));
  // recordInboxRead: receipts and deliveries, then the replayable result (fails).
  const rows = [f.send(), f.send('notification')].map(x => f.store.message(x.id));
  check('recordInboxRead', 'invocations', 'INSERT', () => f.store.recordInboxRead(f.b.id, 'inbox-key', rows, Date.now(), Date.now() + 1e6, { messages: [] }));
  // recordOwnerAction: the change or the resend, the notice, then the audit row (fails).
  const failed = f.send(); f.store.patch(failed.id, { state: 'failed', reason: 'x' });
  const current = f.store.message(failed.id);
  check('recordOwnerAction (drop)', 'owner_actions', 'INSERT', () => f.store.recordOwnerAction(current, 'drop', { change: { state: 'failed', reason: 'dropped by owner', request_state: 'unanswered' }, notice: 'dropped by owner' }, false));
  check('recordOwnerAction (resend)', 'owner_actions', 'INSERT', () => f.store.recordOwnerAction(current, 'resend', { resend: { ...current, id: 'msg_resent', state: 'queued', resent_from: current.id } }, true));
  // markNoticeSent: the service message, then the notice marked sent (fails).
  f.store.notice(current, 'something to tell');
  const notice = f.store.unsentNotices().at(-1);
  check('markNoticeSent', 'notices', 'UPDATE', () => f.store.markNoticeSent(notice.id, { ...current, id: 'msg_service', from_id: f.b.id, to_id: f.a.id, state: 'queued' }));
  // closeMailbox (second pass): the worker row, the queued mail, the open requests (their notice fails).
  const worker = { id: 'wk_t', name: 't', request_id: null, state: 'ready', reason: null, created: 1, updated: 1, cwd: '/', worktree: null, branch: null,
    scope_path: null, scope_sha256: null, orchestrator: null, hang_minutes: 20, endpoint_id: f.b.id, thread_id: null, pid: null, pid_start: null,
    tmux_session: null, tmux_socket: null, pane_id: null, pane_pid: null, codex_bin: null, kickoff_turn: null, joined_ms: null, ready_ms: null,
    tmux_bin: null, spawner_pid: null, spawner_start: null };
  f.store.insertWorker(worker);
  check('closeMailbox', 'notices', 'INSERT', () => f.store.closeMailbox(f.b.id, { reason: 'worker killed by owner', queuedNotice: 'killed before delivery',
    requestNotice: 'killed before answering', worker: { id: worker.id, changes: { state: 'killed', reason: 'killed by owner' } } }));
  // And each applies whole when nothing fails.
  const dropped = f.store.closeMailbox(f.b.id, { reason: 'worker killed by owner', queuedNotice: 'killed before delivery', requestNotice: 'killed before answering',
    worker: { id: worker.id, changes: { state: 'killed', reason: 'killed by owner' } } });
  assert.ok(dropped.length > 0); assert.equal(f.store.workers().find(w => w.id === worker.id).state, 'killed');
  assert.ok(dropped.every(id => f.store.message(id).state === 'failed' && f.store.noticesFor(id).some(n => n.reason === 'killed before delivery')));
});

test('submission: one that throws leaves the attempt unknown, the message unknown and one notice; a failure in recording it leaves the attempt pending', async t => {
  const f = setup(t);
  f.router.adapters.set('claude', { async deliver() { throw new Error('transport broke'); } });
  const m = f.send();
  await f.router.tick();
  assert.equal(f.store.message(m.id).state, 'unknown'); assert.equal(f.store.message(m.id).reason, 'Error: transport broke');
  assert.deepEqual(f.store.trace(m.id).attempts.map(x => x.outcome), ['unknown']);
  assert.deepEqual(f.store.noticesFor(m.id).map(n => n.reason), ['native submission uncertain; not retried']);
  // The same, with the notice insert failing: the attempt stays pending, the message stays "submission pending", no notice.
  const n = f.send();
  const drop = f.fail('notices');
  await assert.rejects(f.router.tick(), /forced failure/);
  drop();
  assert.deepEqual(f.store.trace(n.id).attempts.map(x => x.outcome), ['pending']);
  assert.equal(f.store.message(n.id).state, 'unknown'); assert.equal(f.store.message(n.id).reason, 'native submission pending');
  assert.deepEqual(f.store.noticesFor(n.id), []);
  // A finished attempt is never finished again: the second call writes nothing.
  const attempt = f.store.trace(m.id).attempts[0].id;
  assert.equal(f.store.finishSubmission(attempt, m.id, { outcome: 'delivered', message: { state: 'delivered' } }), false);
  assert.equal(f.store.message(m.id).state, 'unknown');
});

test('expiry: a direct tick expires, also while paused; tick({ expire: false }) does not', async t => {
  const f = setup(t);
  const expired = () => { const m = f.send('notification'); f.store.patch(m.id, { expires_at: Date.now() - 1 }); return m; };
  let m = expired(); f.store.pause(true);
  await f.router.tick();
  assert.equal(f.store.message(m.id).state, 'failed', 'expired while paused');
  m = expired();
  await f.router.tick({ expire: false });
  assert.equal(f.store.message(m.id).state, 'queued');
  await f.router.tick();
  assert.equal(f.store.message(m.id).state, 'failed');
});

test('store: an async body is refused before it runs, so nothing it does after an await is written', async t => {
  const f = setup(t);
  const m = f.send('notification');
  assert.throws(() => f.store.transaction(async () => { f.store.patch(m.id, { reason: 'before await' }); await sleep(10); f.store.patch(m.id, { turn_id: 'after await' }); }), /must be synchronous/);
  await sleep(50);
  assert.equal(f.store.message(m.id).reason, null); assert.equal(f.store.message(m.id).turn_id, null, 'the body never ran');
});

test('store: the read statements cannot be replaced at run time', () => {
  assert.ok(Object.isFrozen(READS));
  assert.throws(() => { READS.queued = 'DELETE FROM messages'; }, TypeError);
});

test('store: a body whose transaction SQLite already ended still surfaces its own error; the rollback failure is attached', t => {
  const f = setup(t);
  const m = f.send('notification');
  const d = open(f.file, { write: true });
  d.exec("CREATE TRIGGER t_rollback BEFORE INSERT ON notices BEGIN SELECT RAISE(ROLLBACK, 'forced rollback'); END;"); d.close();
  const error = (() => { try { f.store.failMessage(m.id, 'expired', 'expired before delivery'); } catch (e) { return e; } })();
  assert.match(String(error?.message), /forced rollback/, 'the original error, not the rollback complaint');
  assert.match(String(error.rollbackError), /no transaction is active/);
  const d2 = open(f.file, { write: true }); d2.exec('DROP TRIGGER t_rollback'); d2.close();
  assert.equal(f.store.message(m.id).state, 'queued', 'SQLite rolled the whole transaction back');
  f.store.failMessage(m.id, 'expired', 'expired before delivery'); // and the Store is usable again
  assert.equal(f.store.message(m.id).state, 'failed');
});

test('submission: a refusal with an empty reason still raises its notice', async t => {
  const f = setup(t);
  f.router.adapters.set('claude', { async deliver() { return { state: 'refused', reason: '' }; } });
  const m = f.send();
  await f.router.tick();
  assert.equal(f.store.message(m.id).state, 'failed');
  assert.deepEqual(f.store.noticesFor(m.id).map(n => n.reason), ['']);
});

test('daemon step order: a notice the delivery step raises synchronously (a recipient that left) is drained in the same step', async t => {
  const f = setup(t);
  const service = f.store.join({ native: 'svc', harness: 'service', name: 'agent-link', cwd: '/', binding: 'svc', seen: Date.now() });
  const m = f.send('notification');
  f.store.leave(f.b.id);
  // The daemon's step: expire, drain, start delivery (its synchronous part runs now), drain again.
  f.router.expire(); f.router.drainNotices(service); const delivering = f.router.tick({ expire: false }); f.router.drainNotices(service); await delivering;
  assert.equal(f.store.message(m.id).state, 'failed');
  assert.deepEqual(f.store.unsentNotices(), [], 'drained in this step');
  assert.ok(f.store.messages().some(x => x.from_id === service.id && x.to_id === f.a.id && x.body.includes(m.id)), 'the sender was told');
});

test('daemon step order: an expiry notice reaches an idle sender in the same step', async t => {
  const f = setup(t);
  const service = f.store.join({ native: 'svc', harness: 'service', name: 'agent-link', cwd: '/', binding: 'svc', seen: Date.now() });
  let delivered = 0;
  f.router.adapters.set('claude', { async deliver(e, m) { if (m.from_id === service.id) delivered++; return { state: 'delivered' }; } });
  const m = f.send('notification'); f.store.patch(m.id, { expires_at: Date.now() - 1 });
  f.router.expire(); f.router.drainNotices(service); const delivering = f.router.tick({ expire: false }); f.router.drainNotices(service); await delivering;
  assert.equal(f.store.message(m.id).state, 'failed');
  assert.equal(delivered, 1, 'the sender got its expiry notification in this step');
});

test('store: a frozen error from the body is still the one thrown when the rollback also fails', t => {
  const f = setup(t);
  const m = f.send('notification');
  const d = open(f.file, { write: true });
  d.exec("CREATE TRIGGER t_rollback BEFORE INSERT ON notices BEGIN SELECT RAISE(ROLLBACK, 'forced rollback'); END;"); d.close();
  const frozen = Object.freeze(new Error('insert rolled back'));
  const caught = (() => { try { f.store.transaction(() => { try { f.store.notice(m, 'x'); } catch { throw frozen; } }); } catch (e) { return e; } })();
  assert.equal(caught, frozen);
  const d2 = open(f.file, { write: true }); d2.exec('DROP TRIGGER t_rollback'); d2.close();
});
