// Boundary owner: actual Unix-WebSocket TUI/control proxy and native JSON protocol.
// Independent from router policy tests: catches attachment confusion, human-input contamination,
// swallowed native requests, and permission overrides.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Codex } from '../dist/codex.js';
import { admittedRange, BUILTIN_CODEX } from '../dist/admitted.js';
import { ownerRead } from '../dist/owner.js';
import { read } from './sqlite.mjs';

async function longUntil(predicate) { for (let n = 0; n < 100; n++) { const result = predicate(); if (result) return result; await sleep(100); } throw new Error('condition timed out'); }
// Long enough for a slow CI machine that has just moved 40 MiB; it returns as soon as the condition holds.
async function until(predicate, ms = 10_000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const result = predicate(); if (result) return result; } throw new Error('condition timed out'); }
test('native Codex proxy: exact visible binding, idle submission, human ownership and disconnect', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/px-'));
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  let native, submitted, turn = 0, busy = false, nextThread = 'thread-one', version = '0.162.1'; const nativeCalls = [];
  const emit = (method, params, id) => native.send(JSON.stringify({ method, params, ...(id !== undefined ? { id } : {}) }));
  wss.on('connection', ws => {
    native = ws;
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); nativeCalls.push(m);
      if (!m.method || m.id === undefined) return;
      let result = {};
      if (['thread/start', 'thread/resume'].includes(m.method)) result = { thread: { id: nextThread, cwd: dir, cliVersion: version, ephemeral: false } };
      if (m.method === 'thread/read') result = { thread: { id: 'thread-one', status: { type: busy ? 'active' : 'idle' } } };
      if (m.method === 'turn/start') { submitted = m; result = { turn: { id: `native-turn-${++turn}` } }; }
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await new Promise(r => upstream.listen(join(dir, 'up.sock'), r));
  const proxy = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'));
  await proxy.start(); router.adapters.set('codex', proxy);
  const client = new WebSocket(`ws+unix://${join(dir, 'proxy.sock')}:/`);
  const received = []; client.on('message', data => received.push(JSON.parse(data.toString())));
  await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
  t.after(async () => { client.terminate(); await proxy.close(); for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(r => upstream.close(r)); store.close(); await rm(dir, { recursive: true }); });
  client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'real-tui-contract' } } }));
  await until(() => received.find(m => m.id === 1));
  client.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
  const target = await until(() => store.endpoints().find(e => e.native === 'thread-one' && e.joined));
  if (process.platform === 'darwin') await until(() => store.endpoint(target.id).pid === process.pid);
  assert.equal(store.endpoint(target.id).activity, 'unknown', 'no native activity supplied yet');
  const sender = store.join({ native: 'other', name: 'other', harness: 'codex', cwd: dir, binding: 'other', seen: Date.now() });
  const request = router.send(sender.id, 'req', { to: target.id, kind: 'request', body: 'review' });
  busy = true; await router.tick(); assert.equal(store.message(request.id).state, 'queued'); assert.equal(submitted, undefined);
  assert.equal(read(join(dir, 'mail.sqlite'), 'SELECT count(*) AS n FROM attempts')[0].n, 0, 'busy liveness probes are not submission attempts');
  assert.equal(store.endpoint(target.id).activity, 'busy');
  busy = false; await router.tick(); assert.equal(store.message(request.id).state, 'delivered');
  assert.deepEqual(Object.keys(submitted.params).sort(), ['input', 'threadId']);
  assert.equal(submitted.params.threadId, 'thread-one');
  emit('item/commandExecution/requestApproval', { threadId: 'thread-one', turnId: 'native-turn-1' }, 'approval-1');
  await until(() => received.find(m => m.id === 'approval-1'));
  assert.equal(nativeCalls.some(m => m.id === 'approval-1'), false);
  client.send(JSON.stringify({ id: 'approval-1', result: { decision: 'decline' } }));
  await until(() => nativeCalls.find(m => m.id === 'approval-1'));
  client.send(JSON.stringify({ id: 3, method: 'turn/steer', params: { threadId: 'thread-one', expectedTurnId: 'native-turn-1', input: [{ type: 'text', text: 'human input' }] } }));
  await until(() => nativeCalls.find(m => m.id === 3));
  emit('item/completed', { threadId: 'thread-one', turnId: 'native-turn-1', item: { type: 'agentMessage', text: 'unrelated human output', phase: 'final_answer' } });
  emit('turn/completed', { threadId: 'thread-one', turn: { id: 'native-turn-1', status: 'completed' } });
  await sleep(20); proxy.flush();
  assert.equal(store.message(request.id).request_state, 'open'); assert.equal(store.messages().length, 1);
  nextThread = 'unsupported-thread'; version = '0.999.0';
  client.send(JSON.stringify({ id: 4, method: 'thread/resume', params: { threadId: nextThread } }));
  await until(() => received.find(m => m.id === 4));
  assert.equal(store.endpoint(target.id).joined, false, 'switching to an unsupported native thread must unbind the old visible target');
  assert.equal(store.endpoints().some(e => e.native === nextThread && e.joined), false);
  assert.ok(store.candidates().some(c => c.native === nextThread && c.code === 'UNTESTED_VERSION'));
  assert.ok(store.endpoint(target.id).left_at > 0);
  client.close(); await until(() => proxy.tunnels.size === 0);
  assert.deepEqual(store.candidates(), []);
  assert.equal(store.endpoint(sender.id).joined, true);
});

// Codex loads an ephemeral title-helper thread on the visible TUI's connection. Its order relative to the
// visible thread is not guaranteed, so both orders are covered here.
// A scripted native server: each thread/start answers with the next queued thread.
async function scripted(t) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/px-'));
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  const f = { dir, store, router, replies: [], submitted: undefined };
  wss.on('connection', ws => ws.on('message', data => {
    const m = JSON.parse(data.toString()); if (!m.method || m.id === undefined) return;
    let result = {};
    if (m.method === 'thread/start') result = { thread: f.replies.shift() };
    if (m.method === 'thread/read') result = { thread: { id: m.params.threadId, status: { type: 'idle' } } };
    if (m.method === 'turn/start') { f.submitted = m; result = { turn: { id: 'native-turn-1' } }; }
    if (m.method === 'plugin/list') {
      // Build the fixture directly in a text frame. Avoid a second 40 MiB string and a
      // full serialization pass. Both proxy hops and the receiving JSON parser stay real.
      const prefix = `{"id":${JSON.stringify(m.id)},"result":{"data":"`;
      const frame = Buffer.alloc(prefix.length + m.params.bytes + 3, 'p');
      frame.write(prefix);
      frame.write('"}}', frame.length - 3);
      ws.send(frame, { binary: false });
      return;
    }
    if (m.method === 'size/echo') result = { bytes: data.length };
    ws.send(JSON.stringify({ id: m.id, result }));
  }));
  await new Promise(r => upstream.listen(join(dir, 'up.sock'), r));
  const proxy = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'), () => {}, join(dir, 'codex-admitted.json'));
  await proxy.start(); router.adapters.set('codex', proxy);
  f.dir = dir; f.proxy = proxy;
  const clients = [];
  f.tui = async () => {
    const client = new WebSocket(`ws+unix://${join(dir, 'proxy.sock')}:/`); clients.push(client);
    // Resolve on receipt. Do not retain the earlier large reply during the next transfer.
    const pending = new Map();
    client.on('message', data => {
      const message = JSON.parse(data.toString());
      pending.get(message.id)?.(message);
    });
    await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
    let id = 0;
    const rpc = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id, request = JSON.stringify({ id: n, method, params });
      const timer = setTimeout(() => { pending.delete(n); reject(new Error(`${method} timed out`)); }, 10_000);
      pending.set(n, reply => { clearTimeout(timer); pending.delete(n); resolve(reply); });
      client.send(request);
    });
    return { rpc };
  };
  f.thread = (id, version, fields) => ({ id, cwd: dir, cliVersion: version, ...fields });
  t.after(async () => { for (const c of clients) c.terminate(); await proxy.close(); for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(r => upstream.close(r)); store.close(); await rm(dir, { recursive: true }); });
  return f;
}

// No versions in the name: a repair must keep every test's name (src/codex-repair.ts), and each release changes the list.
test('native Codex proxy: version gate admits exactly the built-in releases', async t => {
  const f = await scripted(t);
  // Which releases those are is the published table's business (test/compatibility.test.mjs), so that a new one changes nothing here.
  const cases = [...BUILTIN_CODEX.map((v, i) => [`v${i}`, v.replace('x', '4'), true]), ['old', '0.161.0', false], ['new', '0.999.0', false], ['pre', '0.180.0-alpha.1', false]];
  for (const [native, version, joins] of cases) {
    const tui = await f.tui(); await tui.rpc('initialize', { clientInfo: { name: native } });
    f.replies.push(f.thread(native, version, { ephemeral: false })); await tui.rpc('thread/start');
    if (joins) await until(() => f.store.endpoints().find(e => e.native === native && e.joined));
    else {
      const c = await until(() => f.store.candidates().find(c => c.native === native));
      assert.equal(c.code, 'UNTESTED_VERSION'); assert.match(c.reason, new RegExp(version.replaceAll('.', '\\.')));
      // The admitted releases are listed with their gaps: no exact one reads as a whole minor or as part of a range.
      assert.ok(c.reason.includes(`${admittedRange([])} range`)); assert.match(c.reason, /0\.162\.x–0\.164\.x, /); assert.doesNotMatch(c.reason, /0\.162\.x–0\.173|0\.178\.x|0\.178\.0–|0\.180\.x/);
      assert.equal(f.store.endpoints().some(e => e.native === native), false);
    }
  }
  process.env.AGENT_LINK_STATE = f.dir; t.after(() => { delete process.env.AGENT_LINK_STATE; });
  assert.equal(ownerRead(f.store, f.router, { method: 'hello' }).tested.codex, BUILTIN_CODEX.at(-1));
});

// The watcher admits a release by writing the allowlist; the running proxy picks it up without a restart.
test('native Codex proxy: allowlist admission joins an open refused session without reconnecting', async t => {
  const f = await scripted(t);
  const tui = await f.tui(); await tui.rpc('initialize', { clientInfo: { name: 'allowlist' } });
  f.replies.push(f.thread('v990', '0.990.0', { ephemeral: false, status: { type: 'idle' } })); await tui.rpc('thread/start');
  const c = await until(() => f.store.candidates().find(c => c.native === 'v990'));
  assert.equal(c.code, 'UNTESTED_VERSION'); assert.match(c.reason, /0\.162\.x–0\.164\.x/);
  const tunnel = [...f.proxy.tunnels][0];
  // Another session, which stays refused.
  const stays = await f.tui(); await stays.rpc('initialize', { clientInfo: { name: 'stays' } });
  f.replies.push(f.thread('v991', '0.991.0', { ephemeral: false })); await stays.rpc('thread/start');
  const { since } = await until(() => f.store.candidates().find(c => c.native === 'v991'));
  await writeFile(join(f.dir, 'codex-admitted.json'), JSON.stringify({ versions: [{ version: '0.990.0', admitted_at: new Date().toISOString(), evidence: 'test' }] }));
  const joined = await longUntil(() => f.store.endpoints().find(e => e.native === 'v990' && e.joined));
  assert.equal([...f.proxy.tunnels][0], tunnel, 'the same tunnel joined; no reconnect');
  assert.equal(f.proxy.tunnels.size, 2); assert.equal(joined.activity, 'unknown');
  const still = f.store.candidates().find(c => c.native === 'v991');
  assert.ok(still.reason.includes(`${admittedRange([])}, 0.990.0 range`), 'the refused session is told what is supported now'); assert.ok(still.supported.includes('0.990.0')); assert.equal(still.since, since);
  assert.equal(f.store.candidates().some(c => c.native === 'v990'), false);
  process.env.AGENT_LINK_STATE = f.dir; t.after(() => { delete process.env.AGENT_LINK_STATE; });
  assert.equal(ownerRead(f.store, f.router, { method: 'hello' }).tested.codex, '0.990.0');
  // Exact admission: a different patch is still refused, and its reason lists what is admitted.
  const other = await f.tui(); await other.rpc('initialize', { clientInfo: { name: 'patch' } });
  f.replies.push(f.thread('v9901', '0.990.1', { ephemeral: false })); await other.rpc('thread/start');
  const refused = await until(() => f.store.candidates().find(c => c.native === 'v9901'));
  assert.equal(refused.code, 'UNTESTED_VERSION'); assert.ok(refused.reason.includes(`${admittedRange([])}, 0.990.0 range`), refused.reason);
  // An allowlist entry for a built-in release (0.178.0) is not listed twice.
  assert.equal(admittedRange([{ version: '0.178.0', admitted_at: 'x', evidence: 'test' }, { version: '0.990.0', admitted_at: 'x', evidence: 'test' }]),
    `${admittedRange([])}, 0.990.0`);
  // A malformed allowlist admits nothing extra and does not drop who already joined.
  await writeFile(join(f.dir, 'codex-admitted.json'), '{not json');
  await sleep(2500); f.proxy.readmit();
  assert.ok(f.store.endpoints().find(e => e.native === 'v990' && e.joined));
  assert.equal(f.store.endpoints().some(e => e.native === 'v9901'), false);
});

test('native Codex proxy: helper threads keep the refusal reason and never unbind a joined thread', async t => {
  const f = await scripted(t); const { dir, store, router } = f; const helper = f.thread;
  const tui = f.tui;

  // 1. A refused real thread, then its helper: the meaningful reason survives.
  const refused = await tui(); await refused.rpc('initialize', { clientInfo: { name: 'helper-after-refusal' } });
  f.replies.push(helper('real-untested', '0.999.0', { ephemeral: false }));
  await refused.rpc('thread/start');
  await until(() => store.candidates().find(c => c.native === 'real-untested'));
  f.replies.push(helper('title-1', '0.999.0', { ephemeral: true, threadSource: 'thread_title' }));
  await refused.rpc('thread/start', { ephemeral: true });
  await sleep(20);
  assert.deepEqual(store.candidates().map(c => [c.native, c.code]), [['real-untested', 'UNTESTED_VERSION']]);

  // 2. A joined real thread, then helpers (ephemeral, or flagged only by threadSource): it stays joined and reachable.
  const joined = await tui(); await joined.rpc('initialize', { clientInfo: { name: 'helper-after-join' } });
  f.replies.push(helper('real-joined', '0.162.1', { ephemeral: false }));
  await joined.rpc('thread/start');
  const target = await until(() => store.endpoints().find(e => e.native === 'real-joined' && e.joined));
  f.replies.push(helper('title-2', '0.162.1', { ephemeral: true, threadSource: 'thread_title' }));
  await joined.rpc('thread/start', { ephemeral: true });
  f.replies.push(helper('title-3', '0.162.1', { ephemeral: false, threadSource: 'thread_title' }));
  await joined.rpc('thread/start');
  await sleep(20);
  const after = store.endpoint(target.id);
  assert.equal(after.joined, true, 'a helper thread must not unbind the visible thread');
  assert.equal(after.generation, target.generation);
  assert.equal(store.endpoints().some(e => /^title-/.test(e.native)), false, 'helpers never join');
  assert.equal(store.candidates().some(c => /^title-/.test(c.native ?? '')), false, 'helpers are not candidates');
  const sender = store.join({ native: 'other', name: 'other', harness: 'codex', cwd: dir, binding: 'other', seen: Date.now() });
  const note = router.send(sender.id, 'n1', { to: target.id, kind: 'notification', body: 'still reachable' });
  await router.tick();
  assert.equal(store.message(note.id).state, 'delivered');
  assert.equal(f.submitted.params.threadId, 'real-joined');

  // 3. Genuinely ineligible threads still explain themselves.
  const early = await tui();
  f.replies.push(helper('before-initialize', '0.162.1', { ephemeral: false }));
  await early.rpc('thread/start');
  await until(() => store.candidates().find(c => c.native === 'before-initialize' && c.code === 'INELIGIBLE_THREAD'));
  assert.equal(store.endpoints().some(e => e.native === 'before-initialize'), false);
});

// Codex 0.163's plugin/list reply is ~16.2 MiB; the proxy's old 16 MiB cap dropped the tunnel and the TUI looped reconnecting.
test('native Codex proxy: large native messages pass both ways and keep the tunnel open', async t => {
  const f = await scripted(t);
  const tui = await f.tui(); await tui.rpc('initialize', { clientInfo: { name: 'large-messages' } });
  for (const mib of [17, 40]) {
    const bytes = mib * 1024 * 1024;
    const reply = await tui.rpc('plugin/list', { bytes });
    assert.equal(reply.result?.data?.length, bytes, `${mib} MiB server reply arrives whole`);
  }
  const big = 'q'.repeat(17 * 1024 * 1024);
  const echoed = await tui.rpc('size/echo', { big });
  assert.ok(echoed.result?.bytes > big.length, '17 MiB TUI request reaches the server');
  f.replies.push(f.thread('after-large', '0.163.0', { ephemeral: false })); await tui.rpc('thread/start');
  await until(() => f.store.endpoints().find(e => e.native === 'after-large' && e.joined));
});

// Owner opt-in steering: peer input joins the running turn with turn/steer instead of waiting for idle.
test('native Codex proxy: opt-in steer delivers into the running turn; refusal waits for idle', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/px-'));
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  let native, busy = false, refuse = false, completeBeforeAck, turns = 0; const calls = [];
  const emit = (method, params) => native.send(JSON.stringify({ method, params }));
  wss.on('connection', ws => {
    native = ws;
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (!m.method || m.id === undefined) return;
      calls.push(m);
      if (m.method === 'turn/steer' && refuse) { ws.send(JSON.stringify({ id: m.id, error: { code: -32600, message: 'cannot steer a review turn' } })); return; }
      if (m.method === 'turn/steer' && completeBeforeAck) {
        // The turn finishes before Codex acknowledges the steer.
        const turn = completeBeforeAck; completeBeforeAck = undefined; busy = false;
        emit('item/completed', { threadId: 'steer-thread', turnId: turn, item: { type: 'agentMessage', text: 'mixed answer', phase: 'final_answer' } });
        emit('turn/completed', { threadId: 'steer-thread', turn: { id: turn, status: 'completed' } });
        setTimeout(() => ws.send(JSON.stringify({ id: m.id, result: { turnId: turn } })), 50); return;
      }
      let result = {};
      if (m.method === 'thread/start') result = { thread: { id: 'steer-thread', cwd: dir, cliVersion: '0.164.0', ephemeral: false } };
      if (m.method === 'thread/read') result = { thread: { id: 'steer-thread', status: { type: busy ? 'active' : 'idle' } } };
      if (m.method === 'turn/start') result = { turn: { id: `native-turn-${++turns}` } };
      if (m.method === 'turn/steer') result = { turnId: m.params.expectedTurnId };
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await new Promise(r => upstream.listen(join(dir, 'up.sock'), r));
  const proxy = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'), () => {});
  await proxy.start(); router.adapters.set('codex', proxy);
  const client = new WebSocket(`ws+unix://${join(dir, 'proxy.sock')}:/`);
  const received = []; client.on('message', data => received.push(JSON.parse(data.toString())));
  await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
  t.after(async () => { client.terminate(); await proxy.close(); for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(r => upstream.close(r)); store.close(); await rm(dir, { recursive: true }); });
  client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'steer' } } }));
  await until(() => received.find(m => m.id === 1));
  client.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
  const target = await until(() => store.endpoints().find(e => e.native === 'steer-thread' && e.joined));
  const sender = store.join({ native: 'other', name: 'other', harness: 'codex', cwd: dir, binding: 'other', seen: Date.now() });
  const send = (key, kind = 'notification', body = key) => router.send(sender.id, key, { to: target.id, kind, body });
  const steers = () => calls.filter(m => m.method === 'turn/steer');
  const starts = () => calls.filter(m => m.method === 'turn/start');
  const fromTarget = () => store.messages().filter(m => m.from_id === target.id);

  // A human-started turn is running.
  busy = true; emit('turn/started', { threadId: 'steer-thread', turn: { id: 'human-turn-1', status: 'inProgress' } });
  await until(() => store.endpoint(target.id).activity === 'busy');
  const off = send('off');
  await router.tick(); await router.tick();
  assert.equal(proxy.steering, false, 'steering is opt-in');
  assert.equal(store.message(off.id).state, 'queued'); assert.equal(steers().length, 0); assert.equal(starts().length, 0);

  proxy.steering = true;
  await router.tick();
  assert.equal(store.message(off.id).state, 'delivered'); assert.equal(store.message(off.id).turn_id, 'human-turn-1');
  const [steer] = steers();
  assert.deepEqual(Object.keys(steer.params).sort(), ['expectedTurnId', 'input', 'threadId'], 'no settings or permission overrides');
  assert.equal(steer.params.threadId, 'steer-thread'); assert.equal(steer.params.expectedTurnId, 'human-turn-1');
  assert.match(steer.params.input[0].text, /Delivered into your running turn/); assert.match(steer.params.input[0].text, /\n\noff$/);
  assert.equal(starts().length, 0, 'steering never starts a turn');

  // A steered request is not auto-answered by the turn it joined.
  const steeredRequest = send('steered-request', 'request');
  await router.tick();
  assert.equal(store.message(steeredRequest.id).state, 'delivered'); assert.equal(steers().length, 2);
  emit('item/completed', { threadId: 'steer-thread', turnId: 'human-turn-1', item: { type: 'agentMessage', text: 'human work done', phase: 'final_answer' } });
  busy = false; emit('turn/completed', { threadId: 'steer-thread', turn: { id: 'human-turn-1', status: 'completed' } });
  await sleep(20); proxy.flush();
  assert.equal(store.message(steeredRequest.id).request_state, 'open'); assert.deepEqual(fromTarget(), []);

  // A turn agent-link started for a request is no longer clean once another message is steered into it.
  const owned = send('owned-request', 'request');
  await router.tick();
  assert.equal(starts().length, 1); assert.equal(store.message(owned.id).turn_id, 'native-turn-1');
  busy = true; emit('turn/started', { threadId: 'steer-thread', turn: { id: 'native-turn-1', status: 'inProgress' } });
  await until(() => store.endpoint(target.id).activity === 'busy');
  const extra = send('extra'); completeBeforeAck = 'native-turn-1';
  await router.tick();
  assert.equal(store.message(extra.id).state, 'delivered'); assert.equal(steers().at(-1).params.expectedTurnId, 'native-turn-1');
  await sleep(20); proxy.flush();
  assert.equal(store.message(owned.id).request_state, 'open', 'mixed output is not forwarded as the answer'); assert.deepEqual(fromTarget(), []);

  // A turn that refuses steering is tried once; the message waits and is delivered by turn/start when idle.
  busy = true; refuse = true; emit('turn/started', { threadId: 'steer-thread', turn: { id: 'review-turn', status: 'inProgress' } });
  await until(() => store.endpoint(target.id).activity === 'busy');
  const refused = send('refused');
  const steersBefore = steers().length;
  await router.tick(); await router.tick(); await router.tick();
  assert.equal(steers().length, steersBefore + 1, 'a refusing turn is not steered again');
  assert.equal(store.message(refused.id).state, 'queued'); assert.equal(store.message(refused.id).reason, 'native busy; waiting for idle');
  assert.equal(store.noticesFor(refused.id).length, 0);
  busy = false; refuse = false; emit('turn/completed', { threadId: 'steer-thread', turn: { id: 'review-turn', status: 'completed' } });
  await sleep(20); await router.tick();
  assert.equal(store.message(refused.id).state, 'delivered'); assert.equal(starts().length, 2);
  assert.doesNotMatch(starts()[1].params.input[0].text, /Delivered into your running turn/);
  assert.match(starts()[1].params.input[0].text, /\n\nrefused$/);

  // A refused steer added nothing, so the turn agent-link started for a request still forwards its clean answer.
  emit('turn/completed', { threadId: 'steer-thread', turn: { id: 'native-turn-2', status: 'completed' } });
  const clean = send('clean-request', 'request');
  await router.tick();
  assert.equal(starts().length, 3); assert.equal(store.message(clean.id).turn_id, 'native-turn-3');
  busy = true; refuse = true; emit('turn/started', { threadId: 'steer-thread', turn: { id: 'native-turn-3', status: 'inProgress' } });
  await until(() => store.endpoint(target.id).activity === 'busy');
  const bounced = send('bounced');
  await router.tick();
  assert.equal(steers().at(-1).params.expectedTurnId, 'native-turn-3'); assert.equal(store.message(bounced.id).state, 'queued');
  emit('item/completed', { threadId: 'steer-thread', turnId: 'native-turn-3', item: { type: 'agentMessage', text: 'clean original answer', phase: 'final_answer' } });
  busy = false; refuse = false; emit('turn/completed', { threadId: 'steer-thread', turn: { id: 'native-turn-3', status: 'completed' } });
  await until(() => store.message(clean.id).request_state === 'answered');
  assert.equal(fromTarget().find(m => m.in_reply_to === clean.id).body, 'clean original answer');
});

// Codex retitles a thread after its first turn; peers address the endpoint by name, so a rejoin keeps the pinned name.
test('native Codex proxy: pinned name survives a rejoin with a new generation and a retitled thread', async t => {
  const f = await scripted(t);
  const first = await f.tui(); await first.rpc('initialize', { clientInfo: { name: 'pin' } });
  f.replies.push(f.thread('0199-pinned-thread-ce132886', '0.164.0', { ephemeral: false, name: '' })); await first.rpc('thread/start');
  const joined = await until(() => f.store.endpoints().find(e => e.native === '0199-pinned-thread-ce132886' && e.joined));
  assert.equal(joined.name, 'codex-ce132886');
  f.store.rename(joined.id, 'w1'); // what spawn's worker.bind does
  const plain = await f.tui(); await plain.rpc('initialize', { clientInfo: { name: 'plain' } });
  f.replies.push(f.thread('plain-thread-00000001', '0.164.0', { ephemeral: false, name: '' })); await plain.rpc('thread/start');
  const unpinned = await until(() => f.store.endpoints().find(e => e.native === 'plain-thread-00000001' && e.joined));
  // Drop both tunnels (a daemon restart looks the same to the store), then rejoin with Codex's auto-titles.
  for (const tunnel of [...f.proxy.tunnels]) tunnel.close();
  await until(() => !f.store.endpoint(joined.id).joined && !f.store.endpoint(unpinned.id).joined);
  const again = await f.tui(); await again.rpc('initialize', { clientInfo: { name: 'pin-again' } });
  f.replies.push(f.thread('0199-pinned-thread-ce132886', '0.164.0', { ephemeral: false, name: 'Reply with READY' })); await again.rpc('thread/start');
  const rejoined = await until(() => { const e = f.store.endpoint(joined.id); return e.joined && e; });
  assert.equal(rejoined.name, 'w1'); assert.equal(rejoined.id, joined.id); assert.equal(rejoined.generation, joined.generation + 1);
  assert.equal(f.store.resolve('w1').id, joined.id); assert.equal(f.store.resolve(joined.id).id, joined.id);
  const plainAgain = await f.tui(); await plainAgain.rpc('initialize', { clientInfo: { name: 'plain-again' } });
  f.replies.push(f.thread('plain-thread-00000001', '0.164.0', { ephemeral: false, name: 'Fix the parser' })); await plainAgain.rpc('thread/start');
  const back = await until(() => { const e = f.store.endpoint(unpinned.id); return e.joined && e; });
  assert.equal(back.name, 'codex-00000001', 'a non-spawned Codex endpoint keeps its first name');
});

// A subagent thread opened in the TUI joins like any thread, but flagged, so owners can tell it from the main thread
// (the Paradev pane reporter never reports it as the pane's session). Codex marks one with parentThreadId or source.subAgent.
test('native Codex proxy: subagent threads join flagged; main and forked threads do not', async t => {
  const f = await scripted(t);
  const tui = await f.tui(); await tui.rpc('initialize', { clientInfo: { name: 'sub' } });
  const cases = [
    ['main-thread', { source: 'cli', parentThreadId: null }, false],
    ['spawned-sub', { source: { subAgent: { thread_spawn: { parent_thread_id: 'main-thread', depth: 1 } } }, parentThreadId: 'main-thread' }, true],
    ['review-sub', { source: { subAgent: 'review' } }, true],
    ['parent-only', { parentThreadId: 'main-thread' }, true],
    ['forked', { source: 'cli', forkedFromId: 'main-thread', parentThreadId: null }, false],
    ['older-release', {}, false],
  ];
  for (const [native, fields, subagent] of cases) {
    f.replies.push(f.thread(native, '0.164.0', { ephemeral: false, ...fields })); await tui.rpc('thread/start');
    const e = await until(() => f.store.endpoints().find(e => e.native === native && e.joined));
    assert.equal(e.subagent, subagent, native);
    const joined = f.store.events(0, 10000).filter(ev => ev.type === 'endpoint.joined' && ev.data.native === native).at(-1);
    assert.equal(joined.data.subagent, subagent, `${native}: the owner event carries the flag`);
  }
});

// Goal mode: Codex starts the next goal turn the moment one ends, so the thread is never idle. A busy thread whose
// goal is active is steered without the owner's codex.steer; any other goal state waits for idle as before.
test('native Codex proxy: goal — an active goal is steered without opt-in; paused, cleared or unknown goals wait', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/px-'));
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  let native, busy = false, goalGet = 'error', turns = 0; const calls = [];
  const emit = (method, params) => native.send(JSON.stringify({ method, params }));
  wss.on('connection', ws => {
    native = ws;
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (!m.method || m.id === undefined) return;
      calls.push(m);
      if (m.method === 'thread/goal/get' && goalGet === 'error') { ws.send(JSON.stringify({ id: m.id, error: { code: -32601, message: 'method not found' } })); return; }
      let result = {};
      if (m.method === 'thread/start') result = { thread: { id: 'goal-thread', cwd: dir, cliVersion: '0.164.0', ephemeral: false } };
      if (m.method === 'thread/read') result = { thread: { id: 'goal-thread', status: { type: busy ? 'active' : 'idle' } } };
      if (m.method === 'thread/goal/get') result = { goal: { threadId: 'goal-thread', objective: 'migrate', status: goalGet } };
      if (m.method === 'turn/start') result = { turn: { id: `native-turn-${++turns}` } };
      if (m.method === 'turn/steer') result = { turnId: m.params.expectedTurnId };
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await new Promise(r => upstream.listen(join(dir, 'up.sock'), r));
  const proxy = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'), () => {});
  await proxy.start(); router.adapters.set('codex', proxy);
  const client = new WebSocket(`ws+unix://${join(dir, 'proxy.sock')}:/`);
  const received = []; client.on('message', data => received.push(JSON.parse(data.toString())));
  await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
  t.after(async () => { client.terminate(); await proxy.close(); for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(r => upstream.close(r)); store.close(); await rm(dir, { recursive: true }); });
  client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'goal' } } }));
  await until(() => received.find(m => m.id === 1));
  client.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
  const target = await until(() => store.endpoints().find(e => e.native === 'goal-thread' && e.joined));
  const sender = store.join({ native: 'other', name: 'other', harness: 'codex', cwd: dir, binding: 'other', seen: Date.now() });
  const send = (key, kind = 'notification', body = key) => router.send(sender.id, key, { to: target.id, kind, body });
  const steers = () => calls.filter(m => m.method === 'turn/steer');
  const starts = () => calls.filter(m => m.method === 'turn/start');
  const goalGets = () => calls.filter(m => m.method === 'thread/goal/get');
  assert.equal(proxy.steering, false, 'the owner has not opted in');

  // A Codex without the goal surface (thread/goal/get errors) is not a goal thread: the busy turn is not steered.
  busy = true; emit('turn/started', { threadId: 'goal-thread', turn: { id: 'goal-turn-1', status: 'inProgress' } });
  await until(() => store.endpoint(target.id).activity === 'busy');
  const first = send('first');
  await router.tick(); await router.tick();
  assert.ok(goalGets().length >= 1, 'the probe asks for the busy thread\'s goal');
  assert.deepEqual(goalGets()[0].params, { threadId: 'goal-thread' });
  assert.equal(store.message(first.id).state, 'queued'); assert.equal(steers().length, 0);

  // The goal becomes active (notification on the TUI's connection): the running turn is steered.
  emit('thread/goal/updated', { threadId: 'goal-thread', turnId: 'goal-turn-1', goal: { threadId: 'goal-thread', objective: 'migrate', status: 'active' } });
  await sleep(20); await router.tick();
  assert.equal(store.message(first.id).state, 'delivered'); assert.equal(store.message(first.id).turn_id, 'goal-turn-1');
  const [steer] = steers();
  assert.deepEqual(Object.keys(steer.params).sort(), ['expectedTurnId', 'input', 'threadId'], 'no settings or permission overrides');
  assert.equal(steer.params.threadId, 'goal-thread'); assert.equal(steer.params.expectedTurnId, 'goal-turn-1');
  assert.match(steer.params.input[0].text, /Delivered into your running turn/); assert.match(steer.params.input[0].text, /\n\nfirst$/);
  assert.equal(starts().length, 0, 'goal steering never starts a turn');

  // Paused, then cleared: not steered.
  emit('thread/goal/updated', { threadId: 'goal-thread', goal: { threadId: 'goal-thread', objective: 'migrate', status: 'paused' } });
  await sleep(20);
  const second = send('second');
  await router.tick(); await router.tick();
  assert.equal(store.message(second.id).state, 'queued', 'a paused goal is not steered'); assert.equal(steers().length, 1);
  emit('thread/goal/cleared', { threadId: 'goal-thread' });
  await sleep(20); await router.tick();
  assert.equal(store.message(second.id).state, 'queued', 'a cleared goal is not steered'); assert.equal(steers().length, 1);

  // Attached mid-goal with no notification heard (e.g. after a daemon restart): thread/goal/get finds it active.
  proxy.goals.clear(); goalGet = 'active';
  const gets = goalGets().length;
  await router.tick();
  assert.ok(goalGets().length > gets);
  assert.equal(store.message(second.id).state, 'delivered'); assert.equal(steers().at(-1).params.expectedTurnId, 'goal-turn-1');

  // Goal paused and the turn ends: the waiting message is started as a new turn, not steered.
  emit('thread/goal/updated', { threadId: 'goal-thread', goal: { threadId: 'goal-thread', objective: 'migrate', status: 'paused' } });
  await sleep(20);
  const third = send('third');
  await router.tick();
  assert.equal(store.message(third.id).state, 'queued'); const steered = steers().length;
  busy = false; emit('turn/completed', { threadId: 'goal-thread', turn: { id: 'goal-turn-1', status: 'completed' } });
  await sleep(20); await router.tick();
  assert.equal(store.message(third.id).state, 'delivered'); assert.equal(starts().length, 1); assert.equal(steers().length, steered);
  assert.doesNotMatch(starts()[0].params.input[0].text, /Delivered into your running turn/);
});

// Review F1 (second review): a thread/goal/get answer that arrives after a newer goal notification is stale and
// must not win: a goal paused, completed or cleared while the lookup was in flight is not steered.
test('native Codex proxy: goal — a late thread/goal/get answer never overrides a newer goal notification', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/px-'));
  const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  let native; const calls = [], held = [];
  const emit = (method, params) => native.send(JSON.stringify({ method, params }));
  wss.on('connection', ws => {
    native = ws;
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (!m.method || m.id === undefined) return;
      calls.push(m);
      if (m.method === 'thread/goal/get') { held.push(m.id); return; } // answered later, by the test
      let result = {};
      if (m.method === 'thread/start') result = { thread: { id: 'late-thread', cwd: dir, cliVersion: '0.164.0', ephemeral: false } };
      if (m.method === 'thread/read') result = { thread: { id: 'late-thread', status: { type: 'active' } } };
      if (m.method === 'turn/steer') result = { turnId: m.params.expectedTurnId };
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await new Promise(r => upstream.listen(join(dir, 'up.sock'), r));
  const proxy = new Codex(store, router, join(dir, 'proxy.sock'), join(dir, 'up.sock'), () => {});
  await proxy.start(); router.adapters.set('codex', proxy);
  const client = new WebSocket(`ws+unix://${join(dir, 'proxy.sock')}:/`);
  const received = []; client.on('message', data => received.push(JSON.parse(data.toString())));
  await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
  t.after(async () => { client.terminate(); await proxy.close(); for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(r => upstream.close(r)); store.close(); await rm(dir, { recursive: true }); });
  client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'late' } } }));
  await until(() => received.find(m => m.id === 1));
  client.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
  const target = await until(() => store.endpoints().find(e => e.native === 'late-thread' && e.joined));
  const sender = store.join({ native: 'other', name: 'other', harness: 'codex', cwd: dir, binding: 'other', seen: Date.now() });
  emit('turn/started', { threadId: 'late-thread', turn: { id: 'late-turn', status: 'inProgress' } });
  await until(() => store.endpoint(target.id).activity === 'busy');
  const steers = () => calls.filter(m => m.method === 'turn/steer');
  const newer = [
    ['paused', () => emit('thread/goal/updated', { threadId: 'late-thread', goal: { threadId: 'late-thread', objective: 'x', status: 'paused' } })],
    ['complete', () => emit('thread/goal/updated', { threadId: 'late-thread', goal: { threadId: 'late-thread', objective: 'x', status: 'complete' } })],
    ['cleared', () => emit('thread/goal/cleared', { threadId: 'late-thread' })],
  ];
  for (const [label, notify] of newer) {
    proxy.goals.clear(); // nothing heard: the probe looks the goal up
    const m = router.send(sender.id, `late-${label}`, { to: target.id, kind: 'notification', body: label });
    const tick = router.tick();
    await until(() => held.length > 0);
    notify(); await sleep(20); // the newer notification arrives while the lookup is in flight
    native.send(JSON.stringify({ id: held.shift(), result: { goal: { threadId: 'late-thread', objective: 'x', status: 'active' } } })); // the stale answer
    await tick; await router.tick();
    assert.equal(store.message(m.id).state, 'queued', `${label}: a stale active answer does not steer`);
    assert.equal(steers().length, 0, `${label}: no turn/steer`);
    store.patch(m.id, { state: 'failed', reason: 'test cleanup' });
  }
});
