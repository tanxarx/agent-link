// Owner: the Codex adapter's automatic answer at the public Router/Store/Codex boundary, when the next delivery to the
// same thread replaces the finished turn's record.
// Credible failures: a turn that completes while the next message's probe is in flight loses its answer and leaves the
// request open; an answer forwarded twice; another thread's answer forwarded early; an unfinished or failed turn answered; an
// answer dropped, sent twice or given to another request because forwarding it failed at that moment.
// Only the TUI tunnel is a stand-in. Socket transport and protocol parsing belong to codex-proxy.test.mjs.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as macrotask } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Codex } from '../dist/codex.js';
import { refuseAnswers } from './sqlite.mjs';

/** `previous`: the directory of a closed setup, opened again as a restarted daemon does: every session has left. */
function setup(t, previous) {
  const dir = previous ?? mkdtempSync(join(tmpdir(), 'al-codex-answer-')), file = join(dir, 'mail.sqlite');
  const store = new Store(file); for (const e of store.joinedEndpoints()) store.leave(e.id);
  const router = new Router(store);
  const codex = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'));
  router.adapters.set('codex', codex);
  let shut = () => store.close();
  if (!previous) t.after(() => { shut(); rmSync(dir, { recursive: true }); });
  const restart = () => { shut(); const next = setup(t, dir); shut = next.shut; return next; };
  /** The messages given to a native turn/start, in order. */
  const submissions = []; const submitted = () => [...submissions];
  // No adapter is registered for the sender's harness, so the answers it is sent stay queued.
  const sender = store.join({ native: 'sender', name: 'sender', harness: 'claude', cwd: dir, binding: 'sender', seen: Date.now() });
  let turns = 0;
  /** A joined thread behind a stand-in tunnel that answers every RPC without I/O. `onRead` and `onStart` run once,
   * inside the handling of the next thread/read or turn/start and before its answer. */
  function thread(native) {
    const endpoint = store.join({ native, name: native, harness: 'codex', cwd: dir, binding: native, seen: Date.now(), activity: 'idle' });
    const once = hook => { const run = self[hook]; self[hook] = undefined; return run; };
    const tunnel = { current: native, alive: true, async call(method, params) {
      if (method === 'thread/read') { once('onRead')?.(); return { thread: { id: native, status: { type: 'idle' } } }; }
      assert.equal(method, 'turn/start');
      submissions.push(/; id (msg_[^;]+);/.exec(params.input[0].text)[1]);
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
  return { file, store, router, codex, thread, replies, submitted, request, tickWithoutFlush, restart, shut };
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

test('failed forward: a Codex answer whose lookup fails once is forwarded by a later flush', async t => {
  const { store, codex, thread, replies, submitted, request, tickWithoutFlush } = setup(t);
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
  await macrotask(); codex.flush(); codex.flush();
  assert.deepEqual(replies(r.id), ['the answer']);
  assert.equal(store.message(r.id).request_state, 'answered');
  assert.deepEqual(submitted(), [r.id, next], 'each message is submitted once');
});

test('failed forward: a Codex answer the store cannot write is forwarded once it can', async t => {
  const { file, store, codex, thread, replies, submitted, request, tickWithoutFlush } = setup(t);
  const s = thread('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  t.mock.method(console, 'error', () => {});
  const repair = refuseAnswers(file);
  s.onRead = () => s.finish(r.turn, 'the answer');
  await tickWithoutFlush();
  repair();
  assert.equal(store.message(next).state, 'delivered');
  assert.equal(store.message(r.id).request_state, 'open', 'precondition: the forward failed');
  await macrotask(); codex.flush();
  assert.deepEqual(replies(r.id), ['the answer']);
  assert.equal(store.message(r.id).request_state, 'answered');
  assert.deepEqual(store.noticesFor(r.id), [], 'the sender is not told that the answer was lost');
  assert.deepEqual(submitted(), [r.id, next], 'each message is submitted once');
});

test('failed forward: a Codex answer that first failed before its delivery was acknowledged is kept until its request expires', async t => {
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  const { store, router, codex, thread, replies, submitted, request } = setup(t);
  const s = thread('one'); let broken = false, failures = 0;
  t.mock.method(console, 'error', () => {});
  const message = store.message.bind(store);
  t.mock.method(store, 'message', id => { if (broken && id === submitted()[0]) { failures++; throw new Error('lookup failed'); } return message(id); });
  s.onStart = turn => {
    s.finish(turn, 'the answer');
    broken = true; codex.flush(); broken = false;
    now += 5000; // the acknowledgement, and with it the start of the answer window, comes this much later
  };
  const r = await request(s, 'request');
  broken = true; codex.flush(); broken = false;
  const next = s.send('next', 'notification');
  t.mock.method(router, 'completed', () => { failures++; throw new Error('storage failed'); }, { times: 1 });
  await router.tick();
  assert.equal(store.message(next).state, 'delivered');
  now = store.message(r.id).expires_at - 1;
  broken = true; codex.flush(); broken = false;
  assert.equal(failures, 4, 'precondition: it failed before and after the acknowledgement, when replaced, and just before the deadline');
  codex.flush(); codex.flush();
  assert.deepEqual(replies(r.id), ['the answer']);
  assert.deepEqual(submitted(), [r.id, next], 'each message is submitted once');
});

test('lasting failure: Codex answers stay with their own requests, and no flush throws', async t => {
  const { file, store, router, codex, thread, replies, submitted, request, tickWithoutFlush } = setup(t);
  const s = thread('one'); const first = await request(s, 'first');
  const second = s.send('second', 'request');
  const logged = t.mock.method(console, 'error', () => {});
  const repair = refuseAnswers(file);
  s.onRead = () => s.finish(first.turn, 'answer one');
  await tickWithoutFlush();
  s.finish(store.message(second).turn_id, 'answer two');
  // An error thrown by the deferred flush would be an uncaught exception, which ends the daemon (and fails this test).
  await macrotask(); for (let i = 0; i < 5; i++) codex.flush();
  const third = s.send('third', 'notification'); await router.tick();
  await macrotask(); for (let i = 0; i < 5; i++) codex.flush();
  assert.equal(store.message(third).state, 'delivered');
  assert.deepEqual([replies(first.id), replies(second)], [[], []], 'precondition: every forward failed');
  assert.deepEqual([first.id, second].map(id => logged.mock.calls.filter(c => String(c.arguments[0]).includes(id)).length), [1, 1], 'one line per answer');
  repair(); codex.flush(); codex.flush();
  assert.deepEqual([replies(first.id), replies(second)], [['answer one'], ['answer two']]);
  assert.deepEqual(submitted(), [first.id, second, third], 'each message is submitted once');
});

test('kept answer dropped: a Codex request that was answered, expired, or whose session left', async t => {
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  const { file, store, router, codex, thread, replies, request } = setup(t);
  t.mock.method(console, 'error', () => {});
  /** A request to a session of its own, whose finished answer could not be written before the next delivery. */
  async function kept(name) {
    const s = thread(name); const r = await request(s, name);
    const repair = refuseAnswers(file);
    s.finish(r.turn, 'automatic'); s.send(`next ${name}`, 'notification'); await router.tick();
    await macrotask(); repair();
    assert.equal(store.message(r.id).request_state, 'open', 'precondition: the forward failed');
    return { ...r, s };
  }
  const control = await kept('control'); codex.flush();
  assert.deepEqual(replies(control.id), ['automatic'], 'control: a kept answer is forwarded');
  const answered = await kept('answered'); router.reply(answered.s.endpoint.id, 'explicit', answered.id, 'explicit'); codex.flush();
  assert.deepEqual(replies(answered.id), ['explicit']);
  const left = await kept('left'); store.leave(left.s.endpoint.id); codex.flush();
  const { id: _id, generation: _generation, joined: _joined, ...native } = left.s.endpoint;
  assert.equal(store.join(native).generation, left.s.endpoint.generation + 1, 'precondition: the session is a new generation');
  codex.flush();
  assert.deepEqual(replies(left.id), []);
  assert.match(store.noticesFor(left.id)[0].reason, /automatic answer not forwarded/);
  const expired = await kept('expired'); now = store.message(expired.id).expires_at; codex.flush();
  assert.deepEqual(replies(expired.id), []);
});

test('kept answer dropped: Codex answers that can never be read are not tried for ever', async t => {
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  const { store, router, codex, thread, request } = setup(t);
  // The first turn is replaced by the second delivery; nothing replaces the second.
  const s = thread('one'); const first = await request(s, 'first'); const second = s.send('second', 'request');
  t.mock.method(console, 'error', () => {});
  const message = store.message.bind(store); let reads = [];
  const lookup = t.mock.method(store, 'message', id => { if (broken.includes(id)) { reads.push(id); throw new Error('lookup failed'); } return message(id); });
  const broken = [first.id];
  s.finish(first.turn, 'answer one'); await router.tick();
  s.finish(message(second).turn_id, 'answer two'); broken.push(second); await macrotask();
  reads = []; codex.flush(); assert.deepEqual(reads, broken, 'control: both are still tried');
  now += router.limits.ttl; assert.ok(broken.every(id => message(id).expires_at <= now), 'precondition: both requests have expired');
  codex.flush(); reads = []; codex.flush(); assert.deepEqual(reads, []);
  lookup.mock.restore();
});

test('restart: a Codex answer still waiting is gone, its request is not submitted again and expires', async t => {
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  const { file, store, router, thread, submitted, request, restart } = setup(t);
  const s = thread('one'); const r = await request(s, 'request');
  t.mock.method(console, 'error', () => {});
  const repair = refuseAnswers(file);
  s.finish(r.turn, 'the answer'); const next = s.send('next', 'notification'); await router.tick(); await macrotask();
  repair();
  const after = await restart(); const again = after.thread('one');
  await after.router.tick(); await macrotask(); after.codex.flush();
  assert.equal(after.store.message(r.id).request_state, 'open');
  now = after.store.message(r.id).expires_at; await after.router.tick();
  assert.equal(after.store.message(r.id).request_state, 'unanswered');
  assert.deepEqual(after.store.noticesFor(r.id).map(n => n.reason), ['request expired unanswered']);
  assert.deepEqual(after.replies(r.id), []);
  assert.deepEqual([submitted(), after.submitted()], [[r.id, next], []], 'nothing is submitted a second time');
  const control = await after.request(again, 'control');
  assert.deepEqual(after.submitted(), [control.id], 'control: the session takes new messages after the restart');
});
