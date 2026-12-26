// Owner: Grok adapter membership and delivery at the public Grok/Router/Store boundary.
// Credible failures: saved or resident-only sessions joining, pid reuse, a window on another leader,
// ambiguous tabs, invisible home-view sessions, model-supplied identity, unattributed or contaminated
// answers, native requests answered with consent, and blind resubmission after an unacknowledged prompt.
// Transport: a protocol fixture in the real process topology (TUI -> leader socket <- stdio client), so
// ps/lsof/lock-file linkage runs for real. Live evidence is separate: scripts/grok-live.mjs.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Grok } from '../dist/grok.js';
import { write } from './sqlite.mjs';

const fixture = resolve('test/fixtures/grok/grok');
chmodSync(fixture, 0o755);

async function until(what, check, ms = 10_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await check(); if (v) return v; await sleep(25); }
  throw new Error(`timed out: ${what}`);
}
function startMicros(pid) {
  const line = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8' });
  return Math.floor(Date.parse(line.trim()) / 1000) * 1e6 + 123_456;
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'al-grok-'));
  const children = [];
  const store = new Store(join(dir, 'mail.sqlite'));
  const router = new Router(store);
  const rows = [];
  const registry = join(dir, 'active_sessions.json');
  const save = () => { writeFileSync(registry, JSON.stringify(rows)); chmodSync(registry, 0o644); };
  save();
  const leaders = {};
  async function leader(name, env = {}) {
    const sock = join(dir, `${name}.sock`);
    const child = fork(fixture, ['agent', 'leader', '--leader-socket', sock], { env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    children.push(child);
    const events = [];
    child.on('message', e => events.push(e));
    await until('leader listening', () => events.some(e => e.event === 'listening'));
    const control = async op => { const n = events.length; child.send(op); await until(`ack ${op.op}`, () => events.slice(n).some(e => e.event === 'ack')); };
    return leaders[name] = { sock, child, events, control };
  }
  async function tui(sock) {
    const child = spawn(process.execPath, [fixture, '--leader', '--leader-socket', sock], { stdio: ['ignore', 'pipe', 'inherit'] });
    children.push(child);
    await new Promise((ok, fail) => { child.stdout.once('data', ok); child.once('exit', fail); });
    return { pid: child.pid, start: startMicros(child.pid), child };
  }
  async function window(l, history = 1, { start, resident = true, session = randomUUID() } = {}) {
    const w = await tui(l.sock);
    rows.push({ session_id: session, pid: w.pid, pid_start: start ?? w.start, cwd: dir, opened_at: new Date().toISOString() }); save();
    await l.control({ op: 'session', session: { sessionId: session, cwd: dir, history, resident } });
    return { ...w, session };
  }
  const diagnostics = [];
  const grok = (sockets) => new Grok(store, router, { mcpScript: '/fixture/mcp.mjs', toolSocket: join(dir, 'tools.sock'),
    binary: fixture, leaderSockets: sockets, registry, diagnostic: s => diagnostics.push(s), submitMs: 3000, interactionMs: 200 });
  t.after(async () => {
    for (const c of children) c.kill('SIGKILL');
    store.close(); rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, router, rows, save, leader, tui, window, grok, diagnostics };
}
const joined = store => store.endpoints().filter(e => e.harness === 'grok' && e.joined).map(e => e.native).sort();
const tokenFor = (l, session) => l.events.filter(e => e.event === 'load' && e.params.sessionId === session)
  .map(e => e.params.mcpServers[0].env.find(v => v.name === 'AGENT_LINK_GROK_TOKEN').value)[0];

test('membership: only one exactly linked live window per session, with a visible conversation, joins', async t => {
  const f = setup(t);
  const one = await f.leader('one'); const other = await f.leader('other'); const future = await f.leader('future', { FAKE_GROK_VERSION: '9.9.9' });
  const live = await f.window(one);
  const reused = await f.window(one, 1, { start: 1_000_000 }); // pid_start of an older process with the same pid
  const saved = await f.window(one, 1, { resident: false });
  const fresh = await f.window(one, 0);
  const elsewhere = await f.tui(other.sock); // connected to an unconfigured leader that is not this session's home
  const misplaced = randomUUID();
  f.rows.push({ session_id: misplaced, pid: elsewhere.pid, pid_start: elsewhere.start, cwd: f.dir, opened_at: '' }); f.save();
  await one.control({ op: 'session', session: { sessionId: misplaced, cwd: f.dir } });
  const tabs = await f.window(one);
  const secondTab = randomUUID();
  f.rows.push({ session_id: secondTab, pid: tabs.pid, pid_start: tabs.start, cwd: f.dir, opened_at: '' }); f.save();
  await one.control({ op: 'session', session: { sessionId: secondTab, cwd: f.dir } });
  const unvalidated = await f.window(future);

  const g = f.grok([one.sock, future.sock]);
  t.after(() => g.close());
  await g.refresh();
  assert.deepEqual(joined(f.store), [live.session]);
  const e = f.store.endpoints().find(e => e.native === live.session);
  assert.equal(e.binding, `${one.sock}|tui:${live.pid}:${live.start}`);
  assert.ok(f.diagnostics.some(d => /9\.9\.9 not validated/.test(d)));
  const candidates = f.store.candidates();
  for (const [w, code] of [[reused, 'START_TIME_MISMATCH'], [saved, 'NO_UNIQUE_LEADER'], [fresh, 'HOME_SCREEN'],
    [tabs, 'AMBIGUOUS_TUI'], [unvalidated, 'UNTESTED_VERSION']]) {
    assert.ok(candidates.some(c => c.native === w.session && c.code === code && c.pid === w.pid), `${w.session} diagnostic: ${code}`);
  }
  assert.ok(candidates.some(c => c.native === misplaced && c.code === 'NO_UNIQUE_LEADER'));
  assert.equal(e.pid, live.pid); assert.equal(e.activity, 'idle');
  assert.ok(!one.events.some(x => x.event === 'load' && [reused, saved].some(w => w.session === x.params.sessionId)), 'unproven sessions are never loaded');
  assert.ok(!future.events.some(x => x.event === 'load'), unvalidated.session);

  // Identity is the per-session token handed to that session's MCP server, never a claim the model makes.
  const load = one.events.find(x => x.event === 'load' && x.params.sessionId === live.session).params;
  assert.deepEqual(load.mcpServers[0].env.map(v => v.name), ['AGENT_LINK_GROK_TOKEN', 'AGENT_LINK_SOCKET']);
  assert.deepEqual(g.authenticate(tokenFor(one, live.session)), { id: e.id, generation: e.generation });
  assert.equal(g.authenticate(tokenFor(one, fresh.session)), undefined, 'a loaded but unjoined session has no identity');
  assert.equal(g.authenticate('x'.repeat(43)), undefined);

  // The home view joins once a human turn makes the conversation visible; a closed window leaves.
  await one.control({ op: 'human-turn', id: fresh.session });
  await g.refresh();
  assert.deepEqual(joined(f.store), [live.session, fresh.session].sort());
  live.child.kill('SIGKILL'); await until('exit', () => live.child.exitCode !== null || live.child.signalCode);
  await g.refresh();
  assert.deepEqual(joined(f.store), [fresh.session]);
  assert.equal(g.authenticate(tokenFor(one, live.session)), undefined);
});

test('delivery: exact prompt id, clean answers only, busy, refusal of native requests, no blind retry', async t => {
  const f = setup(t);
  const one = await f.leader('one');
  const w = await f.window(one);
  const g = f.grok([one.sock]);
  t.after(() => g.close());
  f.router.adapters.set('grok', g);
  await g.refresh();
  const target = f.store.endpoints().find(e => e.native === w.session);
  const sender = f.store.join({ native: 'sender', harness: 'codex', name: 'sender', cwd: f.dir, binding: 's', seen: Date.now() });
  let n = 0;
  const ask = (kind = 'request') => f.router.send(sender.id, `k${++n}`, { to: target.id, kind, body: `body ${n}` });
  const answers = id => f.store.messages().filter(m => m.in_reply_to === id);
  const promptIds = () => one.events.filter(e => e.event === 'prompt').map(e => e.promptId);
  async function deliverWith(steps, kind) {
    await one.control({ op: 'script', steps });
    const m = ask(kind); await f.router.tick();
    assert.equal(f.store.message(m.id).turn_id, promptIds().at(-1));
    await sleep(150); g.flush();
    return f.store.message(m.id);
  }

  await one.control({ op: 'activity', id: w.session, activity: 'working' });
  assert.equal(await g.probe(target), 'busy');
  assert.equal(f.store.endpoint(target.id).activity, 'busy');
  const waiting = ask(); await f.router.tick();
  assert.equal(f.store.message(waiting.id).state, 'queued');
  assert.equal(promptIds().length, 0, 'nothing submitted while busy');
  await one.control({ op: 'activity', id: w.session, activity: 'idle' });
  assert.equal(await g.probe(target), 'idle');
  await one.control({ op: 'script', steps: [{ chunk: 'Let me check.' }, { tool: 't1' }, { chunk: 'ANSWER-1' }] });
  await f.router.tick();
  const first = f.store.message(waiting.id);
  assert.equal(first.state, 'delivered'); assert.equal(first.turn_id, promptIds()[0]);
  await until('answer forwarded', () => { g.flush(); return answers(waiting.id).length === 1; });
  assert.equal(answers(waiting.id)[0].body, 'ANSWER-1', 'the answer is the text after the last tool call');
  assert.equal(answers(waiting.id)[0].from_id, target.id);

  const contaminated = await deliverWith([{ interjection: 'human typed this' }, { chunk: 'X' }]);
  assert.equal(contaminated.request_state, 'open'); assert.equal(answers(contaminated.id).length, 0);

  const cancelled = await deliverWith([{ chunk: 'partial' }, { stop: 'cancelled' }]);
  assert.equal(cancelled.request_state, 'open'); assert.equal(answers(cancelled.id).length, 0);

  const asked = await deliverWith([{ tool: 't2' }, { request: 'session/request_permission' }, { chunk: 'Y' }]);
  const response = one.events.find(e => e.event === 'client-response').message;
  assert.ok(response.error && !('result' in response), 'native permission requests are refused, never approved');
  assert.equal(answers(asked.id).length, 0);
  const notices = id => f.store.noticesFor(id).map(r => r.reason);
  assert.ok(notices(asked.id).some(r => /no consent/.test(r)));

  const pending = await deliverWith([{ tool: 't3' }, { pending: 't3' }, { hold: true }]);
  await sleep(400);
  assert.ok(notices(pending.id).some(r => /waiting on human\/native request/.test(r)));
  await one.control({ op: 'release' });
  await sleep(150); g.flush();
  assert.equal(answers(pending.id).length, 0, 'a turn that waited on the human is not auto-forwarded');

  const note = await deliverWith([{ chunk: 'ack' }], 'notification');
  assert.equal(note.state, 'delivered'); assert.equal(answers(note.id).length, 0);

  // A prompt the leader never acknowledged is unknown and never resubmitted.
  await one.control({ op: 'script', steps: [{ drop: true }] });
  const lost = ask(); await f.router.tick();
  assert.equal(f.store.message(lost.id).state, 'unknown');
  const before = promptIds().length;
  await f.router.tick(); await g.refresh(); await f.router.tick();
  assert.equal(f.store.trace(lost.id).attempts.length, 1);
  assert.equal(promptIds().length, before);

  // The window restarts with the same conversation: the queued message for the old window is not delivered.
  const stale = ask('notification');
  w.child.kill('SIGKILL'); await until('exit', () => w.child.signalCode);
  const again = await f.tui(one.sock);
  f.rows.splice(0, f.rows.length, { session_id: w.session, pid: again.pid, pid_start: again.start, cwd: f.dir, opened_at: '' }); f.save();
  await f.router.tick();
  assert.equal(f.store.message(stale.id).state, 'failed');
  assert.match(f.store.message(stale.id).reason, /binding/);
  assert.equal(promptIds().length, before);
  await g.refresh();
  assert.equal(f.store.endpoint(target.id).generation, target.generation + 1);
});

// Build 4: "submission in flight" is the Store's typed answer (a pending attempt), not the message's reason text.
test('delivery: a pending attempt holds the automatic answer back whatever the reason text says; once it ends, the answer goes', async t => {
  const f = setup(t);
  const one = await f.leader('one');
  const w = await f.window(one);
  const g = f.grok([one.sock]);
  t.after(() => g.close());
  f.router.adapters.set('grok', g);
  await g.refresh();
  const target = f.store.endpoints().find(e => e.native === w.session);
  const sender = f.store.join({ native: 'sender', harness: 'codex', name: 'sender', cwd: f.dir, binding: 's', seen: Date.now() });
  await one.control({ op: 'script', steps: [{ chunk: 'ANSWER-P' }, { hold: true }] });
  const m = f.router.send(sender.id, 'kp', { to: target.id, kind: 'request', body: 'question' });
  await f.router.tick();
  assert.equal(f.store.message(m.id).state, 'delivered');
  await until('the turn is held open', () => one.events.some(e => e.event === 'holding'));
  // Before the turn ends: a pending attempt with some other reason text. It is still in flight.
  write(join(f.dir, 'mail.sqlite'), "INSERT INTO attempts VALUES ('attempt_test',?,?,'pending',NULL)", m.id, Date.now());
  f.store.patch(m.id, { reason: 'some other reason' });
  const answers = () => f.store.messages().filter(x => x.in_reply_to === m.id);
  await one.control({ op: 'release' });
  await until('the turn completed', () => [...g.turns.values()].some(x => x.message === m.id && x.complete));
  g.flush();
  assert.equal(answers().length, 0, 'held back while a submission is in flight');
  write(join(f.dir, 'mail.sqlite'), "UPDATE attempts SET outcome='delivered' WHERE id='attempt_test'");
  await until('answer forwarded', () => { g.flush(); return answers().length === 1; });
  assert.equal(answers()[0].body, 'ANSWER-P');
});

test('untested version: the same refused leader is not handshaken every pass; a new leader process or the back-off retries', async t => {
  const f = setup(t);
  let future = await f.leader('future', { FAKE_GROK_VERSION: '9.9.9' });
  const w = await f.window(future);
  const handshakes = l => l.events.filter(e => e.event === 'initialize').length;
  const g = f.grok([future.sock]);
  t.after(() => g.close());
  const whole = f.store.endpoints.bind(f.store);
  f.store.endpoints = () => { throw new Error('whole endpoint table read on a hot path'); };
  for (let i = 0; i < 3; i++) await g.refresh();
  f.store.endpoints = whole;
  assert.equal(handshakes(future), 1, 'one handshake for three passes against the same refused leader');
  assert.ok(f.store.candidates().some(c => c.native === w.session && c.code === 'UNTESTED_VERSION'), 'the refusal is still reported');
  assert.equal(f.diagnostics.filter(d => /9\.9\.9 not validated/.test(d)).length, 1);
  assert.deepEqual(joined(f.store), []);

  // Review F1: a pass where the leader's process lookup fails (its lock names a dead pid) does not reset the back-off
  // once the same leader process is seen again.
  const lock = future.sock.replace(/\.sock$/, '') + '.lock';
  writeFileSync(lock, '999999'); await g.refresh();
  assert.ok(f.store.candidates().some(c => c.code === 'LEADER_UNAVAILABLE'), 'the lookup failure is reported');
  writeFileSync(lock, String(future.child.pid)); await g.refresh(); await g.refresh();
  assert.equal(handshakes(future), 1, 'still one handshake after a transient lookup failure');
  assert.ok(f.store.candidates().some(c => c.native === w.session && c.code === 'UNTESTED_VERSION'), 'the version refusal is reported again');

  // A zero back-off handshakes every pass (the old behaviour), so the window above is what saved the handshakes.
  const eager = new Grok(f.store, f.router, { mcpScript: '/fixture/mcp.mjs', toolSocket: join(f.dir, 'tools.sock'), binary: fixture,
    leaderSockets: [future.sock], registry: join(f.dir, 'active_sessions.json'), diagnostic: () => {}, versionRetryMs: 0 });
  t.after(() => eager.close());
  await eager.refresh(); await eager.refresh();
  assert.equal(handshakes(future), 3);

  // A different leader process on the same socket (an upgrade restarts it) is tried at once.
  future.child.kill('SIGKILL');
  await until('old leader gone', () => future.child.exitCode !== null || future.child.signalCode !== null);
  rmSync(future.sock, { force: true });
  future = await f.leader('future', { FAKE_GROK_VERSION: '9.9.9' });
  await g.refresh();
  assert.equal(handshakes(future), 1, 'the new leader process got a handshake without waiting out the back-off');
});
