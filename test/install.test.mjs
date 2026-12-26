// Boundary owner: the generated install templates as their real consumers read them: zsh runs the
// Codex launcher, Python's tomllib parses the TOML, plutil parses the launchd plist.
// Catches wrong argv (lost -C/resume/fork placement, added permission flags, swallowed arguments),
// launches that continue after a failed daemon start or ensure, and paths that break escaping.
// Fixture executables stand in for Codex and `agent-link ensure`; this proves argv, not live
// resume/fork behaviour, which the parent checks against real Codex.
import './sockets.cjs';
import './codex-home.mjs';
import { cases } from '../.github/partition.mjs';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { templates } from '../dist/install.js';

const test = cases(import.meta.url);
const node = process.execPath;
const awkward = `it's $HOME "q" \`x\` \\ & <y>`;
const ids = { CLAUDE_CODE_SESSION_ID: 'claude', CODEX_THREAD_ID: 'codex', PI_SESSION_ID: 'pi', PI_SESSION_FILE: '/file with spaces' };
const paneVars = ['TERMINAL_ID', 'TAB_ID', 'PANE_ID', 'WORKSPACE_ID'].flatMap(v => [`SUPERSET_${v}`, `PARADEV_${v}`]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(what, fn, ms = 10_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) { const v = fn(); if (v) return v; }
  throw new Error(`timed out waiting for ${what}`);
}

function setup(t) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const base = mkdtempSync(resolve('.build/runtime/install-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, `root ${awkward}`), state = join(base, `state ${awkward}`);
  const bin = join(base, 'bin'), work = join(base, `work ${awkward}`), log = join(base, 'calls.jsonl');
  for (const dir of [join(root, 'dist'), bin, work]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(base, 'package.json'), '{"type":"commonjs"}\n'); // fixtures are CommonJS scripts
  const record = kind => `#!${node}
const { appendFileSync } = require('node:fs');
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ kind: ${JSON.stringify(kind)}, argv: process.argv.slice(2),
  ids: Object.fromEntries(${JSON.stringify(Object.keys(ids))}.filter(k => k in process.env).map(k => [k, process.env[k]])),
  keep: { HOME: process.env.HOME, CODEX_HOME: process.env.CODEX_HOME, PATH: process.env.PATH, MARK: process.env.MARK },
  state: process.env.AGENT_LINK_STATE ?? null,
  pane: Object.fromEntries(${JSON.stringify(paneVars)}.filter(k => k in process.env).map(k => [k, process.env[k]])) }) + '\\n');`;
  writeFileSync(join(bin, 'codex'), `${record('codex')}
const a = process.argv.slice(2);
if (['app-server daemon start', 'app-server daemon restart'].includes(a.join(' '))) { process.stdout.write('{"status":"started"}\\n'); process.exit(+(process.env.FAKE_DAEMON_EXIT ?? 0)); }
const hold = process.env.FAKE_TUI_HOLD;
if (hold) { // a TUI that runs until released; its grandchild stands in for the real binary under a wrapper
  const tui = require('node:child_process').spawn('/bin/sleep', ['600'], { stdio: 'ignore' });
  require('node:fs').writeFileSync(hold + '/pid', String(tui.pid));
  const started = Date.now(), { existsSync } = require('node:fs');
  setInterval(() => { // released, its test gone, or a stuck test: never outlive it
    if (existsSync(hold + '/release') || !existsSync(hold) || Date.now() - started > 60000) { tui.kill(); process.exit(7); }
  }, 25);
} else process.exit(7);\n`);
  chmodSync(join(bin, 'codex'), 0o755);
  writeFileSync(join(root, 'dist', 'cli.js'), `${record('ensure').replace(/^#!.*\n/, '')}
process.stderr.write(process.env.FAKE_ENSURE_ERR ?? '');
process.stdout.write(process.env.FAKE_ENSURE_OUT ?? '/tmp/agent-link proxy.sock\\n');
process.exit(+(process.env.FAKE_ENSURE_EXIT ?? 0));\n`);
  const files = templates(root, state);
  const launcher = join(base, 'agent-link-codex.zsh');
  writeFileSync(launcher, files['agent-link-codex.zsh']);
  const run = (args, env = {}, script = 'codex "$@"') => {
    rmSync(log, { force: true });
    const r = spawnSync('/bin/zsh', ['-f', '-c', `source "$1"; shift; ${script}`, 'zsh', launcher, ...args],
      { cwd: work, encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, HOME: base, ...env } });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { status: r.status, stderr: r.stderr, calls };
  };
  symlinkSync(resolve('dist/pane-session.js'), join(root, 'dist', 'pane-session.js'));
  // A Paradev pane: its identity, a recording notify.sh, and a stand-in for agent-link's owner socket.
  const home = join(base, `pane home ${awkward}`), notifyLog = join(base, 'notify.jsonl');
  mkdirSync(join(home, 'hooks'), { recursive: true });
  const notify = join(home, 'hooks', 'notify.sh');
  const notifyDelay = join(base, 'notify-delay'); // milliseconds each notification takes, when present
  writeFileSync(notify, `#!${node}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(notifyLog)}, JSON.stringify({ argv: process.argv.slice(2),
  terminal: process.env.SUPERSET_TERMINAL_ID ?? null, harness: process.env.SUPERSET_HOOK_HARNESS ?? null }) + '\\n');
const delay = fs.existsSync(${JSON.stringify(notifyDelay)}) ? +fs.readFileSync(${JSON.stringify(notifyDelay)}, 'utf8') : 0;
if (delay) setTimeout(() => {}, delay);\n`);
  chmodSync(notify, 0o755);
  const pane = Object.fromEntries(paneVars.map(k => [k, `${k.toLowerCase()} ${awkward}`]));
  const paradev = { ...pane, SUPERSET_HOME_DIR: home };
  const notified = () => existsSync(notifyLog) ? readFileSync(notifyLog, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  const processes = () => execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n');
  const reporters = () => processes().filter(l => l.includes('pane-session.js') && l.includes(home));
  const notifying = () => processes().filter(l => l.includes(notify) && !l.includes('pane-session.js'));
  const owner = ownerServer(t);
  // Runs the launcher without blocking this process (the owner stand-in must answer); the TUI holds until released.
  const launch = (args, env = {}, script = 'codex "$@"') => {
    rmSync(log, { force: true });
    const hold = mkdtempSync(join(base, 'hold-'));
    const child = spawn('/bin/zsh', ['-f', '-c', `source "$1"; shift; ${script}`, 'zsh', launcher, ...args],
      { cwd: work, env: { PATH: `${bin}:/usr/bin:/bin`, HOME: base, AGENT_LINK_SOCKET: owner.path, FAKE_TUI_HOLD: hold, ...env } });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => stdout += d); child.stderr.on('data', d => stderr += d);
    const done = new Promise(r => child.on('exit', (status, signal) => r({ status, signal, stdout, stderr })));
    t.after(() => { try { writeFileSync(join(hold, 'release'), ''); } catch {} child.kill('SIGKILL'); });
    const tui = () => until('the TUI', () => existsSync(join(hold, 'pid')) && +readFileSync(join(hold, 'pid'), 'utf8'));
    const release = () => { writeFileSync(join(hold, 'release'), ''); return done; };
    const calls = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
    return { child, done, tui, release, calls };
  };
  return { base, root, state, work, files, run, launch, pane, paradev, home, notify, notified, notifyDelay, reporters, notifying, owner };
}

/** agent-link's owner socket as the reporter uses it: hello, endpoints (joined rows) and a subscribe stream. */
function ownerServer(t) {
  const dir = mkdtempSync(join(tmpdir(), 'al-owner-'));
  const path = join(dir, 'tools.sock');
  // afterHello: events that happen just after the next `hello` is answered (between a client's hello and its snapshot);
  // the daemon then replays them to that client's subscription, whose after_seq is the earlier hello's seq.
  const owner = { path, rows: [], seq: 10, subscribers: new Set(), requests: [], backlog: [], afterHello: [] };
  const server = createServer(conn => {
    let buffer = '';
    conn.on('error', () => {});
    conn.on('data', d => {
      buffer += d; if (!buffer.includes('\n')) return;
      const request = JSON.parse(buffer.slice(0, buffer.indexOf('\n'))); owner.requests.push(request.method);
      if (request.method === 'subscribe') { // replays events after the client's hello seq first, as the daemon does
        for (const [seq, type, data] of owner.backlog.splice(0)) conn.write(JSON.stringify({ seq, type, data }) + '\n');
        owner.subscribers.add(conn); conn.on('close', () => owner.subscribers.delete(conn)); return;
      }
      const result = request.method === 'hello' ? { api: 1, seq: owner.seq } : request.method === 'endpoints' ? owner.rows : null;
      conn.end(JSON.stringify(result === null ? { error: { code: 'UNKNOWN_METHOD', message: 'no' } } : { result }) + '\n');
      if (request.method === 'hello') for (const [type, data] of owner.afterHello.splice(0)) owner.backlog.push([++owner.seq, type, data]);
    });
  });
  server.listen(path);
  t.after(() => { for (const c of owner.subscribers) c.destroy(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  /** Replace the joined endpoint rows and announce each change as the daemon does: one event per row, carrying the
   * stored row (joined as 0/1); rows no longer present leave. */
  /** The daemon's answer to a subscriber that fell out of its history: one resync event, then a disconnect. */
  owner.resync = () => {
    for (const c of owner.subscribers) { c.end(JSON.stringify({ seq: ++owner.seq, type: 'resync', data: {} }) + '\n'); owner.subscribers.delete(c); }
  };
  owner.set = rows => {
    const gone = owner.rows.filter(old => !rows.some(r => r.id === old.id));
    owner.rows = rows;
    const events = [...gone.map(r => ['endpoint.left', { ...r, joined: 0 }]), ...rows.map(r => ['endpoint.changed', { ...r, joined: r.joined ? 1 : 0 }])];
    for (const c of owner.subscribers) for (const [type, data] of events) c.write(JSON.stringify({ seq: ++owner.seq, type, data }) + '\n');
  };
  return owner;
}

function kept(base) {
  return { HOME: base, CODEX_HOME: join(base, 'codex home'), PATH: `${join(base, 'bin')}:/usr/bin:/bin`, MARK: awkward };
}

test('launcher: only the shared daemon loses the session identity', t => {
  const { base, run } = setup(t);
  const keep = kept(base);
  const { calls, status } = run([], { ...ids, ...keep });
  assert.equal(status, 7);
  assert.deepEqual(calls.map(c => c.ids), [{}, ids, ids]);
  for (const c of calls) assert.deepEqual(c.keep, keep);
});

test('launcher: clean restart strips session and pane identity in the child and returns its status', t => {
  const { base, run } = setup(t);
  const keep = kept(base), pane = Object.fromEntries(paneVars.map(k => [k, awkward]));
  for (const code of [0, 3]) {
    const r = run([], { ...ids, ...pane, ...keep, FAKE_DAEMON_EXIT: String(code) },
      'agent_link_codex_restart; s=$?; command codex --version; exit $s');
    assert.equal(r.status, code, r.stderr);
    assert.deepEqual(r.calls.map(c => c.argv), [['app-server', 'daemon', 'restart'], ['--version']]);
    assert.deepEqual(r.calls.map(c => c.ids), [{}, ids]);
    assert.deepEqual(r.calls.map(c => c.pane), [{}, pane]);
    for (const c of r.calls) assert.deepEqual(c.keep, keep);
  }
});

test('launcher: TUI launches attach to the proxy in the caller folder; other commands pass through', t => {
  const { run, work, state } = setup(t);
  const remote = ['--remote', 'unix:///tmp/agent-link proxy.sock'], here = ['-C', work];
  const tui = argv => [['app-server', 'daemon', 'start'], argv];
  const cases = [
    [[], [...remote, ...here]],
    [['fix it', '', `quote ' "x" $y`], [...remote, ...here, 'fix it', '', `quote ' "x" $y`]],
    [['-m', 'resume', 'go'], [...remote, ...here, '-m', 'resume', 'go']],
    [['resume', '--last'], ['resume', ...remote, ...here, '--last']],
    [['-m', 'o3', 'resume', 'abc-id', 'continue'], ['-m', 'o3', 'resume', ...remote, ...here, 'abc-id', 'continue']],
    [['fork', 'abc-id'], ['fork', ...remote, ...here, 'abc-id']],
    // Paradev's resume relaunch after a crash or restart stays on agent-link.
    [['--dangerously-bypass-approvals-and-sandbox', '--dangerously-bypass-hook-trust', 'resume', 'abc-id'],
      ['--dangerously-bypass-approvals-and-sandbox', '--dangerously-bypass-hook-trust', 'resume', ...remote, ...here, 'abc-id']],
    [['resume', '-C', '/elsewhere', '--last'], ['resume', ...remote, '-C', '/elsewhere', '--last']],
    [['-C/x', 'hi'], [...remote, '-C/x', 'hi']],
    [['--cd=/x'], [...remote, '--cd=/x']],
    [['--cd', '/x', 'fork'], ['--cd', '/x', 'fork', ...remote]],
    [['hi', '-C', '/late'], [...remote, 'hi', '-C', '/late']],
    [['-c', 'x=-C', '-i', 'resume', 'fork'], [...remote, ...here, '-c', 'x=-C', '-i', 'resume', 'fork']],
    [['--', '-C', 'exec'], [...remote, ...here, '--', '-C', 'exec']],
    [['-s', 'workspace-write', '-a', 'on-request', '--dangerously-bypass-approvals-and-sandbox', 'go'],
      [...remote, ...here, '-s', 'workspace-write', '-a', 'on-request', '--dangerously-bypass-approvals-and-sandbox', 'go']],
  ];
  for (const [args, expected] of cases) {
    const r = run(args);
    assert.equal(r.status, 7, `${JSON.stringify(args)}: exit status of the TUI must be returned`);
    assert.deepEqual(r.calls.filter(c => c.kind === 'codex').map(c => c.argv), tui(expected), JSON.stringify(args));
    assert.deepEqual(r.calls.filter(c => c.kind === 'ensure').map(c => [c.argv, c.state]), [[['ensure'], state]]);
  }
  for (const args of [['exec', 'do it'], ['e', 'x'], ['login'], ['--help'], ['-V'], ['resume', '--help'],
    ['app-server', 'daemon', 'stop'], ['mcp', 'list'], ['-m', 'o3', 'review'], ['execpolicy', 'check'], ['migrate-nfs-db', '--staging-dir', '/tmp'],
    ['--remote', 'ws://other:1'], ['--no-daemon', 'hi'], ['resume', '--remote=unix://', '--last']]) {
    const r = run(args);
    assert.deepEqual(r.calls.map(c => [c.kind, c.argv]), [['codex', args]], JSON.stringify(args));
    assert.equal(r.status, 7);
  }
});

test('launcher: a failed daemon start or ensure stops the launch with its exit status', t => {
  const { run } = setup(t);
  const daemon = run(['resume', '--last'], { FAKE_DAEMON_EXIT: '3' });
  assert.equal(daemon.status, 3);
  assert.match(daemon.stderr, /daemon start' failed \(exit 3\)[^]*status":"started/);
  assert.deepEqual(daemon.calls.map(c => c.kind), ['codex']);
  const ensure = run(['hi'], { FAKE_ENSURE_EXIT: '5' });
  assert.equal(ensure.status, 5);
  assert.match(ensure.stderr, /ensure' failed \(exit 5\)/);
  assert.deepEqual(ensure.calls.map(c => c.kind), ['codex', 'ensure']);
  for (const out of ['', 'relative.sock', '/a.sock\n/b.sock']) {
    const bad = run(['hi'], { FAKE_ENSURE_OUT: out });
    assert.equal(bad.status, 1, JSON.stringify(out));
    assert.match(bad.stderr, /one absolute socket path/);
    assert.deepEqual(bad.calls.map(c => c.kind), ['codex', 'ensure']);
  }
});

test('launcher: what a successful ensure says about the Codex version reaches the user, and Codex opens', t => {
  const r = setup(t).run(['hi'], { FAKE_ENSURE_ERR: 'agent-link: Codex 0.999.0 is outside the tested range\n' });
  assert.equal(r.stderr, 'agent-link: Codex 0.999.0 is outside the tested range\n');
  assert.deepEqual(r.calls.map(c => c.kind), ['codex', 'ensure', 'codex']); assert.equal(r.status, 7);
});

// Hold the launching shell open until the test observes reporter cleanup and closes stdin.
const keepShellOpen = 'codex "$@"; s=$?; read -r -t 3; exit $s';
const resumeArgs = ['--dangerously-bypass-approvals-and-sandbox', '--dangerously-bypass-hook-trust', 'resume', 'abc-id'];
const codexRow = (native, pid, extra = {}) => ({ id: `ep_${native}`, harness: 'codex', native, joined: true, left_at: null, pid, ...extra });
const sessionStart = id => [JSON.stringify({ hook_event_name: 'SessionStart', session_id: id })];

test('launcher in a Paradev pane: the shared daemon starts without the pane identity; the pane reports its own thread', async t => {
  const { base, launch, work, pane, paradev, notified, reporters, owner } = setup(t);
  // The shell outlives Codex, as an interactive pane's does: the launcher itself must stop the reporter.
  const run = launch(resumeArgs, { ...paradev, ...ids, ...kept(base) }, keepShellOpen);
  const tui = await run.tui();
  const calls = run.calls();
  assert.deepEqual(calls.map(c => [c.kind, c.argv]), [['codex', ['app-server', 'daemon', 'start']], ['ensure', ['ensure']],
    ['codex', [...resumeArgs.slice(0, 3), '--remote', 'unix:///tmp/agent-link proxy.sock', '-C', work, 'abc-id']]]);
  assert.deepEqual(calls.map(c => c.ids), [{}, ids, ids]);
  for (const c of calls) assert.deepEqual(c.keep, kept(base));
  assert.deepEqual(calls[0].pane, {}, 'daemon start must not inherit any pane identity');
  assert.deepEqual(calls[1].pane, pane); assert.deepEqual(calls[2].pane, pane, 'ensure and the TUI keep the pane identity');

  await until('the reporter to subscribe', () => owner.subscribers.size === 1);
  assert.equal(reporters().length, 1);
  // Other panes' Codex, a departed endpoint and a non-Codex endpoint in this pane are never this pane's thread;
  // if any of them counted, the pane would be ambiguous and report nothing.
  const others = [codexRow('other-pane', process.pid), codexRow('departed', tui, { left_at: 5 }),
    { ...codexRow('claude-here', tui), harness: 'claude' }];
  owner.set([...others, codexRow('thread-1', tui)]);
  await until('thread-1', () => notified().length === 1);
  owner.set([...others, codexRow('thread-1', tui, { activity: 'busy' })]); // same thread again: not re-sent
  owner.set([...others, codexRow('thread-2', tui)]); // /new or /resume in the TUI
  await until('thread-2', () => notified().length === 2);
  await sleep(300);
  assert.deepEqual(notified(), ['thread-1', 'thread-2'].map(id =>
    ({ argv: sessionStart(id), terminal: pane.SUPERSET_TERMINAL_ID, harness: 'codex' })));

  const ended = run.release();
  await until('the reporter to stop when Codex returns', () => reporters().length === 0, 1500);
  assert.equal(run.child.exitCode, null, 'stopped by the launcher, not by the shell exiting');
  run.child.stdin.end();
  const end = await ended;
  assert.equal(end.status, 7, "Codex's exit status is the launcher's");
  assert.equal(end.stdout + end.stderr, '', 'nothing reaches the terminal');
});

test('launcher in a Paradev pane: the reporter stops when the launching shell dies, and skips earlier jobs', async t => {
  const { launch, paradev, notified, reporters, owner } = setup(t);
  for (const signal of ['SIGKILL', 'SIGHUP']) {
    const run = launch(['hi'], paradev, 'sleep 600 & codex "$@"');
    const tui = await run.tui();
    await until('the reporter to subscribe', () => owner.subscribers.size === 1);
    const earlier = +execFileSync('pgrep', ['-P', String(run.child.pid), 'sleep'], { encoding: 'utf8' }).trim();
    t.after(() => { try { process.kill(earlier); } catch {} });
    const before = notified().length;
    // A Codex the shell already ran as a job is not this launch's: excluded, so this pane is not ambiguous.
    owner.set([codexRow(`earlier-${signal}`, earlier), codexRow(`mine-${signal}`, tui)]);
    await until('this launch\'s thread', () => notified().length === before + 1);
    assert.deepEqual(notified().at(-1).argv, sessionStart(`mine-${signal}`));
    run.child.kill(signal);
    await run.done;
    await until(`the reporter to stop after ${signal}`, () => reporters().length === 0, 4500);
    process.kill(earlier); await run.release();
    await until('the subscription to close', () => owner.subscribers.size === 0);
  }
});

test('launcher in a Paradev pane: threads that change during a slow notification are all reported, in order', async t => {
  const { launch, paradev, notified, notifyDelay, reporters, notifying, owner } = setup(t);
  const run = launch(['hi'], paradev, keepShellOpen);
  const tui = await run.tui();
  await until('the reporter to subscribe', () => owner.subscribers.size === 1);
  writeFileSync(notifyDelay, '400');
  for (const id of ['thread-a', 'thread-b', 'thread-c']) owner.set([codexRow(id, tui)]); // A -> B -> C while A's runs
  await until('three notifications', () => notified().length === 3, 4000);
  assert.deepEqual(notified().map(n => n.argv), ['thread-a', 'thread-b', 'thread-c'].map(sessionStart));
  // A resync while a notification runs: the reporter reconnects, and changes after that are still all reported.
  owner.set([codexRow('thread-r', tui)]);
  await until('thread-r to start', () => notified().length === 4);
  owner.resync();
  await until('the reconnection', () => owner.subscribers.size === 1, 5000);
  for (const id of ['thread-s', 'thread-t']) owner.set([codexRow(id, tui)]);
  await until('both changes after the reconnection', () => notified().length === 6, 4000);
  assert.deepEqual(notified().slice(3).map(n => n.argv), ['thread-r', 'thread-s', 'thread-t'].map(sessionStart));
  // A reconnection whose snapshot already shows the switch from thread-t to thread-u while the events that led to it
  // (an activity update of thread-t, its departure, thread-u's join) replay behind it: thread-u is sent exactly once,
  // thread-t is never sent again, and no activity of thread-t is reported.
  owner.rows = [codexRow('thread-u', tui)];
  owner.afterHello = [['endpoint.changed', { ...codexRow('thread-t', tui, { activity: 'busy' }), joined: 1 }],
    ['endpoint.left', { ...codexRow('thread-t', tui), joined: 0 }], ['endpoint.joined', { ...codexRow('thread-u', tui), joined: 1 }]];
  owner.resync();
  await until('the reconnection', () => owner.subscribers.size === 1, 5000);
  await until('thread-u', () => notified().length === 7, 4000);
  await sleep(600);
  assert.deepEqual(notified().slice(6).map(n => n.argv), [sessionStart('thread-u')], 'one notification for one real change');
  // A notification still running when Codex returns ends with the reporter.
  writeFileSync(notifyDelay, '20000');
  owner.set([codexRow('thread-d', tui)]);
  await until('thread-d to start', () => notified().length === 8 && notifying().length === 1);
  const ended = run.release();
  await until('the reporter and its notification to stop', () => reporters().length === 0 && notifying().length === 0, 1500);
  assert.equal(run.child.exitCode, null, 'the reporter and notification stopped before the shell exited');
  run.child.stdin.end();
  assert.equal((await ended).status, 7);
});

// Review F3 of the pane session-id build: a thread can be open in another pane and then rejoin this one at a higher
// generation. A reconnection whose snapshot already shows that must not let the older generation's replayed `left`
// remove it, which would leave the previous thread alone and send it again.
test('launcher in a Paradev pane: an older generation replayed behind a reconnection never re-sends the previous thread', async t => {
  const { launch, paradev, notified, owner } = setup(t);
  const run = launch(['hi'], paradev);
  const tui = await run.tui();
  await until('the reporter to subscribe', () => owner.subscribers.size === 1);
  owner.set([codexRow('thread-a', tui, { generation: 1 })]);
  await until('thread-a', () => notified().length === 1);
  // Meanwhile: thread-b closes in another pane (generation 1), this pane switches from thread-a to thread-b, which
  // rejoins here as generation 2. The snapshot shows only that; the events leading to it replay behind it.
  const other = process.pid; // a process that does not descend from this pane's shell
  owner.rows = [codexRow('thread-b', tui, { generation: 2 })];
  owner.afterHello = [['endpoint.changed', { ...codexRow('thread-a', tui, { generation: 1, activity: 'busy' }), joined: 1 }],
    ['endpoint.left', { ...codexRow('thread-b', other, { generation: 1 }), joined: 0, left_at: 1 }],
    ['endpoint.left', { ...codexRow('thread-a', tui, { generation: 1 }), joined: 0, left_at: 2 }],
    ['endpoint.joined', { ...codexRow('thread-b', tui, { generation: 2 }), joined: 1 }]];
  owner.resync();
  await until('the reconnection', () => owner.subscribers.size === 1, 5000);
  await until('thread-b', () => notified().length >= 2, 4000);
  await sleep(600);
  assert.deepEqual(notified().map(n => n.argv), ['thread-a', 'thread-b'].map(sessionStart), 'thread-a is never sent again');
  assert.equal((await run.release()).status, 7);
});

test('launcher in a Paradev pane: this pane\'s busy/idle transitions are sent as Start and Stop, once each', async t => {
  const { launch, paradev, pane, notified, owner } = setup(t);
  const run = launch(['hi'], paradev);
  const tui = await run.tui();
  await until('the reporter to subscribe', () => owner.subscribers.size === 1);
  const other = activity => codexRow('other-pane', process.pid, { activity });
  const steps = [
    ['idle', 'busy', [['SessionStart', 'thread-1']]], // the first state seen is a baseline, not a transition
    ['busy', 'busy', [['Start']]],
    ['busy', 'idle', []], // same state again (another pane went idle): nothing
    ['idle', 'idle', [['Stop', 'thread-1']]],
    ['unknown', 'busy', []], // unknown neither sends nor resets
    ['idle', 'busy', []], // still idle as last known: nothing
    ['busy', 'idle', [['Start']]],
    ['idle', 'busy', [['Stop', 'thread-1']]],
  ];
  const expected = [];
  for (const [mine, theirs, sends] of steps) {
    owner.set([other(theirs), codexRow('thread-1', tui, { activity: mine })]);
    for (const [event, id] of sends) expected.push(id ? { hook_event_name: event, session_id: id } : { hook_event_name: event });
    await until(`${expected.length} notifications`, () => notified().length === expected.length);
    await sleep(200);
    assert.deepEqual(notified().map(n => JSON.parse(n.argv[0])), expected, `after ${mine}/${theirs}`);
  }
  // A new thread starts over: SessionStart, its first state is the baseline, then its own transitions.
  owner.set([codexRow('thread-2', tui, { activity: 'busy' })]);
  owner.set([codexRow('thread-2', tui, { activity: 'idle' })]);
  await until('thread-2', () => notified().length === expected.length + 2);
  assert.deepEqual(notified().slice(-2).map(n => JSON.parse(n.argv[0])),
    [{ hook_event_name: 'SessionStart', session_id: 'thread-2' }, { hook_event_name: 'Stop', session_id: 'thread-2' }]);
  assert.ok(notified().every(n => n.terminal === pane.SUPERSET_TERMINAL_ID && n.harness === 'codex'));
  assert.equal((await run.release()).status, 7);
});

test('launcher in a Paradev pane: a Codex subagent thread is never reported as the pane\'s session', async t => {
  const { launch, paradev, notified, owner } = setup(t);
  const run = launch(['hi'], paradev);
  const tui = await run.tui();
  await until('the reporter to subscribe', () => owner.subscribers.size === 1);
  owner.set([codexRow('main', tui, { activity: 'idle' })]);
  await until('main', () => notified().length === 1);
  // Opening a subagent in the TUI rebinds this pane's endpoint to the subagent thread: nothing about it is sent.
  owner.set([codexRow('sub-1', tui, { subagent: true, activity: 'idle' })]);
  owner.set([codexRow('sub-1', tui, { subagent: true, activity: 'busy' })]);
  owner.set([codexRow('sub-1', tui, { subagent: true, activity: 'idle' })]);
  // A subagent row beside the main thread does not make the pane ambiguous; back on main, the session is unchanged.
  owner.set([codexRow('sub-2', tui, { subagent: true }), codexRow('main', tui, { activity: 'idle' })]);
  owner.set([codexRow('main', tui, { activity: 'busy' })]);
  await until('main\'s own Start', () => notified().length === 2);
  await sleep(300);
  assert.deepEqual(notified().map(n => JSON.parse(n.argv[0])),
    [{ hook_event_name: 'SessionStart', session_id: 'main' }, { hook_event_name: 'Start' }]);
  assert.equal((await run.release()).status, 7);
});

test('launcher in a Paradev pane without the reporter: says so, and still starts the daemon without the pane identity', async t => {
  const { launch, root, paradev, owner } = setup(t);
  rmSync(join(root, 'dist', 'pane-session.js'));
  const run = launch(['hi'], paradev);
  await run.tui();
  const calls = run.calls();
  assert.deepEqual(calls.map(c => c.kind), ['codex', 'ensure', 'codex']);
  assert.deepEqual(calls[0].pane, {});
  const end = await run.release();
  assert.equal(end.status, 7);
  assert.match(end.stderr, /pane-session\.js is missing, so Paradev gets no session id for this Codex pane/);
  assert.deepEqual(owner.requests, []);
});

test('launcher outside a Paradev pane: unchanged calls and no reporter', async t => {
  const { launch, notify, pane, paradev, reporters, owner } = setup(t);
  const variants = [
    ['no terminal id', { SUPERSET_HOME_DIR: paradev.SUPERSET_HOME_DIR }, {}],
    ['notify.sh missing', { ...pane, SUPERSET_HOME_DIR: '/nonexistent' }, pane],
    ['notify.sh not executable', paradev, pane],
  ];
  for (const [what, env, inherited] of variants) {
    if (what === 'notify.sh not executable') chmodSync(notify, 0o644);
    const run = launch(['hi'], env);
    await run.tui(); await sleep(600);
    const calls = run.calls();
    assert.deepEqual(calls.map(c => c.kind), ['codex', 'ensure', 'codex'], what);
    for (const c of calls) assert.deepEqual(c.pane, inherited, `${what}: ${c.kind} keeps the caller's environment`);
    assert.deepEqual(owner.requests, [], `${what}: no reporter contacted agent-link`);
    assert.equal(reporters().length, 0, what);
    assert.equal((await run.release()).status, 7);
  }
});

test('templates: pure, and every config file parses back to the intended absolute paths', t => {
  const { base, root, state, files } = setup(t);
  assert.equal(existsSync(state), false, 'templates() must not create the state directory');
  assert.deepEqual(readdirSync(root), ['dist']);
  assert.throws(() => templates('relative/root', state), /absolute/);
  const save = name => { const p = join(base, name); writeFileSync(p, files[name]); return p; };

  const parse = name => JSON.parse(execFileSync('python3', ['-I', '-c',
    'import json,sys,tomllib; print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))', save(name)], { encoding: 'utf8' }));
  assert.deepEqual(parse('codex-mcp.toml'), { mcp_servers: { 'agent-link': {
    command: node, args: [join(root, 'dist', 'mcp.js')], default_tools_approval_mode: 'approve',
    env: { AGENT_LINK_STATE: state } } } });
  assert.deepEqual(parse('grok-config.toml'), { cli: { use_leader: true } });
  assert.match(files['grok-config.toml'], /WITHOUT a sandbox profile[^]*R-1/);

  const plist = save('local.agent-link.daemon.plist');
  execFileSync('plutil', ['-lint', plist]);
  const job = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
  assert.deepEqual(job.ProgramArguments, [node, join(root, 'dist', 'daemon.js')]);
  assert.equal(job.EnvironmentVariables.AGENT_LINK_STATE, state);
  assert.ok(job.EnvironmentVariables.PATH.split(':').includes('/usr/bin'));
  assert.equal(job.KeepAlive, true);
  assert.equal(job.StandardErrorPath, join(state, 'agentlinkd.log'));

  assert.deepEqual(JSON.parse(files['superset-preset.json']).commands, ['agent_link_codex']);
});

test('templates: the Codex watch job runs on install changes and every 3 hours', t => {
  const { base, root, state, files } = setup(t);
  const plist = join(base, 'local.agent-link.codex-watch.plist'); writeFileSync(plist, files['local.agent-link.codex-watch.plist']);
  execFileSync('plutil', ['-lint', plist]);
  const job = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' }));
  assert.equal(job.Label, 'local.agent-link.codex-watch');
  assert.deepEqual(job.ProgramArguments, [node, join(root, 'dist', 'codex-watch.js')]);
  assert.deepEqual(job.WatchPaths, ['app-server-daemon', 'standalone'].map(p => join(homedir(), '.codex', 'packages', p)));
  assert.equal(job.StartInterval, 10800); assert.equal(job.RunAtLoad, true); assert.equal(job.KeepAlive, undefined);
  assert.equal(job.EnvironmentVariables.AGENT_LINK_STATE, state); assert.equal(job.WorkingDirectory, root);
  const path = job.EnvironmentVariables.PATH.split(':');
  assert.equal(path[0], dirname(node), 'the same node as the daemon');
  assert.ok(path.indexOf(join(homedir(), '.local', 'bin')) < path.indexOf(join(homedir(), '.superset', 'bin')), "the owner's codex before Superset's wrapper");
  assert.ok(path.includes('/usr/bin'));
});
