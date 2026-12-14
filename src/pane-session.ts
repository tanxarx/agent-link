#!/usr/bin/env node
/** Reports a Paradev pane's own Codex thread id to Paradev's notify hook.
 * Under agent-link every Codex pane runs `codex --remote`, so Codex's native hooks fire inside the shared app-server
 * and cannot name the pane they belong to. The Codex launcher (agent-link-codex.zsh) runs this in the background, in
 * the pane's own environment, while the TUI runs. It follows the owner socket's endpoint events and, each time the
 * joined Codex endpoint whose process descends from the launching shell names a different thread, runs
 *   SUPERSET_HOOK_HARNESS=codex <notify.sh> '{"hook_event_name":"SessionStart","session_id":"<thread id>"}'
 * which is what Codex's own SessionStart hook would have sent from that pane. After that, each change of that thread's
 * activity sends `{"hook_event_name":"Start"}` (idle -> busy) or `{"hook_event_name":"Stop","session_id":"<thread id>"}`
 * (busy -> idle) the same way, standing in for Codex's Stop hook. Codex subagent threads are never the pane's thread. It is event-driven (no polling of the
 * daemon) and exits when the launching shell is gone or on any terminating signal; it never writes to the terminal.
 * Usage: pane-session.js <notify.sh> <shell pid> [pid of an earlier job of that shell, whose Codex is not this one]... */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { connect, type Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { call } from './ipc.js';
import { toolSocket } from './paths.js';

export type EndpointRow = { harness?: unknown; native?: unknown; joined?: unknown; left_at?: unknown; pid?: unknown;
  activity?: unknown; subagent?: unknown };
/** pid -> parent pid. */
export type ProcessTable = Map<number, number>;

export function processTable(): Promise<ProcessTable> {
  return new Promise((resolve, reject) => execFile('ps', ['-axo', 'pid=,ppid='], { maxBuffer: 16 << 20 }, (error, stdout) => {
    if (error) { reject(error); return; }
    const table: ProcessTable = new Map();
    for (const line of stdout.split('\n')) {
      const [pid, ppid] = line.trim().split(/\s+/).map(Number);
      if (Number.isInteger(pid) && pid > 0 && Number.isInteger(ppid)) table.set(pid, ppid);
    }
    resolve(table);
  }));
}
/** True when `pid` is `root` or one of its descendants. */
export function descends(pid: number, root: number, table: ProcessTable) {
  for (let p: number | undefined = pid, hops = 0; p !== undefined && p > 1 && hops < 128; p = table.get(p), hops++)
    if (p === root) return true;
  return false;
}
/** A thread id that is safe to put into notify.sh's hand-parsed JSON. Codex thread ids are UUIDs. */
const plainId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(id);
/** A joined Codex main thread with a process. Flags may arrive as booleans or as stored 0/1. */
const codexRow = (r: EndpointRow) => r.harness === 'codex' && (r.joined === true || r.joined === 1) && r.left_at == null
  && r.subagent !== true && r.subagent !== 1 && plainId(r.native) && Number.isInteger(r.pid) && (r.pid as number) > 1;
/** This pane's Codex thread: the one thread id among joined Codex endpoints whose process is `ours`, or undefined when
 * there is none or more than one (a wrong id would resume another session, so an ambiguous pane reports nothing). */
export function paneThread(rows: EndpointRow[], ours: (pid: number) => boolean): string | undefined {
  const ids = new Set(rows.filter(r => codexRow(r) && ours(r.pid as number)).map(r => r.native as string));
  return ids.size === 1 ? [...ids][0] : undefined;
}

export type ReporterOptions = { notify: string; shell: number; excluded?: number[]; socket?: string; retryMs?: number };
type Row = EndpointRow & { id?: unknown };
/** A snapshot, with the seq read just after it; an event row, with its seq. */
type Step = { snapshot: Row[]; through: number } | { row: Row; seq: unknown };
/** Runs until stop(): reports each new thread id of the shell's Codex endpoint through notify.sh.
 * Endpoint events are applied one at a time, in stream order, to a local copy of the Codex rows, so every thread the
 * pane passes through is reported in order, even while an earlier notification is still running. The copy is seeded,
 * on every (re)connection, from an `endpoints` snapshot read after `hello` and before subscribing from that `hello`
 * seq; events replayed behind it may repeat changes it already shows. Rows are kept per endpoint, so a replayed older
 * row of another thread only makes the pane ambiguous for a moment (nothing is sent) and never replaces the current
 * thread. A thread that both began and ended before the snapshot was read is not reported: it is already gone.
 * Replayed events up to the seq read just after the snapshot may predate it, so they update the rows without sending
 * Start/Stop: an older activity replayed behind a newer snapshot is not a transition. */
export function reporter(options: ReporterOptions) {
  const socket = options.socket ?? toolSocket(), retryMs = options.retryMs ?? 2000, excluded = options.excluded ?? [];
  const ours = new Map<number, boolean>(); // pid -> descends from the shell (and not from an excluded job)
  const rows = new Map<string, Row>(); // endpoint id -> its latest row, joined Codex main threads only
  const steps: Step[] = [];
  let last: string | undefined, conn: Socket | undefined, retry: NodeJS.Timeout | undefined, stopped = false;
  let draining = false, child: ChildProcess | undefined;
  let activity: 'busy' | 'idle' | undefined; // the reported thread's last known activity
  let through = 0; // events up to this seq may already be reflected in the latest snapshot
  /** notify.sh runs in its own process group, so stop() can end it together with anything it started (curl). */
  const notify = (payload: Record<string, string>) => new Promise<void>(resolve => {
    const c = child = spawn(options.notify, [JSON.stringify(payload)],
      { env: { ...process.env, SUPERSET_HOOK_HARNESS: 'codex' }, stdio: 'ignore', detached: true });
    const timer = setTimeout(() => kill(c), 15000);
    const done = () => { clearTimeout(timer); if (child === c) child = undefined; resolve(); };
    c.on('exit', done); c.on('error', done);
  });
  const keep = (row: Row) => {
    if (typeof row.id !== 'string' || row.harness !== 'codex') return;
    if (codexRow(row)) rows.set(row.id, row); else rows.delete(row.id);
  };
  async function apply(step: Step) {
    if ('snapshot' in step) { rows.clear(); for (const row of step.snapshot) keep(row); through = step.through; }
    else keep(step.row);
    const replayed = 'seq' in step && !(typeof step.seq === 'number' && step.seq > through);
    const current = [...rows.values()];
    const unknown = current.filter(r => !ours.has(r.pid as number));
    if (unknown.length) {
      const table = await processTable();
      for (const r of unknown) { const pid = r.pid as number;
        ours.set(pid, descends(pid, options.shell, table) && !excluded.some(job => descends(pid, job, table))); }
    }
    const id = paneThread(current, pid => ours.get(pid) === true);
    if (!id || stopped) return; // no thread, or more than one: nothing is known about this pane's session
    const state = current.find(r => r.native === id && ours.get(r.pid as number))?.activity;
    const known = state === 'busy' || state === 'idle' ? state : undefined;
    if (id !== last) { // a new thread: its first known activity is the baseline, not a transition
      last = id; activity = known;
      await notify({ hook_event_name: 'SessionStart', session_id: id });
    } else if (known && known !== activity) {
      const previous = activity; activity = known;
      if (previous && !replayed) await notify(known === 'busy' ? { hook_event_name: 'Start' } : { hook_event_name: 'Stop', session_id: id });
    }
  }
  function enqueue(step: Step) { steps.push(step); void drain(); }
  async function drain() {
    if (draining) return;
    draining = true;
    try { while (steps.length && !stopped) await apply(steps.shift()!).catch(() => undefined); }
    finally { draining = false; }
  }
  async function subscribe() {
    retry = undefined;
    if (stopped) return;
    let seq: number, snapshot: Row[], after: number;
    try {
      seq = (await call(socket, { method: 'hello' })).seq;
      snapshot = await call(socket, { method: 'endpoints' });
      if (!Array.isArray(snapshot)) throw new Error('endpoints did not return rows');
      after = (await call(socket, { method: 'hello' })).seq;
    } catch { retry = setTimeout(subscribe, retryMs); return; }
    if (stopped) return;
    const c = conn = connect(socket); let buffer = '';
    c.setEncoding('utf8');
    // Events after `seq` replay behind the snapshot; replaying them in order converges on the current rows.
    c.on('connect', () => { enqueue({ snapshot, through: after }); c.write(JSON.stringify({ method: 'subscribe', after_seq: seq }) + '\n'); });
    c.on('data', (chunk: string) => {
      buffer += chunk; let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        try {
          const event = JSON.parse(line);
          // A resync is followed by the daemon closing this connection; the reconnection reads a new snapshot.
          if (String(event.type).startsWith('endpoint.') && event.data?.harness === 'codex') enqueue({ row: event.data, seq: event.seq });
        } catch { /* not an event line */ }
      }
      if (buffer.length > 4 << 20) c.destroy();
    });
    c.on('error', () => undefined);
    c.on('close', () => { if (conn === c) conn = undefined; if (!stopped) retry = setTimeout(subscribe, retryMs); });
  }
  void subscribe();
  return {
    /** Ends the subscription and any notification still running. */
    stop() { stopped = true; steps.length = 0; if (retry) clearTimeout(retry); conn?.destroy(); if (child) kill(child); },
    /** The last thread id reported, for tests. */
    get reported() { return last; },
  };
}

function kill(c: ChildProcess) {
  try { if (c.pid) process.kill(-c.pid, 'SIGTERM'); } catch { try { c.kill('SIGTERM'); } catch { /* already gone */ } }
}

function alive(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error: any) { return error?.code === 'EPERM'; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [notify, shell, ...jobs] = process.argv.slice(2);
  const numbers = [shell, ...jobs].map(Number);
  if (!notify || numbers.some(n => !Number.isInteger(n) || n <= 1)) {
    console.error('usage: pane-session.js <notify.sh> <shell pid> [earlier job pid]...'); process.exit(2);
  }
  const shellPid = numbers[0]!;
  const r = reporter({ notify, shell: shellPid, excluded: numbers.slice(1) });
  const quit = () => { r.stop(); process.exit(0); };
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) process.on(signal, quit);
  // The launcher stops this when Codex returns; if the shell itself is gone (pane closed, shell killed), stop too.
  setInterval(() => { if (!alive(shellPid)) quit(); }, 2000);
}
