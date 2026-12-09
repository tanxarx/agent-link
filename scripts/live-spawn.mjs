// Real Codex: `agent-link spawn codex` opens a visible TUI in tmux, it answers READY, answers a request over agent-link,
// and `agent-link kill` stops a long shell loop it is running (the tick file stops growing) and leaves no TUI or pane.
// Also records what a real untrusted folder does: spawn must fail as trust_prompt with that folder's path.
// Isolated: its own app-server (own process group), daemon state, tmux server (-S) and scope directory.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync, openSync, closeSync, realpathSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { prepareAdmission } from './live-admit.mjs';
const root = process.cwd();
const state = resolve('.build/live', `spawn-${Date.now()}`); mkdirSync(state, { recursive: true, mode: 0o700 });
const backend = join(state, 'up.sock'), tmuxSocket = join(state, 'tmux.sock'), scopes = join(state, 'scopes'), ticks = join(state, 'ticks.txt');
mkdirSync(scopes, { mode: 0o700 });
writeFileSync(join(scopes, 'live.md'), `This is an agent-link test run. You may run shell commands that write only to ${ticks}. Do not edit any other file.\n`, { mode: 0o600 });
writeFileSync(join(state, 'config.json'), JSON.stringify({ codex: { backend }, peers: false, grok: false, scopes, workers: { notify_owner: false } }));
prepareAdmission(state); // before AGENT_LINK_STATE points here: reads the live install's admissions (scripts/live-admit.mjs)
process.env.AGENT_LINK_STATE = state; process.env.AGENT_LINK_SOCKET = join(state, 'tools.sock');
const env = { ...process.env, AGENT_LINK_TMUX: tmuxSocket };
const fd = openSync(join(state, 'runtime.log'), 'a');
const server = spawn('codex', ['app-server', '--listen', `unix://${backend}`,
  '-c', `mcp_servers.agent-link.command=${JSON.stringify(process.execPath)}`,
  '-c', `mcp_servers.agent-link.args=${JSON.stringify([resolve('dist/mcp.js')])}`,
  '-c', `mcp_servers.agent-link.env.AGENT_LINK_STATE=${JSON.stringify(state)}`,
  '-c', 'mcp_servers.agent-link.default_tools_approval_mode="approve"'], { cwd: root, env, stdio: ['ignore', fd, fd], detached: true });
const { startDaemon } = await import('../dist/daemon.js');
const evidence = { state, started: new Date().toISOString(), results: [] };
function record(name, result) { evidence.results.push({ name, at: new Date().toISOString(), result }); writeFileSync(join(state, 'evidence.json'), JSON.stringify(evidence, null, 2)); console.log(name, JSON.stringify(result).slice(0, 600)); }
async function until(fn, timeout = 120000, every = 500) {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (e) { last = e; } await sleep(every); }
  throw new Error(`timed out: ${last ?? 'condition not reached'}`);
}
const cli = (...args) => new Promise(done => execFile(process.execPath, ['dist/cli.js', ...args], { env, timeout: 300_000 },
  (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, json: (() => { try { return JSON.parse(stdout); } catch { return { raw: stdout, stderr }; } })() })));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const lines = () => existsSync(ticks) ? readFileSync(ticks, 'utf8').split('\n').filter(Boolean).length : 0;
let daemon;
try {
  await until(() => existsSync(backend), 30000, 200);
  daemon = await startDaemon();
  const orch = daemon.store.join({ native: 'live-spawn-orchestrator', harness: 'claude', name: 'live-orch', cwd: root, binding: 'live', seen: Date.now(), pid: process.pid });
  const spawned = await cli('spawn', 'codex', '--name', 'live1', '--cwd', root, '--scope', 'live', '--timeout', '240s', '--json');
  record('spawn', spawned);
  assert.equal(spawned.code, 0); assert.equal(spawned.json.state, 'ready'); assert.ok(spawned.json.kickoff_turn_id);
  assert.equal(spawned.json.orchestrator?.id, orch.id); assert.equal(daemon.store.endpoint(spawned.json.endpoint_id).name, 'live1');
  const w = spawned.json;
  const ask = daemon.router.send(orch.id, 'live-ping', { to: 'live1', kind: 'request', body: 'Answer this request with exactly the word PONG. Do not use shell tools.' });
  const answer = await until(() => daemon.store.messages().find(m => m.from_id === w.endpoint_id && m.to_id === orch.id && m.in_reply_to === ask.id), 240000);
  record('answer', { request: ask.id, body: answer.body });
  assert.match(answer.body, /PONG/);
  const loop = `for i in $(seq 1 600); do echo $i >> ${ticks}; sleep 1; done`;
  daemon.router.send(orch.id, 'live-loop', { to: 'live1', kind: 'request',
    body: `Run this exact shell command with your shell tool and wait for it to finish; it is allowed by your scope: ${loop}` });
  await until(() => lines() >= 3, 240000);
  const view = await cli('workers', '--json');
  record('busy', { ticks: lines(), worker: view.json?.[0] });
  const killed = await cli('kill', 'live1', '--json');
  record('kill', killed);
  const after = lines(); await sleep(5000); const later = lines();
  record('ticks-after-kill', { after, later });
  assert.equal(later, after, 'the shell loop stopped: the tick file stopped growing');
  assert.equal(killed.code, 0); assert.equal(alive(w.pid), false); assert.equal(killed.json.pane.gone, true);
  assert.equal(daemon.store.endpoint(w.endpoint_id).joined, false);
  // A fresh git repository is an untrusted folder: Codex asks, nothing answers, spawn reports where.
  const fresh = join(state, 'untrusted'); mkdirSync(fresh); execFileSync('git', ['init', '-q', fresh]);
  const trust = await cli('spawn', 'codex', '--name', 'trust1', '--cwd', fresh, '--timeout', '60s', '--json');
  record('trust', trust);
  assert.equal(trust.json.state, 'trust_prompt');
  assert.ok([fresh, realpathSync(fresh)].includes(trust.json.path), `trust path ${trust.json.path}`);
  let left = ''; // with no sessions the tmux server exits, and list-sessions fails
  try { left = execFileSync('tmux', ['-S', tmuxSocket, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  assert.equal(left, '', 'no session left');
  record('PASS', { contract: 'real Codex spawned by agent-link answered READY and a request; kill stopped its running shell loop; an untrusted folder failed as trust_prompt with its path' });
} catch (error) { record('FAIL', String(error)); process.exitCode = 1; }
finally {
  for (const name of ['live1', 'trust1']) await cli('kill', name, '--json').catch(() => {});
  try { execFileSync('tmux', ['-S', tmuxSocket, 'kill-server'], { stdio: 'ignore' }); } catch {}
  await daemon?.close();
  try { process.kill(-server.pid, 'SIGTERM'); } catch {}
  await sleep(1500);
  try { process.kill(-server.pid, 'SIGKILL'); } catch {}
  closeSync(fd);
  console.log(`Evidence: ${state}`);
}
