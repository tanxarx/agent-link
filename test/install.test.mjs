// Boundary owner: the generated install templates as their real consumers read them: zsh runs the
// Codex launcher, Python's tomllib parses the TOML, plutil parses the launchd plist.
// Catches wrong argv (lost -C/resume/fork placement, added permission flags, swallowed arguments),
// launches that continue after a failed daemon start or ensure, and paths that break escaping.
// Fixture executables stand in for Codex and `agent-link ensure`; this proves argv, not live
// resume/fork behaviour, which the parent checks against real Codex.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { templates } from '../dist/install.js';

const node = process.execPath;
const awkward = `it's $HOME "q" \`x\` \\ & <y>`;

const ids = { CLAUDE_CODE_SESSION_ID: 'claude', CODEX_THREAD_ID: 'codex', PI_SESSION_ID: 'pi', PI_SESSION_FILE: '/file with spaces' };
const paneVars = ['TERMINAL_ID', 'TAB_ID', 'PANE_ID', 'WORKSPACE_ID'].flatMap(v => [`SUPERSET_${v}`, `PARADEV_${v}`]);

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
process.exit(7);\n`);
  chmodSync(join(bin, 'codex'), 0o755);
  writeFileSync(join(root, 'dist', 'cli.js'), `${record('ensure').replace(/^#!.*\n/, '')}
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
  return { base, root, state, work, files, run };
}

function kept(base) {
  return { HOME: base, CODEX_HOME: join(base, 'codex home'), PATH: `${join(base, 'bin')}:/usr/bin:/bin`, MARK: awkward };
}

test('launcher: only the shared daemon loses the session identity', t => {
  const { base, run } = setup(t);
  const keep = kept(base);
  for (const pane of [{}, { PARADEV_TERMINAL_ID: 'terminal', PARADEV_HOME_DIR: base }]) {
    const { calls, status } = run([], { ...ids, ...keep, ...pane });
    assert.equal(status, 7);
    assert.deepEqual(calls.map(c => c.ids), [{}, ids, ids]);
    for (const c of calls) assert.deepEqual(c.keep, keep);
    assert.deepEqual(calls[2].pane, pane.PARADEV_TERMINAL_ID ? { PARADEV_TERMINAL_ID: 'terminal' } : {});
  }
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
