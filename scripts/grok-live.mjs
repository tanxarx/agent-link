// LIVE Grok adapter check (paid model turns in test-owned sessions). Not a mock: real `grok` TUIs in visible
// Superset panes on a test-owned leader socket, the real Grok adapter, Router and Store.
// Writes no user settings. Requires SUPERSET_WORKSPACE_ID and an already trusted test folder (default ~/Projects).
// Usage: node scripts/grok-live.mjs <evidence.json>
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Grok } from '../dist/grok.js';
import { listen } from '../dist/ipc.js';

const run = promisify(execFile);
const evidencePath = resolve(process.argv[2] ?? 'spikes/evidence/grok-live.json');
const workspace = process.env.SUPERSET_WORKSPACE_ID;
if (!workspace) throw new Error('SUPERSET_WORKSPACE_ID is required');
const cwd = process.env.GROK_LIVE_CWD ?? join(homedir(), 'Projects');
const root = resolve(process.env.GROK_LIVE_ROOT ?? '../../live-grok');
const RT = join(root, `run-${Date.now().toString(36)}`);
mkdirSync(RT, { recursive: true, mode: 0o700 });
const sock = join(RT, 'l.sock');
const evidence = { started: new Date().toISOString(), runtime: RT, cwd, steps: [] };
const step = (name, data) => { evidence.steps.push({ t: new Date().toISOString(), name, ...data }); console.log(name, JSON.stringify(data)); };
const panes = [];

async function superset(...args) { return JSON.parse((await run('superset', [...args, '--json'])).stdout); }
async function pane(prompt) {
  const command = `grok --leader --leader-socket ${sock}` + (prompt ? ` '${prompt}'` : '');
  const { terminalId } = await superset('terminals', 'create', '--workspace', workspace, '--local', '--cwd', cwd, '--command', command);
  panes.push(terminalId); return terminalId;
}
const screen = async id => (await superset('terminals', 'read', '--terminal', id, '--workspace', workspace)).text;
const type = (id, text) => superset('terminals', 'send', '--local', '--workspace', workspace, '--terminal', id, '--text', text);
const closePane = id => superset('terminals', 'close', '--local', '--workspace', workspace, '--terminal', id).catch(() => {});
async function tuiPids() {
  const { stdout } = await run('pgrep', ['-f', sock]).catch(() => ({ stdout: '' }));
  const pids = [];
  for (const pid of stdout.split('\n').filter(Boolean).map(Number)) {
    const { stdout: c } = await run('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
    if (!/ agent /.test(c) && /--leader --leader-socket/.test(c)) pids.push(pid);
  }
  return pids;
}
const registry = () => JSON.parse(readFileSync(join(homedir(), '.grok', 'active_sessions.json'), 'utf8'));
const leaderPid = () => existsSync(join(RT, 'l.lock')) ? Number(readFileSync(join(RT, 'l.lock'), 'utf8').trim()) : undefined;
async function until(what, test, ms = 120_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await test(); if (v) return v; await sleep(1500); }
  throw new Error(`timed out waiting for ${what}`);
}

const store = new Store(join(RT, 'mail.sqlite'));
const router = new Router(store);
const calls = [];
let grok;
const tools = await listen(join(RT, 'tools.sock'), async request => {
  const who = grok.authenticate(request.token);
  calls.push({ tokenLength: String(request.token ?? '').length, who, args: request.args, argsCarryToken: JSON.stringify(request.args).includes(request.token) });
  return { who };
});
const diagnostics = [];
grok = new Grok(store, router, { mcpScript: resolve('test/fixtures/grok/mcp-probe.mjs'), toolSocket: join(RT, 'tools.sock'),
  leaderSockets: [sock], diagnostic: s => diagnostics.push(s) });
router.adapters.set('grok', grok);
const grokEndpoints = () => store.endpoints().filter(e => e.harness === 'grok' && e.joined);
let failed;
try {
  // 1. A visible TUI with one turn joins; its binding is exact.
  const paneD = await pane('Reply with exactly: READY-D');
  const [pidD] = await until('TUI D process', async () => (await tuiPids()).length === 1 && await tuiPids());
  const regD = await until('registry entry for D', () => registry().find(r => r.pid === pidD));
  await until('D joined', async () => { await grok.refresh(); return grokEndpoints().find(e => e.native === regD.session_id); });
  const D = grokEndpoints().find(e => e.native === regD.session_id);
  const leader1 = leaderPid();
  step('joined', { session: D.native, binding: D.binding, generation: D.generation, tui: pidD, leader: leader1 });
  assert.equal(D.binding, `${sock}|tui:${pidD}:${regD.pid_start}`);

  // 2. A second TUI with no turn yet (home view) does not join; D keeps its generation.
  await pane('');
  const pidE = await until('TUI E process', async () => (await tuiPids()).find(p => p !== pidD));
  const regE = await until('registry entry for E', () => registry().find(r => r.pid === pidE));
  await sleep(3000); await grok.refresh();
  const leader2 = leaderPid();
  assert.ok(!grokEndpoints().some(e => e.native === regE.session_id), 'fresh session must not join');
  assert.equal(store.endpoint(D.id).generation, D.generation);
  step('fresh-not-joined', { session: regE.session_id, tui: pidE, leaderBefore: leader1, leaderAfter: leader2, dGeneration: store.endpoint(D.id).generation });

  // 3. Request to D: exact prompt id acknowledged before completion; identity via token; clean answer forwarded.
  const sender = store.join({ native: 'live-sender', harness: 'codex', name: 'live-sender', cwd, binding: 'live', seen: Date.now() });
  const request = router.send(sender.id, 'live-request-1', { to: D.id, kind: 'request',
    body: 'Call the whoami tool of your agent-link MCP server exactly once with note set to LIVE-NOTE. Then reply with exactly: LIVE-ANSWER-1' });
  const t0 = Date.now(); await router.tick();
  const delivered = store.message(request.id);
  assert.equal(delivered.state, 'delivered'); assert.match(delivered.turn_id, /^[0-9a-f-]{36}$/);
  step('delivered', { message: request.id, turn: delivered.turn_id, ms: Date.now() - t0 });
  const answer = await until('automatic answer', () => { grok.flush(); return store.messages().find(m => m.in_reply_to === request.id); }, 180_000);
  assert.equal(answer.from_id, D.id); assert.equal(answer.to_id, sender.id); assert.match(answer.body, /LIVE-ANSWER-1/);
  assert.equal(store.message(request.id).request_state, 'answered');
  assert.ok(calls.length >= 1, 'MCP probe call reached the tool socket');
  for (const c of calls) { assert.deepEqual(c.who, { id: D.id, generation: D.generation }); assert.equal(c.argsCarryToken, false); }
  assert.equal(grok.authenticate('x'.repeat(43)), undefined);
  step('answered', { answer: answer.body, calls, visible: (await screen(paneD)).includes('LIVE-ANSWER-1') });

  // 4. Busy: a human turn in progress keeps peer messages queued; it is delivered once idle.
  await type(paneD, 'Run the shell command: sleep 20; echo HUMAN-DONE. Then reply with exactly: HUMAN-DONE');
  await sleep(7000); // the human turn is now running its 20 s command
  const note = router.send(sender.id, 'live-note-1', { to: D.id, kind: 'notification', body: 'Notification only, no reply is owed. Reply with exactly: NOTE-SEEN' });
  await router.tick();
  const queued = store.message(note.id);
  step('busy', { state: queued.state, reason: queued.reason });
  assert.equal(queued.state, 'queued'); assert.match(queued.reason ?? '', /busy/);
  await until('notification delivered after idle', async () => { await router.tick(); return store.message(note.id).state === 'delivered'; }, 120_000);
  await until('notification turn complete', async () => { grok.flush(); return (await screen(paneD)).includes('NOTE-SEEN'); }, 120_000);
  await sleep(2000); grok.flush();
  assert.equal(store.messages().filter(m => m.in_reply_to === note.id).length, 0, 'notifications never get automatic answers');
  step('busy-then-delivered', { turn: store.message(note.id).turn_id });

  // 5. Switch: /new leaves two open conversations in one window; the old binding stops receiving.
  store.pause(true);
  const stale = router.send(sender.id, 'live-note-2', { to: D.id, kind: 'notification', body: 'This must not be delivered after /new.' });
  await type(paneD, '/new');
  await until('second registry entry for D', () => registry().filter(r => r.pid === pidD).length === 2, 30_000);
  await grok.refresh();
  assert.equal(store.endpoint(D.id).joined, false);
  store.pause(false); await router.tick();
  step('switched', { joined: store.endpoint(D.id).joined, stale: store.message(stale.id).state, reason: store.message(stale.id).reason });
  assert.equal(store.message(stale.id).state, 'failed');

  // 6. Exit: closed windows leave the registry; nothing stays joined.
  for (const id of panes.splice(0)) await closePane(id);
  await until('registry cleared', () => !registry().some(r => r.pid === pidD || r.pid === pidE), 30_000);
  await grok.refresh();
  assert.equal(grokEndpoints().length, 0);
  step('closed', { joined: grokEndpoints().length });
} catch (error) {
  failed = error; step('FAILED', { error: String(error?.stack ?? error) });
} finally {
  for (const id of panes) await closePane(id);
  await grok.close(); await tools.shut(); store.close();
  const leader = leaderPid();
  if (leader) { try { process.kill(leader); } catch {} }
  await sleep(1000);
  for (const f of ['l.sock', 'l.lock', 'tools.sock']) rmSync(join(RT, f), { force: true });
  evidence.diagnostics = diagnostics; evidence.finished = new Date().toISOString(); evidence.ok = !failed;
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2) + '\n');
}
if (failed) { console.error(failed); process.exit(1); }
console.log('grok live check passed');
