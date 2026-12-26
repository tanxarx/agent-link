import { execFile, execFileSync } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { judge, linuxProbe, observeAll, psEnv, systemProbe, validStart, type Identity, type Probe } from './identity.js';

/** Process and tmux helpers shared by the spawn CLI and the daemon (whose launchd PATH is minimal: absolute paths only). */
export type Run = { code: number; stdout: string; stderr: string };
export const run = (command: string, args: string[], timeout = 15_000, env?: NodeJS.ProcessEnv) => new Promise<Run>(done =>
  execFile(command, args, { timeout, env, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) =>
    done({ code: error ? typeof (error as any).code === 'number' ? (error as any).code : 1 : 0, stdout: String(stdout), stderr: String(stderr) })));
const PS = '/bin/ps';

/** First executable on PATH, as the launcher's `command codex` finds it (inside Superset, Superset's wrapper). */
export function which(name: string) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, name);
    if (executable(file)) return file;
  }
}
export function executable(file: string) {
  try { if (statSync(file).isFile()) { accessSync(file, constants.X_OK); return true; } } catch { /* not runnable */ }
  return false;
}
/** pid -> parent pid for every process, from one `ps` snapshot. */
export function processes() { return snapshot().parents; }
/** pid -> parent pid and pid -> start (as `identity` reads it) for every process, from one snapshot. Throws if it fails. */
export function snapshot() {
  if (process.platform === 'linux') return linuxProbe().all();
  const parents = new Map<number, number>(); const starts = new Map<number, string>();
  for (const line of execFileSync(PS, ['-A', '-o', 'pid=,ppid=,lstart='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: psEnv() }).split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]); if (!pid) continue;
    parents.set(pid, Number(m[2])); starts.set(pid, m[3]);
  }
  return { parents, starts };
}
export function descendants(root: number, table = processes()) {
  const out: number[] = []; const queue = [root];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const [pid, ppid] of table) if (ppid === parent && !out.includes(pid) && pid !== root) { out.push(pid); queue.push(pid); }
  }
  return out;
}
export function ancestors(pid = process.pid, table = processes()) {
  const out: number[] = [];
  for (let p = table.get(pid); p && p > 1 && !out.includes(p); p = table.get(p)) out.push(p);
  return out;
}
export const alive = (pid: number | null | undefined) => {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};
/** Commands Codex ran for this thread carry CODEX_THREAD_ID; `ps -E` shows it for non-platform binaries only. */
export function threadProcesses(thread: string) {
  const out: number[] = []; const mark = `CODEX_THREAD_ID=${thread}`;
  try {
    const self = new Set([process.pid, ...ancestors()]);
    for (const line of execFileSync(PS, ['-A', '-E', '-ww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n')) {
      const at = line.indexOf(mark);
      if (at < 0 || !/^(\s|$)/.test(line.slice(at + mark.length))) continue;
      const pid = Number(line.trim().split(/\s+/)[0]);
      if (pid && !self.has(pid)) out.push(pid);
    }
  } catch { /* best effort */ }
  return out;
}
export type Stopped = { stopped: number[]; alive: number[]; unknown: number[] };
/** SIGTERM each root's whole tree (children first), then SIGKILL what is left. Each pid's identity (pid + start) is captured
 * with the tree and checked again right before TERM and before KILL: a pid that now belongs to another process is never
 * signalled and counts as stopped (the captured process is gone); a pid whose identity cannot be read is not signalled and
 * is reported as `unknown`, never as stopped. If the tree itself cannot be read, every live root is `unknown`. A root in
 * `recorded` must still be that process at the snapshot, or neither it nor the tree now at its pid is signalled. */
export async function stopTrees(roots: number[], probe: Probe = systemProbe, options: { recorded?: Identity[]; read?: typeof snapshot } = {}): Promise<Stopped> {
  const read = options.read ?? snapshot;
  // A root with a recorded identity is judged against it, never against whatever the snapshot finds at its pid.
  const recorded = new Map((options.recorded ?? []).map(r => [r.pid, r.start] as const));
  const live = [...new Set(roots)]
    .filter(root => Number.isSafeInteger(root) && root > 0 && probe.presence(root) !== 'absent');
  let table: ReturnType<typeof snapshot>;
  try { table = read(); } catch { return { stopped: [], alive: [], unknown: live }; }
  const stopped = new Set<number>(); const unknown = new Set<number>();
  const all: number[] = [];
  for (const root of live) {
    if (recorded.has(root)) {
      const start = table.starts.get(root);
      const seen = start === undefined ? (probe.presence(root) === 'absent' ? 'absent' : 'unknown') : judge(start, recorded.get(root));
      if (seen === 'unknown') { unknown.add(root); continue; }
      if (seen !== 'same') { stopped.add(root); continue; } // the recorded process is gone; its pid's new tree is not ours
    }
    for (const pid of [...descendants(root, table.parents).reverse(), root]) if (!all.includes(pid)) all.push(pid);
  }
  const captured = all.map(pid => ({ pid, start: validStart(table.starts.get(pid)) ? table.starts.get(pid)! : null }));
  /** Signal only the pids still proven to be the captured process; settle the rest. */
  const signal = (targets: typeof captured, s: NodeJS.Signals) => {
    const seen = observeAll(targets, probe); const sent: typeof captured = [];
    targets.forEach((t, i) => {
      if (seen[i] === 'same') { try { process.kill(t.pid, s); } catch { /* exited meanwhile */ } sent.push(t); }
      else if (seen[i] === 'unknown') unknown.add(t.pid);
      else stopped.add(t.pid); // absent, or the pid now belongs to another process
    });
    return sent;
  };
  const waiting = (targets: typeof captured) => targets.filter(t => probe.presence(t.pid) !== 'absent');
  let termed = signal(captured, 'SIGTERM');
  for (let i = 0; i < 30 && waiting(termed).length; i++) await sleep(100);
  let killed: typeof captured = [];
  if (waiting(termed).length) {
    killed = signal(waiting(termed), 'SIGKILL');
    for (let i = 0; i < 20 && waiting(killed).length; i++) await sleep(100);
  }
  const alive: number[] = [];
  const settled = new Set([...stopped, ...unknown]);
  const rest = captured.filter(t => !settled.has(t.pid));
  observeAll(rest, probe).forEach((seen, i) => {
    const pid = rest[i].pid;
    if (seen === 'same') alive.push(pid); else if (seen === 'unknown') unknown.add(pid); else stopped.add(pid);
  });
  const order = (set: Set<number>) => [...all, ...live].filter((pid, i, list) => set.has(pid) && list.indexOf(pid) === i);
  return { stopped: order(stopped), alive, unknown: order(unknown) };
}
/** tmux by an absolute binary and, when known, the exact server socket the worker was created on. */
export const tmux = (bin: string, socket?: string | null) => (...args: string[]) => run(bin, [...(socket ? ['-S', socket] : []), ...args]);
/** A pane is alive only if it still exists and its process has not exited (the session may outlive it). */
export async function paneAlive(bin: string, socket: string | null, pane: string) {
  const r = await tmux(bin, socket)('display-message', '-p', '-t', pane, '#{pane_id} #{pane_dead}');
  return r.code === 0 && r.stdout.trim() === `${pane} 0`;
}
