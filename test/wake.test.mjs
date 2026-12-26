// Owner: the router's wake. A newly accepted message to a Codex or Grok recipient starts delivery on the next event-loop
// turn, without waiting for a tick, and only the daemon's default cadence turns that on.
// Credible failures: an older queued message bypassed; a message the recipient already read delivered again; a busy
// recipient probed twice or steered by a wake; a submission after shutdown began or while the mailbox is paused; a wake
// in a daemon or router whose caller owns the cadence; an answer lost because the adapters were not flushed first; a
// failed wake that becomes an unhandled rejection (node:test fails the test on one); a head lookup that scans the history.
// Adapters are stand-ins, except the real Codex adapter behind a stand-in tunnel where its answers matter. No wall-clock
// thresholds: order comes from event-loop turns, counters and settle(). A daemon's interval is a mocked timer.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setImmediate as macrotask } from 'node:timers/promises';
import { Store, READS } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Codex } from '../dist/codex.js';
import { Grok } from '../dist/grok.js';
import { startDaemon } from '../dist/daemon.js';
import { call } from '../dist/ipc.js';
import { read } from './sqlite.mjs';

const BUSY = 'native busy; waiting for idle';

/** A stand-in adapter. `log` holds every call in order; `readiness` is the probe's answer; `hold(name)` blocks the next
 * probe or delivery until its `release()`. */
function standIn(log = []) {
  const held = {};
  const enter = async name => { const h = held[name]; delete held[name]; if (h) { h.entered = true; await h.promise; } };
  return {
    log, readiness: 'idle', steerable: false,
    hold(name) {
      const { promise, resolve: open } = Promise.withResolvers();
      return held[name] = { promise, entered: false, release: open };
    },
    async probe(e) { log.push(`probe ${e.name}`); await enter('probe'); return this.readiness; },
    async deliver(e, m) { log.push(`deliver ${m.body}`); await enter('deliver'); return { state: 'delivered', turn: `turn of ${m.body}` }; },
    canSteer() { return this.steerable; },
    async steer(e, m) { log.push(`steer ${m.body}`); return { state: 'delivered', turn: 'running turn' }; },
  };
}
const endpoint = (store, name, harness) =>
  store.join({ native: name, name, harness, cwd: '/', binding: name, seen: Date.now(), activity: 'idle' });

/** A router with the wake hook, one stand-in shared by every harness, a Claude sender and a Codex recipient. */
function setup(t, build = (store, log) => new Router(store, undefined, () => log.push('flush'))) {
  const dir = mkdtempSync(join(tmpdir(), 'al-wake-')), file = join(dir, 'mail.sqlite');
  const store = new Store(file), log = [], adapter = standIn(log), router = build(store, log);
  t.after(() => { router.stopWakeups(); store.close(); rmSync(dir, { recursive: true }); });
  for (const harness of ['codex', 'grok', 'claude', 'pi', 'service']) router.adapters.set(harness, adapter);
  const from = endpoint(store, 'sender', 'claude'), to = endpoint(store, 'target', 'codex');
  const send = (body, { target = to, kind = 'notification', key = body } = {}) => router.send(from.id, key, { to: target.id, kind, body }).id;
  const attempts = id => store.trace(id).attempts.map(a => a.outcome);
  /** The next event-loop turn, where a scheduled wake runs, and then every delivery it started. */
  const turn = async () => { await macrotask(); await router.settle(); };
  const state = id => { const m = store.message(id); return [m.state, m.reason]; };
  /** One tick, and what the adapter saw of it. */
  const tick = async () => { const start = log.length; await router.tick(); return log.slice(start); };
  return { file, store, router, adapter, log, from, to, send, attempts, turn, tick, state };
}

for (const harness of ['codex', 'grok']) {
  test(`at once: a send to an idle ${harness} recipient is delivered on the next turn, after the flush, without a tick`, async t => {
    const f = setup(t), target = endpoint(f.store, 'other', harness);
    const id = f.send('hello', { target });
    assert.deepEqual(f.log, [], 'nothing runs inside send()');
    await f.turn();
    assert.deepEqual(f.log, ['flush', 'probe other', 'deliver hello']);
    assert.deepEqual(f.state(id), ['delivered', null]);
    assert.deepEqual(f.attempts(id), ['delivered']);
    await f.turn();
    assert.equal(f.log.length, 3, 'one wake, then nothing');
  });
}

test('at once: a reply, and a message that arrives through a stub, are woken like a send', async t => {
  const f = setup(t);
  const request = f.router.send(f.to.id, 'ask', { to: f.from.id, kind: 'request', body: 'question' }).id;
  const answer = f.router.reply(f.from.id, 'answer', request, 'answer').id;
  await f.turn();
  assert.deepEqual(f.log, ['flush', 'probe target', 'deliver answer']);
  assert.deepEqual(f.state(answer), ['delivered', null]);
  assert.deepEqual(f.attempts(answer), ['delivered']);
  assert.equal(f.store.message(request).state, 'queued', 'the Claude recipient waits for a tick');
  const inbound = f.router.inbound(f.from, f.to, 'peer:1', 'from a stub').id;
  await f.turn();
  assert.deepEqual(f.state(inbound), ['delivered', null]);
  assert.deepEqual(f.attempts(inbound), ['delivered']);
});

test('order: a send behind an older queued message is not probed or delivered by its wake', async t => {
  const f = setup(t);
  f.adapter.readiness = 'busy';
  const older = f.send('older'); await f.turn();
  assert.deepEqual(f.state(older), ['queued', BUSY]);
  f.adapter.readiness = 'idle'; f.log.length = 0;
  const newer = f.send('newer'); await f.turn();
  assert.deepEqual(f.log, ['flush']);
  assert.deepEqual([f.state(older), f.state(newer)], [['queued', BUSY], ['queued', null]]);
  assert.deepEqual(await f.tick(), ['probe target', 'deliver older']);
  assert.deepEqual(await f.tick(), ['probe target', 'deliver newer']);
  assert.deepEqual([f.attempts(older), f.attempts(newer)], [['delivered'], ['delivered']]);
});

test('one wake: several sends in one turn probe each recipient once and deliver each head', async t => {
  const f = setup(t), other = endpoint(f.store, 'other', 'grok');
  const a = f.send('a'), b = f.send('b'), c = f.send('c', { target: other });
  await f.turn();
  assert.deepEqual(f.log.filter(l => l === 'flush'), ['flush'], 'one wake');
  assert.deepEqual(f.log.filter(l => l.startsWith('probe')), ['probe target', 'probe other']);
  assert.deepEqual(f.log.filter(l => l.startsWith('deliver')), ['deliver a', 'deliver c']);
  assert.deepEqual([a, b, c].map(id => f.store.message(id).state), ['delivered', 'queued', 'delivered']);
  await f.turn();
  assert.equal(f.store.message(b).state, 'queued', 'the second waits for a tick');
  assert.deepEqual(await f.tick(), ['probe target', 'deliver b']);
});

test('busy: a wake submits nothing and never steers, even when the adapter could; the next tick steers', async t => {
  const f = setup(t);
  f.adapter.readiness = 'busy'; f.adapter.steerable = true;
  const id = f.send('hello');
  await f.turn(); await f.turn();
  assert.deepEqual(f.log, ['flush', 'probe target']);
  assert.deepEqual(f.state(id), ['queued', BUSY]);
  assert.deepEqual(f.attempts(id), []);
  assert.deepEqual(await f.tick(), ['probe target', 'steer hello']);
  assert.deepEqual(f.state(id), ['delivered', null]);
});

test('replacement head: when the first message is read before the wake, the one accepted after it is delivered', async t => {
  await t.test('sent after the read', async t => {
    const f = setup(t);
    const a = f.send('a'); assert.deepEqual(f.router.inbox(f.to.id, 'read').messages.map(m => m.id), [a]);
    const b = f.send('b');
    await f.turn();
    assert.deepEqual(f.log, ['flush', 'probe target', 'deliver b']);
    assert.deepEqual([f.attempts(a), f.attempts(b)], [['inbox'], ['delivered']]);
  });
  await t.test('sent before the read', async t => {
    const f = setup(t);
    const a = f.send('a'), b = f.send('b');
    assert.deepEqual(f.router.inbox(f.to.id, 'read', 1).messages.map(m => m.id), [a]);
    await f.turn();
    assert.deepEqual(f.log, ['flush', 'probe target', 'deliver b']);
    assert.deepEqual([f.attempts(a), f.attempts(b)], [['inbox'], ['delivered']]);
  });
  await t.test('a head left over from an earlier wake is not delivered', async t => {
    const f = setup(t);
    f.adapter.readiness = 'busy';
    const a = f.send('a'), b = f.send('b'); await f.turn();
    f.adapter.readiness = 'idle'; f.log.length = 0;
    const c = f.send('c');
    assert.deepEqual(f.router.inbox(f.to.id, 'read', 1).messages.map(m => m.id), [a]);
    await f.turn();
    assert.deepEqual(f.log, ['flush'], 'b is the head, and it was accepted before the earlier wake');
    assert.deepEqual([b, c].map(id => f.store.message(id).state), ['queued', 'queued']);
  });
});

test('not woken: a claude, pi or service recipient schedules nothing and is delivered by a tick', async t => {
  const f = setup(t);
  for (const harness of ['claude', 'pi', 'service']) {
    const id = f.send(`to ${harness}`, { target: endpoint(f.store, harness, harness) });
    await f.turn();
    assert.deepEqual(f.log, [], harness);
    assert.deepEqual(f.state(id), ['queued', null], harness);
    assert.deepEqual(await f.tick(), [`probe ${harness}`, `deliver to ${harness}`]);
    f.log.length = 0;
  }
});

test('not woken: a replayed invocation returns the first acceptance and schedules nothing', async t => {
  const f = setup(t);
  f.adapter.readiness = 'busy'; // still queued at the replay, so a wake for it would probe again
  const id = f.send('hello', { key: 'same' }); await f.turn();
  assert.deepEqual(f.log, ['flush', 'probe target']);
  assert.equal(f.send('hello', { key: 'same' }), id);
  await f.turn();
  assert.deepEqual(f.log, ['flush', 'probe target']);
  assert.equal(f.store.messages().length, 1);
});

test('not woken: a send that is refused schedules nothing', async t => {
  const f = setup(t);
  assert.throws(() => f.send('x'.repeat(17 * 1024), { key: 'too long' }), /at most 16 KiB/);
  await f.turn();
  assert.deepEqual(f.log, []);
});

test('not woken: a mailbox paused when the wake runs', async t => {
  const f = setup(t);
  const id = f.send('hello'); f.store.pause(true);
  await f.turn();
  assert.deepEqual(f.log, []); assert.deepEqual(f.state(id), ['queued', null]);
  f.store.pause(false); await f.turn();
  assert.deepEqual(f.log, [], 'resuming does not bring the wake back');
  assert.deepEqual(await f.tick(), ['probe target', 'deliver hello']);
});

test('not woken: a fenced recipient', async t => {
  const f = setup(t);
  f.router.fence(f.to.id);
  const id = f.send('hello'); await f.turn();
  assert.deepEqual(f.log, ['flush']); assert.deepEqual(f.state(id), ['queued', null]);
  f.router.unfence(f.to.id);
  assert.deepEqual(await f.tick(), ['probe target', 'deliver hello']);
});

test('not woken: a recipient that is already being delivered to', async t => {
  const f = setup(t);
  const held = f.adapter.hold('deliver');
  const a = f.send('a'); await macrotask();
  assert.equal(held.entered, true, 'precondition: the first delivery is in flight');
  const b = f.send('b'); await macrotask();
  assert.deepEqual(f.log, ['flush', 'probe target', 'deliver a', 'flush']);
  held.release(); await f.turn();
  assert.deepEqual([a, b].map(id => f.store.message(id).state), ['delivered', 'queued']);
  assert.deepEqual(await f.tick(), ['probe target', 'deliver b']);
});

test('not woken: a head message that has expired', async t => {
  const f = setup(t);
  const id = f.send('hello'); f.store.patch(id, { expires_at: Date.now() - 1 });
  await f.turn();
  assert.deepEqual(f.log, ['flush']);
  assert.deepEqual(f.state(id), ['queued', null], 'expiry stays with the tick');
  assert.deepEqual(await f.tick(), []);
  assert.deepEqual(f.state(id), ['failed', 'expired']);
});

test('explicit cadence: a router without the hook schedules nothing', async t => {
  const f = setup(t, store => new Router(store, { pair: 20, window: 600_000, hop: 6, ttl: 600_000 }));
  const scheduled = t.mock.method(globalThis, 'setImmediate');
  const id = f.send('hello');
  assert.equal(scheduled.mock.callCount(), 0);
  await f.turn();
  assert.deepEqual(f.log, []); assert.deepEqual(f.state(id), ['queued', null]);
  assert.deepEqual(await f.tick(), ['probe target', 'deliver hello']);
});

test('a tick supersedes a pending wake: a recipient it handled is not probed again', async t => {
  const f = setup(t), other = endpoint(f.store, 'other', 'grok');
  f.adapter.readiness = 'busy'; // the message stays the head after the tick, so a wake for it would probe again
  const id = f.send('hello');
  await f.router.tick();
  assert.deepEqual(f.log, ['probe target'], 'precondition: the wake has not run yet');
  const later = f.send('later', { target: other });
  await f.turn();
  assert.deepEqual(f.log.filter(l => l.startsWith('probe')), ['probe target', 'probe other'], 'only a message sent after the tick is woken');
  assert.deepEqual([f.state(id), f.state(later)], [['queued', BUSY], ['queued', BUSY]]);
  f.adapter.readiness = 'idle'; f.log.length = 0;
  const once = f.send('once', { target: endpoint(f.store, 'third', 'codex') });
  await f.router.tick(); await f.turn();
  assert.deepEqual(f.log.filter(l => l === 'probe third' || l === 'deliver once'), ['probe third', 'deliver once']);
  assert.deepEqual(f.attempts(once), ['delivered']);
});

test('inbox race: a message read while its wake\'s probe is in flight is not delivered again', async t => {
  const f = setup(t), held = f.adapter.hold('probe');
  const id = f.send('hello'); await macrotask();
  assert.equal(held.entered, true, 'precondition: the probe is in flight');
  assert.deepEqual(f.router.inbox(f.to.id, 'read').messages.map(m => m.id), [id]);
  held.release(); await f.turn();
  assert.deepEqual(f.state(id), ['delivered', 'read via inbox']);
  assert.deepEqual(f.attempts(id), ['inbox']);
  assert.deepEqual(f.log, ['flush', 'probe target']);
});

test('shutdown: stopWakeups() drops a pending wake, and a later send schedules none', async t => {
  const f = setup(t);
  const id = f.send('hello'); f.router.stopWakeups();
  await f.turn();
  const later = f.send('later'); await f.turn();
  assert.deepEqual(f.log, []);
  assert.deepEqual([f.state(id), f.state(later)], [['queued', null], ['queued', null]]);
});

// `gone` is what a real adapter's probe says once close() has cut its connection.
for (const readiness of ['idle', 'busy', 'gone']) {
  test(`shutdown: a wake whose probe answers ${readiness} after stopWakeups() submits nothing and leaves the message queued`, async t => {
    const f = setup(t), held = f.adapter.hold('probe');
    f.adapter.readiness = readiness; f.adapter.steerable = true;
    const id = f.send('hello'); await macrotask();
    assert.equal(held.entered, true, 'precondition: the probe is in flight');
    f.router.stopWakeups();
    held.release(); await f.turn();
    assert.deepEqual(f.log, ['flush', 'probe target']);
    assert.deepEqual(f.state(id), ['queued', null]);
    assert.deepEqual(f.attempts(id), []);
    assert.deepEqual(f.store.noticesFor(id), []);
  });
}

for (const readiness of ['idle', 'busy', 'gone']) {
  test(`pause: a wake whose probe answers ${readiness} after the mailbox was paused submits nothing and leaves the message queued`, async t => {
    const f = setup(t), held = f.adapter.hold('probe');
    f.adapter.readiness = readiness; f.adapter.steerable = true;
    const id = f.send('hello'); await macrotask();
    assert.equal(held.entered, true, 'precondition: the probe is in flight');
    f.store.pause(true);
    held.release(); await f.turn();
    assert.deepEqual(f.log, ['flush', 'probe target']);
    assert.deepEqual(f.state(id), ['queued', null]);
    assert.deepEqual(f.attempts(id), []);
    assert.deepEqual(f.store.noticesFor(id), []);
  });
}

test('shutdown: a delivery started by a tick still completes after stopWakeups()', async t => {
  const f = setup(t), held = f.adapter.hold('probe');
  const id = f.send('hello'); const ticking = f.router.tick();
  f.router.stopWakeups(); held.release(); await ticking;
  assert.deepEqual(f.state(id), ['delivered', null]);
});

test('failure: a rejected wake is logged once and later messages are still delivered', async t => {
  await t.test('the flush throws', async t => {
    const f = setup(t, store => new Router(store, undefined, () => { throw new Error('flush failed'); }));
    const logged = t.mock.method(console, 'error', () => {});
    const id = f.send('hello'); await f.turn(); await macrotask();
    assert.deepEqual(logged.mock.calls.map(c => c.arguments), [['Error: flush failed']]);
    assert.deepEqual(f.state(id), ['queued', null]);
    assert.deepEqual(await f.tick(), ['probe target', 'deliver hello']);
  });
  await t.test('the adapter\'s deliver() rejects', async t => {
    const f = setup(t);
    const logged = t.mock.method(console, 'error', () => {});
    const deliver = t.mock.method(f.adapter, 'deliver', async () => { throw new Error('connection lost'); });
    const id = f.send('hello'); await f.turn(); await macrotask();
    assert.equal(logged.mock.callCount(), 1);
    const [line] = logged.mock.calls[0].arguments;
    assert.ok(line.includes(id) && line.includes('connection lost'), line);
    assert.deepEqual(f.state(id), ['unknown', 'Error: connection lost']);
    assert.deepEqual(f.attempts(id), ['unknown']);
    await f.tick();
    assert.equal(deliver.mock.callCount(), 1, 'an uncertain submission is not retried');
    // The same rejection in a tick's delivery is recorded and not logged, as before wakes.
    const ticked = f.send('ticked'); await f.tick(); await f.turn();
    assert.deepEqual(f.state(ticked), ['unknown', 'Error: connection lost']);
    assert.equal(logged.mock.callCount(), 1);
  });
  await t.test('the outcome of a delivery cannot be written', async t => {
    const f = setup(t);
    const logged = t.mock.method(console, 'error', () => {});
    const finish = t.mock.method(f.store, 'finishSubmission', () => { throw new Error('disk full'); });
    const lost = f.send('lost'); await macrotask(); await macrotask();
    assert.deepEqual(logged.mock.calls.map(c => c.arguments), [['Error: disk full']]);
    assert.equal(f.store.message(lost).state, 'unknown', 'the recorded intent stands; it is not sent again');
    finish.mock.restore();
    const next = f.send('next'); await f.turn();
    assert.deepEqual(f.state(next), ['delivered', null], 'the recipient is not left marked as being delivered to');
  });
});

/** The real Codex adapter behind a stand-in tunnel that answers every RPC without I/O, with its flush() as the wake hook.
 * `onRead` and `onStart` run once, inside the next thread/read or turn/start and before its answer. */
function codexSetup(t, senderHarness = 'claude') {
  let codex;
  const f = setup(t, store => new Router(store, undefined, () => codex.flush()));
  codex = new Codex(f.store, f.router, '/unused/proxy.sock', '/unused/up.sock');
  const from = endpoint(f.store, 'asker', senderHarness), native = 'target';
  // Only the recipient behind the tunnel uses the real adapter; an asker on Codex or Grok keeps the stand-in.
  f.router.adapters.set('codex', codex);
  let turns = 0;
  const hooks = { onRead: undefined, onStart: undefined };
  const once = hook => { const run = hooks[hook]; hooks[hook] = undefined; return run; };
  const tunnel = { current: native, alive: true, async call(method) {
    if (method === 'thread/read') { once('onRead')?.(); return { thread: { id: native, status: { type: 'idle' } } }; }
    assert.equal(method, 'turn/start');
    const turn = `turn-${++turns}`;
    codex.event(tunnel, { method: 'turn/started', params: { threadId: native, turn: { id: turn } } });
    once('onStart')?.(turn);
    return { turn: { id: turn } };
  } };
  codex.tunnels.add(tunnel);
  const finish = (turn, text) => {
    codex.event(tunnel, { method: 'item/completed', params: { threadId: native, turnId: turn, item: { type: 'agentMessage', phase: 'final_answer', text } } });
    codex.event(tunnel, { method: 'turn/completed', params: { threadId: native, turn: { id: turn, status: 'completed' } } });
  };
  const send = (body, kind) => f.router.send(from.id, body, { to: f.to.id, kind, body }).id;
  const replies = id => f.store.messages().filter(m => m.in_reply_to === id);
  /** Sends a request and lets its wake deliver it. */
  const request = async () => {
    const id = send('request', 'request'); await f.turn();
    const m = f.store.message(id); assert.equal(m.state, 'delivered', 'precondition: a wake delivered the request');
    return { id, turn: m.turn_id };
  };
  /** The next message was delivered by its own turn, and the request has exactly one answer. */
  const settled = async (r, next) => {
    await f.turn(); await f.turn(); codex.flush();
    assert.equal(f.store.message(r.id).request_state, 'answered');
    assert.deepEqual(replies(r.id).map(m => m.body), ['the answer']);
    const m = f.store.message(next);
    assert.equal(m.state, 'delivered'); assert.ok(m.turn_id); assert.notEqual(m.turn_id, r.turn);
    assert.deepEqual(f.attempts(next), ['delivered']);
  };
  return { ...f, codex, hooks, finish, send, replies, request, settled };
}

test('flush first: a Codex answer that is complete when the wake starts is forwarded before the next message is probed', async t => {
  const f = codexSetup(t), r = await f.request();
  const next = f.send('next', 'notification');
  f.finish(r.turn, 'the answer'); // its own deferred flush is behind the wake in the same turn
  let atProbe;
  f.hooks.onRead = () => { atProbe = f.store.message(r.id).request_state; };
  await f.settled(r, next);
  assert.equal(atProbe, 'answered');
});

test('flush first: an answer forwarded by a wake\'s flush to a Grok asker is delivered by a wake of its own', async t => {
  const f = codexSetup(t, 'grok'), r = await f.request();
  const next = f.send('next', 'notification');
  f.finish(r.turn, 'the answer');
  await f.settled(r, next);
  const [answer] = f.replies(r.id);
  assert.deepEqual(f.state(answer.id), ['delivered', null]);
  assert.deepEqual(f.log, ['probe asker', 'deliver the answer']);
});

test('woken Codex deliveries: a turn that completes during the next message\'s probe keeps its answer', async t => {
  const f = codexSetup(t), r = await f.request();
  const next = f.send('next', 'notification');
  f.hooks.onRead = () => f.finish(r.turn, 'the answer');
  await f.settled(r, next);
});

test('woken Codex deliveries: a turn that completes before its turn/start is acknowledged keeps its answer', async t => {
  const f = codexSetup(t);
  f.hooks.onStart = turn => f.finish(turn, 'the answer');
  const r = await f.request();
  const next = f.send('next', 'notification');
  await f.settled(r, next);
});

/** A daemon under .build/runtime whose interval only runs when the test advances it. Short names: a unix socket path is
 * capped at 104 bytes. */
async function daemon(t, settings, config = { codex: false, peers: false, grok: false }) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/wk-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config));
  t.mock.timers.enable({ apis: ['setInterval'] });
  let d;
  t.after(async () => { await d?.close(); rmSync(dir, { recursive: true, force: true }); });
  d = await startDaemon({ state: dir, ...settings });
  const adapter = standIn(); d.router.adapters.set('codex', adapter);
  const from = endpoint(d.store, 'sender', 'codex'), to = endpoint(d.store, 'target', 'codex');
  /** A send through the daemon's own socket, as the sender's MCP server makes it. */
  const send = async body => (await call(d.settings.socket, { method: 'tool', tool: 'send', args: { to: to.id, kind: 'notification', body },
    meta: { 'x-codex-turn-metadata': { thread_id: from.native }, callId: body } })).id;
  const turn = async () => { await macrotask(); await d.router.settle(); };
  return { d, dir, adapter, from, to, send, turn };
}

test('daemon: at the default cadence a send is delivered without a step', async t => {
  const { d, adapter, send, turn } = await daemon(t, {});
  const id = await send('hello'); await turn();
  assert.deepEqual(adapter.log, ['probe target', 'deliver hello']);
  assert.equal(d.store.message(id).state, 'delivered');
  assert.equal(d.settings.tickMs, 300);
});

test('daemon: a wake flushes the Codex and Grok adapters before it probes', async t => {
  const order = [];
  t.mock.method(Codex.prototype, 'flush', () => { order.push('codex flush'); });
  t.mock.method(Grok.prototype, 'flush', () => { order.push('grok flush'); });
  t.mock.method(Grok.prototype, 'refresh', async () => {}); // no discovery of this machine's sessions
  const { d, adapter, from, to, turn } = await daemon(t, {}, { codex: { backend: '/unused/up.sock' }, peers: false, grok: {} });
  adapter.probe = async () => { order.push('probe'); return 'idle'; };
  order.length = 0; // the start-up step
  d.router.send(from.id, 'k', { to: to.id, kind: 'notification', body: 'hello' });
  await turn();
  assert.deepEqual(order, ['codex flush', 'grok flush', 'probe']);
});

test('daemon: an explicit cadence never wakes', async t => {
  await t.test('tickMs: a number, even the default one', async t => {
    const { d, adapter, send, turn } = await daemon(t, { tickMs: 300 });
    const id = await send('hello'); await turn(); await turn();
    assert.deepEqual(adapter.log, []); assert.equal(d.store.message(id).state, 'queued');
    t.mock.timers.tick(300); await turn();
    assert.deepEqual(adapter.log, ['probe target', 'deliver hello']);
    assert.equal(d.store.message(id).state, 'delivered');
  });
  await t.test('tickMs: false', async t => {
    const { d, adapter, send, turn } = await daemon(t, { tickMs: false });
    const id = await send('hello'); await turn(); await turn();
    assert.deepEqual(adapter.log, []); assert.equal(d.store.message(id).state, 'queued');
    d.step(); await turn();
    assert.equal(d.store.message(id).state, 'delivered');
  });
});

test('daemon: the cadence is read once, so options changed during start-up do not turn wakes on', async t => {
  const settings = { tickMs: false };
  // `daemon()` copies its settings; the start-up itself must get this object.
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/wk-')); settings.state = dir;
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  let d; t.after(async () => { await d?.close(); rmSync(dir, { recursive: true, force: true }); });
  const starting = startDaemon(settings);
  delete settings.tickMs;
  d = await starting;
  const adapter = standIn(); d.router.adapters.set('codex', adapter);
  const from = endpoint(d.store, 'sender', 'codex'), to = endpoint(d.store, 'target', 'codex');
  const { id } = d.router.send(from.id, 'k', { to: to.id, kind: 'notification', body: 'hello' });
  await macrotask(); await d.router.settle();
  assert.equal(d.settings.tickMs, false);
  assert.deepEqual(adapter.log, []); assert.equal(d.store.message(id).state, 'queued');
});

/** Every later use of the store by the router is counted. */
function storeCalls(t, store) {
  const spies = ['paused', 'queueHead', 'queued', 'endpoint', 'message', 'patch', 'beginSubmission', 'finishSubmission', 'failMessage']
    .map(name => t.mock.method(store, name));
  return () => spies.reduce((n, spy) => n + spy.mock.callCount(), 0);
}

test('daemon shutdown: a wake that is pending when close() begins does nothing', async t => {
  const { d, dir, adapter, from, to } = await daemon(t, {});
  const { id } = d.router.send(from.id, 'k', { to: to.id, kind: 'notification', body: 'hello' });
  const calls = storeCalls(t, d.store);
  await d.close(); await macrotask();
  assert.deepEqual(adapter.log, []); assert.equal(calls(), 0);
  assert.deepEqual(read(join(dir, 'mail.sqlite'), 'SELECT state,reason FROM messages WHERE id=?', id).map(r => ({ ...r })), [{ state: 'queued', reason: null }]);
});

test('daemon shutdown: close() waits for a wake\'s probe, which then submits nothing', async t => {
  const { d, dir, adapter, from, to } = await daemon(t, {});
  const logged = t.mock.method(console, 'error', () => {});
  const held = adapter.hold('probe');
  const { id } = d.router.send(from.id, 'k', { to: to.id, kind: 'notification', body: 'hello' }); await macrotask();
  assert.equal(held.entered, true, 'precondition: the probe is in flight');
  let closed = false; const closing = d.close().then(() => { closed = true; });
  for (let i = 0; i < 20; i++) await macrotask();
  assert.equal(closed, false, 'close() waits for the wake');
  held.release(); await closing;
  const calls = storeCalls(t, d.store);
  for (let i = 0; i < 5; i++) await macrotask();
  assert.equal(calls(), 0, 'no store call after close()');
  assert.deepEqual(adapter.log, ['probe target']);
  assert.equal(logged.mock.callCount(), 0);
  const file = join(dir, 'mail.sqlite');
  assert.deepEqual(read(file, 'SELECT state,reason FROM messages WHERE id=?', id).map(r => ({ ...r })), [{ state: 'queued', reason: null }]);
  assert.deepEqual(read(file, 'SELECT * FROM attempts'), []);
});

test('daemon shutdown: wakes stop before anything is waited for, in close() and after a failed start', async t => {
  const order = [], stop = Router.prototype.stopWakeups, close = Codex.prototype.close;
  t.mock.method(Router.prototype, 'stopWakeups', function () { order.push('stop wakes'); stop.call(this); });
  t.mock.method(Codex.prototype, 'close', function () { order.push('close codex'); return close.call(this); });
  const config = { codex: { backend: '/unused/up.sock' }, peers: false, grok: false };
  const { d } = await daemon(t, {}, config);
  await d.close();
  assert.deepEqual(order, ['stop wakes', 'close codex']);
  order.length = 0;
  t.mock.method(Codex.prototype, 'start', async () => { throw new Error('no proxy'); });
  t.mock.timers.reset();
  await assert.rejects(daemon(t, {}, config), /no proxy/);
  assert.deepEqual(order, ['stop wakes', 'close codex']);
});

test('queue head: the first queued message of one recipient, read through the queue index', t => {
  const f = setup(t), other = endpoint(f.store, 'other', 'codex');
  assert.equal(f.store.queueHead(f.to.id), undefined);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now); // equal `created`: arrival order decides
  f.send('elsewhere', { target: other });
  const first = f.send('first'), second = f.send('second');
  assert.equal(f.store.queueHead(f.to.id).id, first);
  f.store.patch(first, { state: 'delivered' });
  assert.equal(f.store.queueHead(f.to.id).id, second);
  const plan = read(f.file, `EXPLAIN QUERY PLAN ${READS.queueHead}`, f.to.id).map(r => r.detail).join(' | ');
  assert.match(plan, /USING (COVERING )?INDEX queue_target \(to_id=\?\)/, plan);
  assert.doesNotMatch(plan, /SCAN messages/, plan);
  assert.doesNotMatch(plan, /TEMP B-TREE/, plan);
});
