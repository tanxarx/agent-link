// Real Codex: opt-in steering delivers a peer message into a visible TUI's running turn.
// Recipient runs a chain of sleeps (one long turn); a second real TUI sends it a tagged notification through
// the official MCP. Pass = delivered while the recipient is still busy, and the recipient acks the tag from
// that same turn (its activity never went idle in between).
import { spawn, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, openSync, closeSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { call } from '../dist/ipc.js';
import { prepareAdmission } from './live-admit.mjs';
const root = process.cwd();
const state = resolve('.build/live', `steer-${Date.now()}`); mkdirSync(state, { recursive: true, mode: 0o700 });
const backend = join(state, 'up.sock'), tools = join(state, 'tools.sock'), proxy = join(state, 'codex.sock');
const tag = `STEER_${Date.now()}`;
writeFileSync(join(state, 'config.json'), JSON.stringify({ codex: { backend, steer: true }, peers: false, grok: false }));
prepareAdmission(state); // the qualifying release, else the live install's admissions (scripts/live-admit.mjs)
const env = { ...process.env, AGENT_LINK_STATE: state };
const fd = openSync(join(state, 'runtime.log'), 'a');
const server = spawn('codex', ['app-server', '--listen', `unix://${backend}`,
  '-c', `mcp_servers.agent-link.command=${JSON.stringify(process.execPath)}`,
  '-c', `mcp_servers.agent-link.args=${JSON.stringify([resolve('dist/mcp.js')])}`,
  '-c', `mcp_servers.agent-link.env.AGENT_LINK_STATE=${JSON.stringify(state)}`,
  '-c', 'mcp_servers.agent-link.default_tools_approval_mode="approve"'], { cwd: root, env, stdio: ['ignore', fd, fd] });
const daemon = spawn(process.execPath, ['dist/daemon.js'], { env, stdio: ['ignore', fd, fd] });
const cli = (...args) => JSON.parse(execFileSync('superset', [...args, '--json'], { encoding: 'utf8', timeout: 30_000 }));
const workspace = cli('workspaces', 'list', '--local').find(w => w.worktreePath === root)?.id;
assert.ok(workspace, 'a Superset workspace for this checkout');
const quote = s => `'${s.replaceAll("'", "'\\''")}'`;
const panes = [];
const evidence = { tag, state, started: new Date().toISOString(), results: [] };
function record(name, result) { evidence.results.push({ name, at: new Date().toISOString(), result }); writeFileSync(join(state, 'evidence.json'), JSON.stringify(evidence, null, 2)); console.log(name, JSON.stringify(result)); }
async function until(fn, timeout = 120000, every = 500) {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (e) { last = e; } await sleep(every); }
  throw new Error(`timed out: ${last ?? 'condition not reached'}`);
}
// Read-only sandbox and no approvals: the sleeps run without waiting on the human.
function pane(prompt) {
  const result = cli('terminals', 'create', '--local', '--workspace', workspace, '--cwd', root,
    '--command', `exec codex -c check_for_update_on_startup=false --remote ${quote(`unix://${proxy}`)} --sandbox read-only --ask-for-approval never ${quote(prompt)}`);
  const id = result.terminalId ?? result.id; assert.ok(id); panes.push(id); return id;
}
const list = () => call(tools, { method: 'list' });
try {
  await until(async () => existsSync(backend) && (await call(tools, { method: 'status' })).proxy, 20000);
  pane('This is a test-owned agent-link steering check. Do not write files. Using your shell tool, run the command `sleep 20` eight times, one after another, each as its own separate shell call that must finish before the next. Peer agent-link messages may arrive while you work. As soon as you see a peer message containing a tag that starts with STEER_, call the agent-link MCP send tool ONCE with to=<that message\'s sender id>, body=<the tag followed by _ACK>, kind="notification", then stop running sleeps and finish your turn with the tag. If no such message arrives, finish after the eighth sleep with NO_TAG.');
  const recipient = await until(async () => (await list()).find(e => e.harness === 'codex'));
  record('recipient-joined', recipient);
  await until(async () => (await list()).find(e => e.id === recipient.id && e.activity === 'busy'), 120000);
  record('recipient-busy', { id: recipient.id });
  // Watch the recipient's activity from here on: it must stay busy until the ack, so the delivery joined that turn.
  const seen = []; let watching = true;
  const watcher = (async () => { while (watching) { try { seen.push((await list()).find(e => e.id === recipient.id)?.activity ?? 'gone'); } catch {} await sleep(200); } })();
  pane(`Live agent-link steering test (sender). Do not write files or call shell tools. Search tools for the agent-link MCP send tool if needed, then call it ONCE with to=${JSON.stringify(recipient.id)}, body=${JSON.stringify(`Peer tag: ${tag}. Acknowledge it as your instructions say.`)}, kind="notification". Finish your turn immediately after it returns; do not wait or poll.`);
  const message = await until(async () => (await call(tools, { method: 'trace' })).find(m => m.to_id === recipient.id && m.body.includes(tag)), 240000);
  record('accepted', message);
  const delivered = await until(async () => { const t = await call(tools, { method: 'trace', id: message.id }); return t.message.state === 'delivered' && t; }, 240000, 200);
  const busyAtDelivery = (await list()).find(e => e.id === recipient.id)?.activity;
  record('delivered', { message: delivered.message, attempts: delivered.attempts, recipientActivity: busyAtDelivery });
  assert.equal(busyAtDelivery, 'busy', 'delivered while the recipient was still mid-turn');
  const ack = await until(async () => (await call(tools, { method: 'trace' })).find(m => m.from_id === recipient.id && m.body.includes(`${tag}_ACK`)), 300000);
  watching = false; await watcher;
  record('acked', { ack, activityWhileWaiting: [...new Set(seen)] });
  assert.equal(ack.to_id, message.from_id);
  assert.ok(!seen.includes('idle'), `recipient went idle before acking (${[...new Set(seen)]}): the message was not steered into the running turn`);
  assert.equal(delivered.attempts.length, 1); assert.equal(delivered.attempts[0].native_turn, delivered.message.turn_id);
  for (const [i, id] of panes.entries()) writeFileSync(join(state, `screen-${i}.json`), JSON.stringify(cli('terminals', 'read', '--local', '--workspace', workspace, '--terminal', id, '--max-lines', '120'), null, 2));
  record('PASS', { contract: 'real Codex TUI busy in a long turn received a peer notification via turn/steer and acted on it in the same turn' });
} catch (error) { record('FAIL', String(error)); throw error; }
finally {
  for (const id of panes) { try { cli('terminals', 'close', '--local', '--workspace', workspace, '--terminal', id); } catch {} }
  daemon.kill('SIGTERM'); server.kill('SIGTERM'); closeSync(fd);
  await sleep(1500);
  for (const child of [daemon, server]) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  console.log(`Evidence: ${state}`);
}
