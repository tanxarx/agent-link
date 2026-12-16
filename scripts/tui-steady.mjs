// A real Codex TUI through a freshly built, isolated agent-link proxy in front of the owner's running app-server.
// Default mode is read-only: the TUI opens and idles (no prompt, no turn); the owner's launchd daemon and its proxy are untouched.
// Default: the TUI must stay up on ONE tunnel for 12 s without "Reconnecting"/"unavailable" screens.
// --plugin-list: the plugin/list reply through the proxy must equal the direct reply in size.
// --joins: additionally, the TUI's thread must join the network (not be refused, e.g. UNTESTED_VERSION). Codex TUIs
//   open their thread on the first message, so this mode sends one short read-only message (one model turn on the
//   owner's app-server) and archives that test thread afterwards, so it does not stay in the owner's Codex history.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Codex } from '../dist/codex.js';
import { isolatedAdmissions, requireAdmitted, requireBackendAdmitted, admitInto } from './live-admit.mjs';

const codex = existsSync(join(homedir(), '.local/bin/codex')) ? join(homedir(), '.local/bin/codex') : 'codex';
const joins = process.argv.includes('--joins');
// The isolated proxy admits the qualifying release, else the live install's admissions (scripts/live-admit.mjs).
const versions = isolatedAdmissions();
const backend = process.env.AGENT_LINK_CODEX_BACKEND ?? join(homedir(), '.codex', 'app-server-control', 'app-server-control.sock');
if (!existsSync(backend)) {
  // With no backend there is no backend release to check; still say if the standalone CLI would be refused.
  let hint = '';
  if (joins) try { requireAdmitted(versions, codex); } catch (e) { hint = `. Also: ${e.message}`; }
  assert.fail(`no running Codex app-server at ${backend} (run: codex app-server daemon start)${hint}`);
}
// Only --joins needs the TUI to join, so only it refuses early, before the TUI opens. The TUI runs --remote against
// the backend, and the proxy admits the release the backend reports for the thread, not the standalone CLI's.
if (joins) await requireBackendAdmitted(versions, backend);
// macOS socket paths must stay short, so the isolated state lives under .build/t.
const dir = resolve('.build/t', `ts-${Date.now()}`); mkdirSync(dir, { recursive: true, mode: 0o700 });
process.on('exit', () => rmSync(dir, { recursive: true, force: true })); // also after a failed assertion
const store = new Store(join(dir, 'mail.sqlite')); const router = new Router(store);
const admitted = admitInto(dir, versions);
const proxy = new Codex(store, router, join(dir, 'proxy.sock'), backend, () => {}, admitted);
await proxy.start(); router.adapters.set('codex', proxy);
const done = async code => { await proxy.close(); store.close(); process.exit(code); };

async function pluginListBytes(socket) {
  const ws = new WebSocket(`ws+unix://${socket}:/`, { maxPayload: 0 });
  return new Promise((resolve, reject) => {
    const send = m => ws.send(JSON.stringify(m));
    ws.on('open', () => send({ id: 'i', method: 'initialize', params: { clientInfo: { name: 'agent-link-tui-steady', version: '0' }, capabilities: { experimentalApi: true } } }));
    ws.on('message', data => {
      const m = JSON.parse(data.toString());
      if (m.id === 'i') { send({ method: 'initialized' }); send({ id: 'p', method: 'plugin/list', params: { cwds: [process.cwd()], marketplaceKinds: null } }); }
      if (m.id === 'p') { ws.close(); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(data.length); }
    });
    ws.on('close', code => reject(new Error(`closed ${code} before plugin/list replied`)));
    ws.on('error', reject);
  });
}

// One JSON-RPC exchange with the owner's app-server (initialize, then each call in order).
async function backendCalls(calls) {
  const ws = new WebSocket(`ws+unix://${backend}:/`, { maxPayload: 0 });
  const results = [];
  return new Promise((resolve, reject) => {
    const send = m => ws.send(JSON.stringify(m));
    const next = () => { const c = calls[results.length]; if (!c) { ws.close(); resolve(results); } else send({ id: results.length, method: c.method, params: c.params }); };
    ws.on('open', () => send({ id: 'i', method: 'initialize', params: { clientInfo: { name: 'agent-link-tui-steady', version: '0' }, capabilities: { experimentalApi: true } } }));
    ws.on('message', data => {
      const m = JSON.parse(data.toString());
      if (m.id === 'i') { send({ method: 'initialized' }); next(); }
      else if (m.id === results.length) { results.push(m); next(); }
    });
    ws.on('error', reject);
  });
}

if (process.argv.includes('--plugin-list')) {
  const direct = await pluginListBytes(backend), proxied = await pluginListBytes(join(dir, 'proxy.sock'));
  console.log(JSON.stringify({ direct, proxied, mib: +(direct / 1048576).toFixed(2) }));
  assert.equal(proxied, direct, 'proxied plugin/list reply differs from the direct one');
  assert.ok(direct > 16 * 1024 * 1024, 'plugin/list is no longer over 16 MiB; this check no longer exercises the old cap');
  await done(0);
}

// Python's pty gives the TUI a real 120x40 terminal; output is collected for screen checks.
const pty = `
import os, pty, sys, select, struct, fcntl, termios, time
pid, fd = pty.fork()
if pid == 0: os.execvp(sys.argv[1], sys.argv[1:])
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
srcs = [fd, 0]
while True:
    r = select.select(srcs, [], [], 0.2)[0]
    if 0 in r:
        k = os.read(0, 1024)
        if k: os.write(fd, k)
        else: srcs.remove(0)
    if fd in r:
        try: d = os.read(fd, 65536)
        except OSError: break
        if not d: break
        sys.stdout.buffer.write(d); sys.stdout.flush()
        if b'\\x1b[6n' in d: os.write(fd, b'\\x1b[1;1R')
    p, st = os.waitpid(pid, os.WNOHANG)
    if p: sys.exit(os.waitstatus_to_exitcode(st))
`;
// Per-run overrides only: a pending Codex update holds the TUI on its update prompt before it connects. Over
// --remote the hooks come from the owner's app-server, so a new or changed hook in the owner's hooks.json holds the
// TUI on "Hooks need review" before it opens its thread; the check answers that dialog with Esc ("skip"), which
// stores no trust decision. The TUI opens in an exact already-trusted folder: a new checkout (a lane worktree) would
// stop on "Trust this folder?", and answering it would save a trust decision in the owner's Codex config.
const trusted = join(homedir(), 'Projects');
const first = joins ? ['--sandbox', 'read-only', '--ask-for-approval', 'never',
  'This is an agent-link connection check. Reply with exactly OK. Do not run commands or call tools.'] : [];
const tui = spawn('python3', ['-c', pty, codex, '-c', 'check_for_update_on_startup=false', '-c', 'features.hooks=false',
  '--remote', `unix://${join(dir, 'proxy.sock')}`, '-C', trusted, ...first],
  { detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
const strip = text => text.replace(/\x1b\[[0-9;?<>=]*[a-zA-Z]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '');
let screen = '', exited = null, hooksDialog = false; const tunnels = new Set();
tui.stdout.on('data', d => { screen += d.toString(); });
tui.on('exit', code => { exited = code; });
const end = Date.now() + 12_000;
// Every thread seen, joined or refused: a refusal is cleared from the store when the TUI disconnects.
let joined = [], refused = []; const seen = new Set();
while (Date.now() < end && exited === null) {
  for (const t of proxy.tunnels) tunnels.add(t);
  joined = store.endpoints().filter(e => e.joined && e.harness === 'codex'); refused = store.candidates();
  for (const t of [...joined, ...refused]) if (t.native) seen.add(t.native);
  // Esc right as the dialog draws races the TUI's terminal setup ("timed out discarding buffered terminal input",
  // then exit 0); a short settle avoids that.
  if (!hooksDialog && /new\s*or\s*changed/.test(strip(screen.slice(-8192)))) { hooksDialog = true; setTimeout(() => tui.stdin.write('\x1b'), 1500); }
  await sleep(50);
}
try { process.kill(-tui.pid, 'SIGHUP'); await sleep(500); process.kill(-tui.pid, 'SIGKILL'); } catch { /* already gone */ }
const plain = strip(screen);
const result = { tunnels: tunnels.size, exitedEarly: exited, reconnecting: (plain.match(/Reconnecting\s*to\s*server/g) ?? []).length,
  unavailable: (plain.match(/conversation\s*is\s*(read-only\s*or\s*)?unavailable/g) ?? []).length, prompt: /Ask Codex/.test(plain), trustDialog: /Trust\s*this\s*folder/.test(plain),
  joined: joined.map(e => e.native), refused: refused.map(c => `${c.code}: ${c.reason}`), hooksDialog };
console.log(JSON.stringify(result));
// The test thread (joined or refused) is archived before any assertion, so a failed check does not leave it behind.
const threads = joins ? [...seen] : [];
const archived = threads.length ? await backendCalls(threads.map(threadId => ({ method: 'thread/archive', params: { threadId } }))) : [];
// A failed run prints the end of the TUI's screen: it says what the TUI was showing (a dialog, an error).
process.on('uncaughtException', e => { console.error(`screen tail: ${plain.replace(/\s+/g, ' ').slice(-1500)}`); console.error(e); process.exit(1); });
assert.equal(result.exitedEarly, null, 'TUI exited before 12 s');
assert.equal(result.tunnels, 1, 'TUI reconnected through the proxy');
assert.equal(result.reconnecting + result.unavailable, 0, 'TUI showed reconnect/unavailable screens');
assert.ok(result.prompt, 'TUI never showed its prompt');
assert.equal(result.trustDialog, false, 'TUI stopped on the folder-trust dialog');
if (joins) {
  for (const r of archived) assert.equal(r.error, undefined, `archiving the test thread failed: ${JSON.stringify(r.error)}`);
  assert.deepEqual(result.refused, [], 'the TUI thread was refused');
  assert.equal(result.joined.length, 1, 'the TUI thread did not join');
  const [listed] = await backendCalls([{ method: 'thread/list', params: { archived: true, limit: 100 } }]);
  assert.ok(listed.result?.data?.some(t => t.id === result.joined[0]), 'the test thread is not among archived threads');
  console.log(JSON.stringify({ archived: threads }));
}
await done(0);
