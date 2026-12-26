import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat, open, readFile, readlink, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Codex } from './codex.js';
import { admittedRange, codexAdmitted } from './admitted.js';
import { ownServerEnv } from './codex-env.js';
import { APIError } from './errors.js';
import { observe, observeAll, readStart } from './identity.js';
import { socketFits } from './ipc.js';
import { socketAlive } from './peers.js';
import { RPC } from './rpc.js';
import { version as own } from './version.js';

/* The rule for everything below: agent-link ends or removes only what it can prove is its own, at the moment it acts. What it
 * cannot prove, it leaves alone and says so. Only `end` signals a process and only `removeLink` removes a socket. */

/** A process as recorded. The pid alone may belong to another one later; with its start time it is this one. */
type Process = { pid: number; start: string };
/** The socket, or link to one, that a server of ours made. */
type Link = { ino: number; target: string | null };
/** What makes a server the right one for a launch. */
type Which = { bin: string; version: string; home: string };
/** What is on disk about a running server, so that a later daemon, `agent-link stop` or the reaper can find it. `windows` are the
 * terminals' Codex processes. Never its environment. */
type Recorded = Which & Process & { n: string; up: string; link?: Link; windows: Process[] };
type Entry = Which & { n: string; proxy: string; windows: Process[];
  /** The environment for the next start: the latest launch's. For a server taken over from an earlier daemon, until the next
   * launch, this daemon's own: the first one is not on disk. */
  env: NodeJS.ProcessEnv;
  /** The running server: its socket, its process and, when this daemon started it, the handle. */
  server?: { up: string; link?: Link; process: Process; child?: ChildProcess };
  starting?: Promise<void>; failed?: number; used: number };

/** The proxy socket's name comes from what makes a server the right one, never from a free number: a TUI that reconnects by path
 * after everything was restarted must not reach another account's server. Every use compares the three values themselves too. */
const nameOf = ({ bin, version, home }: Which) => createHash('sha256').update(JSON.stringify([bin, version, home])).digest('hex').slice(0, 12);
const sameServer = (a: Which, b: Which) => a.bin === b.bin && a.version === b.version && a.home === b.home;
const recordFile = (dir: string) => join(dir, 'codex-servers.json');
/** After a launch or a closed TUI, how long an unused server is kept at least. */
const KEEP_MS = 15_000, CHECK_MS = 5000, START_MS = 20_000;
const report = (error: unknown) => console.error(error instanceof Error ? String(error) : `agent-link: ${error}`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const isProcess = (p: any): p is Process => Number.isSafeInteger(p?.pid) && p.pid > 1 && typeof p.start === 'string';
const isRecord = (r: any): r is Recorded => isProcess(r) && typeof (r as any).up === 'string' && Array.isArray((r as any).windows) && (r as any).windows.every(isProcess) &&
  [(r as any).bin, (r as any).version, (r as any).home].every(v => typeof v === 'string') && (r as any).n === nameOf(r as any);
/** The recorded servers. A file that is there and is not such a record throws: it is not ours to replace or remove. */
async function records(dir: string): Promise<Recorded[]> {
  const file = recordFile(dir), there = await lstat(file).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (!there) return [];
  let list: unknown; try { if (there.isFile()) list = JSON.parse(await readFile(file, 'utf8')).servers; } catch { /* below */ }
  if (Array.isArray(list) && list.every(isRecord)) return list;
  throw new APIError('CODEX_RECORD_UNREADABLE', `${file} is not a record of Codex servers that this agent-link can read, so it was left alone; look at what it is before removing it`);
}
async function writeRecords(dir: string, servers: Recorded[]) {
  const file = recordFile(dir), temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ servers }), { mode: 0o600 });
  // Right before the replacement: throws rather than replace a file that is not ours, also one that was put there just now.
  try { await records(dir); await rename(temporary, file); } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}
const ended = (seen: string) => seen === 'absent' || seen === 'different';
const gone = (p: Process) => ended(observe(p));
/** The ones that still run, or may. */
const still = (list: Process[]) => { const seen = list.length ? observeAll(list) : []; return list.filter((_, i) => !ended(seen[i])); };

/** Ends one server. A child of this process is signalled through its handle, which cannot mean another process. Any other one
 * is a single pid, and only if it has the recorded start time right now; its group is never signalled. Codex closes cleanly on
 * SIGTERM. True: that server no longer runs. False: it does, or nobody can tell, and it was left alone. */
async function end(p: Process, child?: ChildProcess): Promise<boolean> {
  const over = () => child ? child.exitCode !== null || child.signalCode !== null : gone(p);
  const wait = async (ms: number) => { for (const until = Date.now() + ms; Date.now() < until && !over(); await sleep(50)); return over(); };
  if (over()) return true;
  if (child) { child.kill('SIGTERM'); if (await wait(5000)) return true; child.kill('SIGKILL'); return wait(2000); }
  if (observe(p) !== 'same') return false;
  try { process.kill(p.pid, 'SIGTERM'); } catch { /* it ended just now */ }
  return wait(5000);
}
async function linkAt(path: string): Promise<Link | undefined> {
  const file = await lstat(path).catch(() => undefined);
  if (!file || file.uid !== process.getuid?.()) return;
  if (file.isSymbolicLink()) return { ino: file.ino, target: await readlink(path) };
  if (file.isSocket()) return { ino: file.ino, target: null };
}
/** Removes what an ended server left at its socket path, only if it is exactly what was recorded there. Codex makes a link to a
 * socket in a folder of its own and removes it when it closes; a killed one leaves it. */
async function removeLink(path: string, link?: Link) {
  if (await lstat(path).then(() => false, () => true)) return;
  const now = await linkAt(path);
  if (link && now?.ino === link.ino && now.target === link.target) await unlink(path);
  else report(`left ${path} alone: it is not the socket that was recorded for the Codex server that ended`);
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
/** Whether Codex has unloaded everything. No answer from a running server is a no. */
const empty = (up: string) => threads(up).then(t => t.loaded === 0, () => false);
/** What ending a server would cut off, in words. Not being able to tell is an answer too. */
async function usage(up: string, p: Process, windows: Process[]): Promise<string | undefined> {
  const open = still(windows).length;
  if (open) return count(open, 'open Codex window');
  try { const { working } = await threads(up); return working ? `${count(working, 'running Codex turn')} without a window` : undefined; }
  catch { return gone(p) ? undefined : `a Codex server (process ${p.pid}) that does not answer`; }
}

/** The id in the lock record of the daemon that runs here, if one does. */
async function daemonHere(dir: string): Promise<string | undefined> {
  try { const { pid, start, owner } = JSON.parse(await readFile(join(dir, 'daemon.json'), 'utf8')); return gone({ pid, start }) ? undefined : String(owner); }
  catch { return undefined; }
}
/** Ends recorded servers of a daemon that no longer runs. The record keeps each one that did not surely end. */
async function retire(dir: string, list: Recorded[]): Promise<Recorded[]> {
  const kept: Recorded[] = [];
  for (const r of list) {
    if (!await end(r)) { kept.push(r); continue; }
    await removeLink(r.up, r.link);
    await writeRecords(dir, (await records(dir)).filter(x => x.n !== r.n || x.pid !== r.pid));
  }
  return kept;
}
/** `agent-link stop` once no daemon runs. `using`: what it would cut off; then, without `force`, nothing was ended. `kept`: servers
 * that could not surely be ended, and were left alone. */
export async function stopLeft(dir: string, force: boolean): Promise<{ using: string[]; ended: number; kept: string[] }> {
  const list = await records(dir), running = list.filter(r => !gone(r)), using: string[] = [];
  for (const r of running) { const cut = await usage(r.up, r, r.windows); if (cut) using.push(cut); }
  if ((using.length && !force) || await daemonHere(dir)) return { using, ended: 0, kept: [] };
  const kept = await retire(dir, list);
  return { using, ended: running.length - kept.length, kept: kept.map(r => `the Codex server with process ${r.pid}: it did not end, or it could not be identified for certain`) };
}
/** After the daemon with the lock id `from` ended, however it ended: ends each server it left once its windows are closed and
 * Codex has unloaded its sessions, unless a new daemon has taken over. */
export async function reap(dir: string, from: string, every = CHECK_MS) {
  for (;;) {
    const left = await records(dir), here = await daemonHere(dir);
    if (!left.length || (here !== undefined && here !== from)) return;
    if (here === from) { await sleep(200); continue; } // it let go of its pipe a moment before its lock
    for (const r of left) {
      if (!gone(r) && (still(r.windows).length || !await empty(r.up))) continue;
      if (await daemonHere(dir)) return;
      await retire(dir, [r]);
    }
    await sleep(every);
  }
}

/** The Codex app-servers that agent-link owns, for `agent-link codex`. One per Codex program, version and CODEX_HOME, shared
 * by all terminals that match, each behind its own proxy socket. Started by the first launch, ended once its windows are
 * closed and Codex has unloaded every thread. Codex's own background server is never involved. */
export class CodexServers {
  private entries: Entry[] = [];
  /** Servers that are ending: a launch waits for them. */
  private closing = new Map<string, Promise<void>>();
  /** Their records, until each has surely ended. */
  private ending = new Map<string, Recorded>();
  /** Set when codex-servers.json is not a record this version can read: then it is not touched, and no server is started. */
  private unreadable?: Error;
  /** Recorded servers that could not be judged, do not answer, or did not surely end. Left alone, kept on record and looked at
   * again. */
  private unclear = new Map<string, Recorded>();
  private settling = new Map<string, Promise<boolean>>();
  private guardian?: ChildProcess;
  private saving: Promise<void> = Promise.resolve();
  private checked = 0; private checking = false; private stopped = false;
  /** `agent-link stop` is deciding: no new launch gets in between. */
  held = false;
  constructor(readonly dir: string, readonly tools: string, readonly codex: Codex, readonly recordSocket: (path: string) => Promise<void>,
    readonly keep = KEEP_MS) {}

  list() { return this.entries.map(e => ({ version: e.version, home: e.home, pid: e.server?.process.pid ?? null, linked: this.codex.linked(e.proxy) })); }

  /** `{ bin, version, home, env, pid }` from the launcher -> `{ proxy }`, the socket to connect the TUI to. `pid`: the launcher, which
   * becomes the TUI, so the daemon knows its window. */
  async open(request: any): Promise<{ proxy: string }> {
    const { bin, version, home, env, pid } = request, which: Which = { bin, version, home };
    if ([bin, version, home].some(v => typeof v !== 'string' || !v) || !env || typeof env !== 'object' || !Number.isSafeInteger(pid))
      throw new APIError('INVALID_ARGUMENT', 'codex.serve requires bin, version, home, env and pid');
    if (!codexAdmitted(version, this.codex.admitted))
      throw new APIError('UNTESTED_VERSION', `Codex ${version} is outside the tested ${admittedRange(this.codex.admitted)} range`);
    if (this.unreadable) throw this.unreadable;
    const n = nameOf(which);
    const right = (found: Which) => { if (!sameServer(found, which)) throw new APIError('CODEX_SERVER_MISMATCH', `the Codex server at ${n} is for Codex ${found.version} with the home ${found.home}, not for ${version} with ${home}; it is not shared`); };
    let entry: Entry | undefined;
    for (;;) {
      if (this.stopped || this.held) throw new APIError('STOPPING', 'the daemon is being stopped; try again');
      entry = this.entries.find(e => e.n === n);
      if (entry) { right(entry); break; }
      if (this.closing.has(n)) { await this.closing.get(n); continue; }
      const doubt = this.unclear.get(n);
      if (!doubt) break;
      right(doubt);
      if (!await this.settle(doubt)) throw new APIError('CODEX_SERVER_UNCLEAR', `the Codex server recorded for ${version} (process ${doubt.pid}) does not answer, and it may still be working, so it was left alone; try again, or end it yourself`);
    }
    if (!entry) {
      entry = this.entry(which, env);
      this.entries.push(entry); // before the next await: a second launch at the same moment shares it
      entry.starting = this.expose(entry);
    }
    const start = readStart(pid);
    if (start && !entry.windows.some(w => w.pid === pid && w.start === start)) entry.windows.push({ pid, start });
    entry.env = env; entry.used = Date.now(); entry.failed = undefined;
    try { await entry.starting; await this.ready(entry); }
    catch (error) { if (!this.alive(entry) && !this.codex.linked(entry.proxy)) await this.drop(entry); throw error; }
    entry.used = Date.now(); await this.save();
    return { proxy: entry.proxy };
  }
  private entry({ bin, version, home }: Which, env: NodeJS.ProcessEnv): Entry {
    const n = nameOf({ bin, version, home });
    return { n, bin, version, home, env, proxy: join(this.dir, `cx-${n}`), windows: [], used: Date.now() };
  }
  private async expose(entry: Entry) {
    try {
      socketFits(entry.proxy);
      await this.codex.listen(entry.proxy, async () => { await this.ready(entry); return entry.server!.up; });
      await this.recordSocket(entry.proxy);
    } finally { entry.starting = undefined; }
  }
  private alive({ server }: Entry) {
    if (!server) return false;
    return server.child ? server.child.exitCode === null && server.child.signalCode === null : !gone(server.process);
  }
  /** Resolves once the server accepts connections. A TUI that reconnects after a crash comes through here too. */
  private async ready(e: Entry): Promise<void> {
    if (!e.starting) {
      if (this.alive(e)) return;
      if (e.failed && Date.now() - e.failed < 3000) throw new Error('the Codex server did not start');
      e.starting = this.start(e).catch(error => { e.failed = Date.now(); throw error; }).finally(() => { e.starting = undefined; });
    }
    await e.starting;
  }
  private async start(e: Entry) {
    await records(this.dir); // a server that could not be recorded is not started
    // A path that nothing has used, so nothing has to be removed for it. TUIs only know the proxy's.
    let up: string; do up = join(this.dir, `up-${randomBytes(6).toString('hex')}`); while (await lstat(up).then(() => true, () => false));
    socketFits(up); this.guard();
    const file = join(this.dir, 'codex-server.log'), log = await open(file, 'a', 0o600), from = (await stat(file)).size;
    const set = (key: string, value: unknown) => ['-c', `mcp_servers.agent-link.${key}=${JSON.stringify(value)}`];
    // agent-link's tools come with the server, not from the user's config.toml. Nothing is pre-approved: Codex asks before
    // it uses one, as for any other server, and no approval, sandbox or hook setting is passed.
    const child = spawn(e.bin, ['app-server', '--listen', `unix://${up}`, ...set('command', process.execPath),
      ...set('args', [fileURLToPath(new URL('./mcp.js', import.meta.url))]),
      ...set('env.AGENT_LINK_STATE', this.dir), ...set('env.AGENT_LINK_SOCKET', this.tools)],
    { cwd: homedir(), env: e.env, detached: true, stdio: ['ignore', log.fd, log.fd] });
    let reason: string | undefined;
    child.once('error', error => { reason = String(error); });
    const server: NonNullable<Entry['server']> = { up, child, process: { pid: child.pid ?? 0, start: child.pid ? readStart(child.pid) ?? '' : '' } };
    child.once('exit', (code, signal) => {
      reason ??= `it ended with ${signal ?? `status ${code}`}`;
      // Its leftover goes while the record still names it, so a daemon that dies in between can finish this.
      void removeLink(up, server.link).then(() => {
        if (e.server === server) e.server = undefined;
        return this.entries.includes(e) ? this.save() : undefined;
      }).catch(report);
    });
    await log.close();
    /** A server that is not on record would be nobody's after this daemon: it ends again, and the launch fails. */
    const record = () => this.save().catch(async error => { await end(server.process, child); throw error; });
    if (child.pid) { e.server = server; await record(); }
    for (const until = Date.now() + START_MS; reason === undefined;) {
      if (await socketAlive(up)) { server.link = await linkAt(up); await record(); return; }
      if (Date.now() > until) { reason = `it did not answer within ${START_MS / 1000} s`; await end(server.process, child); break; }
      await sleep(50);
    }
    const said = readFileSync(file).subarray(from).toString().replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-5).join('\n');
    throw new APIError('CODEX_SERVER_FAILED', `the Codex app-server (${e.bin}) did not start: ${reason}${said ? `\n${said}` : ''}`);
  }

  private recorded({ n, bin, version, home, windows, server }: Entry): Recorded | undefined {
    return server && { n, bin, version, home, ...server.process, up: server.up, link: server.link, windows };
  }
  /** One write at a time: a server can end while another is being recorded. Rejects when the record could not be written: a server
   * must not start then, and what only ends one goes on (`.catch(report)`), because a record of an ended server does no harm. */
  private save(): Promise<void> {
    return this.saving = this.saving.catch(() => {}).then(async () => {
      if (this.unreadable) return;
      const running = this.entries.map(e => this.recorded(e)).filter(r => r !== undefined);
      await writeRecords(this.dir, [...running, ...this.ending.values(), ...this.unclear.values()]).catch(error => {
        if (error?.code === 'CODEX_RECORD_UNREADABLE') this.unreadable = error;
        throw error;
      });
      if (!this.entries.length && !this.unclear.size && !this.closing.size) this.release(false);
    });
  }
  /** A tiny process that only waits for this daemon to end, however it ends, and then runs the reaper. */
  private guard() {
    if (this.guardian) return;
    let id = ''; try { id = String(JSON.parse(readFileSync(join(this.dir, 'daemon.json'), 'utf8')).owner); } catch { /* no lock: used without a daemon */ }
    this.guardian = spawn('/bin/sh', ['-c', 'cat >/dev/null; exec "$@"', 'sh', process.execPath, fileURLToPath(new URL('./codex-reaper.js', import.meta.url)), this.dir, id],
      { cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    this.guardian.on('error', report); this.guardian.stdin!.on('error', () => {});
  }
  /** Lets that process go. With `left` servers it runs the reaper once this daemon is gone; with none it has nothing to do. */
  private release(left: boolean) {
    if (!left) this.guardian?.kill(); // our child, by its handle
    this.guardian?.unref(); this.guardian?.stdin!.destroy(); this.guardian = undefined;
  }

  /** At start-up: takes over the servers that an earlier daemon left, so its TUIs reconnect to the same sessions. */
  async adopt() {
    try { for (const r of await records(this.dir)) this.unclear.set(r.n, r); }
    catch (error) { report(this.unreadable = error as Error); return; }
    if (!this.unclear.size) return;
    this.guard();
    for (const r of [...this.unclear.values()]) await this.settle(r).catch(report);
    await this.save().catch(report);
  }
  /** Decides about a recorded server: one that surely is ours and answers is taken over, one that has ended is cleared away.
   * False: neither is certain, so nothing is done to it. */
  private settle(r: Recorded): Promise<boolean> {
    let decision = this.settling.get(r.n);
    if (!decision) this.settling.set(r.n, decision = this.judge(r).finally(() => { this.settling.delete(r.n); }));
    return decision;
  }
  private async judge(r: Recorded): Promise<boolean> {
    const seen = observe(r);
    if (ended(seen)) {
      await removeLink(r.up, r.link);
      this.unclear.delete(r.n); await this.save().catch(report); return true;
    }
    if (seen !== 'same' || !await serverVersion(r.up).then(() => true, () => false)) return false;
    const entry = { ...this.entry(r, { ...ownServerEnv(), CODEX_HOME: r.home }), windows: r.windows, server: { up: r.up, link: r.link, process: { pid: r.pid, start: r.start } } };
    // Listening first: an entry without its proxy socket would look ready to the next launch.
    try { await this.expose(entry); }
    catch (error) { report(error); await this.codex.unlisten(entry.proxy); return false; }
    this.entries.push(entry); this.unclear.delete(r.n); this.guard(); await this.save().catch(report); return true;
  }

  /** What `agent-link stop` would cut off in these servers, besides the TUIs that are connected. */
  async using(): Promise<string[]> {
    const cut: string[] = [...this.unclear.values()].map(r => `a Codex server (process ${r.pid}) that does not answer`);
    for (const e of this.entries) if (!this.codex.linked(e.proxy)) {
      if (e.starting) cut.push('a Codex server that is starting');
      else if (e.server) { const use = await usage(e.server.up, e.server.process, e.windows); if (use) cut.push(use); }
      else if ((e.windows = still(e.windows)).length) cut.push(count(e.windows.length, 'open Codex window')); // its server died; it will be started again
    }
    return cut;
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
        if (e.server && this.alive(e) && !await empty(e.server.up) && this.alive(e)) continue;
        if (!fresh() && !this.stopped && !this.held) await this.drop(e);
      }
    })().catch(report).finally(() => { this.checked = Date.now(); this.checking = false; });
  }
  private async drop(e: Entry): Promise<void> {
    if (!this.entries.includes(e)) return this.closing.get(e.n);
    const r = this.recorded(e), child = e.server?.child;
    if (r) this.ending.set(e.n, r); // on record until it has surely ended, whatever else is saved meanwhile
    this.entries = this.entries.filter(x => x !== e);
    const done = (async () => {
      await this.codex.unlisten(e.proxy);
      if (!r) return;
      if (!await end(r, child)) this.unclear.set(e.n, r); // it may still run: the record stays
      else if (!child) await removeLink(r.up, r.link); // a child's exit handler does it
    })().finally(() => { this.ending.delete(e.n); this.closing.delete(e.n); });
    this.closing.set(e.n, done); await done; await this.save().catch(report);
  }
  /** The daemon stops. `all`: every server ends (`agent-link stop`). Otherwise one with a window or a loaded thread keeps running
   * for the next daemon, and the reaper ends it if none comes. */
  async close(all = false) {
    this.stopped = true;
    while (this.checking) await sleep(20);
    for (const e of [...this.entries]) {
      await e.starting?.catch(() => {});
      const keep = !all && e.server && this.alive(e) && (this.codex.linked(e.proxy) > 0 || still(e.windows).length > 0 || !await empty(e.server.up));
      if (keep) e.server!.child?.unref(); else await this.drop(e);
    }
    await this.save().catch(report);
    if (!this.entries.length && !this.unclear.size && await records(this.dir).then(list => !list.length, () => false)) await unlink(recordFile(this.dir)).catch(() => {}); // our own, and empty
    this.release(this.entries.length + this.unclear.size > 0);
  }
}
