import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Codex } from './codex.js';
import { admittedRange, codexAdmitted } from './admitted.js';
import { APIError } from './errors.js';
import { observe, observeAll, readStart } from './identity.js';
import { socketFits } from './ipc.js';
import { socketAlive } from './peers.js';
import { RPC } from './rpc.js';
import { version as own } from './version.js';

/** A process as recorded: the pid alone may belong to another one later. */
type Process = { pid: number; start: string };
/** What makes a server the right one for a launch. */
type Which = { bin: string; version: string; home: string };
/** What is on disk about a running server, so that a later daemon, `agent-link stop` or the reaper can find it. `n` names its
 * sockets; `windows` are the terminals' Codex processes. Never its environment. */
type Recorded = Which & Process & { n: string; windows: Process[] };
type Entry = Which & { n: string; up: string; proxy: string; windows: Process[];
  /** The environment for the next start: the latest launch's. A server taken over from an earlier daemon has none. */
  env?: NodeJS.ProcessEnv; process?: Process; child?: ChildProcess;
  /** A server of agent-link's was at `up` before, so what it left there may be removed. */
  known: boolean;
  /** `tidying`: a server that died is being cleared away. */
  starting?: Promise<void>; tidying?: Promise<void>; failed?: number; used: number };

/** From what makes a server the right one, never a free number: a TUI that reconnects by path after everything was restarted
 * must not reach a server of another account or version. As long as `codex.sock`, so it fits where that fits. */
const nameOf = ({ bin, version, home }: Which) => createHash('sha256').update(JSON.stringify([bin, version, home])).digest('hex').slice(0, 7);
const recordFile = (dir: string) => join(dir, 'codex-servers.json');
const upstream = (dir: string, n: string) => join(dir, `up-${n}`);
/** After a launch or a closed TUI, how long an unused server is kept at least. */
const KEEP_MS = 15_000, CHECK_MS = 5000, START_MS = 20_000;
const report = (error: unknown) => console.error(String(error));
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const isProcess = (p: any): p is Process => Number.isSafeInteger(p?.pid) && p.pid > 1 && typeof p.start === 'string';
async function records(dir: string): Promise<Recorded[]> {
  try {
    const list = JSON.parse(await readFile(recordFile(dir), 'utf8')).servers;
    return Array.isArray(list) ? list.filter(r => /^[0-9a-f]{7}$/.test(r?.n) && isProcess(r)).map(r => ({ ...r, windows: (r.windows ?? []).filter(isProcess) })) : [];
  } catch { return []; }
}
async function writeRecords(dir: string, servers: Recorded[]) {
  const file = recordFile(dir), temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ servers }), { mode: 0o600 }); await rename(temporary, file);
}
const ended = (seen: string) => seen === 'absent' || seen === 'different';
const gone = (p: Process) => ended(observe(p));
/** The ones that still run, or may. */
const still = (list: Process[]) => { const seen = list.length ? observeAll(list) : []; return list.filter((_, i) => !ended(seen[i])); };

/** Ends one server and what it started in its process group (its own background jobs outlive it otherwise). Only while the
 * pid is still the process that was started. Codex closes cleanly on SIGTERM. False: it is not certain that it ended. */
async function end(p: Process, child?: ChildProcess): Promise<boolean> {
  const over = () => child ? child.exitCode !== null || child.signalCode !== null : gone(p);
  const signal = (pid: number, name: NodeJS.Signals) => { try { process.kill(pid, name); } catch { /* gone */ } };
  if (!over()) {
    if (!child && observe(p) !== 'same') return false;
    signal(p.pid, 'SIGTERM');
    for (let i = 0; i < 100 && !over(); i++) await sleep(50);
    if (!over() && (child || observe(p) === 'same')) { signal(p.pid, 'SIGKILL'); for (let i = 0; i < 40 && !over(); i++) await sleep(50); }
    if (!over()) return false;
  }
  signal(-p.pid, 'SIGKILL'); // what is left of its group; none if the group is empty
  return true;
}
/** Removes the socket file of a server that has ended. Anything else at that path is not ours to remove. Codex puts a link
 * there, to a socket in a folder of its own, and a killed server leaves it. */
async function clear(path: string) {
  const file = await lstat(path).catch(() => undefined);
  if (!file) return;
  const target = file.isSymbolicLink() ? await stat(path).catch(() => undefined) : file; // a link to nothing is a leftover too
  if ((target && !target.isSocket()) || file.uid !== process.getuid?.() || await socketAlive(path))
    throw new APIError('SOCKET_IN_USE', `${path} exists and is not the socket of an ended Codex server; look at what it is before removing it`);
  await unlink(path);
}
async function ask<T>(socket: string, question: (rpc: RPC, hello: any) => Promise<T>): Promise<T> {
  const rpc = await RPC.websocket(socket);
  try {
    const hello = await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version: own }, capabilities: { experimentalApi: true } }, 5000);
    rpc.notify('initialized');
    return await question(rpc, hello);
  } finally { rpc.close(); }
}
/** The version of the Codex app-server that answers at a socket, also through agent-link's proxy. Throws when none does. */
export const serverVersion = (socket: string): Promise<string | undefined> =>
  ask(socket, async (_, hello) => /^[^/]+\/(\d+\.\d+\.\d+[^\s();]*)/.exec(hello?.userAgent ?? '')?.[1]);
/** The threads a Codex app-server holds. It unloads one about a minute after its last TUI left, never while a turn runs. */
const threads = (socket: string) => ask(socket, async rpc => {
  const { data } = await rpc.call('thread/loaded/list', {}, 5000);
  let working = 0;
  for (const threadId of data) if ((await rpc.call('thread/read', { threadId }, 5000)).thread?.status?.type === 'active') working++;
  return { loaded: data.length as number, working };
});
/** Why a server may not be ended now, in words. Not being able to tell is a reason. */
async function usage(up: string, p: Process, windows: Process[]): Promise<string | undefined> {
  const open = still(windows).length;
  if (open) return `${count(open, 'open Codex window')}`;
  try { const { working } = await threads(up); return working ? `${count(working, 'running Codex turn')} without a window` : undefined; }
  catch { return gone(p) ? undefined : `a Codex server (process ${p.pid}) that does not answer`; }
}

async function daemonRuns(dir: string) {
  try { const d = JSON.parse(await readFile(join(dir, 'daemon.json'), 'utf8')); return !gone({ pid: d.pid, start: d.start }); } catch { return false; }
}
/** `agent-link stop` when no daemon runs: ends the servers one left. `using`: none was ended, and why. */
export async function stopLeft(dir: string): Promise<{ using: string[]; ended: number }> {
  const left = (await records(dir)).filter(r => !gone(r)), using: string[] = [];
  for (const r of left) { const why = await usage(upstream(dir, r.n), r, r.windows); if (why) using.push(why); }
  if (using.length || !left.length || await daemonRuns(dir)) return { using, ended: 0 };
  return { using, ended: await retire(dir, left) };
}
/** Ends recorded servers; the record keeps each one that may still run. */
async function retire(dir: string, list: Recorded[]): Promise<number> {
  let n = 0;
  for (const r of list) if (await end(r)) {
    n++; await clear(upstream(dir, r.n)).catch(() => {});
    await writeRecords(dir, (await records(dir)).filter(x => x.n !== r.n || x.pid !== r.pid));
  }
  return n;
}
/** After a daemon ended, however it ended: ends each server it left once its windows are closed and Codex has unloaded its
 * sessions, unless a new daemon has taken over. */
export async function reap(dir: string, every = CHECK_MS) {
  for (;; await sleep(every)) {
    const left = await records(dir);
    if (!left.length || await daemonRuns(dir)) return;
    for (const r of left) {
      if (!gone(r) && (still(r.windows).length || await threads(upstream(dir, r.n)).then(t => t.loaded > 0, () => true))) continue;
      if (await daemonRuns(dir)) return;
      await retire(dir, [r]);
    }
  }
}

/** The Codex app-servers that agent-link owns, for `agent-link codex`. One per Codex program, version and CODEX_HOME, shared
 * by all terminals that match, each behind its own proxy socket. Started by the first launch, ended once its windows are
 * closed and Codex has unloaded every thread. Codex's own background server is never involved. */
export class CodexServers {
  private entries: Entry[] = [];
  /** Servers that are ending: a launch waits for them. */
  private closing = new Map<string, Promise<void>>();
  /** Recorded servers that could not be judged, do not answer, or could not be ended for certain. Left alone, kept on record
   * and looked at again. */
  private unclear = new Map<string, Recorded>();
  private settling = new Map<string, Promise<boolean>>();
  private guardian?: ChildProcess;
  private saving: Promise<void> = Promise.resolve();
  private checked = 0; private checking = false; private stopped = false;
  /** `agent-link stop` is deciding: no new launch gets in between. */
  held = false;
  constructor(readonly dir: string, readonly tools: string, readonly codex: Codex, readonly recordSocket: (path: string) => Promise<void>,
    readonly keep = KEEP_MS) {}

  list() { return this.entries.map(e => ({ version: e.version, home: e.home, pid: e.process?.pid ?? null, linked: this.codex.linked(e.proxy) })); }

  /** `{ bin, version, home, env, pid }` from the launcher -> the proxy socket to connect the TUI to. `pid`: the launcher, which
   * becomes the TUI. */
  async open(request: any): Promise<{ proxy: string; version: string }> {
    const { bin, version, home, env, pid } = request;
    if ([bin, version, home].some(v => typeof v !== 'string' || !v) || !env || typeof env !== 'object' || !Number.isSafeInteger(pid))
      throw new APIError('INVALID_ARGUMENT', 'codex.serve requires bin, version, home, env and pid');
    if (!codexAdmitted(version, this.codex.admitted))
      throw new APIError('UNTESTED_VERSION', `Codex ${version} is outside the tested ${admittedRange(this.codex.admitted)} range`);
    const n = nameOf({ bin, version, home });
    let entry: Entry | undefined;
    for (;;) {
      if (this.stopped || this.held) throw new APIError('STOPPING', 'the daemon is being stopped; try again');
      entry = this.entries.find(e => e.n === n);
      if (entry) break;
      if (this.closing.has(n)) { await this.closing.get(n); continue; }
      const doubt = this.unclear.get(n);
      if (!doubt) break;
      if (!await this.settle(doubt)) throw new APIError('CODEX_SERVER_UNCLEAR', `the Codex server recorded for ${version} (process ${doubt.pid}) does not answer, and it may still be working, so it was left alone; try again, or end it yourself`);
    }
    if (!entry) {
      entry = this.entry({ bin, version, home }, false);
      this.entries.push(entry); // before the next await: a second launch at the same moment shares it
      entry.starting = this.expose(entry);
    }
    const start = readStart(pid);
    if (start && !entry.windows.some(w => w.pid === pid && w.start === start)) entry.windows.push({ pid, start });
    entry.env = env; entry.used = Date.now(); entry.failed = undefined;
    try { await entry.starting; await this.ready(entry); }
    catch (error) { if (!this.alive(entry) && !this.codex.linked(entry.proxy)) await this.drop(entry); throw error; }
    entry.used = Date.now(); await this.save();
    return { proxy: entry.proxy, version };
  }
  private entry(of: Which, known: boolean): Entry {
    const n = nameOf(of);
    return { n, bin: of.bin, version: of.version, home: of.home, up: upstream(this.dir, n), proxy: join(this.dir, `cx-${n}`), windows: [], known, used: Date.now() };
  }
  private async expose(entry: Entry) {
    try {
      socketFits(entry.proxy); socketFits(entry.up);
      await this.codex.listen(entry.proxy, async () => { await this.ready(entry); return entry.up; });
      await this.recordSocket(entry.proxy);
    } finally { entry.starting = undefined; }
  }
  private alive(e: Entry) {
    if (e.child) return e.child.exitCode === null && e.child.signalCode === null;
    return e.process !== undefined && !gone(e.process);
  }
  /** Resolves once the server accepts connections. A TUI that reconnects after a crash comes through here too. */
  private async ready(e: Entry): Promise<void> {
    if (!e.starting) {
      if (this.alive(e)) return;
      if (!e.env) throw new Error(`the Codex server for ${e.version} is gone; run agent-link codex again`);
      if (e.failed && Date.now() - e.failed < 3000) throw new Error('the Codex server did not start');
      e.starting = this.start(e).catch(error => { e.failed = Date.now(); throw error; }).finally(() => { e.starting = undefined; });
    }
    await e.starting;
  }
  private async start(e: Entry) {
    await e.tidying;
    if (e.known) await clear(e.up);
    else if (await lstat(e.up).then(() => true, () => false)) throw new APIError('SOCKET_IN_USE', `${e.up} exists, and no record says that agent-link made it; look at what it is before removing it`);
    e.known = true; e.process = undefined; this.guard();
    const file = join(this.dir, 'codex-server.log'), log = await open(file, 'a', 0o600), from = (await stat(file)).size;
    const set = (key: string, value: unknown) => ['-c', `mcp_servers.agent-link.${key}=${JSON.stringify(value)}`];
    // agent-link's tools come with the server, not from the user's config.toml. Nothing is pre-approved: Codex asks before
    // it uses one, as for any other server, and no approval, sandbox or hook setting is passed.
    const child = spawn(e.bin, ['app-server', '--listen', `unix://${e.up}`, ...set('command', process.execPath),
      ...set('args', [fileURLToPath(new URL('./mcp.js', import.meta.url))]),
      ...set('env.AGENT_LINK_STATE', this.dir), ...set('env.AGENT_LINK_SOCKET', this.tools)],
    { cwd: homedir(), env: e.env, detached: true, stdio: ['ignore', log.fd, log.fd] });
    let reason: string | undefined;
    child.once('error', error => { reason = String(error); });
    child.once('exit', (code, signal) => {
      reason ??= `it ended with ${signal ?? `status ${code}`}`;
      if (e.child !== child) return;
      e.child = undefined; e.process = undefined;
      // Its leftover goes while the record still names it, so a daemon that dies in between can finish this.
      e.tidying = clear(e.up).then(() => this.entries.includes(e) ? this.save() : undefined).catch(report);
    });
    await log.close();
    e.child = child; e.process = child.pid ? { pid: child.pid, start: readStart(child.pid) ?? '' } : undefined;
    await this.save();
    for (const until = Date.now() + START_MS; reason === undefined;) {
      if (await socketAlive(e.up)) return;
      if (Date.now() > until) { reason = `it did not answer within ${START_MS / 1000} s`; if (e.process) await end(e.process, child); break; }
      await sleep(50);
    }
    const said = readFileSync(file).subarray(from).toString().replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-5).join('\n');
    throw new APIError('CODEX_SERVER_FAILED', `the Codex app-server (${e.bin}) did not start: ${reason}${said ? `\n${said}` : ''}`);
  }

  private recorded(e: Entry): Recorded | undefined {
    return e.process && { n: e.n, bin: e.bin, version: e.version, home: e.home, ...e.process, windows: e.windows };
  }
  /** One write at a time: a server can end while another is being recorded. */
  private save(): Promise<void> {
    return this.saving = this.saving.catch(() => {}).then(async () => {
      const running = this.entries.map(e => this.recorded(e)).filter(r => r !== undefined);
      await writeRecords(this.dir, [...running, ...this.unclear.values()]);
      if (!this.entries.length && !this.unclear.size && !this.closing.size) this.release();
    });
  }
  /** A tiny process that only waits for this daemon to end, however it ends, and then runs the reaper. */
  private guard() {
    if (this.guardian) return;
    this.guardian = spawn('/bin/sh', ['-c', 'cat >/dev/null; exec "$@"', 'sh', process.execPath, fileURLToPath(new URL('./codex-reaper.js', import.meta.url)), this.dir],
      { cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    this.guardian.on('error', report); this.guardian.stdin!.on('error', () => {});
  }
  /** Lets that process go: it finds a running daemon, or cares for what is left, and ends. */
  private release() { this.guardian?.unref(); this.guardian?.stdin!.destroy(); this.guardian = undefined; }

  /** At start-up: takes over the servers that an earlier daemon left, so its TUIs reconnect to the same sessions. */
  async adopt() {
    for (const r of await records(this.dir)) this.unclear.set(r.n, r);
    if (!this.unclear.size) return;
    this.guard();
    for (const r of [...this.unclear.values()]) await this.settle(r).catch(report);
    await this.save();
  }
  /** Decides about a recorded server: one that surely is ours and answers is taken over, one that has ended is cleared away.
   * False: neither is certain, so nothing is done to it. */
  private settle(r: Recorded): Promise<boolean> {
    let decision = this.settling.get(r.n);
    if (!decision) this.settling.set(r.n, decision = this.judge(r).finally(() => { this.settling.delete(r.n); }));
    return decision;
  }
  private async judge(r: Recorded): Promise<boolean> {
    const entry = this.entry(r, true), seen = observe(r);
    if (ended(seen)) {
      await clear(entry.up).catch(report);
      this.unclear.delete(r.n); await this.save(); return true;
    }
    if (seen !== 'same' || !await serverVersion(entry.up).then(() => true, () => false)) return false;
    entry.process = { pid: r.pid, start: r.start }; entry.windows = r.windows;
    // Listening first: an entry without its proxy socket would look ready to the next launch.
    try { await this.expose(entry); }
    catch (error) { report(error); await this.codex.unlisten(entry.proxy); return false; }
    this.entries.push(entry); this.unclear.delete(r.n); this.guard(); await this.save(); return true;
  }

  /** What `agent-link stop` would interrupt in these servers, besides the TUIs that are connected. */
  async using(): Promise<string[]> {
    const why: string[] = [...this.unclear.values()].map(r => `a Codex server (process ${r.pid}) that does not answer`);
    for (const e of this.entries) if (!this.codex.linked(e.proxy)) {
      if (e.starting) why.push('a Codex server that is starting');
      else if (e.process) { const use = await usage(e.up, e.process, e.windows); if (use) why.push(use); }
      else if ((e.windows = still(e.windows)).length) why.push(count(e.windows.length, 'open Codex window')); // its server died; it will be started again
    }
    return why;
  }
  /** From the daemon's step: ends each server that nobody uses. */
  step() {
    if (this.checking || this.stopped || this.held || Date.now() - this.checked < Math.min(CHECK_MS, this.keep)) return;
    this.checking = true;
    void (async () => {
      for (const r of [...this.unclear.values()]) await this.settle(r);
      for (const e of [...this.entries]) {
        const fresh = () => { if (this.codex.linked(e.proxy) || e.starting) e.used = Date.now(); return Date.now() - e.used < this.keep; };
        if (fresh() || (e.windows = still(e.windows)).length) continue;
        if (this.alive(e) && await threads(e.up).then(t => t.loaded > 0, () => this.alive(e))) continue;
        if (!fresh() && !this.stopped && !this.held) await this.drop(e);
      }
    })().catch(report).finally(() => { this.checked = Date.now(); this.checking = false; });
  }
  private async drop(e: Entry): Promise<void> {
    if (!this.entries.includes(e)) return this.closing.get(e.n);
    this.entries = this.entries.filter(x => x !== e);
    const done = (async () => {
      const r = this.recorded(e);
      await this.codex.unlisten(e.proxy);
      if (r && !await end(r, e.child)) this.unclear.set(e.n, r); // it may still run: the record stays
      else { await e.tidying; if (e.known) await clear(e.up).catch(report); }
    })().finally(() => { this.closing.delete(e.n); });
    this.closing.set(e.n, done); await done; await this.save();
  }
  /** The daemon stops. `all`: `agent-link stop` found nothing in use, so every server ends. Otherwise one with a window or a
   * loaded thread keeps running for the next daemon, and the reaper ends it if none comes. */
  async close(all = false) {
    this.stopped = true;
    while (this.checking) await sleep(20);
    for (const e of [...this.entries]) {
      await e.starting?.catch(() => {});
      const keep = !all && this.alive(e) && (this.codex.linked(e.proxy) > 0 || still(e.windows).length > 0 || await threads(e.up).then(t => t.loaded > 0, () => true));
      if (keep) e.child?.unref(); else await this.drop(e);
    }
    await this.save();
    if (!this.entries.length && !this.unclear.size) await unlink(recordFile(this.dir)).catch(() => {});
    this.release();
  }
}
