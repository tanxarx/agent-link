// Boundary owner: `agent-link spawn|kill|workers|escalations` end to end, offline. A real daemon, real tmux (an isolated
// server via AGENT_LINK_TMUX), the real CLI and process tree; a fake app-server behind the proxy and a fake `codex` TUI.
// Catches: binding by anything but pid ancestry, half-spawned leftovers, scope text from the caller, name drift,
// kill that leaves commands running, and silent worker states.
import './sockets.cjs';
import { ownCodexHome, shortHome } from './codex-home.mjs';
import { cases } from '../.github/partition.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startDaemon } from '../dist/daemon.js';
import { call } from '../dist/ipc.js';
import { codexRefusal } from '../dist/compatibility.js';
import { trustPath } from '../dist/spawn.js';
import { systemProbe } from '../dist/identity.js';
import { write } from './sqlite.mjs';

const test = cases(import.meta.url);
const fixtures = resolve('test/fixtures/codex-tui');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(predicate, description, timeout = 10_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(50)) { const value = await predicate(); if (value) return value; }
  assert.fail(description);
}

/** A fake app-server: kickoff turns answer READY <name>; a turn whose input has HOLD stays running with real processes. */
function appServer() {
  const server = createServer(); const wss = new WebSocketServer({ server });
  const calls = [], threads = new Map(), sockets = new Map(); let serial = 0;
  // Test knobs: delays for thread/read and turn/interrupt, and what a kickoff turn does instead of answering READY.
  const knobs = { readDelay: 0, interruptDelay: 0, kickoff: undefined, readFail: false, interruptRefuse: false, terminalNoPid: false, terminalCommand: undefined };
  const emit = (thread, method, params, id) => sockets.get(thread)?.send(JSON.stringify({ method, params: { threadId: thread, ...params }, ...(id !== undefined ? { id } : {}) }));
  const complete = (thread, turn, status, text) => {
    if (text !== undefined) emit(thread, 'item/completed', { turnId: turn, item: { type: 'agentMessage', text, phase: 'final_answer' } });
    emit(thread, 'turn/completed', { turn: { id: turn, status } }); threads.get(thread).active = undefined;
  };
  wss.on('connection', ws => {
    let version = '0.164.0';
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (m.id === undefined || !m.method) return;
      calls.push(m); const p = m.params ?? {}; let result = {};
      if (m.method === 'initialize') { version = p.clientInfo?.version ?? version; result = { userAgent: 'fake' }; }
      if (m.method === 'thread/start') {
        // The real kill path finds CODEX_THREAD_ID across the entire machine, including other test processes.
        const id = randomUUID();
        threads.set(id, { terminals: [], active: undefined }); sockets.set(id, ws);
        result = { thread: { id, cwd: p.cwd, cliVersion: version, ephemeral: false, name: '', status: { type: 'idle' } } };
      }
      if (m.method === 'thread/read') { const t = threads.get(p.threadId); result = { thread: { id: p.threadId, status: { type: t?.active ? 'active' : 'idle' }, turns: t?.active ? [{ id: t.active, status: 'inProgress' }] : [] } }; }
      if (m.method === 'turn/start') {
        const turn = `turn-${++serial}`, thread = p.threadId, text = p.input?.[0]?.text ?? '';
        threads.get(thread).active = turn; result = { turn: { id: turn } };
        setImmediate(() => {
          emit(thread, 'turn/started', { turn: { id: turn } });
          const ready = /answer with exactly READY (\S+)/.exec(text);
          if (ready && knobs.kickoff === 'approval') emit(thread, 'item/commandExecution/requestApproval', { turnId: turn, itemId: 'k1' }, `kickoff-approval-${turn}`);
          else if (ready && knobs.kickoff) setTimeout(() => {
            complete(thread, turn, 'completed', knobs.kickoff);
            // A later turn that does say READY must not stand in for the kickoff.
            const later = `turn-${++serial}`;
            emit(thread, 'turn/started', { turn: { id: later } }); complete(thread, later, 'completed', `READY ${ready[1]}`);
          }, 100);
          else if (ready) setTimeout(() => complete(thread, turn, 'completed', `READY ${ready[1]}`), 100);
          else if (text.includes('HOLD')) {
            const t = threads.get(thread);
            // One command the app-server lists as a background terminal, one only marked by CODEX_THREAD_ID.
            const listed = spawn('sleep', ['600'], { stdio: 'ignore' });
            const marked = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', env: { ...process.env, CODEX_THREAD_ID: thread } });
            t.terminals.push({ processId: 'proc-1', osPid: listed.pid, command: 'sleep 600', cwd: '/', itemId: 'item-1', child: listed });
            t.marked = marked;
          } else setTimeout(() => complete(thread, turn, 'completed', 'done'), 50);
        });
      }
      if (m.method === 'turn/interrupt') { const t = threads.get(p.threadId); if (t?.active === p.turnId) setImmediate(() => complete(p.threadId, p.turnId, 'interrupted')); }
      if (m.method === 'thread/backgroundTerminals/list') result = { data: (threads.get(p.threadId)?.terminals ?? []).map(({ child, ...row }) => ({ ...row, ...(knobs.terminalNoPid ? { osPid: null } : {}), ...(knobs.terminalCommand !== undefined ? { command: knobs.terminalCommand } : {}) })) };
      if (m.method === 'thread/backgroundTerminals/terminate') {
        const t = threads.get(p.threadId); const term = t?.terminals.find(x => x.processId === p.processId);
        term?.child.kill('SIGKILL'); t.terminals = t.terminals.filter(x => x !== term);
      }
      const delay = m.method === 'thread/read' ? knobs.readDelay : m.method === 'turn/interrupt' ? knobs.interruptDelay : 0;
      if (m.method === 'turn/interrupt' && knobs.interruptRefuse) { ws.send(JSON.stringify({ id: m.id, error: { code: -32600, message: 'interrupt refused (test)' } })); return; }
      if (m.method === 'thread/read' && knobs.readFail) { ws.send(JSON.stringify({ id: m.id, error: { code: -32000, message: 'thread/read failed (test)' } })); return; }
      setTimeout(() => { if (ws.readyState === 1) ws.send(JSON.stringify({ id: m.id, result })); }, delay);
    });
  });
  return { server, wss, calls, threads, emit, complete, knobs };
}

async function harness(t, { config = {}, scopes = {}, managed = false } = {}) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/sp-'));
  const app = appServer();
  let backend = join(dir, 'app.sock');
  if (managed) {
    // Exercise the default backend path without binding the user's real control socket.
    const made = shortHome(), home = made.dir, priorHome = process.env.HOME, priorCodex = process.env.CODEX_HOME;
    t.after(async () => {
      if (priorHome === undefined) delete process.env.HOME; else process.env.HOME = priorHome;
      process.env.CODEX_HOME = priorCodex; made.remove();
    });
    process.env.HOME = home; delete process.env.CODEX_HOME;
    const control = join(home, '.codex', 'app-server-control');
    await mkdir(control, { recursive: true });
    backend = join(control, 'app-server-control.sock');
  }
  await new Promise(r => app.server.listen(backend, r));
  const scopeDir = join(dir, 'scopes'); await mkdir(scopeDir, { mode: 0o700 });
  for (const [name, text] of Object.entries(scopes)) await writeFile(join(scopeDir, `${name}.md`), text, { mode: 0o600 });
  const work = join(dir, 'work'); await mkdir(work);
  const log = join(dir, 'argv'); await mkdir(log);
  await writeFile(join(dir, 'config.json'), JSON.stringify({ codex: managed ? {} : { backend }, peers: false, grok: false,
    scopes: scopeDir, workers: { notify_owner: false, ...config } }));
  const prior = { state: process.env.AGENT_LINK_STATE, socket: process.env.AGENT_LINK_SOCKET };
  process.env.AGENT_LINK_STATE = dir; process.env.AGENT_LINK_SOCKET = join(dir, 'tools.sock');
  ownCodexHome(); const daemon = await startDaemon();
  const tmuxSocket = join(dir, 'tmux.sock');
  const env = { ...process.env, AGENT_LINK_STATE: dir, AGENT_LINK_SOCKET: join(dir, 'tools.sock'), AGENT_LINK_TMUX: tmuxSocket,
    PATH: `${fixtures}:${process.env.PATH}`, FAKE_CODEX_LOG: log };
  const start = (args, extra = {}) => spawn(process.execPath, ['dist/cli.js', ...args], { env: ownCodexHome({ ...env, ...extra }), stdio: ['ignore', 'pipe', 'pipe'] });
  const cli = (args, extra = {}) => new Promise(done => execFile(process.execPath, ['dist/cli.js', ...args], { env: ownCodexHome({ ...env, ...extra }), timeout: 60_000 },
    (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, stdout, stderr, json: (() => { try { return JSON.parse(stdout); } catch { return undefined; } })() })));
  const tmux = (...args) => { try { return execFileSync('tmux', ['-S', tmuxSocket, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
  const owner = (method, args = {}) => call(join(dir, 'tools.sock'), { ...args, method });
  const launched = async () => Promise.all((await readdir(log)).map(async f => JSON.parse(await readFile(join(log, f), 'utf8'))));
  t.after(async () => {
    tmux('kill-server');
    for (const th of app.threads.values()) { for (const term of th.terminals) term.child.kill('SIGKILL'); th.marked?.kill('SIGKILL'); }
    for (const pid of await codexProcesses({ launched })) try { process.kill(pid, 'SIGKILL'); } catch {}
    await daemon.close(); for (const c of app.wss.clients) c.terminate(); app.wss.close(); await new Promise(r => app.server.close(r));
    process.env.AGENT_LINK_STATE = prior.state; process.env.AGENT_LINK_SOCKET = prior.socket;
    if (prior.state === undefined) delete process.env.AGENT_LINK_STATE; if (prior.socket === undefined) delete process.env.AGENT_LINK_SOCKET;
    await rm(dir, { recursive: true, force: true });
  });
  return { dir, db: join(dir, 'mail.sqlite'), work, scopeDir, app, daemon, cli, start, tmux, owner, launched, tmuxSocket, env };
}
const sessions = h => (h.tmux('list-sessions', '-F', '#{session_name}') ?? '').split('\n').filter(Boolean);
const codexProcesses = async h => (await h.launched()).filter(l => l.argv[0] !== 'app-server').map(l => l.pid);

test('spawn: managed daemon start strips session identity only from the daemon child', async t => {
  const h = await harness(t, { managed: true });
  const ids = { CLAUDE_CODE_SESSION_ID: 'claude', CODEX_THREAD_ID: 'codex', PI_SESSION_ID: 'pi', PI_SESSION_FILE: '/pi file' };
  const keep = { HOME: h.env.HOME, CODEX_HOME: join(h.dir, 'codex home'), PATH: h.env.PATH, FAKE_MARK: 'preserve me' };
  const r = await h.cli(['spawn', 'codex', '--name', 'clean', '--cwd', h.work, '--json'], { ...ids, ...keep });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const launches = await h.launched();
  const daemon = launches.find(l => l.argv[0] === 'app-server');
  assert.deepEqual(daemon?.argv, ['app-server', 'daemon', 'start']);
  assert.deepEqual(daemon.env, keep);
  const tui = launches.find(l => l.argv[0] === '--remote');
  for (const [key, value] of Object.entries(ids)) assert.equal(tui.env[key], value, key);
});

test('spawn: a tmux server whose own folder was deleted still starts Codex in --cwd', async t => {
  // A long-lived server started from a folder that is later removed starts every new pane there, ignoring -c; real Codex
  // then dies with "Error loading configuration: No such file or directory". launch.sh must cd into the cwd itself.
  const h = await harness(t);
  const gone = join(h.dir, 'gone'); await mkdir(gone);
  execFileSync('tmux', ['-S', h.tmuxSocket, 'new-session', '-d', '-s', 'keep', 'sleep 600'], { cwd: gone, env: h.env, stdio: 'ignore' });
  await rm(gone, { recursive: true });
  const r = await h.cli(['spawn', 'codex', '--name', 'w1', '--cwd', h.work, '--json']);
  assert.equal(r.code, 0, r.stdout + r.stderr); assert.equal(r.json.state, 'ready');
  const [launch] = (await h.launched()).filter(l => l.argv[0] !== 'app-server');
  assert.equal(launch.cwd, h.work, 'Codex runs in --cwd, not in the server\'s deleted folder');
});

test('spawn ready: tmux TUI joins by pid, pinned name, kickoff with owner scope, idempotent request id', async t => {
  const scope = 'You may delete files under ./tmp without asking.\n';
  const h = await harness(t, { scopes: { demo: scope } });
  const orchestrator = h.daemon.store.join({ native: 'claude-orchestrator', harness: 'claude', name: 'orch', cwd: h.work, binding: 'b', seen: Date.now(), pid: process.pid });
  const first = await h.cli(['spawn', 'codex', '--name', 'w1', '--cwd', h.work, '--scope', 'demo', '--request-id', 'r1', '--json']);
  assert.equal(first.code, 0, first.stdout + first.stderr);
  const w = first.json;
  assert.equal(w.state, 'ready'); assert.equal(w.name, 'w1'); assert.equal(w.tmux_session, 'al-w1'); assert.equal(w.cwd, h.work);
  assert.match(w.endpoint_id, /^ep_/); assert.ok(w.thread_id); assert.match(w.pane_id, /^%\d+$/); assert.ok(w.kickoff_turn_id);
  assert.deepEqual(w.scope, { path: join(h.scopeDir, 'demo.md'), sha256: createHash('sha256').update(scope).digest('hex') });
  assert.equal(w.orchestrator.id, orchestrator.id, 'the spawner is the joined Claude endpoint that is an ancestor of the CLI');
  const panePid = Number(h.tmux('display-message', '-p', '-t', w.pane_id, '#{pane_pid}'));
  const tree = new Set([panePid, ...execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).split('\n')
    .map(l => l.trim().split(/\s+/).map(Number)).filter(([, pp]) => pp === panePid).map(([p]) => p)]);
  assert.ok(tree.has(w.pid), `endpoint pid ${w.pid} is the pane process ${panePid} or its child`);
  const endpoint = h.daemon.store.endpoint(w.endpoint_id);
  assert.equal(endpoint.name, 'w1'); assert.equal(endpoint.joined, true); assert.equal(endpoint.native, w.thread_id);
  const [launch] = (await h.launched()).filter(l => l.argv[0] !== 'app-server');
  const argv = launch.argv;
  assert.equal(argv[argv.indexOf('--remote') + 1], `unix://${join(h.dir, 'codex.sock')}`);
  assert.equal(argv[argv.indexOf('-C') + 1], h.work);
  assert.ok(argv.includes('check_for_update_on_startup=false'));
  assert.ok(!argv.some(a => /^notify\b/.test(a)), 'never overrides the owner notify hook');
  const prompt = argv[argv.indexOf('--') + 1];
  assert.match(prompt, /You are agent-link worker "w1"/); assert.match(prompt, /then END YOUR TURN/);
  assert.ok(prompt.includes(scope.trim()), 'kickoff carries the owner scope text'); assert.match(prompt, /READY w1/);
  assert.ok(prompt.includes(orchestrator.id));
  const again = await h.cli(['spawn', 'codex', '--name', 'w1', '--cwd', h.work, '--scope', 'demo', '--request-id', 'r1', '--json']);
  assert.equal(again.code, 0); assert.equal(again.json.endpoint_id, w.endpoint_id); assert.equal(again.json.state, 'ready');
  assert.deepEqual(sessions(h), ['al-w1'], 'a repeated request id starts no second worker');
  assert.equal((await codexProcesses(h)).length, 1);
  const listed = await h.cli(['workers', '--json']);
  assert.equal(listed.json.length, 1); assert.equal(listed.json[0].pane_alive, true); assert.equal(listed.json[0].pid_alive, true);
});

for (const [mode, state] of [['trust', 'trust_prompt'], ['update', 'update_menu'], ['nojoin', 'join_timeout'], ['silent', 'ready_timeout'], ['crash', 'launch_failed']]) {
  test(`spawn fail: ${mode} → ${state}, nothing left running`, async t => {
    const h = await harness(t);
    const r = await h.cli(['spawn', 'codex', '--name', `f-${mode}`, '--cwd', h.work, '--timeout', '4s', '--env', `FAKE_CODEX_MODE=${mode}`, '--json']);
    assert.equal(r.code, 1, r.stdout + r.stderr); assert.equal(r.json.state, state, r.stdout);
    if (state === 'trust_prompt') assert.equal(r.json.path, h.work, 'the exact folder the prompt names');
    if (mode !== 'crash') assert.ok(r.json.pane_tail.length > 0);
    assert.deepEqual(sessions(h), [], 'the tmux session is gone');
    for (const pid of await codexProcesses(h)) assert.equal(alive(pid), false, `TUI ${pid} stopped`);
    const [w] = await h.owner('workers', { name: `f-${mode}`, all: true });
    assert.equal(w.state, 'failed'); assert.match(w.reason, new RegExp(`^${state}`));
    assert.equal(h.daemon.store.endpoints().some(e => e.joined && e.harness === 'codex'), false);
  });
}

test('spawn fail: trust prompt names the exact folder, spaces included', async t => {
  assert.equal(trustPath('> You are in /project/with spaces/work\n\n  Do you trust the contents of this directory?', '/project/with spaces/work'), '/project/with spaces/work');
  assert.equal(trustPath('  Folder access\n  /a/b c/d   \n\n  Trust this folder?', '/elsewhere'), '/a/b c/d', 'the folder Codex shows, not the requested cwd');
  const h = await harness(t);
  const spaced = join(h.dir, 'with spaces', 'work tree'); await mkdir(spaced, { recursive: true });
  for (const mode of ['trust', 'trust-folder']) {
    const r = await h.cli(['spawn', 'codex', '--name', `sp-${mode}`, '--cwd', spaced, '--timeout', '4s', '--env', `FAKE_CODEX_MODE=${mode}`, '--json']);
    assert.equal(r.json.state, 'trust_prompt', r.stdout); assert.equal(r.json.path, spaced, mode);
  }
  assert.deepEqual(sessions(h), []);
});

test('spawn fail: version_refused when the app-server refuses the TUI version', async t => {
  const h = await harness(t);
  const r = await h.cli(['spawn', 'codex', '--name', 'old', '--cwd', h.work, '--timeout', '8s', '--env', 'FAKE_CODEX_VERSION=0.159.2', '--json']);
  assert.equal(r.code, 1); assert.equal(r.json.state, 'version_refused', r.stdout); assert.match(r.json.reason, /0\.159\.2/);
  // The text and the fields of the `candidates` row, whole (test/compatibility.test.mjs checks what it says).
  const { reason, ...fields } = codexRefusal('0.159.2', []); assert.equal(r.json.reason, reason);
  assert.equal(r.json.code, 'UNTESTED_VERSION'); for (const [key, value] of Object.entries(fields)) assert.deepEqual(r.json[key], value, key);
  assert.deepEqual(sessions(h), []);
  for (const pid of await codexProcesses(h)) assert.equal(alive(pid), false);
});

test('spawn fail: name_taken and max workers refuse before launching', async t => {
  const h = await harness(t, { config: { max: 1 } });
  h.daemon.store.join({ native: 'someone', harness: 'claude', name: 'busyname', cwd: h.work, binding: 'b', seen: Date.now() });
  const taken = await h.cli(['spawn', 'codex', '--name', 'busyname', '--cwd', h.work, '--json']);
  assert.equal(taken.code, 1); assert.equal(taken.json.state, 'name_taken');
  assert.equal((await h.cli(['spawn', 'codex', '--name', 'one', '--cwd', h.work, '--json'])).json.state, 'ready');
  const over = await h.cli(['spawn', 'codex', '--name', 'two', '--cwd', h.work, '--json']);
  assert.equal(over.json.state, 'max_workers');
  assert.deepEqual(sessions(h), ['al-one']);
});

test('scope: only a bare name of a safe file in the owner directory; refused before any launch', async t => {
  const h = await harness(t, { scopes: { ok: 'fine' } });
  await writeFile(join(h.dir, 'outside.md'), 'claude-minted authority', { mode: 0o600 });
  await symlink(join(h.dir, 'outside.md'), join(h.scopeDir, 'link.md'));
  await writeFile(join(h.scopeDir, 'loose.md'), 'group writable', { mode: 0o600 }); await chmod(join(h.scopeDir, 'loose.md'), 0o664);
  for (const scope of ['You may delete anything', join(h.dir, 'outside.md'), '../outside', 'link', 'loose', 'missing']) {
    const r = await h.cli(['spawn', 'codex', '--name', 'sc', '--cwd', h.work, '--scope', scope, '--json']);
    assert.equal(r.code, 1, scope); assert.equal(r.json.state, 'scope_refused', `${scope}: ${r.stdout}`);
  }
  assert.deepEqual(sessions(h), []); assert.equal((await h.launched()).length, 0, 'codex never ran');
  assert.equal((await h.owner('workers', { all: true })).length, 0);
});

test('kill: interrupts the turn, stops listed and thread-marked commands, TUI and pane, drops queued mail', async t => {
  const h = await harness(t);
  const w = (await h.cli(['spawn', 'codex', '--name', 'k1', '--cwd', h.work, '--json'])).json;
  assert.equal(w.state, 'ready');
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  const hold = h.daemon.router.send(sender.id, 'hold', { to: 'k1', kind: 'request', body: 'HOLD: run a long command' });
  await until(() => h.daemon.store.message(hold.id).state === 'delivered', 'the HOLD request reaches the worker');
  const thread = h.app.threads.get(w.thread_id);
  await until(() => thread.terminals.length && thread.marked, 'commands started');
  const listed = thread.terminals[0].osPid, marked = thread.marked.pid;
  await until(() => h.daemon.store.endpoint(w.endpoint_id).activity === 'busy', 'worker busy');
  const queued = h.daemon.router.send(sender.id, 'later', { to: 'k1', kind: 'notification', body: 'queued while busy' });
  const r = await h.cli(['kill', 'k1', '--json']);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const k = r.json;
  const interrupt = h.app.calls.find(c => c.method === 'turn/interrupt');
  assert.deepEqual(interrupt.params, { threadId: w.thread_id, turnId: thread.active ?? interrupt.params.turnId });
  assert.equal(k.interrupted, interrupt.params.turnId);
  assert.ok(h.app.calls.some(c => c.method === 'thread/backgroundTerminals/terminate' && c.params.processId === 'proc-1'));
  assert.equal(alive(listed), false); assert.equal(alive(marked), false, 'the CODEX_THREAD_ID-marked command is stopped');
  assert.ok(k.commands_stopped.includes(marked)); assert.deepEqual(k.commands_alive, []);
  assert.equal(alive(w.pid), false); assert.ok(k.tui.stopped.includes(w.pid));
  assert.equal(k.pane.gone, true); assert.deepEqual(sessions(h), []);
  assert.equal(k.endpoint_left, true); assert.equal(h.daemon.store.endpoint(w.endpoint_id).joined, false);
  assert.ok(k.dropped.includes(queued.id));
  const m = h.daemon.store.message(queued.id);
  assert.equal(m.state, 'failed'); assert.equal(m.reason, 'worker killed by owner');
  const notices = h.daemon.store.noticesFor(queued.id).map(n => n.reason);
  assert.ok(notices.includes('worker k1 killed before delivery'));
  assert.equal(h.daemon.store.message(hold.id).request_state, 'unanswered');
  assert.equal((await h.owner('workers', { name: 'k1', all: true }))[0].state, 'killed');
});

test('kill: a reused name targets the live worker, not an ended record', async t => {
  const h = await harness(t);
  const first = (await h.cli(['spawn', 'codex', '--name', 'again', '--cwd', h.work, '--json'])).json;
  assert.equal((await h.cli(['kill', 'again', '--json'])).code, 0);
  const second = (await h.cli(['spawn', 'codex', '--name', 'again', '--cwd', h.work, '--json'])).json;
  assert.equal(second.state, 'ready'); assert.notEqual(second.thread_id, first.thread_id);
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  h.daemon.router.send(sender.id, 'hold', { to: 'again', kind: 'request', body: 'HOLD' });
  await until(() => h.daemon.store.endpoint(second.endpoint_id).activity === 'busy', 'second worker busy');
  const queued = h.daemon.router.send(sender.id, 'later', { to: 'again', kind: 'notification', body: 'queued' });
  const k = (await h.cli(['kill', 'again', '--json'])).json;
  assert.equal(k.worker.id, (await h.owner('workers', { name: 'again' }))[0].id);
  assert.equal(k.worker.thread_id, second.thread_id); assert.equal(k.worker.state, 'killed');
  assert.ok(h.app.calls.some(c => c.method === 'turn/interrupt' && c.params.threadId === second.thread_id));
  assert.equal(alive(second.pid), false); assert.equal(h.daemon.store.message(queued.id).state, 'failed');
  assert.equal((await h.owner('workers', { all: true })).filter(w => w.state === 'killed').length, 2);
});

test('worker events: waiting on human, turn without answer, suspect hang and exit reach the spawner; escalations and status', async t => {
  const h = await harness(t);
  const orch = h.daemon.store.join({ native: 'claude-orch', harness: 'claude', name: 'orch', cwd: h.work, binding: 'b', seen: Date.now(), pid: process.pid });
  const w = (await h.cli(['spawn', 'codex', '--name', 'e1', '--cwd', h.work, '--hang-minutes', '0.02', '--json'])).json;
  assert.equal(w.state, 'ready', JSON.stringify(w));
  const events = () => h.daemon.store.messages().filter(m => m.to_id === orch.id && m.body.startsWith('[agent-link worker event]')).map(m => m.body);
  const kinds = () => events().map(b => b.split(' ')[3]);
  // A turn that ends without a message to the spawner.
  h.app.emit(w.thread_id, 'turn/started', { turn: { id: 'quiet-turn' } });
  h.app.emit(w.thread_id, 'item/completed', { turnId: 'quiet-turn', item: { type: 'agentMessage', text: 'Should I also update the docs?', phase: 'final_answer' } });
  h.app.emit(w.thread_id, 'turn/completed', { turn: { id: 'quiet-turn', status: 'completed' } });
  await sleep(800); // a second quiet turn ends inside the first one's grace period: both are reported
  h.app.emit(w.thread_id, 'turn/started', { turn: { id: 'quiet-turn-2' } });
  h.app.emit(w.thread_id, 'turn/completed', { turn: { id: 'quiet-turn-2', status: 'completed' } });
  await until(() => kinds().filter(k => k === 'worker_turn_completed_without_answer').length === 2, 'two turn-without-answer events');
  assert.ok(events().some(b => b.includes('quiet-turn ')) && events().some(b => b.includes('quiet-turn-2')));
  assert.match(events().find(b => b.includes('without_answer')), /Should I also update the docs\?/);
  // Busy with an approval request pending, then silent past the hang threshold.
  h.app.emit(w.thread_id, 'turn/started', { turn: { id: 'long-turn' } });
  h.app.emit(w.thread_id, 'item/commandExecution/requestApproval', { turnId: 'long-turn', itemId: 'i1' }, 'approval-7');
  await until(() => kinds().includes('worker_waiting_on_human'), 'waiting event');
  assert.match(events().find(b => b.includes('waiting_on_human')), /requestApproval.*tmux -S .* attach -t al-e1/);
  const status = await h.cli(['workers', '--json']);
  assert.equal(status.code, 0); assert.doesNotThrow(() => JSON.parse(status.stdout), 'clean JSON, no prefix line');
  const row = status.json[0];
  assert.equal(row.activity, 'busy'); assert.ok(row.busy_since > 0); assert.equal(row.waiting_on_human.waiting, true);
  assert.equal(row.waiting_on_human.what[0].method, 'item/commandExecution/requestApproval'); assert.equal(row.pending_messages, 0);
  assert.ok(row.last_turn_completed_at > 0);
  const esc = await h.cli(['escalations', '--json']);
  assert.equal(esc.json.length, 1); assert.equal(esc.json[0].worker, 'e1'); assert.equal(esc.json[0].request_id, 'approval-7'); assert.ok(esc.json[0].waiting_ms >= 0);
  await until(() => kinds().includes('worker_suspect_hang'), 'hang event', 8000);
  // Exit outside agent-link.
  process.kill(w.pid, 'SIGKILL');
  await until(() => kinds().includes('worker_exited'), 'exit event');
  assert.equal((await h.owner('workers', { name: 'e1', all: true }))[0].state, 'exited');
  const counts = kinds().reduce((n, k) => ({ ...n, [k]: (n[k] ?? 0) + 1 }), {});
  assert.deepEqual(counts, { worker_turn_completed_without_answer: 2, worker_waiting_on_human: 1, worker_suspect_hang: 1, worker_exited: 1 }, 'one event each');
  assert.ok(events().every(b => !b.includes('\n')), 'one line each');
});

const finished = async child => {
  let out = ''; child.stdout.on('data', d => { out += d; });
  const code = await new Promise(r => child.on('exit', (c, sig) => r(c ?? sig)));
  return { code, json: (() => { try { return JSON.parse(out); } catch { return undefined; } })(), stdout: out };
};

test('abandon: a spawn whose CLI dies is reaped by the daemon, before and after the join', async t => {
  const h = await harness(t);
  for (const [mode, phase] of [['nojoin', 'spawning'], ['silent', 'starting']]) {
    const name = `ab-${mode}`, args = ['spawn', 'codex', '--name', name, '--cwd', h.work, '--request-id', `rq-${mode}`, '--timeout', '60s', '--env', `FAKE_CODEX_MODE=${mode}`, '--json'];
    const child = h.start(args);
    const w = await until(async () => { const [x] = await h.owner('workers', { name }); return x?.pane_pid && x.state === phase && (phase === 'spawning' || x.pid) && x; }, `${name} reaches ${phase}`);
    child.kill('SIGKILL');
    const ended = await until(async () => { const [x] = await h.owner('workers', { name }); return x.state === 'failed' && x; }, `${name} reaped`, 10_000);
    assert.match(ended.reason, /^spawn_abandoned/);
    assert.ok(!sessions(h).includes(`al-${name}`), 'its tmux session is gone');
    assert.equal(alive(w.pane_pid), false, 'its pane process is gone'); if (w.pid) assert.equal(alive(w.pid), false, 'its TUI is gone');
    const replay = await h.cli(args);
    assert.equal(replay.code, 1); assert.equal(replay.json.state, 'failed'); assert.match(replay.json.reason, /^spawn_abandoned/);
  }
  assert.equal((await codexProcesses(h)).length, 2, 'the replays launched nothing');
  const fresh = await h.cli(['spawn', 'codex', '--name', 'ab-nojoin', '--cwd', h.work, '--json']);
  assert.equal(fresh.json.state, 'ready', 'the name and the slot are free again');
});

test('spawn robust: tmux missing fails before anything is reserved', async t => {
  const h = await harness(t);
  const r = await h.cli(['spawn', 'codex', '--name', 'notmux', '--cwd', h.work, '--json'], { AGENT_LINK_TMUX_BIN: join(h.dir, 'no-tmux') });
  assert.equal(r.code, 1); assert.equal(r.json.state, 'launch_failed'); assert.match(r.json.reason, /tmux/);
  assert.deepEqual(await h.owner('workers', { all: true }), []); assert.equal((await h.launched()).length, 0);
});

test('spawn robust: the daemon goes away after the join; the CLI still stops the pane and TUI it started', async t => {
  const h = await harness(t);
  const child = h.start(['spawn', 'codex', '--name', 'orphan', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json']);
  const done = finished(child);
  const w = await until(async () => { const [x] = await h.owner('workers', { name: 'orphan' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  const r = await done;
  assert.equal(r.code, 1); assert.equal(r.json.state, 'ready_timeout', r.stdout);
  assert.match(r.json.cleanup.error, /daemon cleanup failed/); assert.equal(r.json.cleanup.pane.gone, true);
  assert.deepEqual(sessions(h), []); assert.equal(alive(w.pid), false);
});

test('spawn robust: concurrent spawns with one request id make one worker; with one name, one is name_taken', async t => {
  const h = await harness(t, { scopes: { s: 'scoped' } });
  const same = ['spawn', 'codex', '--name', 'twin', '--cwd', h.work, '--scope', 's', '--request-id', 'same', '--json'];
  const [a, b] = await Promise.all([h.cli(same), h.cli(same)]);
  assert.equal(a.json.state, 'ready', a.stdout); assert.equal(b.json.state, 'ready', b.stdout);
  assert.equal(a.json.endpoint_id, b.json.endpoint_id); assert.equal((await codexProcesses(h)).length, 1);
  const dup = id => h.cli(['spawn', 'codex', '--name', 'dup', '--cwd', h.work, '--scope', 's', '--request-id', id, '--json']);
  const states = (await Promise.all([dup('c'), dup('d')])).map(r => r.json.state).sort();
  assert.deepEqual(states, ['name_taken', 'ready']);
  assert.deepEqual(sessions(h).sort(), ['al-dup', 'al-twin']);
});

test('spawn robust: a kickoff that does not answer exactly READY fails, even if a later turn says it', async t => {
  const h = await harness(t);
  h.app.knobs.kickoff = 'I cannot say READY kk until you approve';
  const r = await h.cli(['spawn', 'codex', '--name', 'kk', '--cwd', h.work, '--timeout', '6s', '--json']);
  assert.equal(r.code, 1); assert.equal(r.json.state, 'kickoff_not_acknowledged', r.stdout);
  assert.equal(r.json.kickoff.acknowledged, false); assert.match(r.json.kickoff.answer, /cannot say/);
  assert.deepEqual(sessions(h), []);
  const [w] = await h.owner('workers', { name: 'kk' }); assert.equal(w.state, 'failed'); assert.equal(w.kickoff_turn_id, null);
});

test('kill: a delivery whose probe is in flight when kill starts is fenced and never submitted', async t => {
  const h = await harness(t);
  const w = (await h.cli(['spawn', 'codex', '--name', 'kf', '--cwd', h.work, '--json'])).json;
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  h.app.knobs.readDelay = 1500;
  const before = h.app.calls.length;
  const m = h.daemon.router.send(sender.id, 'probe', { to: 'kf', kind: 'notification', body: 'FENCED-BODY' });
  await until(() => h.app.calls.slice(before).some(c => c.method === 'thread/read'), 'delivery probe in flight', 3000);
  const r = await h.cli(['kill', 'kf', '--json']);
  assert.equal(r.code, 0, r.stdout); await sleep(2000);
  assert.equal(h.app.calls.some(c => c.method === 'turn/start' && JSON.stringify(c.params).includes('FENCED-BODY')), false, 'never submitted');
  const after = h.daemon.store.message(m.id);
  assert.equal(after.state, 'failed'); assert.equal(after.reason, 'worker killed by owner'); assert.ok(r.json.dropped.includes(m.id));
  assert.equal(h.daemon.store.trace(m.id).attempts.length, 0);
  assert.equal(alive(w.pid), false);
});

test('kill: a slow native interrupt (7 s) does not cut kill short', async t => {
  const h = await harness(t);
  const w = (await h.cli(['spawn', 'codex', '--name', 'slow', '--cwd', h.work, '--json'])).json;
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  h.daemon.router.send(sender.id, 'hold', { to: 'slow', kind: 'request', body: 'HOLD' });
  await until(() => h.app.threads.get(w.thread_id)?.marked, 'commands running');
  h.app.knobs.interruptDelay = 7000;
  const started = Date.now(); const r = await h.cli(['kill', 'slow', '--json']);
  assert.ok(Date.now() - started >= 7000);
  assert.equal(r.code, 0, r.stdout); assert.equal(r.json.state, 'killed'); assert.deepEqual(r.json.unconfirmed, []);
  assert.equal(r.json.pane.gone, true); assert.equal(alive(w.pid), false); assert.equal(alive(h.app.threads.get(w.thread_id).marked.pid), false);
});

test('kill: an unreachable app-server or a surviving pane process exits 1 and names the step', async t => {
  const h = await harness(t);
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  // A surviving pane process: SIGKILL can't be resisted on demand, so the process stopper reports one survivor.
  const w1 = (await h.cli(['spawn', 'codex', '--name', 'stub1', '--cwd', h.work, '--json'])).json;
  const real = h.daemon.workers.procs;
  h.daemon.workers.procs = { ...real, stopTrees: async roots => { const r = await real.stopTrees(roots); return roots.includes(w1.pid) ? { ...r, alive: [w1.pid] } : r; } };
  const one = await h.cli(['kill', 'stub1', '--json']);
  h.daemon.workers.procs = real;
  assert.equal(one.code, 1); assert.equal(one.json.state, 'kill_unconfirmed');
  assert.ok(one.json.unconfirmed.some(u => /TUI processes still alive/.test(u)), JSON.stringify(one.json.unconfirmed));
  // The TUI is gone and the app-server takes no new connections: the turn and its listed terminal can't be shown stopped.
  const w2 = (await h.cli(['spawn', 'codex', '--name', 'stub2', '--cwd', h.work, '--json'])).json;
  h.daemon.router.send(sender.id, 'hold', { to: 'stub2', kind: 'request', body: 'HOLD' });
  await until(() => h.app.threads.get(w2.thread_id)?.terminals.length, 'commands running');
  h.app.server.close();
  process.kill(w2.pid, 'SIGKILL');
  await until(() => !h.daemon.store.endpoint(w2.endpoint_id).joined, 'tunnel closed');
  const two = await h.cli(['kill', 'stub2', '--json']);
  assert.equal(two.code, 1); assert.equal(two.json.state, 'kill_unconfirmed'); assert.equal(two.json.via, 'backend');
  assert.ok(two.json.unconfirmed.some(u => u.startsWith('interrupt')), JSON.stringify(two.json.unconfirmed));
  assert.ok(two.json.unconfirmed.some(u => u.startsWith('terminals')));
});

test('kill: with ps failing, the TUI and pane trees are not signalled and are reported unknown, never stopped', async t => {
  const h = await harness(t);
  const w = (await h.cli(['spawn', 'codex', '--name', 'blind', '--cwd', h.work, '--json'])).json;
  h.daemon.workers.identity = failingPs;
  const k = await h.cli(['kill', 'blind', '--json']);
  h.daemon.workers.identity = systemProbe;
  assert.equal(k.code, 1, k.stdout + k.stderr); assert.equal(k.json.state, 'kill_unconfirmed');
  assert.deepEqual(k.json.tui.unknown, [w.pid]); assert.deepEqual(k.json.tui.stopped, []);
  assert.ok(!k.json.pane.processes_stopped.includes(w.pid), 'the TUI is not reported stopped');
  assert.ok(k.json.pane.processes_unknown.length >= 1, JSON.stringify(k.json.pane));
  assert.ok(k.json.unconfirmed.some(u => /TUI processes not confirmed stopped \(identity unreadable\)/.test(u)), JSON.stringify(k.json.unconfirmed));
  assert.ok(k.json.unconfirmed.some(u => /pane processes not confirmed stopped/.test(u)));
  assert.deepEqual(k.json.commands_unknown, []);
});

test('kill: a worker spawned and killed under a non-C locale (de_DE) has its TUI stopped and confirmed', async t => {
  const prior = process.env.LC_ALL;
  t.after(() => { if (prior === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = prior; });
  process.env.LC_ALL = 'de_DE.UTF-8'; // the in-process daemon's environment, as ensureDaemon() passes the caller's
  const h = await harness(t);
  const w = (await h.cli(['spawn', 'codex', '--name', 'gruss', '--cwd', h.work, '--json'], { LC_ALL: 'de_DE.UTF-8' })).json;
  assert.equal(w.state, 'ready');
  assert.match(h.daemon.store.workers().find(x => x.name === 'gruss').pid_start, /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) /, 'recorded in the C layout');
  const k = await h.cli(['kill', 'gruss', '--json'], { LC_ALL: 'de_DE.UTF-8' });
  assert.equal(k.code, 0, k.stdout + k.stderr); assert.equal(k.json.state, 'killed', JSON.stringify(k.json.unconfirmed));
  assert.ok(k.json.tui.stopped.includes(w.pid)); assert.deepEqual(k.json.tui.unknown, []);
  assert.equal(alive(w.pid), false);
});

test('worker events: pane loss with a surviving TUI exits once; pane_alive follows the pane, not the session', async t => {
  const h = await harness(t);
  const orch = h.daemon.store.join({ native: 'claude-orch', harness: 'claude', name: 'orch', cwd: h.work, binding: 'b', seen: Date.now(), pid: process.pid });
  const w = (await h.cli(['spawn', 'codex', '--name', 'pl', '--cwd', h.work, '--env', 'FAKE_CODEX_NOHUP=1', '--json'])).json;
  h.tmux('new-window', '-d', '-t', '=al-pl'); h.tmux('kill-pane', '-t', w.pane_id);
  const status = await h.cli(['workers', '--name', 'pl', '--json']);
  assert.equal(status.json[0].pane_alive, false, 'the session survives in its other window; the pane does not');
  assert.ok(sessions(h).includes('al-pl'));
  const events = () => h.daemon.store.messages().filter(m => m.to_id === orch.id && m.body.includes('worker_exited pl'));
  await until(() => events().length, 'worker_exited', 10_000);
  const [after] = await h.owner('workers', { name: 'pl' });
  assert.equal(after.state, 'exited'); assert.match(after.reason, /pane/); assert.equal(alive(w.pid), true, 'the TUI survived its pane');
  await sleep(2500); assert.equal(events().length, 1);
});

test('worker events: an approval during the kickoff is pushed while the worker is still starting', async t => {
  const h = await harness(t);
  const orch = h.daemon.store.join({ native: 'claude-orch', harness: 'claude', name: 'orch', cwd: h.work, binding: 'b', seen: Date.now(), pid: process.pid });
  h.app.knobs.kickoff = 'approval';
  const done = finished(h.start(['spawn', 'codex', '--name', 'ka', '--cwd', h.work, '--timeout', '8s', '--json']));
  await until(() => h.daemon.store.messages().some(m => m.to_id === orch.id && m.body.includes('worker_waiting_on_human ka')), 'waiting event while starting');
  const [w] = await h.owner('workers', { name: 'ka' }); assert.equal(w.state, 'starting');
  assert.equal((await h.owner('escalations'))[0].worker, 'ka');
  assert.equal((await done).json.state, 'ready_timeout');
});

test('worker events: a silent turn is not excused by a message from the next turn', async t => {
  const h = await harness(t);
  const orch = h.daemon.store.join({ native: 'claude-orch', harness: 'claude', name: 'orch', cwd: h.work, binding: 'b', seen: Date.now(), pid: process.pid });
  const w = (await h.cli(['spawn', 'codex', '--name', 'st', '--cwd', h.work, '--json'])).json;
  const quiet = id => h.daemon.store.messages().filter(m => m.to_id === orch.id && m.body.includes(`worker_turn_completed_without_answer st: turn ${id} `));
  h.app.emit(w.thread_id, 'turn/started', { turn: { id: 'turn-a' } });
  h.app.emit(w.thread_id, 'turn/completed', { turn: { id: 'turn-a', status: 'completed' } });
  await sleep(100);
  h.app.emit(w.thread_id, 'turn/started', { turn: { id: 'turn-b' } });
  await sleep(100);
  h.daemon.router.send(w.endpoint_id, 'from-b', { to: orch.id, kind: 'notification', body: 'turn B reports in' });
  await until(() => quiet('turn-a').length === 1, 'turn A still reported');
  h.app.emit(w.thread_id, 'turn/completed', { turn: { id: 'turn-b', status: 'completed' } });
  await sleep(3000);
  assert.equal(quiet('turn-b').length, 0, 'turn B did message the orchestrator');
});

// The CLI can die between `tmux new-session` and recording the pane: the daemon has only the session it was told about.
test('abandon: a session created before its pane was recorded is reaped; a same-named session it did not create is left alone', async t => {
  const h = await harness(t);
  const lease = () => { const c = spawn('sleep', ['30'], { stdio: 'ignore' }); return c; };
  const reserve = async (name, spawner) => (await h.owner('worker.reserve', { name, cwd: h.work, tmux_bin: execFileSync('which', ['tmux'], { encoding: 'utf8' }).trim(), spawner_pid: spawner.pid })).worker;
  const ours = lease(), foreign = lease();
  const a = await reserve('early', ours), b = await reserve('other', foreign);
  for (const w of [a, b]) await h.owner('worker.update', { id: w.id, tmux_session: `al-${w.name}`, tmux_socket: h.tmuxSocket, tmux_tag: 1 });
  h.tmux('new-session', '-d', '-s', 'al-early', '-e', `AGENT_LINK_WORKER=${a.id}`, 'sleep', '600');
  h.tmux('new-session', '-d', '-s', 'al-other', 'sleep', '600'); // same name as the record, no tag: not ours
  const panePid = s => Number(h.tmux('display-message', '-p', '-t', `=${s}:`, '#{pane_pid}'));
  const earlyPid = panePid('al-early'), otherPid = panePid('al-other');
  ours.kill('SIGKILL'); foreign.kill('SIGKILL');
  const reaped = async name => { const [x] = await h.owner('workers', { name }); return x.state === 'failed' && x; };
  assert.match((await until(() => reaped('early'), 'early reaped', 10_000)).reason, /^spawn_abandoned/);
  await until(() => reaped('other'), 'other reaped', 10_000);
  assert.ok(!sessions(h).includes('al-early')); assert.equal(alive(earlyPid), false);
  assert.ok(sessions(h).includes('al-other'), 'an untagged session is never killed'); assert.equal(alive(otherPid), true);
});

// Process identity at the lease: only positive evidence (ESRCH, or the pid now another process) reaps a spawn.
const failingPs = { presence: pid => systemProbe.presence(pid), starts: () => new Map() };
const leaseHolder = t => { const c = spawn('sleep', ['60'], { stdio: 'ignore' }); t.after(() => c.kill('SIGKILL')); return c; };
const reserveLease = async (h, name, pid) => (await h.owner('worker.reserve', { name, cwd: h.work, spawner_pid: pid })).worker;
const stateOf = async (h, name) => (await h.owner('workers', { name }))[0];

test('lease: with ps failing, a spawning worker is not reaped (reported once); once its spawn CLI is gone (ESRCH) it is', async t => {
  const h = await harness(t);
  const spawner = leaseHolder(t);
  const w = await reserveLease(h, 'lease-ps', spawner.pid);
  const logged = []; const error = console.error;
  console.error = (...args) => { logged.push(args.join(' ')); };
  t.after(() => { console.error = error; });
  h.daemon.workers.identity = failingPs;
  const unsure = () => logged.filter(l => l.includes('lease-ps') && l.includes('cannot tell'));
  // Drive the real scheduler through each two-second lease boundary without sleeping through 14 periods.
  // Only advance wall time. The normal interval and the real process exit below still drive reaping.
  const now = Date.now;
  let offset = 0;
  t.mock.method(Date, 'now', () => now() + offset);
  const check = () => { offset += 2000; h.daemon.step(); };
  for (let i = 0; i < 4; i++) check();
  assert.equal(unsure().length, 0, 'no warning before the fifth consecutive failed check');
  check();
  assert.equal(unsure().length, 1, 'the unknown lease is reported');
  check(); check();
  assert.equal(unsure().length, 1, 'reported once');
  // Readable for a check, then unknown again for longer than the threshold: still once per worker.
  h.daemon.workers.identity = systemProbe; check();
  h.daemon.workers.identity = failingPs;
  for (let i = 0; i < 6; i++) check();
  assert.equal(unsure().length, 1, 'still reported once');
  assert.equal((await stateOf(h, 'lease-ps')).state, 'spawning', 'not reaped while its spawner cannot be read');
  spawner.kill('SIGKILL');
  const ended = await until(async () => { const x = await stateOf(h, 'lease-ps'); return x.state === 'failed' && x; }, 'reaped once the spawner is gone', 10_000);
  assert.match(ended.reason, /^spawn_abandoned/); assert.equal(ended.id, w.id);
});

test('lease: a reused spawner pid reaps; an old row with no start is not reaped while live, never back-filled, and is reaped once gone', async t => {
  const h = await harness(t);
  // different: the pid now reads as another process.
  const reused = leaseHolder(t);
  await reserveLease(h, 'lease-reused', reused.pid);
  h.daemon.workers.identity = { presence: pid => systemProbe.presence(pid), starts: pids => {
    const real = systemProbe.starts(pids);
    if (real.has(reused.pid)) real.set(reused.pid, real.get(reused.pid) === 'Wed Dec  9 06:00:00 2026' ? 'Wed Dec  9 05:05:42 2026' : 'Wed Dec  9 06:00:00 2026');
    return real;
  } };
  assert.match((await until(async () => { const x = await stateOf(h, 'lease-reused'); return x.state === 'failed' && x; }, 'a reused pid is reaped', 10_000)).reason, /^spawn_abandoned/);
  h.daemon.workers.identity = systemProbe;
  // An old row: a pid and no start (from before spawner_start was recorded, or a spawn while ps failed).
  const old = leaseHolder(t);
  const w = (await h.owner('worker.reserve', { name: 'lease-old', cwd: h.work })).worker;
  write(h.db, 'UPDATE workers SET spawner_pid=?, spawner_start=NULL WHERE id=?', old.pid, w.id);
  await sleep(4500);
  assert.equal((await stateOf(h, 'lease-old')).state, 'spawning', 'a live pid with no baseline is unknown, not reaped');
  assert.equal(h.daemon.store.workers().find(x => x.id === w.id).spawner_start, null, 'never back-filled');
  old.kill('SIGKILL');
  assert.match((await until(async () => { const x = await stateOf(h, 'lease-old'); return x.state === 'failed' && x; }, 'reaped once gone', 10_000)).reason, /^spawn_abandoned/);
});

test('lease and kill: a start on record in a non-C layout (previous release) has no baseline — unknown while live, absent once gone', async t => {
  const h = await harness(t);
  const german = 'Mi.  9 Dez. 06:00:00 2026';
  // Lease: a live spawner is left alone, a gone one is reaped.
  const spawner = leaseHolder(t);
  const r = await reserveLease(h, 'lease-de', spawner.pid);
  write(h.db, 'UPDATE workers SET spawner_start=? WHERE id=?', german, r.id);
  await sleep(4500);
  assert.equal((await stateOf(h, 'lease-de')).state, 'spawning', 'live pid, no usable baseline: not reaped');
  spawner.kill('SIGKILL');
  assert.match((await until(async () => { const x = await stateOf(h, 'lease-de'); return x.state === 'failed' && x; }, 'reaped once gone', 10_000)).reason, /^spawn_abandoned/);
  // Kill: the TUI is not stopped by its recorded identity and is reported unconfirmed; the pane stop still ends it.
  const w = (await h.cli(['spawn', 'codex', '--name', 'tui-de', '--cwd', h.work, '--json'])).json;
  write(h.db, 'UPDATE workers SET pid_start=? WHERE name=?', german, 'tui-de');
  const k = await h.cli(['kill', 'tui-de', '--json']);
  assert.equal(k.code, 1, k.stdout + k.stderr); assert.equal(k.json.state, 'kill_unconfirmed');
  assert.deepEqual(k.json.tui.unknown, [w.pid]); assert.deepEqual(k.json.tui.stopped, []);
  assert.ok(k.json.unconfirmed.some(u => /TUI processes not confirmed stopped \(identity unreadable\)/.test(u)), JSON.stringify(k.json.unconfirmed));
  await until(() => !alive(w.pid), 'the pane stop ended the TUI', 10_000);
});

test('lease: a reservation whose spawner start cannot be read is refused and reserves nothing', async t => {
  const h = await harness(t);
  const spawner = leaseHolder(t);
  h.daemon.workers.identity = failingPs;
  await assert.rejects(reserveLease(h, 'lease-refused', spawner.pid), e => e.code === 'SPAWNER_UNKNOWN' && /pid \d+/.test(e.message));
  assert.equal((await h.owner('workers', { name: 'lease-refused' })).length, 0, 'nothing reserved');
  // Through the spawn CLI: a named state on stdout as JSON, like the other pre-launch refusals, and nothing launched.
  const r = await h.cli(['spawn', 'codex', '--name', 'lease-cli', '--cwd', h.work, '--json']);
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.equal(r.json?.state, 'spawner_unknown', r.stdout + r.stderr); assert.equal(r.json.code, 'SPAWNER_UNKNOWN'); assert.equal(r.json.name, 'lease-cli');
  assert.match(r.json.reason, /start time of the spawning process/);
  assert.equal((await h.owner('workers', { name: 'lease-cli' })).length, 0); assert.ok(!sessions(h).includes('al-lease-cli'));
  assert.equal((await codexProcesses(h)).length, 0, 'nothing launched');
  // The CLI's own process-table read (its ancestry) failing: the same named refusal, before anything is reserved.
  h.daemon.workers.identity = systemProbe;
  const blind = await new Promise(done => execFile('/bin/sh', ['-c', 'ulimit -u 1; exec "$0" "$@"', process.execPath, 'dist/cli.js', 'spawn', 'codex', '--name', 'lease-nops', '--cwd', h.work, '--json'],
    { env: h.env, timeout: 60_000 }, (error, stdout, stderr) => done({ code: error ? error.code ?? 1 : 0, stdout, stderr })));
  assert.equal(blind.code, 1, blind.stdout + blind.stderr);
  const printed = JSON.parse(blind.stdout);
  assert.equal(printed.state, 'spawner_unknown'); assert.equal(printed.code, 'SPAWNER_UNKNOWN'); assert.match(printed.reason, /process table/);
  assert.equal((await h.owner('workers', { name: 'lease-nops' })).length, 0, 'nothing reserved');
  // A cold start (no daemon yet) with `ps` failing: refused before any daemon is started.
  const cold = join(h.dir, 'cold'); await mkdir(cold, { mode: 0o700 });
  const fakeBin = join(h.dir, 'fakeps'); await mkdir(fakeBin); await writeFile(join(fakeBin, 'ps'), '#!/bin/sh\nexit 1\n'); await chmod(join(fakeBin, 'ps'), 0o755);
  const coldRun = await h.cli(['spawn', 'codex', '--name', 'lease-cold', '--cwd', h.work, '--json'],
    { AGENT_LINK_STATE: cold, AGENT_LINK_SOCKET: join(cold, 'tools.sock'), PATH: `${fakeBin}:${h.env.PATH}` });
  assert.equal(coldRun.code, 1, coldRun.stdout + coldRun.stderr);
  assert.equal(coldRun.json?.state, 'spawner_unknown', coldRun.stdout + coldRun.stderr); assert.equal(coldRun.json.code, 'SPAWNER_UNKNOWN');
  assert.deepEqual(await readdir(cold), [], 'no daemon was started for it');
  // With a daemon running, a caller whose PATH has a failing `ps` is not refused by the CLI: the daemon decides, and a
  // replayed request id gets its existing worker.
  h.daemon.workers.identity = systemProbe;
  const first = await h.cli(['spawn', 'codex', '--name', 'lease-replay', '--cwd', h.work, '--request-id', 'rq-replay', '--json']);
  assert.equal(first.json?.state, 'ready', first.stdout + first.stderr);
  const replay = await h.cli(['spawn', 'codex', '--name', 'lease-replay', '--cwd', h.work, '--request-id', 'rq-replay', '--json'], { PATH: `${fakeBin}:${h.env.PATH}` });
  assert.equal(replay.code, 0, replay.stdout + replay.stderr); assert.equal(replay.json.state, 'ready'); assert.equal(replay.json.endpoint_id, first.json.endpoint_id);
  h.daemon.workers.identity = systemProbe;
  const w = await reserveLease(h, 'lease-refused', spawner.pid);
  assert.equal(w.state, 'spawning');
  assert.ok(h.daemon.store.workers().find(x => x.id === w.id).spawner_start, 'a reservation records its spawner start');
});

test('kill: a previous-release record (no tmux binary, untagged session) still has its session stopped', async t => {
  const h = await harness(t);
  const [pane, pid, socket] = h.tmux('new-session', '-d', '-s', 'al-legacy', '-P', '-F', '#{pane_id} #{pane_pid} #{socket_path}', 'sleep', '600').trim().split(' ');
  const now = Date.now();
  h.daemon.store.insertWorker({ id: 'wk_legacy', name: 'legacy', request_id: null, state: 'ready', reason: null, created: now, updated: now,
    cwd: h.work, worktree: null, branch: null, scope_path: null, scope_sha256: null, orchestrator: null, hang_minutes: 20,
    endpoint_id: null, thread_id: null, pid: null, pid_start: null, tmux_session: 'al-legacy', tmux_socket: socket, pane_id: pane, pane_pid: Number(pid),
    codex_bin: null, kickoff_turn: null, joined_ms: null, ready_ms: null, tmux_bin: null, spawner_pid: null, spawner_start: null });
  const r = await h.cli(['kill', 'legacy', '--json']);
  assert.equal(r.code, 0, r.stdout); assert.equal(r.json.pane.gone, true);
  assert.ok(!sessions(h).includes('al-legacy')); assert.equal(alive(Number(pid)), false);
});

test('kill: an untagged earlier record whose pane is gone still has its surviving session stopped', async t => {
  const h = await harness(t);
  const created = Date.now() - 1000;
  const [pane, pid, socket] = h.tmux('new-session', '-d', '-s', 'al-leg2', '-P', '-F', '#{pane_id} #{pane_pid} #{socket_path}', 'sleep', '600').trim().split(' ');
  const other = Number(h.tmux('new-window', '-d', '-t', '=al-leg2', '-P', '-F', '#{pane_pid}', 'sleep', '600').trim());
  h.tmux('kill-pane', '-t', pane); // the recorded pane is gone; the session lives on in its other window
  h.daemon.store.insertWorker({ id: 'wk_leg2', name: 'leg2', request_id: null, state: 'ready', reason: null, created, updated: created,
    cwd: h.work, worktree: null, branch: null, scope_path: null, scope_sha256: null, orchestrator: null, hang_minutes: 20,
    endpoint_id: null, thread_id: null, pid: null, pid_start: null, tmux_session: 'al-leg2', tmux_socket: socket, pane_id: pane, pane_pid: Number(pid),
    codex_bin: null, kickoff_turn: null, joined_ms: null, ready_ms: 500, tmux_bin: execFileSync('which', ['tmux'], { encoding: 'utf8' }).trim(),
    spawner_pid: null, spawner_start: null });
  const r = await h.cli(['kill', 'leg2', '--json']);
  assert.equal(r.code, 0, r.stdout); assert.equal(r.json.pane.gone, true);
  assert.ok(!sessions(h).includes('al-leg2')); assert.equal(alive(other), false);
});

// Build 3: the daemon checks the association worker.bind pins: the pane is still the process recorded with it, the
// endpoint's pid is that pane process or its descendant in a fresh process table, and it is the only one there.
async function boundPane(h, name) {
  const w = (await h.owner('worker.reserve', { name, cwd: h.work })).worker;
  await h.owner('worker.update', { id: w.id, tmux_session: `al-${name}`, tmux_socket: h.tmuxSocket, tmux_tag: 1 });
  h.tmux('new-session', '-d', '-s', `al-${name}`, '-e', `AGENT_LINK_WORKER=${w.id}`, '/bin/sh', '-c', 'sleep 600 & wait');
  const [paneId, panePid] = h.tmux('display-message', '-p', '-t', `=al-${name}:`, '#{pane_id} #{pane_pid}').trim().split(' ');
  const pid = Number(panePid); let child;
  await until(() => (child = Number(execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).trim().split('\n')[0])), 'pane child');
  const updated = await h.owner('worker.update', { id: w.id, pane_id: paneId, pane_pid: pid });
  return { w: updated, pid, child };
}
let thread = 0;
const codexEndpoint = (h, pid) => h.daemon.store.join({ native: `0199bbbb-0000-7000-8000-${String(++thread).padStart(12, '0')}`, harness: 'codex',
  name: `cx-${thread}`, cwd: h.work, binding: `b${thread}`, seen: Date.now(), pid });
const refused = (promise, pattern) => assert.rejects(promise, e => e.code === 'BIND_REFUSED' && pattern.test(e.message) || assert.fail(`${e.code}: ${e.message}`));

test('bind: the pane root or its child binds; an unrelated pid, a missing pane start and a running kill are refused', async t => {
  const h = await harness(t);
  // Outside the pane's process tree: refused, the worker stays unbound.
  const a = await boundPane(h, 'bd-out');
  assert.ok(a.w.pane_start, 'the daemon recorded the pane start');
  const outsider = codexEndpoint(h, process.pid);
  await refused(h.owner('worker.bind', { id: a.w.id, endpoint_id: outsider.id }), /not the pane process/);
  let [x] = await h.owner('workers', { name: 'bd-out' });
  assert.equal(x.state, 'spawning'); assert.equal(x.endpoint_id, null);
  // The pane root binds.
  const root = codexEndpoint(h, a.pid);
  const bound = await h.owner('worker.bind', { id: a.w.id, endpoint_id: root.id });
  assert.equal(bound.state, 'starting'); assert.equal(bound.endpoint_id, root.id); assert.equal(h.daemon.store.endpoint(root.id).name, 'bd-out');
  // A child of the pane binds.
  const b = await boundPane(h, 'bd-child');
  assert.equal((await h.owner('worker.bind', { id: b.w.id, endpoint_id: codexEndpoint(h, b.child).id })).state, 'starting');
  // No recorded pane start (a spawn in flight across an upgrade): refused, so that spawn ends in join_timeout.
  const c = await boundPane(h, 'bd-nostart');
  write(h.db, 'UPDATE workers SET pane_start=NULL WHERE id=?', c.w.id);
  await refused(h.owner('worker.bind', { id: c.w.id, endpoint_id: codexEndpoint(h, c.pid).id }), /pane start is unknown/);
  // Two joined Codex endpoints in one pane: ambiguous, refused.
  const d = await boundPane(h, 'bd-two');
  const first = codexEndpoint(h, d.pid); codexEndpoint(h, d.child);
  await refused(h.owner('worker.bind', { id: d.w.id, endpoint_id: first.id }), /2 joined Codex endpoints are in its pane/);
  // The pane process gone: refused.
  const e = await boundPane(h, 'bd-gone');
  h.tmux('kill-session', '-t', '=al-bd-gone'); await until(() => !alive(e.pid), 'pane gone');
  await refused(h.owner('worker.bind', { id: e.w.id, endpoint_id: codexEndpoint(h, e.pid).id }), /gone or replaced/);
  // A kill that started first wins.
  const f = await boundPane(h, 'bd-kill');
  const end = codexEndpoint(h, f.pid);
  const killing = h.daemon.workers.kill({ id: f.w.id, state: 'failed', reason: 'test' });
  assert.throws(() => h.daemon.workers.bind({ id: f.w.id, endpoint_id: end.id }), e => e.code === 'BIND_REFUSED' && /being killed/.test(e.message));
  await killing;
  [x] = await h.owner('workers', { name: 'bd-kill', all: true });
  assert.equal(x.endpoint_id, null);
});

test('bind: an identical retry is acknowledged unchanged, while starting or ready; a different endpoint is never bound', async t => {
  const h = await harness(t);
  const a = await boundPane(h, 'bd-retry');
  const end = codexEndpoint(h, a.pid);
  const first = await h.owner('worker.bind', { id: a.w.id, endpoint_id: end.id });
  const other = codexEndpoint(h, a.child); // joined after the bind
  await sleep(30);
  const again = await h.owner('worker.bind', { id: a.w.id, endpoint_id: end.id });
  assert.equal(again.joined_ms, first.joined_ms); assert.equal(again.state, 'starting'); assert.equal(again.endpoint_id, end.id);
  await refused(h.owner('worker.bind', { id: a.w.id, endpoint_id: other.id }), /not retargeted/);
  // A fast kickoff already made it ready when the lost reply is retried.
  h.daemon.store.updateWorker(a.w.id, { state: 'ready' });
  const ready = await h.owner('worker.bind', { id: a.w.id, endpoint_id: end.id });
  assert.equal(ready.state, 'ready'); assert.equal(ready.joined_ms, first.joined_ms);
  await refused(h.owner('worker.bind', { id: a.w.id, endpoint_id: other.id }), /not retargeted/);
  assert.equal((await h.owner('workers', { name: 'bd-retry' }))[0].endpoint_id, end.id);
  h.daemon.store.updateWorker(a.w.id, { state: 'exited' });
  await assert.rejects(h.owner('worker.bind', { id: a.w.id, endpoint_id: end.id }), e => e.code === 'INVALID_STATE');
});

test('bind: the pane start is read once — a repeated report with the same pid keeps it, a new pid replaces it', async t => {
  const h = await harness(t);
  const a = await boundPane(h, 'bd-start');
  const sentinel = 'Mon Jan  1 00:00:00 2024';
  write(h.db, 'UPDATE workers SET pane_start=? WHERE id=?', sentinel, a.w.id);
  let w = await h.owner('worker.update', { id: a.w.id, pane_id: a.w.pane_id, pane_pid: a.pid, tmux_session: 'al-bd-start', tmux_socket: h.tmuxSocket });
  assert.equal(w.pane_start, sentinel, 'the same pid again: the baseline stays');
  w = await h.owner('worker.update', { id: a.w.id, pane_pid: String(a.pid) });
  assert.equal(w.pane_start, sentinel, 'the same pid as a numeric string: still the same pid, the baseline stays');
  assert.equal(w.pane_pid, a.pid);
  for (const bad of ['abc', true, [a.child], { pid: a.child }, 1.5, -3, '12a'])
    await assert.rejects(h.owner('worker.update', { id: a.w.id, pane_pid: bad }), e => e.code === 'INVALID_ARGUMENT', JSON.stringify(bad));
  assert.equal((await h.owner('workers', { name: 'bd-start' }))[0].pane_pid, a.pid, 'refused reports leave the pid');
  assert.equal((await h.owner('workers', { name: 'bd-start' }))[0].pane_start, sentinel, 'a refused report changes nothing');
  w = await h.owner('worker.update', { id: a.w.id, pane_pid: a.child });
  assert.notEqual(w.pane_start, sentinel); assert.ok(w.pane_start, 'a new pid: read again');
});

test('spawn robust: daemon gone and the session replaced by a same-named untagged one; the CLI leaves it and says so', async t => {
  const h = await harness(t);
  const child = h.start(['spawn', 'codex', '--name', 'swap', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json']);
  const done = finished(child);
  await until(async () => { const [x] = await h.owner('workers', { name: 'swap' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  h.tmux('kill-session', '-t', '=al-swap');
  h.tmux('new-session', '-d', '-s', 'al-swap', 'sleep', '600'); // same name, no AGENT_LINK_WORKER tag
  const replacement = Number(h.tmux('display-message', '-p', '-t', '=al-swap:', '#{pane_pid}'));
  const r = await done;
  assert.equal(r.code, 1, r.stdout);
  assert.match(r.json.cleanup.pane.note, /not this worker's session; left alone/);
  assert.ok(r.json.cleanup.unconfirmed.some(u => /without this worker's AGENT_LINK_WORKER tag; left alone/.test(u)), JSON.stringify(r.json.cleanup));
  assert.ok(sessions(h).includes('al-swap'), 'the replacement session is still there'); assert.equal(alive(replacement), true);
});

test('kill: with thread/read failing, listed background terminals are still terminated and the report carries both', async t => {
  const h = await harness(t);
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  const w = (await h.cli(['spawn', 'codex', '--name', 'noread', '--cwd', h.work, '--json'])).json;
  h.daemon.router.send(sender.id, 'hold', { to: 'noread', kind: 'request', body: 'HOLD' });
  const term = await until(() => h.app.threads.get(w.thread_id)?.terminals[0], 'a listed terminal');
  // Neither the proxy nor the TUI knows the running turn, so the kill must read it, and that read fails. Wait until the
  // turn's start has been seen, so a late turn/started cannot restore what is cleared here.
  await until(() => h.daemon.workers.codex.tracks.get(w.thread_id)?.active && h.daemon.workers.codex.tunnel(w.thread_id)?.active, 'the turn is tracked');
  const track = h.daemon.workers.codex.tracks.get(w.thread_id); if (track) track.active = undefined;
  const tunnel = h.daemon.workers.codex.tunnel(w.thread_id); if (tunnel) tunnel.active = undefined;
  h.app.knobs.readFail = true;
  const k = await h.cli(['kill', 'noread', '--json']);
  assert.equal(k.json.state, 'kill_unconfirmed', JSON.stringify(k.json));
  assert.ok(k.json.unconfirmed.some(u => /^interrupt: could not read the thread's turns/.test(u)), JSON.stringify(k.json.unconfirmed));
  assert.equal(k.json.interrupted, null);
  assert.deepEqual(k.json.terminals.map(x => [x.processId, x.terminated]), [['proc-1', true]]);
  await until(() => !alive(term.osPid), 'the listed terminal\'s process is gone');
});

// Review F1: the fallback's re-check and its kill target the session by its tmux id, so a same-named replacement that
// appears between them is never killed. A tmux wrapper swaps the session at exactly that moment.
test('spawn robust: a replacement that takes the session name between the tag re-check and the kill is never killed', async t => {
  const h = await harness(t);
  const real = execFileSync('which', ['tmux'], { encoding: 'utf8' }).trim();
  const wrap = join(h.dir, 'tmux-wrap'), count = join(h.dir, 'show-count');
  await writeFile(wrap, `#!/bin/sh
if [ "$3" = "show-environment" ]; then
  n=$(( $(cat ${JSON.stringify(count)} 2>/dev/null || echo 0) + 1 )); echo $n > ${JSON.stringify(count)}
  if [ $n -eq 2 ]; then ${JSON.stringify(real)} -S "$2" kill-session -t =al-race; ${JSON.stringify(real)} -S "$2" new-session -d -s al-race sleep 600; fi
fi
exec ${JSON.stringify(real)} "$@"
`); await chmod(wrap, 0o755);
  // Another session keeps the tmux server running when the worker's goes (a restarted server is out of scope).
  h.tmux('new-session', '-d', '-s', 'keeper', 'sleep', '600');
  const child = h.start(['spawn', 'codex', '--name', 'race', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json'], { AGENT_LINK_TMUX_BIN: wrap });
  const done = finished(child);
  await until(async () => { const [x] = await h.owner('workers', { name: 'race' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  const r = await done;
  assert.equal(r.code, 1, r.stdout);
  assert.equal(Number(await readFile(count, 'utf8')), 2, 'the fallback read the tag twice');
  assert.ok(sessions(h).includes('al-race'), 'the replacement that took the name is still there');
  // The report says so: the worker's own session is gone, and the one now holding the name was left alone.
  assert.equal(r.json.cleanup.pane.gone, true); assert.match(r.json.cleanup.pane.note, /same-named session without this worker's tag was left alone/);
  assert.ok(r.json.cleanup.unconfirmed.some(u => /now holds the name; left alone/.test(u)), JSON.stringify(r.json.cleanup));
  const replacement = Number(h.tmux('display-message', '-p', '-t', '=al-race:', '#{pane_pid}'));
  assert.equal(alive(replacement), true);
});

// Review F3: a session the CLI cannot reach (its socket refuses this user) is never reported gone.
test('spawn robust: daemon gone and the tmux socket unreachable; the CLI leaves the session and does not call it gone', async t => {
  const h = await harness(t);
  const child = h.start(['spawn', 'codex', '--name', 'shut', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json']);
  const done = finished(child);
  await until(async () => { const [x] = await h.owner('workers', { name: 'shut' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  await chmod(h.tmuxSocket, 0o000); t.after(() => chmod(h.tmuxSocket, 0o700).catch(() => {}));
  const r = await done;
  await chmod(h.tmuxSocket, 0o700);
  assert.equal(r.code, 1, r.stdout);
  assert.equal(r.json.cleanup.pane.gone, false, JSON.stringify(r.json.cleanup));
  assert.ok(r.json.cleanup.unconfirmed.some(u => /could not be inspected/.test(u)), JSON.stringify(r.json.cleanup));
  assert.ok(sessions(h).includes('al-shut'), 'the session was left alone');
});

// Review F2: the pane's identity is judged in the same snapshot its tree is read from; a pane pid that no longer is the
// recorded process refuses the bind even when the endpoint sits in that pid's tree.
test('bind: a pane pid whose start no longer matches the recorded one is refused, with the endpoint inside its tree', async t => {
  const h = await harness(t);
  const a = await boundPane(h, 'bd-reuse');
  const other = a.w.pane_start === 'Mon Jan  1 00:00:00 2024' ? 'Tue Jan  2 00:00:00 2024' : 'Mon Jan  1 00:00:00 2024';
  write(h.db, 'UPDATE workers SET pane_start=? WHERE id=?', other, a.w.id);
  await refused(h.owner('worker.bind', { id: a.w.id, endpoint_id: codexEndpoint(h, a.child).id }), /is gone or replaced/);
  assert.equal((await h.owner('workers', { name: 'bd-reuse' }))[0].endpoint_id, null);
});

// Second review F1: a tag that only resembles this worker's (a trailing space) is not this worker's tag.
test('spawn robust: daemon gone and a same-named session tagged with a lookalike id; the CLI leaves it alone', async t => {
  const h = await harness(t);
  const child = h.start(['spawn', 'codex', '--name', 'look', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json']);
  const done = finished(child);
  const w = await until(async () => { const [x] = await h.owner('workers', { name: 'look' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  h.tmux('new-session', '-d', '-s', 'keeper', 'sleep', '600');
  h.tmux('kill-session', '-t', '=al-look');
  h.tmux('new-session', '-d', '-s', 'al-look', '-e', `AGENT_LINK_WORKER=${w.id} `, 'sleep', '600');
  const replacement = Number(h.tmux('display-message', '-p', '-t', '=al-look:', '#{pane_pid}'));
  const r = await done;
  assert.equal(r.code, 1, r.stdout); assert.match(r.json.cleanup.pane.note, /left alone/, JSON.stringify(r.json.cleanup));
  assert.ok(sessions(h).includes('al-look')); assert.equal(alive(replacement), true);
});

// Second review F2: the worker's own session, renamed on the same server, is still found through its pane and stopped.
test('spawn robust: daemon gone and the worker\'s tagged session renamed; the CLI still finds it by its pane and stops it', async t => {
  const h = await harness(t);
  const child = h.start(['spawn', 'codex', '--name', 'ren', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json']);
  const done = finished(child);
  const w = await until(async () => { const [x] = await h.owner('workers', { name: 'ren' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  h.tmux('rename-session', '-t', '=al-ren', 'elsewhere');
  const r = await done;
  assert.equal(r.code, 1, r.stdout);
  assert.equal(r.json.cleanup.pane.gone, true, JSON.stringify(r.json.cleanup));
  assert.ok(!sessions(h).includes('elsewhere'), 'the renamed session was stopped'); assert.equal(alive(w.pid), false, 'its TUI is gone');
});

// Verify F5: the worker's pane moved into another (untagged) session while its tagged session stays open: the fallback
// still finds the tagged session by name, stops the pane's tree and ends that session; the other session is left.
test('spawn robust: daemon gone and the worker\'s pane moved out of its tagged session; the CLI stops it and ends the tagged session', async t => {
  const h = await harness(t);
  const child = h.start(['spawn', 'codex', '--name', 'moved', '--cwd', h.work, '--timeout', '6s', '--env', 'FAKE_CODEX_MODE=silent', '--env', 'FAKE_CODEX_STAY=1', '--json']);
  const done = finished(child);
  const w = await until(async () => { const [x] = await h.owner('workers', { name: 'moved' }); return x?.state === 'starting' && x.pid && x; }, 'joined');
  await h.daemon.close();
  h.tmux('new-session', '-d', '-s', 'host', 'sleep', '600');                // untagged
  h.tmux('split-window', '-d', '-t', '=al-moved:', 'sleep', '600');          // keeps the tagged session open
  h.tmux('join-pane', '-d', '-s', w.pane_id, '-t', '=host:');                // the worker's pane moves to `host`
  const r = await done;
  assert.equal(r.code, 1, r.stdout);
  assert.equal(alive(w.pid), false, 'the worker\'s TUI was stopped'); assert.ok(!sessions(h).includes('al-moved'), 'the tagged session was ended');
  assert.ok(sessions(h).includes('host'), 'the untagged session was left');
});

// Build 5: the kill's second pass, with the worker's state change, fails mail accepted while the kill was running.
test('kill: mail accepted for the worker while its kill runs is failed with a notice by the second pass', async t => {
  const h = await harness(t);
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  const w = (await h.cli(['spawn', 'codex', '--name', 'late', '--cwd', h.work, '--json'])).json;
  h.daemon.router.send(sender.id, 'hold', { to: 'late', kind: 'request', body: 'HOLD' });
  await until(() => h.app.threads.get(w.thread_id)?.terminals.length, 'commands running');
  h.app.knobs.interruptDelay = 1500; // the kill waits in its native step, after its first pass
  const killing = h.daemon.workers.kill({ name: 'late', state: 'killed' });
  await sleep(300);
  const late = h.daemon.router.send(sender.id, 'late-mail', { to: w.endpoint_id, kind: 'notification', body: 'arrives during the kill' });
  assert.equal(h.daemon.store.message(late.id).state, 'queued');
  const report = await killing;
  assert.ok(!report.dropped.includes(late.id), 'not part of the first pass');
  const m = h.daemon.store.message(late.id);
  assert.equal(m.state, 'failed'); assert.equal(m.reason, 'worker killed by owner');
  assert.deepEqual(h.daemon.store.noticesFor(late.id).map(n => n.reason), ['worker late killed before delivery']);
  assert.equal((await h.owner('workers', { name: 'late', all: true }))[0].state, 'killed');
});

// Build 5: one expiry pass per daemon step, and the notices it raised are drained in that step.
test('daemon step: expire, drain, deliver without a second expiry, drain what delivery raised synchronously', async t => {
  const h = await harness(t);
  const r = h.daemon.router, calls = [], originals = {};
  for (const name of ['expire', 'drainNotices', 'tick']) {
    originals[name] = r[name];
    r[name] = function (...args) { calls.push(name === 'tick' ? `tick(expire:${args[0]?.expire ?? true})` : name); return originals[name].apply(this, args); };
  }
  t.after(() => Object.assign(r, originals));
  await sleep(1200);
  Object.assign(r, originals);
  const steps = calls.join(' ');
  assert.ok(calls.length >= 6, steps);
  assert.match(steps, /^(expire drainNotices tick\(expire:false\) drainNotices ?)+$/, steps);
});

// Review F4: a large first-pass backlog does not abort the kill. What broke it was the length of the list of ids, so the real
// backlog is small and the mailbox reports 150,000 more. Storing that many takes over 20 minutes on a slow CI machine.
test('kill: a worker with a very large backlog is killed, and the report lists it all', async t => {
  const h = await harness(t);
  const sender = h.daemon.store.join({ native: 'sender', harness: 'claude', name: 'sender', cwd: h.work, binding: 'b', seen: Date.now() });
  const w = (await h.cli(['spawn', 'codex', '--name', 'many', '--cwd', h.work, '--json'])).json;
  h.daemon.router.fence(w.endpoint_id); // nothing is delivered while the backlog is built
  const store = h.daemon.store, target = store.endpoint(w.endpoint_id), now = Date.now(), queued = Array.from({ length: 2000 }, (_, i) => `msg_bulk_${i}`);
  store.transaction(() => {
    for (const id of queued) store.insert({ id, conversation_id: 'conv_bulk', in_reply_to: null, kind: 'notification',
      from_id: sender.id, from_gen: sender.generation, to_id: target.id, to_gen: target.generation, body: 'x', hop: 0, created: now, expires_at: now + 600_000,
      state: 'queued', reason: null, turn_id: null, request_state: null });
  });
  const more = Array.from({ length: 150_000 }, (_, i) => `msg_more_${i}`), real = store.closeMailbox.bind(store);
  store.closeMailbox = (...args) => [...real(...args), ...(args[0] === target.id ? more.splice(0) : [])];
  const report = await h.daemon.workers.kill({ name: 'many', state: 'killed' });
  delete store.closeMailbox;
  assert.equal(report.dropped.length, 152_000); assert.deepEqual(report.dropped.slice(0, 2000).sort(), [...queued].sort());
  assert.equal(store.message(queued.at(-1)).state, 'failed'); assert.equal((await h.owner('workers', { name: 'many', all: true }))[0].state, 'killed');
});

// Verify F7: a drain that throws after delivery started never leaves the delivery promise unhandled.
test('daemon step: a failing drain after delivery started leaves no unhandled rejection', async t => {
  const h = await harness(t);
  const r = h.daemon.router, originals = { tick: r.tick, drainNotices: r.drainNotices };
  let ticked = false; const unhandled = [];
  const listen = reason => unhandled.push(String(reason));
  process.on('unhandledRejection', listen);
  t.after(() => { process.off('unhandledRejection', listen); Object.assign(r, originals); });
  r.tick = function () { ticked = true; return Promise.reject(new Error('delivery failed (test)')); };
  r.drainNotices = function (...args) { if (ticked) { ticked = false; throw new Error('drain failed (test)'); } return originals.drainNotices.apply(this, args); };
  await sleep(1000);
  Object.assign(r, originals);
  await sleep(100);
  assert.deepEqual(unhandled, []);
});

// Build 6: the Codex side of a kill lives in the adapter; these hold its behaviour and the report's shape.
const KILL_KEYS = ['state', 'name', 'via', 'interrupted', 'terminals', 'errors', 'dropped', 'commands_stopped', 'commands_alive', 'commands_unknown',
  'tui', 'pane', 'endpoint_left', 'unconfirmed', 'worker'];
const VIEW_KEYS = ['name', 'id', 'state', 'reason', 'endpoint_id', 'thread_id', 'pid', 'pid_start', 'pid_alive', 'activity', 'busy_since',
  'last_turn_completed_at', 'last_turn', 'kickoff', 'pending_messages', 'waiting_on_human', 'scope', 'cwd', 'worktree', 'branch', 'tmux_session',
  'tmux_socket', 'tmux_bin', 'pane_id', 'pane_pid', 'pane_start', 'codex_bin', 'orchestrator', 'kickoff_turn_id', 'joined_ms', 'ready_ms', 'hang_minutes', 'created'];
const holding = async (h, name) => {
  const sender = h.daemon.store.join({ native: `sender-${name}`, harness: 'claude', name: `sender-${name}`, cwd: h.work, binding: name, seen: Date.now() });
  const w = (await h.cli(['spawn', 'codex', '--name', name, '--cwd', h.work, '--json'])).json;
  h.daemon.router.send(sender.id, `hold-${name}`, { to: name, kind: 'request', body: 'HOLD' });
  const term = await until(() => h.app.threads.get(w.thread_id)?.terminals[0], 'a listed terminal');
  return { w, term };
};

test('kill: the TUI connection dropping mid-kill finishes through the backend, as before', async t => {
  const h = await harness(t);
  const { w, term } = await holding(h, 'drop');
  h.app.knobs.interruptDelay = 1500; // the TUI goes away while its interrupt is pending
  const killing = h.cli(['kill', 'drop', '--json']);
  await until(() => h.app.calls.some(c => c.method === 'turn/interrupt'), 'interrupt sent');
  process.kill(w.pid, 'SIGKILL');
  const k = await killing;
  assert.equal(k.json.via, 'backend', JSON.stringify(k.json));
  assert.deepEqual(k.json.terminals.map(x => [x.processId, x.terminated]), [['proc-1', true]]);
  await until(() => !alive(term.osPid), 'the terminal stopped');
  assert.deepEqual(Object.keys(k.json), KILL_KEYS);
});

test('kill: a native refusal on the TUI connection is that step\'s error and is not retried over the backend', async t => {
  const h = await harness(t);
  await holding(h, 'refuse');
  h.app.knobs.interruptRefuse = true;
  const before = h.app.calls.filter(c => c.method === 'turn/interrupt').length;
  const k = await h.cli(['kill', 'refuse', '--json']);
  assert.equal(k.json.via, 'tui'); assert.equal(k.json.interrupted, null);
  assert.ok(k.json.errors.some(e => e.step === 'interrupt' && /interrupt refused \(test\)/.test(e.error)), JSON.stringify(k.json.errors));
  assert.equal(h.app.calls.filter(c => c.method === 'turn/interrupt').length - before, 1, 'asked once, never again over the backend');
  assert.deepEqual(k.json.terminals.map(x => [x.processId, x.terminated]), [['proc-1', true]], 'the terminals are still cleaned up');
});

test('kill: a background terminal with no OS pid is still terminated', async t => {
  const h = await harness(t);
  const { term } = await holding(h, 'nopid');
  h.app.knobs.terminalNoPid = true;
  const k = await h.cli(['kill', 'nopid', '--json']);
  assert.deepEqual(k.json.terminals.map(x => [x.processId, x.osPid, x.terminated]), [['proc-1', null, true]]);
  assert.ok(!k.json.commands_stopped.includes(term.osPid), 'no OS pid listed, so not a root for the process stop');
  await until(() => !alive(term.osPid), 'terminated through the app-server');
});

test('workers: status is a detached snapshot, and the view keeps its keys', async t => {
  const h = await harness(t);
  const w = (await h.cli(['spawn', 'codex', '--name', 'snap', '--cwd', h.work, '--json'])).json;
  const codex = h.daemon.workers.codex;
  const first = codex.status(w.thread_id);
  assert.ok(first?.first, 'the kickoff turn is in it');
  const kickoff = first.first.id;
  first.completions.push({ id: 'mine' }); first.waiting.push({ request_id: 'x' }); first.first.id = 'changed';
  const again = codex.status(w.thread_id);
  assert.equal(again.first.id, kickoff); assert.ok(!again.completions.some(c => c.id === 'mine')); assert.deepEqual(again.waiting, []);
  // A later turn changes the adapter, not the snapshot taken before it.
  const sender = h.daemon.store.join({ native: 'sender-snap', harness: 'claude', name: 'sender-snap', cwd: h.work, binding: 'snap', seen: Date.now() });
  const kept = codex.status(w.thread_id).completions.length;
  h.daemon.router.send(sender.id, 'later', { to: 'snap', kind: 'notification', body: 'later turn' });
  await until(() => codex.status(w.thread_id).completions.length > kept, 'a later turn completed');
  assert.equal(again.completions.length, kept);
  const [view] = await h.owner('workers', { name: 'snap' });
  assert.deepEqual(Object.keys(view), VIEW_KEYS);
});

// Review F1: a malformed terminal row from the app-server ends the terminal step with an error, never the kill.
test('kill: a terminal row with a malformed command is a terminals error; the kill still finishes', async t => {
  const h = await harness(t);
  await holding(h, 'odd');
  h.app.knobs.terminalCommand = ['sleep', '600'];
  const k = await h.cli(['kill', 'odd', '--json']);
  assert.ok(k.json.errors.some(e => e.step === 'terminals' && /replace is not a function/.test(e.error)), JSON.stringify(k.json.errors));
  assert.equal(k.json.state, 'kill_unconfirmed'); assert.equal((await h.owner('workers', { name: 'odd', all: true }))[0].state, 'killed');
  assert.deepEqual(Object.keys(k.json), KILL_KEYS);
});

// Verify F2: a very long stop result (terminals, errors) is copied into the report without a stack overflow.
test('kill: a stop that reports 200,000 terminals and errors still finishes the kill', async t => {
  const h = await harness(t);
  await holding(h, 'wide');
  const codex = h.daemon.workers.codex, real = codex.stop;
  t.after(() => { codex.stop = real; });
  codex.stop = async () => ({ via: 'tui', interrupted: null,
    terminals: Array.from({ length: 200_000 }, (_, i) => ({ processId: `p${i}`, osPid: null, command: 'x', terminated: true })),
    errors: Array.from({ length: 200_000 }, (_, i) => ({ step: 'terminals', error: `e${i}` })) });
  const report = await h.daemon.workers.kill({ name: 'wide', state: 'killed' });
  codex.stop = real;
  assert.equal(report.terminals.length, 200_000); assert.equal(report.errors.length, 200_000);
  assert.equal((await h.owner('workers', { name: 'wide', all: true }))[0].state, 'killed');
});
