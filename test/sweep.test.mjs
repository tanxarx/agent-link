// Boundary owner: which queued rows Router.tick() hands to delivery and which rows Router.expire() walks, now that they read
// one head per recipient and rows without bodies. The reference is the same Router over a Store whose narrow read is replaced
// by the whole one (queued() for the heads, live() for the expiry rows), on a mailbox built identically.
// Catches: a message the full walk would have failed, delivered or passed over and the heads miss; jobs or notices in
// another order; a second job for one recipient; a whole-queue read when no head needs it; a deadline judged by one clock
// reading for the whole pass. The delivery code itself is owned by router.test.mjs and wake.test.mjs.
// Offline: stand-in adapters, a controlled clock, private temporary databases, no wall-clock thresholds.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as turn } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Codex } from '../dist/codex.js';
import { Grok } from '../dist/grok.js';
import { Peers } from '../dist/peers.js';
import { write } from './sqlite.mjs';

const NOW = 1_800_000_000_000, FAR = NOW + 3_600_000;

/** A small deterministic generator (mulberry32): below(n) is an integer in [0, n). */
function random(seed) {
  let a = seed >>> 0;
  const below = n => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), a | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  return { below, one: list => list[below(list.length)], chance: (k, n) => below(n) < k };
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-link-sweep-')), open = new Set();
  let files = 0;
  /** `step`: how far each reading moves the clock on. */
  const clock = { now: NOW, step: 0 };
  t.mock.method(Date, 'now', () => { const at = clock.now; clock.now += clock.step; return at; });
  t.after(() => { for (const store of open) store.close(); rmSync(dir, { recursive: true, force: true }); });
  // Hundreds of mailboxes: every file is a copy of one empty mailbox instead of a schema created again.
  const empty = join(dir, 'empty.sqlite');
  new Store(empty).close();
  /** A Store and Router with these recipients (and `sender`). Endpoint ids are `ep_<native>`, the same in every mailbox.
   * `generation: 2` restarts the session once, so generation 1 is its older one. */
  const mailbox = peers => {
    const file = join(dir, `${files++}.sqlite`);
    copyFileSync(empty, file);
    const store = new Store(file), router = new Router(store);
    open.add(store);
    const enter = (peer, binding) => store.join({ native: peer.native, name: peer.native, harness: peer.harness ?? 'codex', cwd: '/',
      binding, seen: NOW, activity: peer.activity ?? 'idle' });
    store.transaction(() => { for (const peer of [{ native: 'sender' }, ...peers]) for (let g = 1; g <= (peer.generation ?? 1); g++) enter(peer, `b${g}`); });
    write(file, "UPDATE endpoints SET id='ep_'||native");
    for (const peer of peers) {
      if (peer.left) store.leave(`ep_${peer.native}`);
      if (peer.fenced) router.fence(`ep_${peer.native}`);
    }
    return { store, router, enter,
      add: ({ id, to, gen = 1, created = NOW, expires_at = FAR, state = 'queued', request_state = null }) => store.insert({
        id, conversation_id: 'c', in_reply_to: null, kind: request_state ? 'request' : 'notification', from_id: 'ep_sender', from_gen: 1,
        to_id: `ep_${to}`, to_gen: gen, body: `body ${id}`, hop: 0, created, expires_at, state, reason: null, turn_id: null, request_state }),
      notices: () => store.unsentNotices().map(n => [n.message_id, n.reason]),
      states: () => store.messages().map(m => [m.id, m.state, m.reason]),
      close() { store.close(); open.delete(store); } };
  };
  return { clock, mailbox };
}
/** From here on, a read of the whole queue is a failure. */
const noFullWalk = store => { store.queued = () => { throw new Error('read the whole queue'); }; };
/** Counts the reads of the whole queue, leaving them working. */
function countFullWalks(store) {
  const seen = { full: 0, heads: 0 }, { queued, queueHeads } = store;
  store.queued = () => { seen.full++; return queued.call(store); };
  store.queueHeads = () => { const rows = queueHeads.call(store); seen.heads = rows.length; return rows; };
  return seen;
}
const state = (box, id) => { const m = box.store.message(id); return [m.state, m.reason]; };

// ---- The sweep against the full walk ----

/** One random mailbox, as data: both Stores are built from it. Service recipients have an adapter without a probe, as in the
 * daemon. In a `clean` mailbox every recipient with a backlog is on Codex or Grok with current mail, unless it is fenced; two
 * more hold one message each that the walk fails, passes over or starts without a probe. In the others stale heads,
 * departures, probe-less backlogs and a missing adapter are mixed at random. */
function plan(seed) {
  const r = random(seed), clean = seed % 2 === 0, all = ['codex', 'grok', 'service'];
  const missing = clean || r.chance(1, 2) ? undefined : r.one(all);
  const peers = Array.from({ length: 7 }, (_, i) => ({ native: `r${i}`, generation: 2, harness: r.one(clean ? ['codex', 'grok'] : all),
    fenced: i > 0 && r.chance(1, 5), left: !clean && i > 0 && r.chance(1, 6) }));
  peers[0].harness = r.one(all.slice(0, 2).filter(h => h !== missing)); // one with both orders that the walk always acts on
  const stale = peer => clean ? peer.fenced && r.chance(1, 2) : r.chance(1, 4);
  // Far off, or passed between two ticks, or passed between a tick's expiry pass and its sweep (which is a millisecond later).
  const deadline = peer => r.chance(1, peer.harness === 'service' ? 2 : 8) ? NOW + 1000 * r.below(3) + (r.chance(3, 4) ? 1 : 0) : FAR;
  const rows = [];
  // An older-generation message before and after a current one; the ties in `created` leave the order to the rowid.
  const orders = clean ? [2, 2] : r.one([[1, 2, 1, 2], [2, 1, 2], [1, 1, 2, 1]]);
  orders.forEach((gen, i) => rows.push({ to: 'r0', gen, created: NOW - 10 + (i >> 1) }));
  for (let i = 0; i < 24; i++) {
    const peer = r.one(peers);
    rows.splice(rows.length - r.below(2) * r.below(4), 0, { to: peer.native, gen: stale(peer) ? 1 : 2, created: NOW - 10 + r.below(6), expires_at: deadline(peer) });
  }
  if (clean) for (const native of ['x0', 'x1']) {
    const lone = { native, generation: 2, ...r.one([{ harness: 'codex', left: true }, { harness: 'grok' }, { harness: 'pi' }, { harness: 'service' }]) };
    peers.push(lone);
    rows.splice(r.below(rows.length), 0, { to: native, gen: lone.harness === 'grok' ? 1 : 2, created: NOW - 10 + r.below(6), expires_at: deadline(lone) });
  }
  rows.forEach((row, i) => { row.id = `m${i}`; });
  // What the n-th probe of, and the n-th delivery to, each recipient does; a held one waits until after the next tick.
  const script = Object.fromEntries(peers.map(p => [p.native, {
    probe: Array.from({ length: 6 }, () => ({ answer: r.one(['idle', 'idle', 'idle', 'busy', 'gone']), hold: r.chance(1, 8) })),
    deliver: Array.from({ length: 6 }, () => ({ answer: r.one(['delivered', 'delivered', 'delivered', 'busy', 'refused', 'unknown']), hold: r.chance(1, 5) })) }]));
  // What happens between two ticks.
  const between = [1, 2].map(k => Array.from({ length: r.below(4) }, (_, i) => {
    const peer = r.one(peers), op = r.one(clean ? ['arrive', 'fence'] : ['arrive', 'arrive', 'fence', 'unfence', 'leave', 'restart']);
    return { op, peer, id: `late${k}-${i}`, old: !clean && r.chance(1, 3), created: NOW + r.below(2) };
  }));
  return { peers, rows, script, between, missing };
}
/** The planned mailbox with its adapters. `log` is every probe and delivery in the order the Router made them. */
function live(mailbox, p) {
  const box = mailbox(p.peers), log = [], counts = {};
  let gates = [];
  const step = async (e, kind, m) => {
    const n = counts[`${kind} ${e.native}`] = (counts[`${kind} ${e.native}`] ?? 0) + 1;
    const { answer, hold } = p.script[e.native][kind][(n - 1) % 6];
    log.push([kind, e.native, ...(m ? [m.id] : [])]);
    if (hold) { const gate = Promise.withResolvers(); gates.push(gate); box.held++; await gate.promise; }
    return answer;
  };
  const probe = e => step(e, 'probe'), deliver = async (e, m) => ({ state: await step(e, 'deliver', m) });
  for (const [harness, adapter] of [['codex', { probe, deliver }], ['grok', { probe, deliver }], ['service', { deliver }]])
    if (harness !== p.missing) box.router.adapters.set(harness, adapter);
  box.store.transaction(() => { for (const row of p.rows) box.add(row); });
  const change = ({ op, peer, id, old, created }) => {
    const e = box.store.endpoint(`ep_${peer.native}`);
    if (op === 'arrive') box.add({ id, to: peer.native, gen: e.generation - (old ? 1 : 0), created });
    else if (op === 'fence' || op === 'unfence') box.router[op](e.id);
    else if (op === 'leave') box.store.leave(e.id);
    else box.enter(peer, `b${e.generation + 1}`);
  };
  return Object.assign(box, { held: 0, log, change, gates: () => gates.length,
    /** Lets the first `n` held calls go on. Every wait is a microtask or a gate, so one turn then finishes all there is to do. */
    async release(n) { const now = gates.slice(0, n); gates = gates.slice(n); for (const g of now) g.resolve(); await turn(); },
    snapshot: () => ({ calls: log.map(c => c.join(' ')), notices: box.notices(), messages: box.states() }) });
}

test('sweep: three ticks over queue heads do exactly what three full walks do, on 200 random mailboxes', async t => {
  const { clock, mailbox } = setup(t);
  const seen = { heads: 0, fallback: 0, idle: 0, held: 0, calls: 0, lone: 0, freed: 0 };
  for (let seed = 1; seed <= 200; seed++) {
    clock.now = NOW;
    const p = plan(seed), sweep = live(mailbox, p), reference = live(mailbox, p), reads = countFullWalks(sweep.store);
    reference.store.queueHeads = () => reference.store.queued();
    const same = when => assert.deepEqual(sweep.snapshot(), reference.snapshot(), `seed ${seed}, ${when}`);
    const service = p.peers.filter(peer => peer.harness === 'service').map(peer => peer.native);
    const ticks = [];
    for (let n = 1; n <= 3; n++) {
      reads.full = 0;
      const held = [sweep.gates(), reference.gates()], calls = sweep.log.length;
      // As the daemon's step does: the expiry pass, then the sweep, a millisecond later.
      for (const box of [sweep, reference]) {
        clock.now = NOW + 1000 * (n - 1); box.router.expire();
        clock.now += 1; ticks.push(box.router.tick({ expire: false })); await turn();
      }
      same(`after tick ${n}`);
      // A tick with mail for one recipient or none says little: only the ones with a real backlog count.
      seen[reads.heads < 2 ? 'idle' : reads.full ? 'fallback' : 'heads']++;
      for (const [kind, native, id] of sweep.log.slice(calls)) if (kind === 'deliver' && service.includes(native)) {
        if (!reads.full) seen.lone++; // started without a probe from the heads
        const head = sweep.store.queueHead(`ep_${native}`);
        if (head && head.id !== id && head.expires_at <= clock.now) seen.freed++; // delivered in the pass that passed over the expired one
      }
      // What an earlier tick left open has now been held across this one.
      await sweep.release(held[0]); await reference.release(held[1]);
      if (n < 3) { clock.now = NOW + 1000 * n; for (const c of p.between[n - 1]) { sweep.change(c); reference.change(c); } }
    }
    for (const box of [sweep, reference]) while (box.gates()) await box.release(box.gates());
    await Promise.all(ticks);
    same('after the held deliveries ended');
    seen.held += sweep.held; seen.calls += sweep.log.length;
    sweep.close(); reference.close();
  }
  t.diagnostic(`ticks with mail for several recipients: ${seen.heads} over heads, ${seen.fallback} full walks (${seen.idle} others); ${seen.calls} adapter calls, ${seen.held} held open; `
    + `probe-less deliveries: ${seen.lone} from heads, ${seen.freed} past an expired first message`);
  assert.ok(seen.heads >= 100, `only ${seen.heads} ticks took the heads path`);
  assert.ok(seen.fallback >= 100, `only ${seen.fallback} ticks fell back to the full walk`);
  assert.ok(seen.held >= 100, `only ${seen.held} calls were held open`);
  assert.ok(seen.lone >= 20, `only ${seen.lone} probe-less deliveries started from the heads`);
  assert.ok(seen.freed >= 20, `only ${seen.freed} probe-less recipients were freed within the pass`);
});

// ---- The heads path ----

const GONE = 'endpoint gone or generation changed', BUSY = 'native busy; waiting for idle';
/** Three recipients with a backlog on adapters with a probe, in an arrival order that is neither their id order nor the
 * insertion order; and one message each for a recipient without a probe (s), without an adapter (p), departed (g) and
 * restarted since (h). */
const mixedPeers = [{ native: 'a' }, { native: 'b', harness: 'grok' }, { native: 'c' }, { native: 's', harness: 'service' },
  { native: 'p', harness: 'pi' }, { native: 'g', left: true }, { native: 'h', generation: 2 }];
const mixedRows = [{ id: 'p1', to: 'p' }, { id: 'a1', to: 'a', created: NOW + 2 }, { id: 'h1', to: 'h', gen: 1, created: NOW + 2 }, { id: 'c1', to: 'c', created: NOW + 1 },
  { id: 'b1', to: 'b', created: NOW + 1 }, { id: 'g1', to: 'g' }, { id: 's1', to: 's', created: NOW + 1 }, { id: 'c2', to: 'c', created: NOW + 1 },
  { id: 'a2', to: 'a', created: NOW + 3 }, { id: 'b2', to: 'b', created: NOW + 4 }, { id: 'c3', to: 'c', created: NOW + 5 }];
/** What one tick does with them. The probe-less delivery starts inside the walk, the others after their probes. */
const mixedCalls = ['probe c', 'probe b', 'deliver s s1', 'probe a', 'deliver c c1', 'deliver b b1', 'deliver a a1'];
const mixedNotices = [['g1', GONE], ['h1', GONE]];

/** Codex and Grok with a probe, service without, and none for Pi. `log` is their calls in order. */
function connect(box, { answer = 'idle', hold = () => undefined } = {}) {
  const log = [];
  const deliver = async (e, m) => { log.push(`deliver ${e.native} ${m.id}`); await hold(m.id); return { state: 'delivered' }; };
  const probe = async e => { log.push(`probe ${e.native}`); return answer; };
  box.router.adapters.set('codex', { probe, deliver }); box.router.adapters.set('grok', { probe, deliver }); box.router.adapters.set('service', { deliver });
  return log;
}
const fill = (box, rows) => { for (const row of rows) box.add(row); };

test('sweep: a mixed backlog starts one job per recipient in arrival order without reading the whole queue', async t => {
  const { mailbox } = setup(t);
  await t.test('idle recipients', async () => {
    const box = mailbox(mixedPeers), log = connect(box);
    fill(box, mixedRows); noFullWalk(box.store);
    await box.router.tick();
    assert.deepEqual(log, mixedCalls);
    assert.deepEqual(box.notices(), mixedNotices);
    assert.deepEqual(['s1', 'p1', 'g1', 'h1'].map(id => state(box, id)), [['delivered', null], ['queued', null], ['failed', GONE], ['failed', GONE]]);
    assert.deepEqual(box.store.queueHeads().map(m => m.id), ['p1', 'c2', 'a2', 'b2'], 'the rest waits for the next tick');
    log.length = 0;
    await box.router.tick();
    assert.deepEqual(log, ['probe c', 'probe a', 'probe b', 'deliver c c2', 'deliver a a2', 'deliver b b2']);
  });
  await t.test('busy recipients', async () => {
    const box = mailbox(mixedPeers), log = connect(box, { answer: 'busy' });
    fill(box, mixedRows); noFullWalk(box.store);
    for (let tick = 0; tick < 2; tick++) {
      log.length = 0;
      await box.router.tick();
      assert.deepEqual(log, tick ? ['probe c', 'probe b', 'probe a'] : ['probe c', 'probe b', 'deliver s s1', 'probe a']);
      assert.deepEqual(['a1', 'b1', 'c1', 'a2', 'c2', 'p1'].map(id => state(box, id)), [['queued', BUSY], ['queued', BUSY], ['queued', BUSY], ['queued', null], ['queued', null], ['queued', null]]);
      assert.deepEqual(box.notices(), mixedNotices);
    }
  });
});

test('sweep: what a fenced recipient, or one being delivered to, holds needs no full walk and is left alone', async t => {
  const { mailbox } = setup(t);
  const others = [{ native: 'd', generation: 2 }, { native: 'e', harness: 'service' }];
  const behind = [{ id: 'd2', to: 'd', gen: 1 }, { id: 'd3', to: 'd', gen: 1 }, { id: 'd4', to: 'd', gen: 2 }, { id: 'e2', to: 'e' }, { id: 'e3', to: 'e' }];
  const untouched = box => { for (const { id } of behind) assert.deepEqual(state(box, id), ['queued', null], id); };
  await t.test('fenced', async () => {
    const box = mailbox([...mixedPeers, ...others.map(peer => ({ ...peer, fenced: true })), { native: 'f', left: true, fenced: true }]), log = connect(box);
    fill(box, [...behind, { id: 'f1', to: 'f' }, { id: 'f2', to: 'f' }, ...mixedRows]); noFullWalk(box.store);
    await box.router.tick();
    assert.deepEqual(log, mixedCalls);
    assert.deepEqual(box.notices(), mixedNotices);
    untouched(box); assert.deepEqual([state(box, 'f1'), state(box, 'f2')], [['queued', null], ['queued', null]]);
  });
  await t.test('being delivered to', async () => {
    const gate = Promise.withResolvers();
    const box = mailbox([...mixedPeers, ...others]), log = connect(box, { hold: id => ['d1', 'e1'].includes(id) ? gate.promise : undefined });
    fill(box, [{ id: 'd1', to: 'd', gen: 2 }, { id: 'e1', to: 'e' }]);
    const { queued } = box.store;
    noFullWalk(box.store);
    const first = box.router.tick(); await turn();
    assert.deepEqual(log, ['probe d', 'deliver e e1', 'deliver d d1']);
    log.length = 0;
    fill(box, [...behind, ...mixedRows]);
    await box.router.tick();
    assert.deepEqual(log, mixedCalls);
    assert.deepEqual(box.notices(), mixedNotices);
    untouched(box);
    gate.resolve(); await first;
    // Free again: the next tick acts on them, and has to look past the first one.
    box.store.queued = queued;
    const reads = countFullWalks(box.store);
    await box.router.tick();
    assert.equal(reads.full, 1);
    assert.deepEqual(behind.map(({ id }) => state(box, id)), [['failed', GONE], ['failed', GONE], ['delivered', null], ['delivered', null], ['queued', null]]);
  });
});

// ---- The fallback ----

/** The mixed backlog, which needs no full walk, and one recipient that does. */
async function fallback(mailbox, peer, rows) {
  const box = mailbox([...mixedPeers, peer]), log = connect(box);
  fill(box, [...rows, ...mixedRows]);
  const reads = countFullWalks(box.store);
  await box.router.tick();
  assert.equal(reads.full, 1, 'this recipient makes the tick a full walk');
  return { box, log, states: rows.map(({ id }) => state(box, id)) };
}

test('sweep: one tick fails a stale head and delivers the newer current message behind it', async t => {
  const { mailbox } = setup(t);
  const { box, log, states } = await fallback(mailbox, { native: 'd', generation: 2 }, [{ id: 'd1', to: 'd', gen: 1 }, { id: 'd2', to: 'd', gen: 2, created: NOW + 1 }, { id: 'd3', to: 'd', gen: 2, created: NOW + 1 }]);
  assert.deepEqual(states, [['failed', GONE], ['delivered', null], ['queued', null]], 'and still starts one job for it');
  assert.deepEqual(box.notices(), [['d1', GONE], ...mixedNotices]);
  assert.deepEqual(log.filter(l => l.startsWith('deliver')), ['deliver s s1', 'deliver d d2', 'deliver c c1', 'deliver b b1', 'deliver a a1']);
});

test('sweep: one tick fails every message to a departed recipient, in arrival order', async t => {
  const { mailbox } = setup(t);
  const { box, log, states } = await fallback(mailbox, { native: 'd', left: true }, [{ id: 'd1', to: 'd' }, { id: 'd2', to: 'd', created: NOW + 9 }]);
  assert.deepEqual(states, [['failed', GONE], ['failed', GONE]]);
  assert.deepEqual(box.notices(), [['d1', GONE], ...mixedNotices, ['d2', GONE]]);
  assert.deepEqual(log, mixedCalls);
});

test('sweep: a joined recipient without an adapter keeps its mail, and the walk still looks past its head', async t => {
  const { mailbox } = setup(t);
  const { log, states } = await fallback(mailbox, { native: 'd', harness: 'pi', generation: 2 }, [{ id: 'd1', to: 'd', gen: 2 }, { id: 'd2', to: 'd', gen: 1 }, { id: 'd3', to: 'd', gen: 2, created: NOW + 9 }]);
  assert.deepEqual(states, [['queued', null], ['failed', GONE], ['queued', null]]);
  assert.deepEqual(log, mixedCalls);
});

test('sweep: a probe-less recipient whose first message expires after the expiry pass gets its second one in the same tick', async t => {
  const { clock, mailbox } = setup(t);
  const run = async (rows, reference) => {
    clock.now = NOW;
    const box = mailbox([{ native: 's', harness: 'service' }, { native: 'a' }]), log = connect(box);
    fill(box, [...rows, { id: 'a1', to: 'a' }, { id: 'a2', to: 'a' }]);
    if (reference) box.store.queueHeads = () => box.store.queued();
    const reads = reference ? undefined : countFullWalks(box.store);
    box.router.expire();
    clock.now += 1;
    await box.router.tick({ expire: false });
    return { full: reads?.full, log, states: box.states(), notices: box.notices() };
  };
  const first = { id: 's1', to: 's', expires_at: NOW + 1 }, rest = [['a1', 'delivered', null], ['a2', 'queued', null]];
  const two = await run([first, { id: 's2', to: 's' }]), walk = await run([first, { id: 's2', to: 's' }], true);
  assert.deepEqual(two, { full: 1, log: ['deliver s s2', 'probe a', 'deliver a a1'], states: [['s1', 'queued', null], ['s2', 'delivered', null], ...rest], notices: [] });
  assert.deepEqual({ ...two, full: undefined }, walk);
  // Alone, there is nothing behind it to look for.
  const one = await run([first]);
  assert.deepEqual(one, { full: 0, log: ['probe a', 'deliver a a1'], states: [['s1', 'queued', null], ...rest], notices: [] });
  assert.deepEqual({ ...one, full: undefined }, await run([first], true));
});

test('sweep: the shipped adapters keep what it relies on: an async probe, or none', () => {
  // An async function cannot throw synchronously. That it changes no endpoint before its first await is for review to see.
  for (const Adapter of [Codex, Grok]) assert.equal(Adapter.prototype.probe.constructor.name, 'AsyncFunction', Adapter.name);
  assert.equal('probe' in Peers.prototype, false, 'Claude and Pi deliveries start without a probe');
});

// ---- Expiry ----

const deadlines = box => box.store.messages().map(m => [m.id, m.state, m.reason, m.request_state, m.expires_at]);

test('expiry: the narrow rows expire, extend and leave exactly what whole messages did, on 100 random mailboxes', t => {
  const { clock, mailbox } = setup(t);
  const seen = { expired: 0, extended: 0, unanswered: 0, submitting: 0, left: 0 };
  for (let seed = 1; seed <= 100; seed++) {
    const r = random(seed * 7919);
    const peers = Array.from({ length: 5 }, (_, i) => ({ native: `r${i}`, generation: 2, activity: r.one(['busy', 'busy', 'idle', 'unknown']), left: r.chance(1, 6) }));
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, to: r.one(peers).native, gen: r.chance(1, 5) ? 1 : 2, created: NOW - r.below(4),
      expires_at: NOW + r.one([-5000, -1, -1, 0, 0, 1, 1, 2, 5000]), state: r.one(['queued', 'queued', 'queued', 'delivered', 'failed', 'unknown']),
      request_state: r.one([null, 'open', 'open', 'answered', 'unanswered']), submitting: r.chance(1, 4) }));
    clock.now = NOW;
    const [narrow, whole] = [0, 1].map(() => {
      const box = mailbox(peers);
      box.store.transaction(() => { for (const row of rows) { box.add(row); if (row.submitting) box.store.beginSubmission(row.id); } });
      return box;
    });
    whole.store.expiryRows = () => whole.store.live();
    assert.deepEqual(deadlines(narrow), deadlines(whole), `seed ${seed}, as built`);
    // Three passes a millisecond apart; on odd seeds the clock also moves by one with every reading, the same for both.
    for (let pass = 0; pass < 3; pass++) {
      const start = deadlines(narrow);
      for (const box of [narrow, whole]) {
        clock.now = NOW + pass; clock.step = seed % 2;
        box.store.transaction(() => box.router.expire()); // one commit instead of one per row
      }
      clock.step = 0;
      const end = deadlines(narrow);
      assert.deepEqual(end, deadlines(whole), `seed ${seed}, pass ${pass}`);
      assert.deepEqual(narrow.notices(), whole.notices(), `seed ${seed}, pass ${pass}`);
      end.forEach(([id, now, reason, request, until], i) => {
        const [, was, , asked, deadline] = start[i];
        if (was === 'queued' && now === 'failed') { assert.equal(reason, 'expired'); seen.expired++; }
        else if (was === 'queued' && until > deadline) seen.extended++;
        else if (was === 'queued') seen.left++;
        if (asked === 'open' && request === 'unanswered') seen.unanswered++;
        if (asked === 'open' && request === 'open' && deadline <= NOW && narrow.store.inFlight(id)) seen.submitting++;
      });
    }
    narrow.close(); whole.close();
  }
  t.diagnostic(`rows over all passes: ${JSON.stringify(seen)}`);
  for (const [what, n] of Object.entries(seen)) assert.ok(n >= 50, `the mailboxes cover ${what}: ${n}`);
});

test('expiry: acts on each row past its deadline and no other, without reading whole messages', t => {
  const { mailbox } = setup(t), box = mailbox([{ native: 'a' }, { native: 'b', activity: 'busy' }]);
  for (const row of [{ id: 'past', to: 'a', expires_at: NOW - 1 }, { id: 'now', to: 'a', expires_at: NOW, request_state: 'open' }, { id: 'next', to: 'a', expires_at: NOW + 1 },
    { id: 'busy', to: 'b', expires_at: NOW }, { id: 'asked', to: 'a', expires_at: NOW, state: 'delivered', request_state: 'open' },
    { id: 'asked-next', to: 'a', expires_at: NOW + 1, state: 'delivered', request_state: 'open' },
    { id: 'submitting', to: 'a', expires_at: NOW, request_state: 'open' }, { id: 'done', to: 'a', expires_at: NOW - 1, state: 'delivered' }]) box.add(row);
  box.store.beginSubmission('submitting');
  box.store.live = () => { throw new Error('read whole messages'); };
  box.router.expire();
  assert.deepEqual(deadlines(box), [
    ['past', 'failed', 'expired', null, NOW - 1], ['now', 'failed', 'expired', 'unanswered', NOW], ['next', 'queued', null, null, NOW + 1],
    ['busy', 'queued', null, null, NOW + box.router.limits.ttl], ['asked', 'delivered', null, 'unanswered', NOW],
    ['asked-next', 'delivered', null, 'open', NOW + 1], ['submitting', 'unknown', 'native submission pending', 'open', NOW], ['done', 'delivered', null, null, NOW - 1]]);
  assert.deepEqual(box.notices(), [['past', 'expired before delivery'], ['now', 'expired before delivery'], ['now', 'request expired unanswered'], ['asked', 'request expired unanswered']]);
});

test('expiry: a deadline crossed while the pass reads its rows, or while it works on an earlier row, is seen on that pass', t => {
  const { clock, mailbox } = setup(t), box = mailbox([{ native: 'a' }]);
  box.add({ id: 'reading', to: 'a', expires_at: NOW + 1 }); box.add({ id: 'working', to: 'a', expires_at: NOW + 6 }); box.add({ id: 'later', to: 'a', expires_at: NOW + 7 });
  const { expiryRows, failMessage } = box.store;
  box.store.expiryRows = () => { const rows = expiryRows.call(box.store); clock.now = NOW + 1; return rows; };
  box.store.failMessage = (...args) => { failMessage.apply(box.store, args); clock.now = NOW + 6; };
  box.router.expire();
  assert.deepEqual(['reading', 'working', 'later'].map(id => state(box, id)), [['failed', 'expired'], ['failed', 'expired'], ['queued', null]]);
});
