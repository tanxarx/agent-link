import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { lstat, open, readFile, readlink, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Codex } from './codex.js';
import { admittedRange, codexAdmitted } from './admitted.js';
import { ownServerEnv } from './codex-env.js';
import { APIError } from './errors.js';
import { observe, observeAll, psEnv, readStart, systemProbe } from './identity.js';
import { socketFits } from './ipc.js';
import { acquireLock, type Made } from './lock.js';
import { socketAlive } from './peers.js';
import { RPC } from './rpc.js';
import { version as own } from './version.js';

/* The rule for everything below: agent-link ends or removes only what it can prove is its own, at the moment it acts. What it
 * cannot prove, it leaves alone and says so. Only `end` signals a process and only `removeLink` removes a socket.
 *
 * The proof for a server is its socket path, random and made up by agent-link, on the command line of the server and of any
 * wrapper around it, in the process group that agent-link started. A pid alone would prove nothing later. Whoever ends servers
 * holds the daemon's lock, so no other daemon can be using them. */

/** A Codex window as recorded. The pid alone may belong to another process later; with its start time it is this one. */
type Process = { pid: number; start: string };
/** The socket, or link to one, that a server of ours made. */
type Link = { ino: number; target: string | null };
/** What makes a server the right one for a launch. */
type Which = { bin: string; version: string; home: string };
/** A server that was started, or was about to be: it is on record before it exists. `group`: its process group, once it exists. */
type Server = { up: string; group?: number; link?: Link };
/** What is on disk, so that a later daemon, `agent-link stop` or the reaper can go on. `windows` are the terminals' Codex processes;
 * they may outlive their server, which is then started again for them. Never an environment. */
type Recorded = Which & { n: string; windows: Process[]; server?: Server };
type Entry = Which & { n: string; proxy: string; windows: Process[];
  /** The environment for the next start: the latest launch's. For a server taken over from an earlier daemon, until the next
   * launch, this daemon's own: the first one is not on disk. */
  env: NodeJS.ProcessEnv;
  /** `child`: the handle, while the process that this daemon started runs. `pid`: to show. */
  server?: Server & { child?: ChildProcess; pid?: number; tidying?: Promise<void> };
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
const only = (x: any, ...keys: string[]) => !!x && typeof x === 'object' && Object.keys(x).every(k => keys.includes(k));
const isServer = (x: any): x is Server => only(x, 'up', 'group', 'link') && /^\/.*\/up-[0-9a-f]{12}$/.test(x.up) && (x.group === undefined || (Number.isSafeInteger(x.group) && x.group > 1));
/** Exactly this shape: one with other fields is another version's, and says something that this one would lose. */
const isRecord = (r: any): r is Recorded => only(r, 'n', 'bin', 'version', 'home', 'windows', 'server') && [r.bin, r.version, r.home].every(v => typeof v === 'string') &&
  r.n === nameOf(r) && Array.isArray(r.windows) && r.windows.every(isProcess) && (r.server === undefined || isServer(r.server));
/** The recorded servers. A file that is there and is not such a record throws: it is not ours to replace or remove. */
async function records(dir: string): Promise<Recorded[]> {
  const file = recordFile(dir), there = await lstat(file).catch(error => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (!there) return [];
  const text = there.isFile() ? await readFile(file, 'utf8') : ''; // a failed read is that error, not a verdict on the file
  let list: unknown; try { list = JSON.parse(text).servers; } catch { /* below */ }
  if (Array.isArray(list) && list.every(isRecord)) return list;
  throw new APIError('CODEX_RECORD_UNREADABLE', `${file} is not a record of Codex servers that this agent-link can read, so it was left alone; look at what it is before removing it`);
}
async function writeRecords(dir: string, servers: Recorded[]) {
  const file = recordFile(dir), temporary = `${file}.${randomBytes(6).toString('hex')}`;
  await writeFile(temporary, JSON.stringify({ servers }), { mode: 0o600, flag: 'wx' }); // a new file, never somebody else's
  // Right before the replacement: throws rather than replace a file that is not ours, also one that was put there just now.
  try { await records(dir); await rename(temporary, file); } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}
const ended = (seen: string) => seen === 'absent' || seen === 'different';
const gone = (p: Process) => ended(observe(p));
/** The ones that still run, or may. */
const still = (list: Process[]) => { const seen = list.length ? observeAll(list) : []; return list.filter((_, i) => !ended(seen[i])); };

/** The processes of a server, right now: started to listen at its path, and in its group if that is on record. undefined: nobody
 * can tell, because `ps` failed, because processes of several groups name the path, or because something still answers there and no process
 * can be shown for it. */
export async function serverProcesses({ up, group }: Server): Promise<number[] | undefined> {
  // `ps` prints some characters of a path in its own way (an accent, for example); everything else has to be the same.
  const path = [...up].map(c => /[\x20-\x7e]/.test(c) ? c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '\\S+?').join('');
  const listens = new RegExp(`^\\s*(\\d+)\\s+(\\d+)\\s.* app-server --listen[ =]unix://${path}( |$)`), found: number[] = [], groups = new Set<string>();
  try {
    for (const line of execFileSync('ps', ['-axww', '-o', 'pid=,pgid=,command='], { encoding: 'utf8', env: psEnv(), timeout: 10_000, maxBuffer: 1 << 26 }).split('\n')) {
      const m = listens.exec(line); if (m && (group === undefined || Number(m[2]) === group)) { found.push(Number(m[1])); groups.add(m[2]!); }
    }
  } catch { return undefined; }
  if (groups.size > 1) return undefined; // only when no group is on record: one of these is somebody else's
  return found.length || !await socketAlive(up) ? found : undefined;
}
/** Not running, for certain. */
const over = async (server: Server) => (await serverProcesses(server))?.length === 0;
/** Ends one server: each of its processes, one by one, never a group. Codex closes cleanly on SIGTERM. Only a child of this
 * process is killed when it does not, through its handle, which cannot mean another process. True: nothing of that server runs
 * any more. False: something does, or nobody can tell, and it was left alone. */
async function end(server: Server, child?: ChildProcess): Promise<boolean> {
  const wait = async (ms: number) => { for (const until = Date.now() + ms; Date.now() < until; await sleep(100)) if (await over(server)) return true; return over(server); };
  for (const pid of await serverProcesses(server) ?? []) try { process.kill(pid, 'SIGTERM'); } catch { /* it ended just now */ }
  if (await wait(5000)) return true;
  if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  return wait(1000);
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
  if (link && now?.ino === link.ino && now.target === link.target) await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error; }); // gone meanwhile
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
async function usage({ windows, server }: Pick<Recorded, 'windows' | 'server'>): Promise<string | undefined> {
  const open = still(windows).length;
  if (open) return count(open, 'open Codex window');
  if (!server || await over(server)) return;
  try { const { working } = await threads(server.up); return working ? `${count(working, 'running Codex turn')} without a window` : undefined; }
  catch { const pids = await serverProcesses(server); return pids?.length === 0 ? undefined : `a Codex server${pids ? ` (process ${pids[0]})` : ''} that does not answer`; }
}

/** The id in the lock record of the daemon that runs here, if one does. */
async function daemonHere(dir: string): Promise<string | undefined> {
  try { const { pid, start, owner } = JSON.parse(await readFile(join(dir, 'daemon.json'), 'utf8')); return gone({ pid, start }) ? undefined : String(owner); }
  catch { return undefined; }
}
/** Ends recorded servers. Only under the daemon's lock, held by a daemon or by `underLock`. With `forget`, open windows go off the
 * record too. Returns what was left alone. */
async function retire(dir: string, list: Recorded[], forget = false): Promise<Recorded[]> {
  const kept: Recorded[] = [];
  for (const r of list) {
    if (r.server && !await end(r.server)) { kept.push(r); continue; }
    if (r.server) await removeLink(r.server.up, r.server.link);
    const windows = forget ? [] : still(r.windows), { server: _, ...rest } = r;
    const others = (await records(dir)).filter(x => x.n !== r.n || x.server?.up !== r.server?.up);
    await writeRecords(dir, windows.length ? [...others, { ...rest, windows }] : others);
  }
  return kept;
}
/** Does something in a daemon's place: while it lasts, no daemon can start here. */
async function underLock<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const lock = await acquireLock(dir);
  try { return await work(); } finally { await lock.release(); }
}
/** Ends the recorded servers that nobody uses. A daemon does it under the lock it holds (`mine`). Anybody else takes the lock only to
 * end one, and looks again once it has it. False: none is left that runs. */
async function sweep(dir: string, mine: boolean): Promise<boolean> {
  const used = async (r: Recorded) => !await over(r.server!) && (still(r.windows).length > 0 || !await empty(r.server!.up));
  let left = false;
  for (const r of await records(dir)) if (r.server) {
    if (await used(r)) { left = true; continue; }
    const finish = async () => {
      const now = (await records(dir)).find(x => x.n === r.n && x.server?.up === r.server!.up);
      return !!now && (await used(now) || (await retire(dir, [now])).length > 0);
    };
    if (await (mine ? finish() : underLock(dir, finish))) left = true;
  }
  return left;
}
/** `agent-link stop` once no daemon runs. `using`: what it would cut off; then, without `force`, nothing was ended. `kept`: what was
 * left alone. */
export async function stopLeft(dir: string, force: boolean): Promise<{ using: string[]; ended: number; kept: string[] }> {
  if (!(await records(dir)).length) return { using: [], ended: 0, kept: [] };
  return underLock(dir, async () => {
    const list = await records(dir), running: Recorded[] = [], using: string[] = [];
    for (const r of list) { if (r.server && !await over(r.server)) running.push(r); const cut = await usage(r); if (cut) using.push(cut); }
    if (using.length && !force) return { using, ended: 0, kept: [] };
    const kept = (await retire(dir, list, true)).filter(r => running.includes(r));
    return { using, ended: running.length - kept.length, kept: kept.map(r => `the Codex server at ${r.server!.up}: it did not end, or it could not be identified for certain`) };
  });
}
/** After the daemon with the lock id `from` ended, however it ended: ends each server it left once its windows are closed and
 * Codex has unloaded its sessions, unless a new daemon runs, which cares for them itself. */
export async function reap(dir: string, from: string, every = CHECK_MS) {
  for (;;) {
    if (!(await records(dir)).some(r => r.server)) return;
    const here = await daemonHere(dir);
    if (here !== undefined && here !== from) return;
    if (here === from) { await sleep(200); continue; } // it let go of its pipe a moment before its lock
    // What fails now (a full disk, a daemon that takes the lock first) is looked at again.
    if (!await sweep(dir, false).catch(error => { report(error); return true; })) return;
    await sleep(every);
  }
}

/** The Codex app-servers that agent-link owns, for `agent-link codex`. One per Codex program, version and CODEX_HOME, shared
 * by all terminals that match, each behind its own proxy socket. Started by the first launch, ended once its windows are
 * closed and Codex has unloaded every thread. Codex's own background server is never involved. With Codex turned off (no `codex`)
 * it starts nothing, and only ends what an earlier daemon left. */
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
  constructor(readonly dir: string, readonly tools: string, readonly codex: Codex | undefined, readonly recordSocket: (path: string, made: Made) => Promise<void>,
    readonly keep = KEEP_MS) {}

  /** How the record is written; a test puts a full disk here. */
  persist = writeRecords;
  private linked(e: Entry) { return this.codex?.linked(e.proxy) ?? 0; }

  list() { return this.entries.map(e => ({ version: e.version, home: e.home, pid: e.server?.pid ?? null, linked: this.linked(e) })); }

  /** `{ bin, version, home, env, pid }` from the launcher -> `{ proxy }`, the socket to connect the TUI to. `pid`: the launcher, which
   * becomes the TUI, so the daemon knows its window. */
  async open(request: any): Promise<{ proxy: string }> {
    const { bin, version, home, env, pid } = request, which: Which = { bin, version, home };
    if ([bin, version, home].some(v => typeof v !== 'string' || !v) || !env || typeof env !== 'object' || !Number.isSafeInteger(pid))
      throw new APIError('INVALID_ARGUMENT', 'codex.serve requires bin, version, home, env and pid');
    if (!this.codex) throw new APIError('CODEX_DISABLED', 'Codex is turned off in config.json');
    if (!codexAdmitted(version, this.codex.admitted))
      throw new APIError('UNTESTED_VERSION', `Codex ${version} is outside the tested ${admittedRange(this.codex.admitted)} range`);
    if (this.unreadable) throw this.unreadable;
    const n = nameOf(which), window = await this.window(pid);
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
      if (!await this.settle(doubt)) throw new APIError('CODEX_SERVER_UNCLEAR', `the Codex server recorded for ${version} does not answer, and it may still be working, so it was left alone; try again, or cut it off with agent-link stop --force`);
    }
    if (!entry) {
      entry = this.entry(which, env);
      this.entries.push(entry); // before the next await: a second launch at the same moment shares it
      entry.starting = this.expose(entry);
    }
    if (window && !entry.windows.some(w => w.pid === window.pid && w.start === window.start)) entry.windows.push(window);
    entry.env = env; entry.used = Date.now(); entry.failed = undefined;
    try { await entry.starting; await this.ready(entry); }
    catch (error) { if (!this.linked(entry) && !await this.alive(entry)) await this.drop(entry); throw error; }
    entry.used = Date.now(); await this.save();
    return { proxy: entry.proxy };
  }
  /** The launcher, which becomes the window. One that runs and cannot be identified would be missing from what is in use. */
  private async window(pid: number): Promise<Process | undefined> {
    for (let i = 0; i < 5; i++, await sleep(100)) {
      const start = readStart(pid);
      if (start) return { pid, start };
      if (systemProbe.presence(pid) === 'absent') return;
    }
    throw new APIError('WINDOW_UNKNOWN', `could not read when process ${pid} started (ps failed), so this window could not be recorded; try again`);
  }
  private entry({ bin, version, home }: Which, env: NodeJS.ProcessEnv): Entry {
    const n = nameOf({ bin, version, home });
    return { n, bin, version, home, env, proxy: join(this.dir, `cx-${n}`), windows: [], used: Date.now() };
  }
  private async expose(entry: Entry) {
    try {
      socketFits(entry.proxy);
      await this.recordSocket(entry.proxy, await this.codex!.listen(entry.proxy, async () => { await this.ready(entry); return entry.server!.up; }));
    } finally { entry.starting = undefined; }
  }
  private async alive({ server }: Entry) {
    if (!server) return false;
    return server.child ? true : !await over(server);
  }
  /** Resolves once the server accepts connections. A TUI that reconnects after a crash comes through here too. */
  private async ready(e: Entry): Promise<void> {
    if (!e.starting && await this.alive(e)) return;
    if (!e.starting) {
      if (e.failed && Date.now() - e.failed < 3000) throw new Error('the Codex server did not start');
      e.starting = this.start(e).catch(error => { e.failed = Date.now(); throw error; }).finally(() => { e.starting = undefined; });
    }
    await e.starting;
  }
  private async start(e: Entry) {
    // A path that nothing has used, so nothing has to be removed for it. TUIs only know the proxy's.
    let up: string; do up = join(this.dir, `up-${randomBytes(6).toString('hex')}`); while (await lstat(up).then(() => true, () => false));
    socketFits(up);
    const file = join(this.dir, 'codex-server.log'), log = await open(file, 'a', 0o600), from = (await stat(file)).size;
    // On record before it exists: whenever this daemon dies, what it was starting can be found by its path. Without that, no start.
    const server: NonNullable<Entry['server']> = { up }, forget = () => { if (e.server === server) e.server = undefined; };
    e.server = server; this.guard();
    try { await this.save(); } catch (error) { forget(); await log.close(); throw error; }
    const set = (key: string, value: unknown) => ['-c', `mcp_servers.agent-link.${key}=${JSON.stringify(value)}`];
    // agent-link's tools come with the server, not from the user's config.toml. Nothing is pre-approved: Codex asks before
    // it uses one, as for any other server, and no approval, sandbox or hook setting is passed.
    const child = server.child = spawn(e.bin, ['app-server', '--listen', `unix://${up}`, ...set('command', process.execPath),
      ...set('args', [fileURLToPath(new URL('./mcp.js', import.meta.url))]),
      ...set('env.AGENT_LINK_STATE', this.dir), ...set('env.AGENT_LINK_SOCKET', this.tools)],
    { cwd: homedir(), env: e.env, detached: true, stdio: ['ignore', log.fd, log.fd] });
    let reason: string | undefined;
    child.once('error', error => { reason = String(error); if (child.pid === undefined) { forget(); this.save().catch(report); } });
    child.once('exit', (code, signal) => {
      server.child = undefined;
      server.tidying = (async () => {
        if (!await over(server)) return; // a wrapper ended, and its Codex did not
        reason ??= `it ended with ${signal ?? `status ${code}`}`;
        // Its leftover goes while the record still names it, so a daemon that dies in between can finish this.
        await removeLink(up, server.link); forget();
        if (this.entries.includes(e)) await this.save();
      })().catch(report);
    });
    await log.close();
    if (child.pid) { server.pid = server.group = child.pid; await this.save().catch(report); } // detached: it leads its own group
    for (const until = Date.now() + START_MS; reason === undefined;) {
      if (await socketAlive(up)) { server.link = await linkAt(up); await this.save().catch(report); return; }
      if (Date.now() > until) { reason = `it did not answer within ${START_MS / 1000} s`; await end(server, child); break; }
      await sleep(50);
    }
    const said = readFileSync(file).subarray(from).toString().replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-5).join('\n');
    throw new APIError('CODEX_SERVER_FAILED', `the Codex app-server (${e.bin}) did not start: ${reason}${said ? `\n${said}` : ''}`);
  }

  private recorded({ n, bin, version, home, windows, server }: Entry): Recorded {
    return { n, bin, version, home, windows, ...(server ? { server: { up: server.up, group: server.group, link: server.link } } : {}) };
  }
  /** One write at a time: a server can end while another is being recorded. Rejects when the record could not be written: no
   * server starts then. What only ends one goes on (`.catch(report)`): a record of an ended server does no harm. */
  private save(): Promise<void> {
    return this.saving = this.saving.catch(() => {}).then(async () => {
      if (!this.codex) return; // then the records on disk are the only ones, and `sweep` keeps them
      if (this.unreadable) throw this.unreadable;
      const mine = this.entries.map(e => this.recorded(e)).filter(r => r.server || r.windows.length);
      await this.persist(this.dir, [...mine, ...this.ending.values(), ...[...this.unclear.values()].filter(r => !mine.some(m => m.n === r.n))]).catch(error => {
        if (error?.code === 'CODEX_RECORD_UNREADABLE') this.unreadable = error;
        throw error;
      });
      if (!this.entries.length && !this.unclear.size && !this.closing.size) this.release(false);
    });
  }
  /** This daemon's id in its lock record. */
  private me(): string { try { return String(JSON.parse(readFileSync(join(this.dir, 'daemon.json'), 'utf8')).owner); } catch { return ''; } }
  /** A tiny process that only waits for this daemon to end, however it ends, and then runs the reaper. */
  private guard() {
    if (this.guardian) return;
    const id = this.me();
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
    if (this.codex) for (const r of [...this.unclear.values()]) await this.settle(r).catch(report);
    await this.save().catch(report);
  }
  /** Decides about a record. A server that surely is ours and answers is taken over. For one that has ended, its open windows get
   * their proxy back, and the server starts again when one reconnects; without windows the record goes. False: nobody can tell
   * whether it runs, or it does not answer, so nothing is done to it. */
  private settle(r: Recorded): Promise<boolean> {
    let decision = this.settling.get(r.n);
    if (!decision) this.settling.set(r.n, decision = this.judge(r).finally(() => { this.settling.delete(r.n); }));
    return decision;
  }
  private async judge(r: Recorded): Promise<boolean> {
    const pids = r.server ? await serverProcesses(r.server) : [], windows = still(r.windows);
    if (!pids || (pids.length && !await serverVersion(r.server!.up).then(() => true, () => false))) return false;
    if (!pids.length && r.server) await removeLink(r.server.up, r.server.link);
    if (!pids.length && !windows.length) { this.unclear.delete(r.n); await this.save().catch(report); return true; }
    const entry: Entry = { ...this.entry(r, { ...ownServerEnv(), CODEX_HOME: r.home }), windows };
    if (pids.length) entry.server = { ...r.server!, pid: pids[0], link: r.server!.link ?? await linkAt(r.server!.up) };
    // One of ours before anybody can reach its proxy, so that a server started through it is on record. Until the proxy listens,
    // a launch waits (`starting`); if it cannot, this goes back to being unclear.
    this.entries.push(entry); entry.starting = this.expose(entry);
    try { await entry.starting; }
    catch (error) { report(error); this.entries = this.entries.filter(x => x !== entry); await this.codex!.unlisten(entry.proxy); return false; }
    this.unclear.delete(r.n); this.guard(); await this.save().catch(report); return true;
  }

  /** What `agent-link stop` would cut off in these servers, besides the TUIs that are connected. */
  async using(): Promise<string[]> {
    const cut: string[] = [];
    for (const r of this.codex ? this.unclear.values() : await records(this.dir)) { const use = await usage(r); if (use) cut.push(use); }
    for (const e of this.entries) if (!this.linked(e)) {
      const use = e.starting ? 'a Codex server that is starting' : await usage(e);
      if (use) cut.push(use);
    }
    return cut;
  }
  /** From the daemon's step: ends each server that nobody uses. */
  step() {
    if (this.checking || this.stopped || this.held || Date.now() - this.checked < Math.min(CHECK_MS, this.keep)) return;
    this.checking = true;
    void (async () => {
      if (!this.codex) { // only what an earlier daemon left
        if (this.unclear.size && !await sweep(this.dir, true)) { this.unclear.clear(); this.release(false); }
        return;
      }
      for (const r of [...this.unclear.values()]) await this.settle(r);
      for (const e of [...this.entries]) {
        const fresh = () => { if (this.linked(e) || e.starting) e.used = Date.now(); return Date.now() - e.used < this.keep; };
        if (fresh() || (e.windows = still(e.windows)).length) continue;
        if (e.server && await this.alive(e) && !await empty(e.server.up) && await this.alive(e)) continue;
        if (!fresh() && !this.stopped && !this.held) await this.drop(e);
      }
    })().catch(report).finally(() => { this.checked = Date.now(); this.checking = false; });
  }
  private async drop(e: Entry): Promise<void> {
    if (!this.entries.includes(e)) return this.closing.get(e.n);
    const { server } = e, r = this.recorded(e);
    if (server) this.ending.set(e.n, r); // on record until it has surely ended, whatever else is saved meanwhile
    this.entries = this.entries.filter(x => x !== e);
    const done = (async () => {
      await this.codex!.unlisten(e.proxy);
      if (!server) return;
      if (!await end(server, server.child)) this.unclear.set(e.n, r); // it may still run: the record stays
      else { await server.tidying; await removeLink(server.up, server.link); }
    })().catch(report).finally(() => { this.ending.delete(e.n); this.closing.delete(e.n); });
    this.closing.set(e.n, done); await done; await this.save().catch(report);
  }
  /** The daemon stops. `all`: every server ends (`agent-link stop`). Otherwise one with a window or a loaded thread keeps running
   * for the next daemon, and the reaper ends it if none comes. */
  async close(all = false) {
    this.stopped = true;
    while (this.checking) await sleep(20);
    for (const e of [...this.entries]) {
      await e.starting?.catch(() => {});
      const used = () => this.linked(e) > 0 || still(e.windows).length > 0;
      if (!all && (used() || (e.server && await this.alive(e) && !await empty(e.server.up)))) e.server?.child?.unref(); else await this.drop(e);
    }
    await this.save().catch(report);
    if (await records(this.dir).then(list => !list.length, () => false)) await unlink(recordFile(this.dir)).catch(() => {}); // our own, and empty
    this.release([...this.entries, ...this.unclear.values()].some(x => x.server));
  }
}
