// Owner: the Grok adapter's automatic answer at the Router/Store/Grok boundary, when the next delivery to the same
// session replaces the finished turn's entry.
// Credible failures: a turn that finishes just before the next delivery loses its answer and leaves the request open; an
// answer forwarded twice; another session's answer forwarded early; an unfinished or cancelled turn answered.
// Discovery, session loading and the leader connection are in-memory stand-ins on the adapter instance, so completion and
// the next delivery share one event-loop turn; real discovery I/O would hide the loss. No Grok process starts here: the
// real process topology belongs to grok.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as macrotask } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Grok } from '../dist/grok.js';

const STALL_MS = 300_000;

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'al-grok-answer-')); const socket = join(dir, 'leader.sock');
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const grok = new Grok(store, router, { mcpScript: '/unused/mcp.mjs', toolSocket: join(dir, 'tools.sock'), binary: join(dir, 'no-grok'),
    leaderSockets: [socket], registry: join(dir, 'active_sessions.json'), stallMs: STALL_MS });
  router.adapters.set('grok', grok);
  t.after(async () => { await grok.close(); store.close(); rmSync(dir, { recursive: true }); });
  // No adapter is registered for the sender's harness, so the answers it is sent stay queued.
  const sender = store.join({ native: 'sender', name: 'sender', harness: 'claude', cwd: dir, binding: 'sender', seen: Date.now() });
  const sessions = new Map(); const leader = grok.leaders.get(socket); let prompts = 0;
  const native = (method, params) => grok.native(leader, leader.rpc, { method, params });
  // Acknowledges a prompt through the native queue. The prompt's own result stays outstanding, as during a running turn.
  leader.rpc = { close() {}, call(method, params) {
    assert.equal(method, 'session/prompt');
    const id = `prompt-${++prompts}`, text = params.prompt[0].text;
    sessions.get(params.sessionId).onPrompt?.();
    native('_x.ai/queue/changed', { sessionId: params.sessionId, entries: [{ id, text }], runningPromptId: id });
    return new Promise(() => {});
  } };
  grok.discover = async () => [...sessions.values()].map(s => s.live);
  grok.load = async () => ({ history: 1, loading: false, done: Promise.resolve() });
  /** A joined, idle session. `onPrompt` runs when a prompt is submitted to it, before the acknowledgement. */
  function session(id) {
    const binding = `${socket}|tui:${id}`;
    const endpoint = store.join({ native: id, name: id, harness: 'grok', cwd: dir, binding, seen: Date.now(), activity: 'idle' });
    const update = u => native('session/update', { sessionId: id, update: u });
    const self = { endpoint, onPrompt: undefined, live: { session: id, socket, leaderPid: 0, tui: 0, cwd: dir, activity: 'idle', binding },
      finish(turn, text, stop = 'end_turn') {
        update({ sessionUpdate: 'agent_message_chunk', prompt_id: turn, content: { type: 'text', text } });
        update({ sessionUpdate: 'turn_completed', prompt_id: turn, stop_reason: stop });
      },
      send: (key, kind) => router.send(sender.id, key, { to: endpoint.id, kind, body: key }).id };
    sessions.set(id, self);
    return self;
  }
  const replies = id => store.messages().filter(m => m.in_reply_to === id).map(m => m.body);
  /** Runs `finish`, then a tick that ends before any setImmediate callback runs: the deferred flush cannot have helped. */
  async function finishThenTick(finish) {
    let ran = false; setImmediate(() => { ran = true; });
    finish(); await router.tick();
    assert.equal(ran, false, 'precondition: completion and delivery shared one event-loop turn');
  }
  /** Delivers a request and returns its message id and native prompt id. */
  async function request(s, key) {
    const id = s.send(key, 'request'); await router.tick();
    const m = store.message(id); assert.equal(m.state, 'delivered');
    return { id, turn: m.turn_id };
  }
  return { store, router, grok, session, replies, request, finishThenTick };
}

test('answer survives: Grok turn finishes just before the next delivery', async t => {
  const { store, grok, session, replies, request, finishThenTick } = setup(t);
  const s = session('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  await finishThenTick(() => s.finish(r.turn, 'the answer'));
  assert.equal(store.message(r.id).request_state, 'answered');
  assert.deepEqual(replies(r.id), ['the answer']);
  const n = store.message(next);
  assert.equal(n.state, 'delivered');
  assert.ok(n.turn_id); assert.notEqual(n.turn_id, r.turn);
  await macrotask(); grok.flush();
  assert.deepEqual(replies(r.id), ['the answer'], 'the deferred flush does not forward it again');
});

test('only the replaced record: a Grok delivery leaves another session\'s pending answer to the normal flush', async t => {
  const { store, grok, session, replies, request, finishThenTick } = setup(t);
  const one = session('one'), two = session('two');
  const r1 = await request(one, 'request one'), r2 = await request(two, 'request two');
  const next = one.send('next', 'notification');
  let submitted;
  one.onPrompt = () => { submitted = { state: store.message(r2.id).request_state, replies: replies(r2.id) }; };
  await finishThenTick(() => { two.finish(r2.turn, 'answer two'); one.finish(r1.turn, 'answer one'); });
  assert.equal(store.message(next).state, 'delivered');
  assert.deepEqual(submitted, { state: 'open', replies: [] }, 'when the delivery to session one is submitted');
  assert.equal(store.message(r2.id).request_state, 'open');
  await macrotask();
  assert.equal(store.message(r2.id).request_state, 'answered');
  grok.flush();
  assert.deepEqual(replies(r2.id), ['answer two']);
});

test('not forwarded: a Grok turn past the stall limit when the next delivery replaces it', async t => {
  let now = Date.now(); t.mock.method(Date, 'now', () => now);
  const { store, router, grok, session, replies, request } = setup(t);
  const s = session('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  now += STALL_MS; await router.tick();
  assert.equal(store.message(next).state, 'delivered');
  s.finish(r.turn, 'too late'); // the replaced turn's own completion no longer has an entry
  await macrotask(); grok.flush();
  assert.deepEqual(replies(r.id), []);
  assert.equal(store.message(r.id).request_state, 'open');
});

test('not forwarded: a Grok turn that ended with a stop reason other than end_turn', async t => {
  const { store, grok, session, replies, request, finishThenTick } = setup(t);
  const s = session('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  await finishThenTick(() => s.finish(r.turn, 'partial', 'cancelled'));
  assert.equal(store.message(next).state, 'delivered');
  await macrotask(); grok.flush();
  assert.deepEqual(replies(r.id), []);
  assert.equal(store.message(r.id).request_state, 'open');
});

test('failure while forwarding: a Grok delivery logs the replaced answer\'s error and proceeds', async t => {
  const { store, grok, session, replies, request, finishThenTick } = setup(t);
  const s = session('one'); const r = await request(s, 'request');
  const next = s.send('next', 'notification');
  const logged = t.mock.method(console, 'error', () => {});
  const message = store.message.bind(store); let failures = 0;
  t.mock.method(store, 'message', id => {
    if (id === r.id && !failures++) throw new Error('lookup failed');
    return message(id);
  });
  await finishThenTick(() => s.finish(r.turn, 'the answer'));
  assert.equal(store.message(next).state, 'delivered');
  const lines = logged.mock.calls.map(c => String(c.arguments[0]));
  assert.equal(lines.length, 1, 'the failure is logged once');
  assert.ok(lines[0].includes(r.id) && lines[0].includes('lookup failed'), lines[0]);
  await macrotask(); grok.flush();
  assert.deepEqual(replies(r.id), []);
});
