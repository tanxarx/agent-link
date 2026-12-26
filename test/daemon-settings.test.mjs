// Boundary owner: the daemon as a value (build 7). Settings instead of the environment, the production dispatch as a
// function, and the scheduler step a test can run. Catches: two daemons sharing state through process.env, a tool
// call attributed to the wrong endpoint, a step that does not expire while paused, and an advertised method list that
// drifts from the handlers. Never sets process.env; never sleeps for a step.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { startDaemon } from '../dist/daemon.js';
import { serve, dispatchTool, OWNER_METHODS, OWNER_HANDLERS } from '../dist/dispatch.js';
import { call } from '../dist/ipc.js';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Grok } from '../dist/grok.js';
import { execFileSync } from 'node:child_process';

const state = t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/ds-'));
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const env = () => ({ state: process.env.AGENT_LINK_STATE, socket: process.env.AGENT_LINK_SOCKET });
const codexCall = (thread, callId, tool, args) => ({ method: 'tool', tool, args, meta: { 'x-codex-turn-metadata': { thread_id: thread }, callId } });

test('daemons: two in one process on two state directories, without the environment; mail never crosses', async t => {
  const before = env();
  const [dirA, dirB] = [state(t), state(t)];
  const a = await startDaemon({ state: dirA, tickMs: false }); t.after(() => a.close());
  const b = await startDaemon({ state: dirB, tickMs: false }); t.after(() => b.close());
  assert.deepEqual(env(), before, 'process.env untouched');
  assert.equal(a.settings.socket, join(dirA, 'tools.sock')); assert.equal(b.settings.socket, join(dirB, 'tools.sock'));
  assert.equal(a.settings.state, dirA);
  for (const d of [a, b]) assert.equal((await call(d.settings.socket, { method: 'status' })).paused, false);
  // A message sent through A's socket, between two Codex sessions joined in A.
  const join_ = (d, native) => d.store.join({ native, harness: 'codex', name: native, cwd: '/', binding: native, seen: Date.now() });
  join_(a, 'thread-a1'); const to = join_(a, 'thread-a2');
  const sent = await call(a.settings.socket, codexCall('thread-a1', 'call-1', 'send', { to: to.id, kind: 'notification', body: 'only in A' }));
  assert.equal(sent.status, 'accepted');
  assert.equal(a.store.message(sent.id).body, 'only in A');
  assert.deepEqual(b.store.messages(), [], 'B never sees it');
  await assert.rejects(call(b.settings.socket, codexCall('thread-a1', 'call-2', 'send', { to: to.id, kind: 'notification', body: 'x' })), /Codex thread is not joined/);
  // Each closes on its own.
  await a.close();
  await assert.rejects(call(a.settings.socket, { method: 'status' }));
  assert.equal((await call(b.settings.socket, { method: 'status' })).paused, false);
});

test('dispatch: a Grok token reaches its endpoint; a session that left is refused; after a rejoin the old generation\'s request cannot be answered', t => {
  const dir = state(t), store = new Store(join(dir, 'mail.sqlite')); t.after(() => store.close());
  const router = new Router(store);
  const grok = new Grok(store, router, { mcpScript: '/fixture/mcp.mjs', toolSocket: join(dir, 'tools.sock'), leaderSockets: [join(dir, 'none.sock')], registry: join(dir, 'none.json') });
  t.after(() => grok.close());
  const deps = { store, router, grok };
  const g = store.join({ native: 'grok-session', harness: 'grok', name: 'g', cwd: '/', binding: 'b1', seen: Date.now() });
  const codex = store.join({ native: 'thread-c', harness: 'codex', name: 'c', cwd: '/', binding: 'c', seen: Date.now() });
  const token = 'T'.repeat(43); store.saveGrokToken('grok-session', token);
  const grokCall = (invocation, tool, args) => ({ method: 'tool', grokToken: token, invocation, tool, args });
  // (a) The right endpoint.
  assert.ok(dispatchTool(deps, grokCall('i1', 'list_agents', {})).some(e => e.id === g.id));
  const sent = dispatchTool(deps, grokCall('i2', 'send', { to: codex.id, kind: 'notification', body: 'from grok' }));
  const m = store.message(sent.id);
  assert.equal(m.from_id, g.id); assert.equal(m.from_gen, g.generation);
  // A request to the Grok session at its current generation, still open.
  const asked = store.message(router.send(codex.id, 'ask', { to: g.id, kind: 'request', body: 'question' }).id);
  assert.equal(asked.to_gen, 1);
  // (b) The session left: refused.
  store.leave(g.id);
  assert.throws(() => dispatchTool(deps, grokCall('i3', 'list_agents', {})), /Grok session is not joined at an authenticated native binding/);
  // (c) Rejoined at a new generation: the token resolves to it; the old generation's request cannot be answered.
  const again = store.join({ native: 'grok-session', harness: 'grok', name: 'g', cwd: '/', binding: 'b2', seen: Date.now() });
  assert.equal(again.generation, 2);
  const later = store.message(dispatchTool(deps, grokCall('i4', 'send', { to: codex.id, kind: 'notification', body: 'again' })).id);
  assert.equal(later.from_gen, 2);
  assert.throws(() => dispatchTool(deps, grokCall('i5', 'reply', { message_id: asked.id, body: 'late answer' })), /caller is not the intended responder/);
  assert.equal(store.message(asked.id).request_state, 'open');
});

test('step: a manual step expires while paused, delivers nothing while paused, and drains the notice in the step', async t => {
  const d = await startDaemon({ state: state(t), tickMs: false, limits: { ttl: 60_000 } }); t.after(() => d.close());
  assert.equal(d.settings.limits.ttl, 60_000); assert.equal(d.router.limits.ttl, 60_000); assert.equal(d.settings.limits.pair, 20);
  let delivered = 0;
  d.router.adapters.set('claude', { async deliver() { delivered++; return { state: 'delivered' }; } });
  const join_ = n => d.store.join({ native: n, harness: 'claude', name: n, cwd: '/', binding: n, seen: Date.now(), activity: 'idle' });
  const a = join_('a'), b = join_('b');
  const lapsed = d.router.send(a.id, 'k1', { to: b.id, kind: 'notification', body: 'late' });
  d.store.patch(lapsed.id, { expires_at: Date.now() - 1 });
  const waiting = d.router.send(a.id, 'k2', { to: b.id, kind: 'notification', body: 'later' });
  await call(d.settings.socket, { method: 'pause' });
  d.step(); await d.router.settle();
  assert.equal(d.store.message(lapsed.id).state, 'failed', 'expired while paused');
  assert.deepEqual(d.store.unsentNotices(), [], 'its notice drained in the step');
  assert.equal(d.store.message(waiting.id).state, 'queued'); assert.equal(delivered, 0, 'nothing delivered while paused');
  await call(d.settings.socket, { method: 'resume' });
  d.step(); await d.router.settle();
  assert.equal(d.store.message(waiting.id).state, 'delivered');
});

test('serve: every request before start-up completes is refused with STARTING', async () => {
  for (const request of [{ method: 'status' }, { method: 'hello' }, { method: 'tool', tool: 'list_agents' }])
    await assert.rejects(serve(undefined, request), e => e.code === 'STARTING' && e.message === 'daemon is starting');
});

test('owner methods: the advertised list is the handler table, in today\'s order', async t => {
  assert.deepEqual(OWNER_METHODS, ['hello', 'endpoints', 'candidates', 'messages', 'subscribe', 'resolve', 'list', 'trace', 'status', 'pause', 'resume',
    'workers', 'escalations', 'codex.serve', 'daemon.usage', 'daemon.stop', 'worker.reserve', 'worker.bind', 'worker.update', 'worker.kill']);
  for (const method of OWNER_METHODS) assert.ok(method === 'subscribe' ? OWNER_HANDLERS[method] === 'stream' : typeof OWNER_HANDLERS[method] === 'function', method);
  const d = await startDaemon({ state: state(t), tickMs: false }); t.after(() => d.close());
  assert.deepEqual((await call(d.settings.socket, { method: 'hello' })).methods, OWNER_METHODS);
  await assert.rejects(call(d.settings.socket, { method: 'nope' }), e => e.code === 'UNKNOWN_METHOD');
  await assert.rejects(call(d.settings.socket, { method: 'toString' }), e => e.code === 'UNKNOWN_METHOD', 'not a prototype method');
});

test('owner module: OWNER_METHODS is still exported, and tested() without a path reads the state directory as before', t => {
  const dir = state(t);
  writeFileSync(join(dir, 'codex-admitted.json'), JSON.stringify({ versions: [{ version: '0.999.1', admitted_at: new Date().toISOString(), evidence: 'test' }] }));
  // In a child with its own environment: this process's environment is never set.
  const script = `import { OWNER_METHODS, tested } from ${JSON.stringify(new URL('../dist/owner.js', import.meta.url).href)};
    import { OWNER_METHODS as fromDispatch } from ${JSON.stringify(new URL('../dist/dispatch.js', import.meta.url).href)};
    console.log(JSON.stringify({ same: OWNER_METHODS === fromDispatch, codex: tested().codex, explicit: tested(process.argv[1]).codex }));`;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script, join(dir, 'codex-admitted.json')],
    { encoding: 'utf8', env: { ...process.env, AGENT_LINK_STATE: dir } }));
  assert.deepEqual(out, { same: true, codex: '0.999.1', explicit: '0.999.1' });
});

test('settings: with Codex off, a long state directory works with a short socket of its own; with Codex on it is refused', async t => {
  const dir = state(t), long = join(dir, 'x'.repeat(90)); mkdirSync(long, { mode: 0o700 }); const socket = join(dir, 't.sock');
  await assert.rejects(startDaemon({ state: long, socket, tickMs: false }), /socket path is \d+ bytes and this system allows \d+: .*codex\.sock/);
  writeFileSync(join(long, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  const d = await startDaemon({ state: long, socket, tickMs: false }); await d.close();
});
