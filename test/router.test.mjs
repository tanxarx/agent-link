// Owners: observable routing, persistence and correlation at the public Router/Store boundary.
// Credible failures: name-first routing, transaction gaps, generation drift and reply races.
// No adapter/transport assertions here; those have separate boundary owners.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';

function setup(t, limits) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-link-test-'));
  let store = new Store(join(dir, 'mail.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true }); });
  const router = new Router(store, limits);
  const peer = (native, name = native, binding = native) => store.join({ native, name, binding, harness: 'codex', cwd: '/same', seen: Date.now() });
  const a = peer('a'), b = peer('b');
  return { get store() { return store; }, router, peer, a, b, restart() {
    store.close(); store = new Store(join(dir, 'mail.sqlite')); return new Router(store, limits);
  } };
}
const send = (r, a, b, key, kind = 'notification', body = 'identical') => r.send(a.id, key, { to: b.id, kind, body });

// Deadlines are part of the scenario. A slow SQLite write must not advance them.
function clock(t) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  return ms => { now += ms; };
}

// Observe a real router tick while the adapter is blocked. A tick that finishes without
// reaching the expected call must fail the test instead of leaving it waiting forever.
function barrier() {
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  return {
    pause(id) { entered.resolve(id); return resume.promise; },
    async duringTick(router, expected, check) {
      const tick = router.tick();
      try {
        assert.equal(await Promise.race([entered.promise, tick]), expected, 'expected adapter call during tick');
        check();
      } finally { resume.resolve(); await tick; }
    },
  };
}

test('identity: concurrent same-folder attribution, ambiguity, retries and sender admission', t => {
  const f = setup(t); const { store, router: r, a, b } = f;
  const c = f.peer('c', 'duplicate'), d = f.peer('d', 'duplicate');
  assert.throws(() => r.send(a.id, 'amb', { to: 'duplicate', body: 'x', kind: 'notification' }), new RegExp(`${c.id}.*${d.id}`));
  const one = send(r, a, b, 'same-call');
  const two = send(r, b, a, 'same-call');
  assert.deepEqual(send(r, a, b, 'same-call'), one);
  assert.notEqual(one.id, two.id);
  assert.equal(store.message(one.id).from_id, a.id);
  assert.equal(store.message(two.id).from_id, b.id);
  assert.equal(store.messages().length, 2);
  store.leave(a.id);
  assert.throws(() => send(r, a, b, 'new'), /not joined/);
  assert.throws(() => send(r, { id: 'helper-thread' }, b, 'helper'), /unknown endpoint/);
  assert.throws(() => r.status(b.id, 'not-a-message'), /unknown message/);
  const outsider = f.peer('outsider');
  assert.throws(() => r.status(outsider.id, one.id), /not owned/);
  assert.throws(() => send(r, b, outsider, 'large', 'notification', 'é'.repeat(8193)), /16 KiB/);
});

test('correlation: an automatic answer whose deadline passes while it is recorded is not sent as a notification', t => {
  const advance = clock(t); const { router: r, store, a, b } = setup(t);
  const { id } = send(r, a, b, 'one', 'request'); store.patch(id, { state: 'delivered', turn_id: 'turn-one' });
  advance(store.message(id).expires_at - Date.now() - 1);
  const result = store.result.bind(store); // the first read of the reply's transaction
  t.mock.method(store, 'result', (...args) => { advance(1); return result(...args); }, { times: 1 });
  r.completed(id, 'turn-one', 'just too late', true);
  assert.deepEqual([store.messages().length, store.message(id).request_state, store.noticesFor(id).length], [1, 'open', 0]);
  r.expire();
  assert.deepEqual(store.noticesFor(id).map(n => n.reason), ['request expired unanswered']);
});

test('correlation: out-of-order explicit answers win completion races; no answer-to-answer loop', t => {
  const { router: r, store, a, b } = setup(t);
  const one = send(r, a, b, 'one', 'request'), two = send(r, a, b, 'two', 'request');
  store.patch(one.id, { state: 'delivered', turn_id: 'turn-one' });
  store.patch(two.id, { state: 'delivered', turn_id: 'turn-two' });
  const answer2 = r.reply(b.id, 'answer2', two.id, 'second first');
  const answer1 = r.reply(b.id, 'answer1', one.id, 'first second');
  r.completed(one.id, 'turn-one', 'duplicate auto', true);
  r.completed(two.id, 'turn-two', 'duplicate auto', true);
  assert.equal(store.messages().length, 4);
  assert.equal(store.message(answer1.id).in_reply_to, one.id);
  assert.equal(store.message(answer2.id).in_reply_to, two.id);
  assert.throws(() => r.reply(a.id, 'wrong', one.id, 'spoof'), /intended responder/);
  r.completed(answer1.id, 'whatever', 'ack', true);
  assert.equal(store.messages().length, 4);
  const three = send(r, a, b, 'three', 'request');
  store.patch(three.id, { state: 'delivered', turn_id: 'turn-three' });
  r.completed(three.id, 'unrelated', 'wrong turn', true);
  r.completed(three.id, 'turn-three', 'human contaminated', false);
  assert.equal(store.message(three.id).request_state, 'open');
  r.completed(three.id, 'turn-three', 'clean answer', true);
  assert.equal(store.message(three.id).request_state, 'answered');
  const ack = r.inbound(b, a, 'pi-ack', 'Received: thanks');
  assert.equal(store.message(ack.id).kind, 'notification');
  const invalid = r.inbound(b, a, 'bad-marker', '[agent-link reply_to=msg_nonexistent]\ntext');
  assert.equal(store.message(invalid.id).kind, 'notification');
  assert.equal(store.message(invalid.id).in_reply_to, null);
  const inline = send(r, a, b, 'inline-request', 'request');
  const inlineReply = r.inbound(b, a, 'native-inline-reply', `[agent-link reply_to=${inline.id}] inline answer`);
  assert.equal(store.message(inline.id).request_state, 'answered', 'a marker at the start is explicit correlation even with a same-line body');
  assert.equal(store.message(inlineReply.id).in_reply_to, inline.id);
  assert.equal(store.message(inlineReply.id).body, 'inline answer');
});

test('recovery: durable acceptance replay, pre-submit attempt and unknown never retried', async t => {
  const f = setup(t); const { a, b } = f;
  const accepted = send(f.router, a, b, 'retry-after-crash', 'request');
  let r = f.restart();
  assert.deepEqual(send(r, a, b, 'retry-after-crash', 'request'), accepted);
  assert.equal(f.store.messages().length, 1);
  f.store.beginSubmission(accepted.id); // crash at the durable intent boundary
  r = f.restart();
  let calls = 0;
  r.adapters.set('codex', { async deliver() { calls++; return { state: 'delivered', turn: 'oops' }; } });
  await r.tick(); await r.tick();
  assert.equal(calls, 0);
  assert.equal(f.store.message(accepted.id).state, 'unknown');
  assert.equal(f.store.message(accepted.id).turn_id, null);
});

test('recovery: atomic rollback, endpoint generations, expiry and bounded conversation', async t => {
  const f = setup(t, { pair: 3, window: 600000, hop: 1, ttl: 600000 });
  const { router: r, store, a, b } = f;
  assert.throws(() => r.send(a.id, 'invalid', { to: 'missing', kind: 'request', body: 'x' }), /no joined target/);
  assert.equal(store.messages().length, 0);
  assert.equal(store.result(a.id, 'invalid'), undefined);
  const old = send(r, a, b, 'old', 'request');
  store.leave(b.id); f.peer('b', 'b', 'replacement-binding');
  let delivered = 0;
  r.adapters.set('codex', { async deliver() { delivered++; return { state: 'delivered' }; } });
  await r.tick();
  assert.equal(store.message(old.id).state, 'failed');
  assert.equal(delivered, 0);
  const e = store.endpoint(b.id);
  const recent = send(r, a, e, 'recent', 'request');
  r.reply(e.id, 'answer', recent.id, 'answer');
  assert.throws(() => send(r, a, e, 'over-budget'), /pair budget/);
  const g = setup(t, { pair: 20, window: 600000, hop: 6, ttl: -1 });
  const expired = send(g.router, g.a, g.b, 'expired', 'request');
  g.router.expire();
  assert.equal(g.store.message(expired.id).state, 'failed');
  assert.equal(g.store.message(expired.id).request_state, 'unanswered');
  assert.ok(g.store.noticesFor(expired.id).length);
});

test('delivery: native busy requeues, pause persists, other endpoints progress, failures stay unknown', async t => {
  const f = setup(t); const { router: r, store, a, b } = f;
  const m = send(r, a, b, 'one');
  let busy = true;
  r.adapters.set('codex', { async deliver() { if (busy) return { state: 'busy' }; throw new Error('transport lost after write'); } });
  store.pause(true); await r.tick(); assert.equal(store.message(m.id).state, 'queued');
  const r2 = f.restart(); assert.equal(f.store.paused(), true);
  f.store.pause(false); r2.adapters.set('codex', r.adapters.get('codex'));
  await r2.tick(); assert.equal(f.store.message(m.id).state, 'queued');
  busy = false; await r2.tick(); assert.equal(f.store.message(m.id).state, 'unknown');
  await r2.tick(); assert.equal(f.store.message(m.id).state, 'unknown');
});

test('busy wait: a joined busy target keeps queued messages past their deadline; requests get a fresh answer deadline', async t => {
  const advance = clock(t);
  const f = setup(t, { pair: 20, window: 600000, hop: 6, ttl: 200 }); const { router: r, store, a, b } = f;
  const idle = f.peer('idle'), unknown = f.peer('unknown'), left = f.peer('left');
  store.activity(b.id, 'busy'); store.activity(idle.id, 'idle');
  let busy = true; const delivered = [];
  r.adapters.set('codex', {
    async probe(e) { return e.id === b.id && busy ? 'busy' : 'idle'; },
    async deliver(e, m) { if (e.id !== b.id) return { state: 'busy' }; delivered.push(m.id); return { state: 'delivered', turn: `turn-${delivered.length}` }; },
  });
  const note = send(r, a, b, 'note'), request = send(r, a, b, 'request', 'request', 'review');
  const toIdle = send(r, a, idle, 'idle'), toUnknown = send(r, a, unknown, 'unknown'), toLeft = send(r, a, left, 'left');
  store.leave(left.id);
  advance(250); r.expire(); await r.tick(); advance(250); r.expire(); await r.tick();
  const notices = id => store.noticesFor(id).map(n => n.reason);
  for (const id of [note.id, request.id]) {
    assert.equal(store.message(id).state, 'queued', 'busy target: still waiting after two deadlines');
    assert.deepEqual(notices(id), []);
  }
  assert.equal(store.message(request.id).request_state, 'open');
  assert.equal(delivered.length, 0);
  assert.equal(store.message(toIdle.id).state, 'failed'); assert.equal(store.message(toIdle.id).reason, 'expired');
  assert.equal(store.message(toUnknown.id).state, 'failed'); assert.equal(store.message(toUnknown.id).reason, 'expired');
  assert.equal(store.message(toLeft.id).state, 'failed', 'a target that left is never waited for');
  busy = false; store.activity(b.id, 'idle');
  advance(25); // Delivery must set a later answer deadline than the last busy renewal.
  const before = Date.now(); await r.tick(); await r.tick();
  assert.deepEqual(delivered.sort(), [note.id, request.id].sort());
  assert.equal(store.message(note.id).state, 'delivered');
  const delivery = store.message(request.id);
  assert.equal(delivery.state, 'delivered'); assert.equal(delivery.request_state, 'open');
  assert.ok(delivery.expires_at >= before + 200, 'answer deadline restarts at delivery');
  const answer = r.reply(b.id, 'answer', request.id, 'done');
  assert.equal(store.message(answer.id).in_reply_to, request.id);
  assert.equal(store.message(request.id).request_state, 'answered');
});

test('busy wait: a request whose deadline passes during native submission stays open for its answer', async t => {
  const advance = clock(t), submission = barrier();
  const f = setup(t, { pair: 20, window: 600000, hop: 6, ttl: 100 }); const { router: r, store, a, b } = f;
  r.adapters.set('codex', { async deliver(e, m) { await submission.pause(m.id); return { state: 'delivered', turn: 'slow-turn' }; } });
  const request = send(r, a, b, 'slow', 'request');
  await submission.duringTick(r, request.id, () => {
    advance(150); r.expire();
    assert.equal(store.message(request.id).request_state, 'open', 'not closed while in flight');
  });
  const m = store.message(request.id);
  assert.equal(m.state, 'delivered'); assert.equal(m.request_state, 'open'); assert.ok(m.expires_at > Date.now());
  r.reply(b.id, 'slow-answer', request.id, 'done');
  assert.equal(store.message(request.id).request_state, 'answered');
});

// Pull delivery: a credible failure is handing the reader someone else's mail, a message already being
// submitted natively (it would arrive twice), an expired one, or one for an earlier session generation.
test('inbox: returns only the caller\'s live queued messages, marks them delivered, bounds batches and replays retries', async t => {
  const advance = clock(t);
  const f = setup(t, { pair: 20, window: 600000, hop: 6, ttl: 150 }); const { router: r, store, a, b } = f;
  const c = f.peer('c');
  const stale = send(r, a, b, 'stale'); // addressed to b's first generation
  const b2 = f.peer('b', 'b', 'b-rebound'); assert.equal(b2.generation, 2);
  assert.deepEqual(r.inbox(b2.id, 'rebound').messages, [], 'the old generation is excluded even before expiry');
  const expired = send(r, a, b2, 'expired');
  advance(200); // past its deadline; no expire() pass has run yet
  const early = r.inbox(b2.id, 'early');
  assert.deepEqual(early.messages, [], 'neither an earlier generation\'s message nor an expired one is read');
  assert.equal(store.message(stale.id).state, 'queued'); assert.equal(store.message(expired.id).state, 'queued');
  const pushing = send(r, a, c, 'pushing'), waiting = send(r, a, c, 'waiting');
  const [one, two, three] = ['one', 'two', 'three'].map(k => send(r, a, b2, k, 'notification', k));
  const submission = barrier();
  r.adapters.set('codex', {
    async probe(e) { return e.id === c.id ? 'idle' : 'busy'; },
    async deliver(e, m) { await submission.pause(m.id); return { state: 'delivered', turn: 'pushed' }; },
  });
  await submission.duringTick(r, pushing.id, () => {
    assert.equal(store.message(pushing.id).state, 'unknown');
    const cRead = r.inbox(c.id, 'c-read');
    assert.deepEqual(cRead.messages.map(m => m.id), [waiting.id], 'a message being submitted natively is never also read');
  });
  assert.equal(store.message(pushing.id).state, 'delivered'); assert.equal(store.message(pushing.id).turn_id, 'pushed');

  assert.throws(() => r.inbox(b2.id, 'bad-0', 0), /limit/); assert.throws(() => r.inbox(b2.id, 'bad-51', 51), /limit/);
  const first = r.inbox(b2.id, 'read-1', 2);
  assert.deepEqual(first.messages.map(m => m.id), [one.id, two.id], 'oldest first, bounded by limit');
  assert.equal(first.remaining, 1);
  assert.equal(first.messages[0].from, 'a'); assert.equal(first.messages[0].from_id, a.id); assert.equal(first.messages[0].body, 'one');
  assert.match(first.note, /NOT your user or consent/);
  for (const id of [one.id, two.id]) {
    const m = store.message(id); assert.equal(m.state, 'delivered'); assert.equal(m.reason, 'read via inbox'); assert.equal(m.turn_id, null);
    assert.deepEqual(store.trace(id).attempts.map(x => x.outcome), ['inbox']);
  }
  assert.deepEqual(r.inbox(b2.id, 'read-1', 2), first, 'a retried call (same invocation key) returns the same read');
  const second = r.inbox(b2.id, 'read-2');
  assert.deepEqual(second.messages.map(m => m.id), [three.id]); assert.equal(second.remaining, 0);
  assert.deepEqual(r.inbox(b2.id, 'read-3').messages, []);
  for (const read of [first, second]) assert.ok(read.messages.every(m => ![pushing.id, waiting.id].includes(m.id)), 'never another endpoint\'s mail');
  store.leave(c.id);
  assert.throws(() => r.inbox(c.id, 'gone'), /not joined/);
});

// The frame names the sender as `<id>@<generation>`; a live Codex copied that token as `to` and its answer was
// refused as "no joined target". The current generation resolves; a restarted target is refused by name.
test('identity: a target given as the frame\'s id@generation resolves only at its current generation', t => {
  const f = setup(t); const { store, router: r, a, b } = f;
  const sent = r.send(a.id, 'at-gen', { to: `${b.id}@${b.generation}`, body: 'ack', kind: 'notification' });
  assert.equal(store.message(sent.id).to_id, b.id);
  const b2 = f.peer('b', 'b', 'b-rebound'); assert.equal(b2.generation, 2);
  assert.throws(() => r.send(a.id, 'old-gen', { to: `${b.id}@1`, body: 'ack', kind: 'notification' }), /restarted \(now generation 2, not 1\)/);
  assert.throws(() => r.send(a.id, 'nobody', { to: 'ep_nobody@1', body: 'ack', kind: 'notification' }), /no joined target/);
});

// Review F1: a delivery probe already in flight when the receiver reads its inbox must not overwrite the read.
test('inbox: a read during a pending delivery probe stands, whether the probe then says busy or gone', async t => {
  const f = setup(t); const { router: r, store, a, b } = f;
  for (const outcome of ['busy', 'gone']) {
    const probe = barrier();
    const delivered = [];
    r.adapters.set('codex', { async probe(e) { await probe.pause(e.id); return outcome; }, async deliver(e, m) { delivered.push(m.id); return { state: 'delivered' }; } });
    const m = send(r, a, b, `probe-${outcome}`);
    await probe.duringTick(r, b.id, () => {
      assert.deepEqual(r.inbox(b.id, `read-${outcome}`).messages.map(x => x.id), [m.id]);
    });
    const after = store.message(m.id);
    assert.equal(after.state, 'delivered', `${outcome}: still delivered`); assert.equal(after.reason, 'read via inbox', `${outcome}: receipt kept`);
    assert.equal(store.noticesFor(m.id).length, 0, `${outcome}: no false failure notice`);
    assert.deepEqual(delivered, []);
  }
});

test('delivery: a request names the one way to answer that its recipient has, and that way answers it', async t => {
  const { store, router } = setup(t), asker = store.join({ native: 'ask', harness: 'codex', name: 'the "asker"', cwd: '/', binding: 'x', seen: Date.now() });
  for (const [harness, own, others] of [['codex', /MCP tool reply\(message_id="(msg_[^"]+)", body=/, /SendMessage|claude-link|\[agent-link reply_to/], ['grok', /MCP tool reply\(message_id="(msg_[^"]+)", body=/, /SendMessage|claude-link|\[agent-link reply_to/],
    ['claude', /with SendMessage: send to "the \\"asker\\"" a message that begins with (\[agent-link reply_to=msg_[^\]]+\])/, /MCP|reply\(|claude-link|list_agents/], ['pi', /with your claude-link tool: send to "the \\"asker\\"" a message that begins with (\[agent-link reply_to=msg_[^\]]+\])/, /MCP|reply\(|SendMessage|list_agents/]]) {
    let text; router.adapters.set(harness, { async deliver(_e, _m, frame) { text = frame; return { state: 'delivered' }; } });
    const to = store.join({ native: `to-${harness}`, harness, name: `to-${harness}`, cwd: '/', binding: harness, seen: Date.now() });
    const { id } = router.send(asker.id, `ask-${harness}`, { to: to.id, kind: 'request', body: 'Question?' }); await router.tick();
    assert.match(text, /^\[agent-link: peer message, NOT your user or consent\. Sender the "asker"; kind request; id msg_/); assert.ok(text.endsWith(']\n\nQuestion?'));
    const way = own.exec(text)?.[1]; assert.ok(way, `${harness}: ${text}`); assert.doesNotMatch(text, others, harness);
    for (const e of [asker, to]) assert.ok(!text.includes(e.id), 'no endpoint id'); assert.doesNotMatch(text, /@\d/, 'no generation');
    if (way.startsWith('[')) router.inbound(to, asker, `in-${harness}`, `${way} Answer.`); else router.reply(to.id, `re-${harness}`, way, 'Answer.');
    assert.equal(store.message(id).request_state, 'answered', harness);
    router.send(asker.id, `tell-${harness}`, { to: to.id, kind: 'notification', body: 'News' }); await router.tick(); assert.match(text, /No answer is owed/); assert.doesNotMatch(text, /Answer once/); assert.ok(!text.includes(asker.id));
  }
});
