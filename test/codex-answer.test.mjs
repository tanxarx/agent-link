// Owner: the Codex adapter's automatic answer at the public Router/Store/Codex boundary, when the next delivery to the
// same thread replaces the finished turn's record.
// Credible failures: a turn that completes while the next message's probe is in flight loses its answer and leaves the
// request open; an answer forwarded twice; another thread's answer forwarded early; an unfinished or failed turn answered.
// Only the TUI tunnel is a stand-in. Socket transport and protocol parsing belong to codex-proxy.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as macrotask } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Codex } from '../dist/codex.js';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'al-codex-answer-'));
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const codex = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'));
  router.adapters.set('codex', codex);
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  // No adapter is registered for the sender's harness, so the answers it is sent stay queued.
  const sender = store.join({ native: 'sender', name: 'sender', harness: 'claude', cwd: dir, binding: 'sender', seen: Date.now() });
  let turns = 0;
  /** A joined thread behind a stand-in tunnel that answers every RPC without I/O. `onRead` and `onStart` run once,
   * inside the handling of the next thread/read or turn/start and before its answer. */
  function thread(native) {
    const endpoint = store.join({ native, name: native, harness: 'codex', cwd: dir, binding: native, seen: Date.now(), activity: 'idle' });
    const once = hook => { const run = self[hook]; self[hook] = undefined; return run; };
    const tunnel = { current: native, alive: true, async call(method) {
      if (method === 'thread/read') { once('onRead')?.(); return { thread: { id: native, status: { type: 'idle' } } }; }
      assert.equal(method, 'turn/start');
      const turn = `${native}-turn-${++turns}`;
      codex.event(tunnel, { method: 'turn/started', params: { threadId: native, turn: { id: turn } } });
      once('onStart')?.(turn);
      return { turn: { id: turn } };
    } };
    const self = { endpoint, tunnel, onRead: undefined, onStart: undefined,
      finish(turn, text, status = 'completed') {
        codex.event(tunnel, { method: 'item/completed', params: { threadId: native, turnId: turn, item: { type: 'agentMessage', phase: 'final_answer', text } } });
        codex.event(tunnel, { method: 'turn/completed', params: { threadId: native, turn: { id: turn, status } } });
      },
      send: (key, kind) => router.send(sender.id, key, { to: endpoint.id, kind, body: key }).id };
    codex.tunnels.add(tunnel);
    return self;
  }
  const replies = id => store.messages().filter(m => m.in_reply_to === id).map(m => m.body);
  /** A tick that ends before any setImmediate callback runs, so the adapter's deferred flush cannot have helped. */
  async function tickWithoutFlush() {
    let ran = false; setImmediate(() => { ran = true; });
    await router.tick();
    assert.equal(ran, false, 'precondition: the delivery finished within one event-loop turn');
  }
  /** Delivers a request and returns its message id and native turn. */
  async function request(s, key) {
    const id = s.send(key, 'request'); await router.tick();
    const m = store.message(id); assert.equal(m.state, 'delivered');
    return { id, turn: m.turn_id };
  }
  return { store, router, codex, thread, replies, request, tickWithoutFlush };
}

test('answer survives: Codex turn completes during the next probe', async t => {
  const { store, codex, thread, replies, request, tickWithoutFlush } = setup(t);
  const s = thread('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  s.onRead = () => s.finish(r.turn, 'the answer');
  await tickWithoutFlush();
  assert.equal(store.message(r.id).request_state, 'answered');
  assert.deepEqual(replies(r.id), ['the answer']);
  const n = store.message(next);
  assert.equal(n.state, 'delivered');
  assert.ok(n.turn_id); assert.notEqual(n.turn_id, r.turn);
  await macrotask(); codex.flush();
  assert.deepEqual(replies(r.id), ['the answer'], 'the deferred flush does not forward it again');
});

test('answer survives: Codex turn completes before its turn/start is acknowledged', async t => {
  const { store, router, codex, thread, replies, request } = setup(t);
  const s = thread('one');
  s.onStart = turn => s.finish(turn, 'the answer');
  const r = await request(s, 'request');
  await macrotask();
  const next = s.send('next', 'notification'); await router.tick();
  assert.equal(store.message(r.id).request_state, 'answered');
  assert.equal(store.message(next).state, 'delivered');
  assert.notEqual(store.message(next).turn_id, r.turn);
  await macrotask(); codex.flush();
  assert.deepEqual(replies(r.id), ['the answer']);
});

test('only the replaced record: a Codex delivery leaves another thread\'s pending answer to the normal flush', async t => {
  const { store, codex, thread, replies, request, tickWithoutFlush } = setup(t);
  const one = thread('one'), two = thread('two');
  const r1 = await request(one, 'request one'), r2 = await request(two, 'request two');
  const next = one.send('next', 'notification');
  one.onRead = () => { two.finish(r2.turn, 'answer two'); one.finish(r1.turn, 'answer one'); };
  let submitted;
  one.onStart = () => { submitted = { state: store.message(r2.id).request_state, replies: replies(r2.id) }; };
  await tickWithoutFlush();
  assert.equal(store.message(next).state, 'delivered');
  assert.deepEqual(submitted, { state: 'open', replies: [] }, 'when the delivery to thread one is submitted');
  assert.equal(store.message(r2.id).request_state, 'open');
  await macrotask();
  assert.equal(store.message(r2.id).request_state, 'answered');
  codex.flush();
  assert.deepEqual(replies(r2.id), ['answer two']);
});

test('not forwarded: a Codex turn that is not complete when the next delivery replaces it', async t => {
  const { store, router, codex, thread, replies, request } = setup(t);
  const s = thread('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification'); await router.tick();
  assert.equal(store.message(next).state, 'delivered');
  s.finish(r.turn, 'too late'); // the replaced turn's own completion no longer has a record
  await macrotask(); codex.flush();
  assert.deepEqual(replies(r.id), []);
  assert.equal(store.message(r.id).request_state, 'open');
});

test('not forwarded: a Codex turn that ended with a status other than completed', async t => {
  const { store, codex, thread, replies, request, tickWithoutFlush } = setup(t);
  const s = thread('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  s.onRead = () => s.finish(r.turn, 'partial', 'interrupted');
  await tickWithoutFlush();
  assert.equal(store.message(next).state, 'delivered');
  await macrotask(); codex.flush();
  assert.deepEqual(replies(r.id), []);
  assert.equal(store.message(r.id).request_state, 'open');
});

test('failure while forwarding: a Codex delivery logs the replaced answer\'s error and proceeds', async t => {
  const { store, codex, thread, replies, request, tickWithoutFlush } = setup(t);
  const s = thread('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  const logged = t.mock.method(console, 'error', () => {});
  const message = store.message.bind(store); let failures = 0;
  t.mock.method(store, 'message', id => {
    if (id === r.id && !failures++) throw new Error('lookup failed');
    return message(id);
  });
  s.onRead = () => s.finish(r.turn, 'the answer');
  await tickWithoutFlush();
  assert.equal(store.message(next).state, 'delivered');
  const lines = logged.mock.calls.map(c => String(c.arguments[0]));
  assert.equal(lines.length, 1, 'the failure is logged once');
  assert.ok(lines[0].includes(r.id) && lines[0].includes('lookup failed'), lines[0]);
  await macrotask(); codex.flush();
  assert.deepEqual(replies(r.id), []);
});
