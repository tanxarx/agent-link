import { statSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { call, privateDirectory } from './ipc.js';
import { stateDir, toolSocket } from './paths.js';
import { ensureDaemon } from './ensure.js';
import { readStart } from './identity.js';
import { codexDaemonEnv } from './codex-env.js';
import { workerSupport } from './peer-pid.js';
import { run, which, executable, descendants, ancestors, stopTrees, tmux, paneAlive } from './procs.js';

/** A named spawn failure: printed as `{state: <name>, ...}`, after everything the spawn started is stopped. */
class Failure extends Error {
  constructor(readonly state: string, message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const owner = (method: string, args: object = {}, timeout?: number) => call(toolSocket(), { ...args, method }, timeout);
/** The daemon runs the whole kill (native calls, process trees, tmux); give it time to finish rather than abandon it midway. */
const KILL_TIMEOUT = 180_000;
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
function parse(argv: string[], values: string[], flags: string[] = [], repeated: string[] = []) {
  const options: Record<string, any> = {}; const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { positionals.push(arg); continue; }
    const [key, inline] = arg.slice(2).split(/=(.*)/s, 2);
    if (flags.includes(key)) { options[key] = true; continue; }
    if (!values.includes(key) && !repeated.includes(key)) throw new Error(`unknown option --${key}`);
    const value = inline ?? argv[++i];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    if (repeated.includes(key)) (options[key] ??= []).push(value); else options[key] = value;
  }
  return { options, positionals };
}
function seconds(value: string | undefined, fallback: number) {
  if (value === undefined) return fallback;
  const m = /^(\d+(?:\.\d+)?)(ms|s|m)?$/.exec(value);
  if (!m) throw new Error(`invalid duration: ${value} (use 90s, 2m or 500ms)`);
  return Number(m[1]) * (m[2] === 'ms' ? 1 : m[2] === 'm' ? 60_000 : 1000);
}
/** The server a plain `tmux` would use: AGENT_LINK_TMUX, the enclosing tmux's socket, or tmux's default path. */
function predictedSocket() {
  return process.env.AGENT_LINK_TMUX ?? process.env.TMUX?.split(',')[0] ??
    join(process.env.TMUX_TMPDIR ?? '/tmp', `tmux-${process.getuid?.()}`, 'default');
}
/** The tmux binary as an absolute path (recorded so the daemon can reach the same server), or undefined. */
function tmuxBinary() {
  const bin = process.env.AGENT_LINK_TMUX_BIN ?? which('tmux');
  return bin && bin.startsWith('/') && executable(bin) ? bin : undefined;
}
const TRUST = /trust (?:this|the contents of this) (?:folder|directory)|folder access|allow codex to work in this folder/i;
const UPDATE = /update available|new version of codex|run .*to update/i;
/** The folder Codex's trust screen names: a whole line that is a path, or the rest of a "You are in <path>" line (spaces kept). */
export function trustPath(text: string, cwd: string) {
  const paths: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim().replace(/^[>›»]\s*/, '');
    const named = /^(?:You are (?:in|running Codex in)|Working in|Folder:)\s+(\/.*)$/i.exec(line)?.[1] ?? (line.startsWith('/') ? line : undefined);
    if (named) paths.push(named.trim().replace(/[.,:;]+$/, ''));
  }
  return paths.find(p => p === cwd) ?? paths.find(p => cwd.startsWith(`${p}/`) || p.startsWith(`${cwd}/`)) ?? paths[0] ?? cwd;
}

/** Spawn's own fallback when the daemon can't finish cleanup: stop the pane it created (the TUI is its descendant) and the
 * session, but only a session that still carries this worker's AGENT_LINK_WORKER tag, read again right before
 * kill-session. A same-named session without it (another worker's, or one created since) is left alone, as is one whose
 * tag cannot be read. */
async function stopLocally(bin: string, pane: { id: string; pid: number; socket: string; start?: string }, session: string, worker: string) {
  const at = tmux(bin, pane.socket);
  /** Only tmux saying so makes a session gone; any other failure (e.g. a socket it cannot open) is unknown. */
  const state = async (target: string): Promise<'present' | 'gone' | 'unknown'> => {
    const r = await at('has-session', '-t', target);
    if (r.code === 0) return 'present';
    return /can't find session|no server running|\((No such file or directory|Connection refused)\)/.test(r.stderr) ? 'gone' : 'unknown';
  };
  const empty = { processes_stopped: [] as number[], processes_alive: [] as number[], processes_unknown: [] as number[] };
  const left = (unconfirmed: string) => ({ session, gone: false, note: 'not this worker\'s session; left alone', ...empty, unconfirmed: [unconfirmed] });
  // Every later step targets the session by its id, which a same-named replacement never shares on this server. The
  // candidates are the session holding the pane this process created (it may have been renamed) and the session by its
  // recorded name (the pane may have been moved out of it); the one carrying this worker's exact tag is acted on.
  const sessionId = async (target: string) => { const r = await at('display-message', '-p', '-t', target, '#{session_id}'); return r.code === 0 ? r.stdout.trim() : ''; };
  const tagOf = async (target: string) => {
    const r = await at('show-environment', '-t', target, 'AGENT_LINK_WORKER');
    // '' : the session has no tag at all; undefined: nothing could be read.
    // Exactly tmux's line, without its newline: no other trimming, so a tag that only resembles this one never matches.
    return r.code === 0 ? r.stdout.replace(/\n$/, '') : /unknown variable/.test(r.stderr) ? '' : undefined;
  };
  const ours = `AGENT_LINK_WORKER=${worker}`;
  const candidates = [...new Set([await sessionId(pane.id), await sessionId(`=${session}:`)])].filter(c => /^\$\d+$/.test(c));
  if (!candidates.length) {
    const now = await state(`=${session}`);
    if (now === 'gone') return { session, gone: true, ...empty, unconfirmed: [] as string[] };
    return left(`pane: tmux session ${session} could not be inspected for this worker's tag; left alone`);
  }
  let id: string | undefined; let unreadable = false;
  for (const candidate of candidates) {
    const found = await tagOf(candidate);
    if (found === ours) { id = candidate; break; }
    if (found === undefined) unreadable = true;
  }
  if (!id) return left(unreadable ? `pane: tmux session ${session} could not be inspected for this worker's tag; left alone`
    : `pane: a tmux session ${session} exists without this worker's AGENT_LINK_WORKER tag; left alone`);
  const tag = () => tagOf(id!);
  const current = await at('display-message', '-p', '-t', pane.id, '#{pane_pid}');
  // Judged against the start read when the pane was created: a pid reused since is never adopted as the baseline.
  const trees = current.code === 0 && Number(current.stdout.trim()) === pane.pid
    ? await stopTrees([pane.pid], undefined, { recorded: [{ pid: pane.pid, start: pane.start ?? null }] }) : { stopped: [], alive: [], unknown: [] as number[] };
  const unconfirmed: string[] = [];
  if (await tag() === ours) await at('kill-session', '-t', id);
  else if (await state(id) !== 'gone') unconfirmed.push(`pane: tmux session ${session} no longer carries this worker's tag; left alone`);
  const after = await state(id);
  if (after === 'unknown') unconfirmed.push(`pane: tmux session ${session} could not be confirmed gone`);
  // The worker's own session is judged by its id; a session now holding the name is someone else's, left alone.
  const replaced = after === 'gone' && await state(`=${session}`) === 'present';
  if (replaced) unconfirmed.push(`pane: a tmux session ${session} without this worker's AGENT_LINK_WORKER tag now holds the name; left alone`);
  return { session, gone: after === 'gone', ...(replaced ? { note: 'a same-named session without this worker\'s tag was left alone' } : {}),
    processes_stopped: trees.stopped, processes_alive: trees.alive, processes_unknown: trees.unknown, unconfirmed };
}
const ready = (w: any) => ({ state: w.state, name: w.name, endpoint_id: w.endpoint_id, thread_id: w.thread_id, pid: w.pid,
  tmux_session: w.tmux_session, tmux_socket: w.tmux_socket, pane_id: w.pane_id, cwd: w.cwd, worktree: w.worktree, branch: w.branch,
  scope: w.scope, kickoff_turn_id: w.kickoff_turn_id, joined_ms: w.joined_ms, ready_ms: w.ready_ms, codex_bin: w.codex_bin,
  orchestrator: w.orchestrator, ...(w.reason ? { reason: w.reason } : {}) });

async function spawnCodex(argv: string[]) {
  const { options: o, positionals } = parse(argv, ['name', 'cwd', 'scope', 'worktree', 'model', 'effort', 'request-id', 'timeout',
    'orchestrator', 'hang-minutes', 'codex-bin'], ['json'], ['env']);
  // Before anything is looked up, started, reserved or created: here the join could only time out.
  const support = workerSupport();
  if (!support.supported) { print({ state: 'unsupported', name: o.name ?? null, code: 'WORKERS_UNSUPPORTED', reason: support.reason }); return 1; }
  if (positionals.join(' ') !== 'codex') throw new Error('usage: agent-link spawn codex --name <name> --cwd <dir> [--scope <owner scope name>] ...');
  if (typeof o.name !== 'string') throw new Error('--name is required');
  const base = resolve(o.cwd ?? process.cwd());
  if (!statSync(base, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`--cwd is not a directory: ${base}`);
  const timeout = seconds(o.timeout, 90_000);
  const env: string[] = o.env ?? [];
  for (const pair of env) if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(pair)) throw new Error(`--env needs K=V, got ${pair}`);
  const hang = o['hang-minutes'] === undefined ? undefined : Number(o['hang-minutes']);
  const codex = o['codex-bin'] ? resolve(o['codex-bin']) : which('codex');
  if (!codex) throw new Error('codex is not on PATH (or pass --codex-bin)');
  // Everything checkable before a reservation is checked first, so these failures leave nothing reserved.
  const tmuxBin = tmuxBinary();
  if (!tmuxBin) { print({ state: 'launch_failed', name: o.name, reason: 'tmux is not on PATH (or AGENT_LINK_TMUX_BIN is not an absolute executable)' }); return 1; }
  const worktree = o.worktree ? resolve(base, o.worktree) : undefined;
  const cwd = worktree ?? base;
  // Before any daemon is started or asked: the spawning session is found by process ancestry, and the daemon will hold
  // this process's start as the spawn's lease. Without either there is nothing safe to reserve.
  let lineage: number[] | undefined;
  try { lineage = o.orchestrator ? undefined : ancestors(); }
  catch (error) {
    print({ state: 'spawner_unknown', name: o.name, code: 'SPAWNER_UNKNOWN',
      reason: `could not read the process table to identify the spawning session (${String((error as Error).message ?? error).split('\n')[0]}); nothing was reserved, try again` });
    return 1;
  }
  // Only a cold start needs this here: a daemon that already answers reads the lease itself (and replays a request id).
  const running = await owner('status').then(() => true, () => false);
  if (!running && !readStart(process.pid)) {
    print({ state: 'spawner_unknown', name: o.name, code: 'SPAWNER_UNKNOWN',
      reason: `could not read the start time of the spawning process (pid ${process.pid}; ps failed); nothing was reserved, try again` });
    return 1;
  }
  const proxy = await ensureDaemon();
  const status = await owner('status');
  let reserved;
  try {
    reserved = await owner('worker.reserve', { name: o.name, request_id: o['request-id'], cwd, worktree, scope: o.scope,
      orchestrator: o.orchestrator, ancestors: lineage, hang_minutes: hang, codex_bin: codex,
      tmux_bin: tmuxBin, spawner_pid: process.pid });
  } catch (error) {
    // Refused before anything was launched: nothing to clean up.
    const code = String((error as any).code ?? '');
    const state = code === 'NAME_TAKEN' ? 'name_taken' : code === 'MAX_WORKERS' ? 'max_workers' : code.startsWith('SCOPE_') ? 'scope_refused'
      : code === 'SPAWNER_UNKNOWN' ? 'spawner_unknown' : undefined;
    if (!state) throw error;
    print({ state, name: o.name, code, reason: (error as Error).message }); return 1;
  }
  if (reserved.existing) {
    // The same request is (or was) being spawned by another call: report where that one ends up.
    let w = reserved.worker;
    for (const end = Date.now() + timeout + 15_000; ['spawning', 'starting'].includes(w.state) && Date.now() < end; await sleep(250))
      try { w = (await owner('workers', { name: w.id }))[0] ?? w; } catch { /* retry */ }
    print(ready(w)); return w.state === 'ready' ? 0 : 1;
  }
  let w = reserved.worker;
  const started = Date.now(); const session = `al-${w.name}`;
  const server = tmux(tmuxBin, process.env.AGENT_LINK_TMUX ?? null);
  let pane: { id: string; pid: number; socket: string; start?: string } | undefined; let tail = '';
  try {
    if (worktree) {
      if (!statSync(worktree, { throwIfNoEntry: false })) {
        const add = await run('git', ['-C', base, 'worktree', 'add', '-b', `al/${w.name}`, worktree], 60_000);
        if (add.code) throw new Failure('launch_failed', `git worktree add failed: ${(add.stderr || add.stdout).trim()}`);
      }
      const branch = (await run('git', ['-C', worktree, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim() || null;
      w = await owner('worker.update', { id: w.id, branch });
    }
    if (status.managed_backend) {
      const daemon = await run(codex, ['app-server', 'daemon', 'start'], 60_000, codexDaemonEnv());
      if (daemon.code) throw new Failure('launch_failed', `codex app-server daemon start failed: ${(daemon.stderr || daemon.stdout).trim()}`);
    }
    const dir = join(stateDir(), 'workers', w.id); await privateDirectory(dir);
    const kickoffFile = join(dir, 'kickoff.md'), launch = join(dir, 'launch.sh');
    await writeFile(kickoffFile, reserved.kickoff, { mode: 0o600, flag: 'wx' });
    // The update check is off: Codex otherwise stops on a menu whose Enter runs an installer. No notify override:
    // `-c notify=` would replace the owner's own notify hook.
    const args = [codex, '--remote', `unix://${proxy}`, '-C', cwd, '-c', 'check_for_update_on_startup=false',
      ...(o.model ? ['-m', o.model] : []), ...(o.effort ? ['-c', `model_reasoning_effort=${JSON.stringify(o.effort)}`] : [])];
    // The script enters the cwd itself: tmux's -c is not enough. A server whose own folder was deleted starts every pane
    // in that folder whatever -c says, and Codex then dies with "Error loading configuration: No such file or directory".
    await writeFile(launch, `#!/bin/sh\n# agent-link spawn: worker ${w.name}\ncd ${quote(cwd)} || exit 1\nexec ${args.map(quote).join(' ')} -- "$(cat ${quote(kickoffFile)})"\n`, { mode: 0o700, flag: 'wx' });
    // Recorded before it exists, so a CLI killed right after creating it still leaves the daemon a session to reap.
    // The session carries AGENT_LINK_WORKER=<id>; the daemon only kills a session with that tag (a same-named one is left alone).
    w = await owner('worker.update', { id: w.id, tmux_session: session, tmux_socket: predictedSocket(), tmux_tag: 1 });
    const created = await server('new-session', '-d', '-s', session, '-x', '200', '-y', '50', '-c', cwd, '-e', `PATH=${process.env.PATH ?? ''}`,
      '-e', `AGENT_LINK_WORKER=${w.id}`, ...env.flatMap(pair => ['-e', pair]), '-P', '-F', '#{pane_id} #{pane_pid} #{socket_path}', '/bin/sh', launch,
      // The new pane is the sequence's current target; keep it after an exit so its last screen can be reported.
      ';', 'set-option', '-p', 'remain-on-exit', 'on');
    if (created.code) {
      w = await owner('worker.update', { id: w.id, tmux_session: null, tmux_socket: null });
      throw new Failure('launch_failed', `tmux new-session failed: ${created.stderr.trim()}`);
    }
    const [id, pid, socket] = created.stdout.trim().split('\n')[0].split(' ');
    pane = { id, pid: Number(pid), socket, start: readStart(Number(pid)) };
    w = await owner('worker.update', { id: w.id, tmux_session: session, tmux_socket: socket, pane_id: id, pane_pid: pane.pid });
    const at = tmux(tmuxBin, socket);
    let bound = false; let lastRefusal: string | undefined;
    for (;;) {
      const capture = await at('capture-pane', '-p', '-J', '-t', pane.id, '-S', '-80');
      if (capture.code === 0) tail = capture.stdout;
      const info = await at('display-message', '-p', '-t', pane.id, '#{pane_dead} #{pane_dead_status}');
      if (info.code) throw new Failure('launch_failed', 'the tmux pane disappeared');
      const [dead, code] = info.stdout.trim().split(' ');
      if (dead === '1') throw new Failure('launch_failed', `Codex exited with status ${code || 'unknown'}`);
      if (!bound) {
        // Codex's trust prompt and update menu block the join; nothing here answers them.
        if (TRUST.test(tail)) throw new Failure('trust_prompt', 'Codex is asking whether to trust this folder; trust it yourself once, then spawn again', { path: trustPath(tail, cwd) });
        if (UPDATE.test(tail)) throw new Failure('update_menu', 'Codex stopped on its update menu');
        const tree = new Set([pane.pid, ...descendants(pane.pid)]);
        try {
          const refused = (await owner('candidates')).find((c: any) => c.harness === 'codex' && tree.has(c.pid) && c.code === 'UNTESTED_VERSION');
          if (refused) throw new Failure('version_refused', refused.reason, { code: refused.code, observed: refused.observed, supported: refused.supported, suggested: refused.suggested });
          const joined = (await owner('endpoints')).find((e: any) => e.harness === 'codex' && e.joined && tree.has(e.pid));
          if (joined) { w = await owner('worker.bind', { id: w.id, endpoint_id: joined.id }); bound = true; }
        } catch (error) {
          if (error instanceof Failure || (error as any).code === 'NAME_TAKEN') throw error;
          // The daemon refused the association (it checks it itself) or is briefly unavailable: keep polling.
          if ((error as any).code === 'BIND_REFUSED') lastRefusal = String((error as Error).message);
        }
      } else {
        try { w = (await owner('workers', { name: w.id }))[0] ?? w; } catch { /* retry */ }
        if (w.state === 'ready') break;
        if (w.kickoff?.acknowledged === false)
          throw new Failure('kickoff_not_acknowledged', `the kickoff turn ended (${w.kickoff.status}) without answering exactly READY ${w.name}`, { kickoff: w.kickoff });
      }
      if (Date.now() - started > timeout) throw bound ?
        new Failure('ready_timeout', `joined but no READY ${w.name} answer within ${timeout / 1000}s`, { last_turn: w.last_turn }) :
        new Failure('join_timeout', `no Codex endpoint from this pane joined within ${timeout / 1000}s${lastRefusal ? ` (last bind refusal: ${lastRefusal})` : ''}`);
      await sleep(250);
    }
    await at('set-option', '-u', '-p', '-t', pane.id, 'remain-on-exit');
    print(ready(w)); return 0;
  } catch (error) {
    const failure = error instanceof Failure ? error : new Failure((error as any).code === 'NAME_TAKEN' ? 'name_taken' : 'launch_failed', String((error as Error).message ?? error));
    let cleanup: any = {};
    try {
      // The record may not have the pane yet (that update can be what failed); give it what this process knows.
      if (pane) await owner('worker.update', { id: w.id, tmux_session: session, tmux_socket: pane.socket, pane_id: pane.id, pane_pid: pane.pid });
      cleanup = await owner('worker.kill', { id: w.id, state: 'failed', reason: `${failure.state}: ${failure.message}`, tmux_bin: tmuxBin }, KILL_TIMEOUT);
    } catch (e) { cleanup = { error: `daemon cleanup failed: ${String(e)}` }; }
    // Whatever the daemon could or couldn't do, the pane this process created must not outlive the failure.
    let localUnconfirmed: string[] = [];
    if (pane && cleanup.pane?.gone !== true) {
      const local: any = await stopLocally(tmuxBin, pane, session, w.id).catch(e => ({ error: String(e) }));
      localUnconfirmed = local.unconfirmed ?? []; delete local.unconfirmed; cleanup.local = local;
    }
    print({ state: failure.state, name: w.name, reason: failure.message, ...failure.extra, pane_tail: tail.trimEnd().split('\n').slice(-15).join('\n'),
      cleanup: { tui: cleanup.tui ?? null, pane: cleanup.local ?? cleanup.pane ?? null, unconfirmed: [...(cleanup.unconfirmed ?? []), ...localUnconfirmed,
          ...(cleanup.local?.processes_unknown?.length ? [`pane processes not confirmed stopped (identity unreadable): ${cleanup.local.processes_unknown.join(', ')}`] : [])],
        ...(cleanup.error ? { error: cleanup.error } : {}) } });
    return 1;
  }
}

async function kill(argv: string[]) {
  const { options: o, positionals } = parse(argv, [], ['json', 'remove-worktree']);
  if (positionals.length !== 1) throw new Error('usage: agent-link kill <worker> [--remove-worktree]');
  const [w] = await owner('workers', { name: positionals[0] });
  if (!w) throw new Error(`no worker named ${positionals[0]}`);
  const report = await owner('worker.kill', { id: w.id, state: 'killed', tmux_bin: tmuxBinary() }, KILL_TIMEOUT);
  if (w.worktree) {
    let action = 'kept';
    if (o['remove-worktree']) {
      const dirty = await run('git', ['-C', w.worktree, 'status', '--porcelain']);
      if (dirty.code || dirty.stdout.trim()) action = 'kept: not clean';
      else action = (await run('git', ['-C', w.worktree, 'worktree', 'remove', w.worktree])).code ? 'kept: git worktree remove failed' : 'removed';
    }
    report.worktree = { path: w.worktree, branch: w.branch, action };
  }
  print({ state: report.unconfirmed.length ? 'kill_unconfirmed' : 'killed', ...report });
  return report.unconfirmed.length ? 1 : 0;
}

async function workers(argv: string[]) {
  const { options: o } = parse(argv, ['name'], ['json', 'all']);
  const rows = await owner('workers', { ...(o.name ? { name: o.name } : {}), all: o.all === true });
  const bin = tmuxBinary();
  // The worker's own pane, not just its session: the session can outlive the pane.
  for (const w of rows) w.pane_alive = w.pane_id && (w.tmux_bin ?? bin) ? await paneAlive(w.tmux_bin ?? bin, w.tmux_socket, w.pane_id) : false;
  print(rows); return 0;
}

/** `spawn`, `kill`, `workers` and `escalations`: clean JSON on stdout, exit 1 on a named failure. */
export async function workerCommand(command: string, argv: string[]) {
  if (command === 'spawn') return spawnCodex(argv);
  if (command === 'kill') return kill(argv);
  if (command === 'workers') return workers(argv);
  if (command === 'escalations') { parse(argv, [], ['json']); print(await owner('escalations')); return 0; }
  throw new Error(`unknown command: ${command}`);
}
