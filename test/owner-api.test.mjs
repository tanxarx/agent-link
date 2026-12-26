// Owner API boundary: real private Unix socket + durable mailbox, not a mocked handler.
// Guards version discovery, cursor loss/restart, JSON streaming/backpressure, and audited
// explicit resolution. Existing router/CLI tests do not exercise these wire contracts.
// Native refusal diagnostics are exercised through real registry/socket/process facts.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { connect, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { startDaemon } from '../dist/daemon.js';
import { Subscriptions } from '../dist/owner.js';
import { BUILTIN_CODEX } from '../dist/admitted.js';
import { call } from '../dist/ipc.js';
import { Store } from '../dist/store.js';
import { Peers, processStart } from '../dist/peers.js';

async function until(check, message = 'condition', ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const result = check(); if (result) return result; await sleep(20); }
  throw new Error(`timed out: ${message}`);
}
async function setup(t) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/oa-'));
  await writeFile(join(dir, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  const old = process.env.AGENT_LINK_STATE; process.env.AGENT_LINK_STATE = dir;
  let daemon = await startDaemon();
  const socket = join(dir, 'tools.sock');
  t.after(async () => { await daemon.close(); if (old === undefined) delete process.env.AGENT_LINK_STATE; else process.env.AGENT_LINK_STATE = old; await rm(dir, { recursive: true }); });
  const api = (method, args = {}) => call(socket, { method, ...args });
  await api('pause');
  const peer = native => daemon.store.join({ native, harness: 'service', name: native, cwd: dir, binding: native, seen: Date.now(), activity: 'idle', pid: process.pid });
  const a = peer('sender'), b = peer('recipient');
  const send = (key = 'one', kind = 'notification') => daemon.router.send(a.id, key, { to: b.id, kind, body: 'owner API payload' });
  return { dir, socket, api, a, b, peer, send, get daemon() { return daemon; }, async restart() { await daemon.close(); daemon = await startDaemon(); } };
}
function stream(socket, after_seq) {
  const conn = connect(socket); const events = []; let buf = '';
  conn.setEncoding('utf8'); conn.on('error', () => {});
  conn.on('connect', () => conn.write(JSON.stringify({ method: 'subscribe', after_seq }) + '\n'));
  conn.on('data', chunk => { buf += chunk; while (buf.includes('\n')) { const i = buf.indexOf('\n'); events.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  return { conn, events };
}

test('inspection: capability discovery, retained identities, validation and structured errors on the socket', async t => {
  const f = await setup(t);
  const hello = await f.api('hello');
  assert.equal(hello.api, 1); assert.match(hello.version, /^\d+\.\d+\.\d+/);
  assert.ok(hello.methods.includes('messages')); assert.ok(hello.methods.includes('subscribe'));
  assert.equal(hello.limits.body_max, 16384); assert.equal(hello.limits.hop, f.daemon.router.limits.hop);
  assert.equal(hello.tested.codex, BUILTIN_CODEX.at(-1)); assert.equal(hello.tested.grok, '1.0.52');
  f.daemon.store.leave(f.b.id);
  assert.ok(!(await f.api('endpoints')).some(e => e.id === f.b.id));
  const left = (await f.api('endpoints', { include_left: true })).find(e => e.id === f.b.id);
  assert.equal(left.name, 'recipient'); assert.equal(left.joined, false); assert.ok(left.left_at > 0);
  assert.equal(left.activity, 'unknown'); assert.equal(left.pid, process.pid);
  assert.deepEqual(await f.api('candidates'), []);
  assert.deepEqual((await f.api('messages')).messages, []);
  for (const [method, args, code] of [['bogus', {}, 'UNKNOWN_METHOD'], ['trace', { id: 'missing' }, 'UNKNOWN_MESSAGE'],
    ['messages', { after_seq: -1 }, 'INVALID_ARGUMENT'], ['messages', { limit: 0 }, 'INVALID_ARGUMENT'],
    ['endpoints', { include_left: 'yes' }, 'INVALID_ARGUMENT']]) {
    await assert.rejects(f.api(method, args), e => e.code === code);
  }
  assert.equal((await f.api('status')).paused, true, 'legacy client helpers still work');
  await f.restart();
  const retained = (await f.api('endpoints', { include_left: true })).find(e => e.id === f.b.id);
  assert.equal(retained.name, 'recipient'); assert.equal(retained.left_at, left.left_at);
});

test('cursor: migration, pagination, conversation filtering, changes and restart preserve cursors', async t => {
  const f = await setup(t);
  const ids = [f.send('1').id, f.send('2').id, f.send('3').id];
  let page = await f.api('messages', { limit: 1 }); const seen = [page.messages[0].id];
  while (page.more) { page = await f.api('messages', { after_seq: page.seq, limit: 1 }); seen.push(...page.messages.map(m => m.id)); }
  assert.deepEqual(seen, ids);
  const cursor = page.seq;
  f.daemon.store.patch(ids[0], { state: 'unknown', reason: 'uncertain' });
  const changed = await f.api('messages', { after_seq: cursor });
  assert.deepEqual(changed.messages.map(m => m.id), [ids[0]]); assert.ok(changed.seq > cursor);
  const filtered = await f.api('messages', { conversation: changed.messages[0].conversation_id });
  assert.deepEqual(filtered.messages.map(m => m.id), [ids[0]]);
  await f.restart();
  const replay = await f.api('messages', { after_seq: cursor });
  assert.equal(replay.messages[0].state, 'unknown'); assert.equal(replay.messages[0].id, ids[0]);
  assert.deepEqual((await f.api('messages', { after_seq: replay.seq })).messages, []);
  // A real pre-API schema, not a new Store pretending to be a migration fixture.
  const path = join(f.dir, 'legacy.sqlite'); const legacy = new DatabaseSync(path);
  legacy.exec(`CREATE TABLE messages(id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL,in_reply_to TEXT,kind TEXT NOT NULL,
    from_id TEXT NOT NULL,from_gen INTEGER NOT NULL,to_id TEXT NOT NULL,to_gen INTEGER NOT NULL,body TEXT NOT NULL,hop INTEGER NOT NULL,
    created INTEGER NOT NULL,expires_at INTEGER NOT NULL,state TEXT NOT NULL,reason TEXT,turn_id TEXT,request_state TEXT);
    INSERT INTO messages VALUES('old','conv',NULL,'notification','from',1,'to',1,'retained',0,1,9999999999999,'delivered',NULL,NULL,NULL);`);
  legacy.close();
  let store = new Store(path);
  const migrated = store.changes(0, 1); assert.equal(migrated.messages[0].body, 'retained'); assert.ok(migrated.messages[0].updated_seq > 0);
  const seq = migrated.seq; store.close(); store = new Store(path);
  assert.deepEqual(store.changes(seq, 1).messages, []); store.close();
  // A mailbox whose endpoint event triggers predate a column (here `subagent`): reopening rebuilds them, so endpoint
  // events carry every column; triggers that are current are kept.
  const db = new DatabaseSync(path);
  const old = name => db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name).sql;
  for (const op of ['INSERT', 'UPDATE']) {
    const sql = old(`owner_endpoint_${op}`).replace(",'subagent',NEW.subagent", '').replace(' OR OLD.subagent IS NOT NEW.subagent', '');
    db.exec(`DROP TRIGGER owner_endpoint_${op}`); db.exec(sql);
    assert.ok(!old(`owner_endpoint_${op}`).includes('subagent'));
  }
  const kept = old('owner_message_INSERT');
  db.close();
  store = new Store(path);
  const e = store.join({ native: 'sub', harness: 'codex', name: 'sub', cwd: '/', binding: 'b', seen: 1, subagent: true });
  assert.deepEqual(store.events(0, 10000).filter(ev => ev.data.id === e.id).map(ev => [ev.type, ev.data.subagent]), [['endpoint.joined', true]]);
  store.leave(e.id);
  assert.deepEqual(store.events(0, 10000).filter(ev => ev.data.id === e.id).map(ev => [ev.type, ev.data.subagent]),
    [['endpoint.joined', true], ['endpoint.left', true]]);
  store.close();
  const reopened = new DatabaseSync(path);
  assert.equal(reopened.prepare("SELECT sql FROM sqlite_master WHERE name='owner_message_INSERT'").get().sql, kept);
  reopened.close();
});

test('subscription: ordered replay, native changes, idle lifetime, resync and bounded slow consumers', async t => {
  const f = await setup(t);
  const baseline = (await f.api('hello')).seq;
  const s = stream(f.socket, baseline); t.after(() => s.conn.destroy());
  f.daemon.store.activity(f.b.id, 'busy');
  const accepted = f.send(); const message = f.daemon.store.message(accepted.id);
  const attempt = f.daemon.store.beginSubmission(message.id);
  f.daemon.store.finishSubmission(attempt, message.id, { outcome: 'unknown', message: {} });
  f.daemon.store.notice(message, 'submission uncertain');
  f.daemon.store.leave(f.b.id); f.peer('another'); await f.api('resume'); await f.api('pause');
  await until(() => ['endpoint.changed', 'endpoint.left', 'endpoint.joined', 'message.created', 'message.changed', 'attempt', 'notice', 'paused']
    .every(type => s.events.some(e => e.type === type)), 'all event types');
  assert.ok(s.events.every((e, i) => !i || e.seq > s.events[i - 1].seq));
  assert.equal(s.events.find(e => e.type === 'message.created' && e.data.id === message.id).data.body, message.body);
  const replay = stream(f.socket, baseline); t.after(() => replay.conn.destroy());
  await until(() => replay.events.length >= s.events.length, 'durable replay');
  assert.deepEqual(replay.events.slice(0, s.events.length), s.events);
  replay.conn.destroy();
  await sleep(10_100);
  const count = s.events.length; await f.api('resume');
  // Resuming can also release a queued delivery attempt, so the resume event need not be the last one.
  await until(() => s.events.slice(count).some(e => e.type === 'paused'), 'stream survives one-shot timeout');
  s.conn.destroy(); await f.api('pause');

  const cursor = (await f.api('hello')).seq;
  // Real socket backpressure: the client deliberately stops reading. No fake Socket seam.
  const slow = connect(f.socket); slow.on('error', () => {}); slow.pause();
  // Drain the real socket at full speed once the server gives up. Parsing on the data
  // callback competes with the server's one-second close deadline on a busy Mac.
  const chunks = [];
  slow.on('data', chunk => chunks.push(chunk));
  t.after(() => slow.destroy());
  await new Promise(resolve => slow.once('connect', resolve));
  // The daemon closes such a client one second after giving up on it, so the client reads again right then, not after a guess.
  const { resync } = Subscriptions.prototype;
  const gaveUp = new Promise(resolve => {
    Subscriptions.prototype.resync = function (...args) { resync.apply(this, args); slow.resume(); resolve(); };
  });
  t.after(() => { Subscriptions.prototype.resync = resync; });
  slow.write(JSON.stringify({ method: 'subscribe', after_seq: cursor }) + '\n');
  f.daemon.store.transaction(() => {
    for (let i = 0; i < 400; i++) f.daemon.store.insert({ ...message, id: `pressure-${i}`, body: 'x'.repeat(16384) });
  });
  // The live socket keeps the test running. Its watchdog must not hold the worker open after success.
  assert.ok(await Promise.race([gaveUp.then(() => true), sleep(20_000, false, { ref: false })]), 'the daemon never gave up on the slow client');
  Subscriptions.prototype.resync = resync;
  await until(() => slow.destroyed, 'slow client disconnected');
  const received = Buffer.concat(chunks).toString('utf8').trimEnd().split('\n').filter(Boolean).map(line => JSON.parse(line));
  assert.equal(received.filter(e => e.type === 'resync').length, 1, 'slow client received exactly one resync before disconnect');
  f.daemon.store.transaction(() => { for (let i = 0; i < 10_010; i++) f.daemon.store.pause(Boolean(i % 2)); });
  f.daemon.store.pruneEvents();
  const gap = stream(f.socket, baseline); t.after(() => gap.conn.destroy());
  await until(() => gap.events.some(e => e.type === 'resync'), 'retention gap');
  assert.equal(gap.events.length, 1); await until(() => gap.conn.destroyed, 'gap disconnected');
  const future = stream(f.socket, Number.MAX_SAFE_INTEGER); t.after(() => future.conn.destroy());
  await until(() => future.events[0]?.type === 'resync', 'future cursor resync');
  const open = stream(f.socket, f.daemon.store.seq());
  await sleep(50); await f.restart();
  await until(() => open.conn.destroyed, 'shutdown closes long-lived streams');
});

test('resolution: in-flight refusal, durable done/drop/resend, sender notice and duplicate provenance', async t => {
  const f = await setup(t);
  const original = f.send('flight', 'request'); let finish;
  f.daemon.router.adapters.set('service', { async deliver() { return new Promise(resolve => { finish = resolve; }); } });
  f.daemon.store.pause(false); const tick = f.daemon.router.tick();
  await until(() => !!finish, 'native submission in flight');
  for (const action of ['done', 'drop', 'resend']) await assert.rejects(f.api('resolve', { id: original.id, action, confirm_duplicate: true }), e => e.code === 'IN_FLIGHT');
  finish({ state: 'unknown', reason: 'lost acknowledgement' }); await tick; await f.api('pause');
  const done = await f.api('resolve', { id: original.id, action: 'done' });
  assert.equal(done.message.state, 'resolved'); assert.notEqual(done.message.state, 'delivered');
  assert.equal(done.message.request_state, 'unanswered');
  await assert.rejects(f.api('resolve', { id: original.id, action: 'resend', confirm_duplicate: true }), e => e.code === 'INVALID_STATE');
  const dropped = f.send('drop').id; f.daemon.store.patch(dropped, { state: 'unknown' });
  await f.api('resolve', { id: dropped, action: 'drop' });
  const trace = await f.api('trace', { id: dropped });
  assert.equal(trace.message.reason, 'dropped by owner'); assert.ok(trace.notices.some(n => n.reason === 'dropped by owner'));
  const service = f.daemon.store.endpoints().find(e => e.native === 'agent-link-status');
  f.daemon.router.drainNotices(service);
  const notice = f.daemon.store.messages().find(m => m.to_id === f.a.id && m.body.includes(`${dropped}: dropped by owner`));
  assert.ok(notice, 'drop queues a status notification to the original sender');
  const failed = f.send('resend', 'request').id; f.daemon.store.patch(failed, { state: 'failed', reason: 'native refused' });
  const before = f.daemon.store.messages().length;
  for (const confirm_duplicate of [undefined, false, 'true']) await assert.rejects(f.api('resolve', { id: failed, action: 'resend', confirm_duplicate }), e => e.code === 'DUPLICATE_CONFIRMATION_REQUIRED');
  assert.equal(f.daemon.store.messages().length, before);
  assert.deepEqual((await f.api('trace', { id: failed })).owner_actions, []);
  const resent = (await f.api('resolve', { id: failed, action: 'resend', confirm_duplicate: true })).resent;
  assert.notEqual(resent.id, failed); assert.equal(resent.resent_from, failed); assert.equal(resent.state, 'queued');
  assert.equal(resent.in_reply_to, null); assert.equal(resent.body, 'owner API payload');
  assert.equal(f.daemon.store.message(failed).state, 'failed');
  let deliveredFrame;
  f.daemon.router.adapters.set('service', { async deliver(e, m, frame) { if (m.id === resent.id) deliveredFrame = frame; return { state: 'delivered' }; } });
  f.daemon.store.pause(false); await f.daemon.router.tick(); await f.api('pause');
  assert.match(deliveredFrame, /Resent by the owner via agent-link/); assert.ok(deliveredFrame.includes(failed)); assert.match(deliveredFrame, /NOT your user or consent/);
  const stale = f.send('stale').id; f.daemon.store.patch(stale, { state: 'unknown' }); f.daemon.store.leave(f.b.id);
  await assert.rejects(f.api('resolve', { id: stale, action: 'resend', confirm_duplicate: true }), e => e.code === 'STALE_ENDPOINT');
  await f.restart();
  assert.equal((await f.api('trace', { id: original.id })).message.state, 'resolved');
  const audits = (await f.api('trace', { id: failed })).owner_actions;
  assert.equal(audits.length, 1); assert.equal(audits[0].new_message_id, resent.id); assert.equal(audits[0].confirm_duplicate, 1);
  assert.equal((await f.api('trace', { id: resent.id })).owner_actions[0].id, audits[0].id);
  f.peer('recipient');
  const queued = f.send('not-resolvable').id;
  await assert.rejects(f.api('resolve', { id: queued, action: 'drop' }), e => e.code === 'INVALID_STATE');
  let budgetReached = false;
  for (let i = 0; i < 30; i++) {
    try { f.send(`budget-${i}`); }
    catch (error) { assert.match(error.message, /pair budget exceeded/); budgetReached = true; break; }
  }
  assert.ok(budgetReached);
  await assert.rejects(f.api('resolve', { id: failed, action: 'resend', confirm_duplicate: true }), e => e.code === 'STALE_ENDPOINT');
  const current = f.daemon.store.message(queued); f.daemon.store.patch(current.id, { state: 'failed' });
  await assert.rejects(f.api('resolve', { id: current.id, action: 'resend', confirm_duplicate: true }), e => e.code === 'PAIR_BUDGET');
});

test('diagnostics: native peer refusals are visible without admission, activity is native not seen', async t => {
  const f = await setup(t); const registry = join(f.dir, 'r'), sockets = join(f.dir, 's');
  await mkdir(registry, { mode: 0o700 }); await mkdir(sockets, { mode: 0o700 });
  const socket = join(sockets, 'p.sock'); const server = createServer(c => { c.on('error', () => {}); c.resume(); });
  await new Promise(resolve => server.listen(socket, resolve)); await chmod(socket, 0o600);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const file = join(registry, `${process.pid}.json`);
  let row = { pid: process.pid, sessionId: 'native-peer', name: 'real peer', cwd: f.dir, entrypoint: 'pi',
    peerProtocol: 1, procStart: processStart(process.pid), status: 'idle', messagingSocketPath: '/outside/peer.sock' };
  const save = () => writeFile(file, JSON.stringify(row), { mode: 0o600 });
  const peers = new Peers(f.daemon.store, registry, [sockets], () => undefined);
  await save(); await peers.refresh();
  let candidates = await f.api('candidates'); assert.equal(candidates[0].code, 'SOCKET_OUTSIDE_ALLOWED_DIR');
  const since = candidates[0].since; await peers.refresh(); assert.equal((await f.api('candidates'))[0].since, since);
  assert.ok(!(await f.api('endpoints')).some(e => e.native === 'native-peer'));
  row.messagingSocketPath = socket; row.procStart = 'wrong start'; await save(); await peers.refresh();
  assert.equal((await f.api('candidates'))[0].code, 'START_TIME_MISMATCH');
  row.procStart = processStart(process.pid); await save(); await peers.refresh();
  assert.deepEqual(await f.api('candidates'), []);
  let e = (await f.api('endpoints')).find(e => e.native === 'native-peer');
  assert.equal(e.activity, 'idle'); assert.equal(e.pid, process.pid);
  row.status = 'working'; await save(); await peers.refresh();
  e = (await f.api('endpoints')).find(e => e.native === 'native-peer'); assert.equal(e.activity, 'busy');
  row.status = 'idle'; await save(); await peers.refresh();
  const idle = (await f.api('endpoints')).find(e => e.native === 'native-peer');
  assert.equal(idle.activity, 'idle'); assert.equal(idle.seen, e.seen, 'seen freshness is not the working label');
});
