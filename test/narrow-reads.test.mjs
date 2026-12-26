// Boundary owner: the callers of the Store's narrow reads: Workers, the owner API's `endpoints`, target resolution and the
// inbox batch. Each result is compared with the filter over the whole table that the caller used before, on the same rows.
// Catches: a lookup that returns another worker or endpoint in an edge order (equal `created`, reused names, ended or
// departed rows), a limit that counts ended workers, a changed error text or order, a wrong `remaining`, and a hot path that
// reads every worker or endpoint again. Offline: no row names a real process, terminal or Codex thread, and no
// notification is sent. No wall-clock thresholds.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Store, LIVE_WORKER } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Workers } from '../dist/workers.js';
import { ownerRead, publicEndpoint } from '../dist/owner.js';
import { write } from './sqlite.mjs';

const NOW = 1_800_000_000_000;
const ids = rows => rows.map(row => row.id);

/** A Store, Router and Workers on a private database. Process control and observation refuse to touch anything real. */
function setup(t, { max, codex } = {}) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/nr-')), file = join(dir, 'mail.sqlite');
  const store = new Store(file), router = new Router(store);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const endpoint = (name, o = {}) => store.join({ native: `native-${name}`, harness: 'codex', name, cwd: '/', binding: 'b1', seen: NOW, ...o });
  const service = endpoint('agent-link', { harness: 'service' });
  const notified = [];
  const workers = new Workers(store, router, codex, service, { max }, (...args) => notified.push(args));
  const real = what => () => assert.fail(`${what} must not be reached`);
  workers.procs = { ...workers.procs, snapshot: real('the process table'), threadProcesses: real('a thread\'s processes'),
    stopTrees: async roots => { assert.deepEqual(roots, [], 'nothing to stop'); return { stopped: [], alive: [], unknown: [] }; } };
  workers.identity = { presence: real('a process probe'), starts: real('ps') };
  const add = (id, name, state, created, o = {}) => {
    store.insertWorker({ id, name, request_id: null, state, cwd: '/', created, updated: created, hang_minutes: 20, ...o }); return id;
  };
  return { file, store, router, workers, service, endpoint, add, notified };
}
/** From here on, reading every worker or every endpoint is a failure. */
function noHistory(store) {
  store.workers = () => { throw new Error('read every worker'); };
  store.endpoints = () => { throw new Error('read every endpoint'); };
}
const code = (expected, text) => e => { assert.equal(e.code, expected, e.message); if (text !== undefined) assert.equal(e.message, text); return true; };

test('workers: a name or id means the live worker, else the most recent one', t => {
  const { store, workers, add } = setup(t);
  // The lookup over the whole table, as it was.
  const full = value => { const rows = store.workers().filter(w => w.name === value || w.id === value); return rows.findLast(w => LIVE_WORKER.includes(w.state)) ?? rows.at(-1); };
  const means = (value, id) => { assert.equal(workers.worker(value).id, id); assert.deepEqual(workers.worker(value), full(value)); };
  add('wk_exited', 'w', 'exited', NOW); add('wk_live', 'w', 'starting', NOW + 1); add('wk_failed', 'w', 'failed', NOW + 2);
  add('wk_other', 'other', 'ready', NOW + 3);
  means('w', 'wk_live'); // live wins over a newer ended one
  for (const id of ['wk_exited', 'wk_live', 'wk_failed']) means(id, id);
  store.updateWorker('wk_live', { state: 'killed' });
  means('w', 'wk_failed'); // none live: the most recent, not the last to change
  add('wk_tie', 'w', 'exited', NOW + 2); means('w', 'wk_tie'); // equal `created`: the later row
  add('wk_early', 'w', 'exited', NOW - 1); means('w', 'wk_tie'); // the last row, but an older worker
  add('wk_live1', 'w', 'ready', NOW - 5); add('wk_live2', 'w', 'spawning', NOW - 5);
  means('w', 'wk_live2'); // two live with equal `created`
  for (const value of ['missing', '', undefined, null, 7, {}, ['w']])
    assert.throws(() => workers.worker(value), code('UNKNOWN_WORKER', `no worker named ${String(value)}`));
  assert.deepEqual(ids(workers.list({ name: 'w' })), ['wk_live2']); assert.deepEqual(workers.list({ name: 'missing' }), []);
});

test('workers: a retried reservation returns its worker, live or ended', async t => {
  const { store, workers, add } = setup(t, { max: 1 });
  const first = await workers.reserve({ name: 'w', cwd: '/', request_id: 'req_1' });
  assert.equal(first.existing, false); assert.equal(first.worker.state, 'spawning');
  const retry = await workers.reserve({ name: 'w', cwd: '/', request_id: 'req_1' });
  assert.deepEqual(retry, { existing: true, worker: first.worker }, 'before the limit and the name are checked');
  store.updateWorker(first.worker.id, { state: 'failed' });
  add('wk_newer', 'w', 'ready', Date.now() + 1000);
  const ended = await workers.reserve({ name: 'w', cwd: '/', request_id: 'req_1' });
  assert.equal(ended.existing, true); assert.equal(ended.worker.id, first.worker.id); assert.equal(ended.worker.state, 'failed');
  assert.equal(store.workers().length, 2, 'a retry adds no worker');
  store.updateWorker('wk_newer', { state: 'exited' });
  assert.equal((await workers.reserve({ name: 'w', cwd: '/', request_id: 'req_2' })).existing, false, 'another request id is a new worker');
});

test('workers: NAME_TAKEN and MAX_WORKERS count live workers only', async t => {
  const { store, workers, endpoint, add } = setup(t, { max: 3 });
  for (const [i, state] of ['exited', 'failed', 'killed', 'exited'].entries()) add(`wk_old${i}`, 'w', state, NOW + i);
  const reserve = name => workers.reserve({ name, cwd: '/' });
  assert.equal((await reserve('w')).worker.name, 'w', 'ended workers hold neither the name nor a place');
  const taken = name => code('NAME_TAKEN', `the name ${name} is already used by a live worker or joined session`);
  for (const state of LIVE_WORKER) {
    store.updateWorker(workers.worker('w').id, { state });
    await assert.rejects(reserve('w'), taken('w'), state);
  }
  const session = endpoint('session');
  await assert.rejects(reserve('session'), taken('session'));
  store.leave(session.id); await reserve('session');
  await reserve('third');
  await assert.rejects(reserve('fourth'), code('MAX_WORKERS', '3 workers are already running (workers.max in config.json)'));
  store.updateWorker(workers.worker('third').id, { state: 'exited' });
  assert.equal((await reserve('fourth')).worker.name, 'fourth');
});

test('workers: bind refuses an endpoint of another live worker, not of an ended one', t => {
  const { store, workers, endpoint, add } = setup(t);
  const e = endpoint('tui');
  add('wk_new', 'new', 'spawning', NOW + 1);
  const bind = () => workers.bind({ id: 'wk_new', endpoint_id: e.id });
  // The next check after the duplicate one: the endpoint has no pid here, so nothing is looked up in the process table.
  const passed = code('BIND_REFUSED', 'worker new was not bound: the endpoint has no process id yet');
  add('wk_old', 'old', 'ready', NOW, { endpoint_id: e.id });
  for (const state of ['spawning', 'starting', 'ready', 'exited', 'failed', 'killed']) {
    store.updateWorker('wk_old', { state });
    assert.throws(bind, LIVE_WORKER.includes(state) ? code('INVALID_STATE', 'endpoint already belongs to another worker') : passed, state);
  }
});

test('workers: the listing is live by default and everything with all: true, in (created, rowid) order', t => {
  const { store, workers, add } = setup(t);
  add('wk_d', 'd', 'ready', NOW + 5); add('wk_b', 'b', 'spawning', NOW); add('wk_x', 'x', 'exited', NOW + 5); add('wk_a', 'a', 'starting', NOW);
  add('wk_y', 'y', 'failed', NOW - 1); add('wk_c', 'c', 'ready', NOW + 1); add('wk_z', 'z', 'killed', NOW);
  const live = ['wk_b', 'wk_a', 'wk_c', 'wk_d'];
  for (const args of [undefined, {}, { all: false }, { all: 1 }, { all: 'true' }]) assert.deepEqual(ids(workers.list(args)), live);
  assert.deepEqual(workers.list(), store.workers().filter(w => LIVE_WORKER.includes(w.state)).map(w => workers.view(w)));
  assert.deepEqual(ids(workers.list({ all: true })), ['wk_y', 'wk_b', 'wk_a', 'wk_z', 'wk_c', 'wk_d', 'wk_x']);
});

test('no historical read: the worker monitor', async t => {
  // A stand-in for the Codex adapter: the thread `th_ready` has answered its kickoff; `th_quiet` has no turn yet.
  const turn = { id: 'turn-1', status: 'completed', answer: 'READY soon', at: NOW };
  const track = o => ({ waiting: [], completions: [], last_event: NOW, ...o });
  const codex = { status: thread => track(thread === 'th_ready' ? { first: turn, completed: turn } : {}), disconnect() {} };
  const { store, workers, service, endpoint, add, notified } = setup(t, { codex });
  let clock = Date.now(); t.mock.method(Date, 'now', () => clock);
  const tick = () => { clock += 2000; workers.tick(); }; // past the monitor's own interval and the lease check's
  const boss = endpoint('boss', { harness: 'claude' });
  // Observations are answered here by lease, never by the system: these are not process ids of anything the test started.
  const lease = { abandoned: 900_000_001, unclear: 900_000_002 };
  const presence = { [lease.abandoned]: 'absent', [lease.unclear]: 'unknown' };
  workers.identity = { presence: pid => presence[pid] ?? assert.fail(`probed ${pid}`), starts: () => new Map() };
  for (let i = 0; i < 20; i++) add(`wk_old${i}`, 'soon', 'exited', NOW + i, { spawner_pid: 900_000_003 });
  // Two ready workers without a process, the later row created first: they are found gone, in `created` order.
  add('wk_gone2', 'gone2', 'ready', NOW + 2, { orchestrator: boss.id }); add('wk_gone1', 'gone1', 'ready', NOW + 1, { orchestrator: boss.id });
  add('wk_soon', 'soon', 'starting', NOW, { thread_id: 'th_ready' }); add('wk_quiet', 'quiet', 'starting', NOW, { thread_id: 'th_quiet' });
  add('wk_left', 'left', 'spawning', NOW, { spawner_pid: lease.abandoned });
  add('wk_unclear', 'unclear', 'spawning', NOW, { spawner_pid: lease.unclear });
  noHistory(store);
  tick();
  const state = id => store.workerById(id).state;
  assert.equal(state('wk_soon'), 'ready'); assert.equal(store.workerById('wk_soon').kickoff_turn, 'turn-1'); assert.equal(state('wk_quiet'), 'starting');
  assert.equal(state('wk_gone1'), 'exited'); assert.equal(state('wk_gone2'), 'exited');
  assert.deepEqual(store.queued().map(m => [m.from_id, m.to_id, /worker_exited (\S+):/.exec(m.body)[1]]),
    [[service.id, boss.id, 'gone1'], [service.id, boss.id, 'gone2']]);
  // The abandoned spawn: a second kill joins the one the monitor started, so this waits for its outcome.
  await workers.kill({ id: 'wk_left' });
  assert.equal(state('wk_left'), 'failed'); assert.match(store.workerById('wk_left').reason, /^spawn_abandoned: /);
  // An undecided lease is kept while its worker is spawning or starting, and forgotten after.
  assert.equal(state('wk_unclear'), 'spawning'); assert.ok(workers.undecided.has('wk_unclear'));
  tick(); assert.deepEqual([...workers.undecided.keys()], ['wk_unclear']); assert.equal(workers.undecided.get('wk_unclear').n, 2);
  store.updateWorker('wk_unclear', { state: 'exited' });
  tick(); assert.deepEqual([...workers.undecided.keys()], []);
  assert.deepEqual(notified, []);
});

test('no historical read: worker lookup, listing, reservation and bind', async t => {
  const { store, workers, endpoint, add } = setup(t, { max: 3 });
  const e = endpoint('tui'), boss = endpoint('boss');
  add('wk_ended', 'w', 'exited', NOW + 9, { request_id: 'req_ended', endpoint_id: e.id }); add('wk_only', 'gone', 'failed', NOW);
  add('wk_live', 'w', 'ready', NOW); add('wk_new', 'new', 'spawning', NOW + 1);
  noHistory(store);
  assert.equal(workers.worker('w').id, 'wk_live'); assert.equal(workers.worker('gone').id, 'wk_only'); assert.equal(workers.worker('wk_ended').id, 'wk_ended');
  assert.throws(() => workers.worker('missing'), code('UNKNOWN_WORKER'));
  assert.deepEqual(ids(workers.list()), ['wk_live', 'wk_new']); assert.deepEqual(workers.escalations(), []);
  assert.throws(() => workers.list({ all: true }), /read every worker/, 'only the explicit full listing reads them all');
  assert.equal((await workers.reserve({ name: 'w', cwd: '/', request_id: 'req_ended' })).worker.id, 'wk_ended');
  await assert.rejects(workers.reserve({ name: 'w', cwd: '/' }), code('NAME_TAKEN'));
  const reserved = await workers.reserve({ name: 'gone', cwd: '/', request_id: 'req_new', orchestrator: 'boss' });
  assert.equal(reserved.existing, false); assert.equal(reserved.worker.orchestrator.id, boss.id);
  await assert.rejects(workers.reserve({ name: 'more', cwd: '/' }), code('MAX_WORKERS'));
  assert.throws(() => workers.bind({ id: 'wk_new', endpoint_id: e.id }), code('BIND_REFUSED', 'worker new was not bound: the endpoint has no process id yet'));
  store.updateWorker('wk_live', { endpoint_id: e.id });
  assert.throws(() => workers.bind({ id: 'wk_new', endpoint_id: e.id }), code('INVALID_STATE', 'endpoint already belongs to another worker'));
});

test('no historical read: the owner endpoints call, target resolution and send', t => {
  const { store, router, service, endpoint } = setup(t);
  const a = endpoint('a'), b = endpoint('b'), left = endpoint('left'); store.leave(left.id);
  noHistory(store);
  assert.deepEqual(ids(ownerRead(store, router, { method: 'endpoints' })), [service.id, a.id, b.id]);
  assert.throws(() => ownerRead(store, router, { method: 'endpoints', include_left: true }), /read every endpoint/);
  for (const value of [b.id, `${b.id}@${b.generation}`, 'b', 'native-b']) {
    assert.equal(store.resolve(value).id, b.id);
    const sent = router.send(a.id, `key-${value}`, { to: value, body: 'x', kind: 'notification' });
    assert.equal(sent.status, 'accepted'); assert.equal(store.message(sent.id).to_id, b.id);
  }
  for (const value of ['left', left.id, 'missing'])
    assert.throws(() => router.send(a.id, `key-${value}`, { to: value, body: 'x', kind: 'notification' }), { message: `no joined target: ${value}` });
});

test('owner endpoints: joined rows in table order, every row with include_left', t => {
  const { store, router, endpoint } = setup(t);
  const list = Array.from({ length: 12 }, (_, i) => endpoint(`e${i}`, { harness: ['codex', 'grok', 'claude'][i % 3], subagent: i === 5 }));
  for (const i of [0, 2, 3, 7, 11]) store.leave(list[i].id);
  endpoint('back', { native: list[2].native, harness: list[2].harness, binding: 'b2' }); // rejoined: its old place
  const call = args => ownerRead(store, router, { method: 'endpoints', ...args });
  const all = store.endpoints();
  assert.equal(all.length, 13); assert.equal(all[3].name, 'back');
  const joined = all.filter(e => e.joined).map(publicEndpoint);
  assert.equal(joined.length, 9);
  for (const args of [{}, { include_left: undefined }, { include_left: false }]) assert.deepEqual(call(args), joined);
  assert.deepEqual(call({ include_left: true }), all.map(publicEndpoint));
  assert.ok(call({ include_left: true }).some(e => e.joined === false && e.left_at !== null));
  for (const include_left of [null, 0, 1, 'true', []]) assert.throws(() => call({ include_left }), code('INVALID_ARGUMENT', 'include_left must be boolean'));
});

test('resolve: the endpoint or error text of the filter over every joined endpoint', t => {
  const { store, endpoint } = setup(t);
  /** The resolution over the full read, as it was. */
  const full = value => {
    const peers = store.endpoints().filter(e => e.joined);
    const at = /^(ep_[^@\s]+)@(\d+)$/.exec(value);
    if (at) {
      const e = peers.find(e => e.id === at[1]);
      if (!e) return `no joined target: ${value}`;
      return e.generation === Number(at[2]) ? e : `target ${at[1]} restarted (now generation ${e.generation}, not ${at[2]}); it may not know this conversation`;
    }
    let hits = peers.filter(e => e.id === value);
    if (!hits.length) hits = peers.filter(e => e.name === value || e.native === value);
    return hits.length === 1 ? hits[0] : hits.length ? `ambiguous target: ${hits.map(e => `${e.name} (${e.id})`).join(', ')}` : `no joined target: ${value}`;
  };
  const got = value => { try { return store.resolve(value); } catch (error) { return error.message; } };
  const gives = (value, expected) => { assert.deepEqual(got(value), full(value), String(value)); assert.deepEqual(typeof expected === 'string' ? got(value) : got(value).id, typeof expected === 'string' ? expected : expected.id, String(value)); };
  const none = value => gives(value, `no joined target: ${value}`);
  const one = endpoint('one'), left = endpoint('left'), late = endpoint('twin'), twin = endpoint('twin', { native: 'native-twin2' });
  endpoint('one', { binding: 'b2' }); // one restarts: generation 2
  store.leave(left.id);
  gives(`${one.id}@2`, one);
  gives(`${one.id}@1`, `target ${one.id} restarted (now generation 2, not 1); it may not know this conversation`);
  gives(`${one.id}@3`, `target ${one.id} restarted (now generation 2, not 3); it may not know this conversation`);
  none(`${left.id}@1`); none('ep_unknown@1');
  gives(one.id, one); gives('one', one); gives('native-one', one);
  none(left.id); none('left'); none('native-left'); none('missing'); none('');
  // Ambiguous: candidates in table order, whichever way each matched and whichever joined last.
  gives('twin', `ambiguous target: twin (${late.id}), twin (${twin.id})`);
  store.leave(late.id); gives('twin', twin); // one of the two left: the name is unique again
  endpoint('back', { native: late.native });
  const third = endpoint('native-twin'); // its name is the native id of `back`
  gives('native-twin', `ambiguous target: back (${late.id}), native-twin (${third.id})`);
  // An id wins over another endpoint's name; once that id has left, the name is all that matches.
  const named = endpoint(one.id, { native: 'native-named' });
  gives(one.id, one); store.leave(one.id); gives(one.id, named);
  // A name written like a token is not looked up as a name.
  endpoint('ep_odd@1', { native: 'native-odd' }); none('ep_odd@1');
  endpoint('7', { native: 'native-7' });
  for (const value of [7, undefined, null, true]) none(value);
});

test('inboxBatch: the same rows and remaining with fewer rows than the limit, exactly the limit and more', t => {
  const { file, store } = setup(t);
  let n = 0;
  const mail = o => { const id = `msg_${++n}`; store.insert({ id, conversation_id: 'c', in_reply_to: null, kind: 'notification', from_id: 'ep_a', from_gen: 1, to_id: 'ep_b', to_gen: 1,
    body: 'x', hop: 0, created: NOW, expires_at: NOW + 1, state: 'queued', reason: null, turn_id: null, request_state: null, ...o }); return id; };
  // Five that wait (out of `created` order, two equal) among mail that does not count.
  const [e, b, c, a, d] = [mail({ created: NOW + 9 }), mail({ created: NOW + 2 }), mail({ created: NOW + 2 }), mail({ created: NOW + 1 }), mail({ created: NOW + 5 })];
  mail({ to_gen: 2 }); mail({ to_id: 'ep_c' }); mail({ expires_at: NOW }); mail({ state: 'delivered' });
  const inFlight = mail(); write(file, "INSERT INTO attempts VALUES ('attempt_1',?,?,'pending',NULL)", inFlight, NOW);
  const waiting = store.messages().filter(m => m.to_id === 'ep_b' && m.to_gen === 1 && m.state === 'queued' && m.expires_at > NOW && m.id !== inFlight);
  assert.deepEqual(ids(waiting), [a, b, c, d, e]);
  for (const limit of [1, 2, 4, 5, 6, 50])
    assert.deepEqual(store.inboxBatch('ep_b', 1, NOW, limit), { rows: waiting.slice(0, limit), remaining: Math.max(0, 5 - limit) }, `limit ${limit}`);
  assert.deepEqual(store.inboxBatch('ep_none', 1, NOW, 1), { rows: [], remaining: 0 });
});
