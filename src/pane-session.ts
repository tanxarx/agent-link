#!/usr/bin/env node
/** Reports a Paradev pane's own Codex thread id to Paradev's notify hook.
 * Under agent-link every Codex pane runs `codex --remote`, so Codex's native hooks fire inside the shared app-server
 * and cannot name the pane they belong to. The Codex launcher (agent-link-codex.zsh) runs this in the background, in
 * the pane's own environment, while the TUI runs. It follows the owner socket's endpoint events and, each time the
 * joined Codex endpoint whose process descends from the launching shell names a different thread, runs
 *   SUPERSET_HOOK_HARNESS=codex <notify.sh> '{"hook_event_name":"SessionStart","session_id":"<thread id>"}'
 * which is what Codex's own SessionStart hook would have sent from that pane. It is event-driven (no polling of the
 * daemon) and exits when the launching shell is gone or on any terminating signal; it never writes to the terminal.
 * Usage: pane-session.js <notify.sh> <shell pid> [pid of an earlier job of that shell, whose Codex is not this one]... */
import { execFile } from 'node:child_process';
import { connect, type Socket } from 'node:net';
import { pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { call } from './ipc.js';
import { toolSocket } from './paths.js';

export type EndpointRow = { harness?: unknown; native?: unknown; joined?: unknown; left_at?: unknown; pid?: unknown };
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
const codexRow = (r: EndpointRow) => r.harness === 'codex' && r.joined !== false && r.left_at == null && plainId(r.native)
  && Number.isInteger(r.pid) && (r.pid as number) > 1;
/** This pane's Codex thread: the one thread id among joined Codex endpoints whose process is `ours`, or undefined when
 * there is none or more than one (a wrong id would resume another session, so an ambiguous pane reports nothing). */
export function paneThread(rows: EndpointRow[], ours: (pid: number) => boolean): string | undefined {
  const ids = new Set(rows.filter(r => codexRow(r) && ours(r.pid as number)).map(r => r.native as string));
  return ids.size === 1 ? [...ids][0] : undefined;
}

export type ReporterOptions = { notify: string; shell: number; excluded?: number[]; socket?: string; retryMs?: number };
/** Runs until stop(): reports each new thread id of the shell's Codex endpoint through notify.sh. */
export function reporter(options: ReporterOptions) {
  const socket = options.socket ?? toolSocket(), retryMs = options.retryMs ?? 2000, excluded = options.excluded ?? [];
  const ours = new Map<number, boolean>(); // pid -> descends from the shell (and not from an excluded job)
  let last: string | undefined, conn: Socket | undefined, retry: NodeJS.Timeout | undefined, stopped = false;
  let running = false, again = false;
  const notify = (id: string) => new Promise<void>(resolve => execFile(options.notify,
    [JSON.stringify({ hook_event_name: 'SessionStart', session_id: id })],
    { env: { ...process.env, SUPERSET_HOOK_HARNESS: 'codex' }, timeout: 15000 }, () => resolve()));
  async function evaluate() {
    const rows: EndpointRow[] = await call(socket, { method: 'endpoints' });
    if (!Array.isArray(rows)) return;
    const unknown = rows.filter(r => codexRow(r) && !ours.has(r.pid as number));
    if (unknown.length) {
      const table = await processTable();
      for (const r of unknown) { const pid = r.pid as number;
        ours.set(pid, descends(pid, options.shell, table) && !excluded.some(job => descends(pid, job, table))); }
    }
    const id = paneThread(rows, pid => ours.get(pid) === true);
    if (id && id !== last && !stopped) { last = id; await notify(id); }
  }
  /** One evaluation at a time; events that arrive meanwhile cause exactly one more. */
  async function schedule() {
    if (running) { again = true; return; }
    running = true;
    try { do { again = false; await evaluate().catch(() => undefined); } while (again && !stopped); }
    finally { running = false; }
  }
  async function subscribe() {
    retry = undefined;
    if (stopped) return;
    let seq: number;
    try { seq = (await call(socket, { method: 'hello' })).seq; } catch { retry = setTimeout(subscribe, retryMs); return; }
    if (stopped) return;
    const c = conn = connect(socket); let buffer = '';
    c.setEncoding('utf8');
    c.on('connect', () => { c.write(JSON.stringify({ method: 'subscribe', after_seq: seq }) + '\n'); void schedule(); });
    c.on('data', (chunk: string) => {
      buffer += chunk; let at: number;
      while ((at = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
        try {
          const event = JSON.parse(line);
          if (event.type === 'resync' || (String(event.type).startsWith('endpoint.') && event.data?.harness === 'codex')) void schedule();
        } catch { /* not an event line */ }
      }
      if (buffer.length > 4 << 20) c.destroy();
    });
    c.on('error', () => undefined);
    c.on('close', () => { if (conn === c) conn = undefined; if (!stopped) retry = setTimeout(subscribe, retryMs); });
  }
  void subscribe();
  return {
    stop() { stopped = true; if (retry) clearTimeout(retry); conn?.destroy(); },
    /** The last thread id reported, for tests. */
    get reported() { return last; },
  };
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
