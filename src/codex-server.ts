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
import { observe, readStart } from './identity.js';
import { call, socketFits } from './ipc.js';
import { socketAlive } from './peers.js';
import { RPC } from './rpc.js';
import { version as own } from './version.js';

/** What is on disk about a running server, so that a later daemon, `agent-link stop` or the reaper can find it. Never its
 * environment. `n` names its sockets. */
type Record_ = { n: string; bin: string; version: string; home: string; pid: number; start: string };
type Entry = { n: string; bin: string; version: string; home: string; up: string; proxy: string;
  /** The environment for the next start: the latest launch's. A server taken over from an earlier daemon has none. */
  env?: NodeJS.ProcessEnv; pid?: number; start?: string; child?: ChildProcess;
  /** A server was started at `up` before, so what it left there is agent-link's to remove. */
  known?: boolean; starting?: Promise<void>; failed?: number; used: number };

/** From what makes a server the right one, never a free number: a TUI that reconnects by path after everything was restarted
 * must not reach a server of another account or version. As long as `codex.sock`, so it fits where that fits. */
const nameOf = (of: { bin: string; version: string; home: string }) => createHash('sha256').update(JSON.stringify([of.bin, of.version, of.home])).digest('hex').slice(0, 7);
const recordFile = (dir: string) => join(dir, 'codex-servers.json');
const upstream = (dir: string, n: string) => join(dir, `up-${n}`);
/** After a launch or a closed TUI, how long an unused server is kept at least. */
const KEEP_MS = 15_000, CHECK_MS = 5000, START_MS = 20_000;

async function records(dir: string): Promise<Record_[]> {
  try {
    const list = JSON.parse(await readFile(recordFile(dir), 'utf8')).servers;
    return Array.isArray(list) ? list.filter(r => /^[0-9a-f]{7}$/.test(r?.n) && Number.isSafeInteger(r.pid) && typeof r.start === 'string') : [];
  } catch { return []; }
}
async function writeRecords(dir: string, servers: Record_[]) {
  const file = recordFile(dir), temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ servers }), { mode: 0o600 }); await rename(temporary, file);
}
const gone = (r: { pid: number; start: string }) => ['absent', 'different'].includes(observe(r));
/** Ends one server and what it started in its process group (its own background jobs outlive it otherwise). Only while the
 * pid is still the process that was started. Codex closes cleanly on SIGTERM. */
async function end(r: { pid: number; start: string }, child?: ChildProcess) {
  const over = () => child ? child.exitCode !== null || child.signalCode !== null : gone(r);
  if (!over() && (child || observe(r) === 'same')) {
    try { process.kill(r.pid, 'SIGTERM'); } catch { /* gone */ }
    for (let i = 0; i < 100 && !over(); i++) await sleep(50);
  }
  if (child || gone(r) || observe(r) === 'same') try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is empty */ }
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
/** Asks a Codex app-server which threads it holds. Codex unloads one about a minute after its last TUI left, never while a
 * turn runs. */
async function threads(socket: string): Promise<{ loaded: number; working: number }> {
  const rpc = await RPC.websocket(socket);
  try {
    await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version: own }, capabilities: { experimentalApi: true } }, 5000);
    rpc.notify('initialized');
    const { data } = await rpc.call('thread/loaded/list', {}, 5000);
    let working = 0;
    for (const threadId of data) if ((await rpc.call('thread/read', { threadId }, 5000)).thread?.status?.type === 'active') working++;
    return { loaded: data.length, working };
  } finally { rpc.close(); }
}
/** The version of the Codex app-server behind a socket. Throws when nothing answers there. */
export async function serverVersion(socket: string): Promise<string | undefined> {
  const rpc = await RPC.websocket(socket);
  try {
    const { userAgent } = await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version: own }, capabilities: { experimentalApi: true } }, 5000);
    return /^[^/]+\/(\d+\.\d+\.\d+\S*)/.exec(userAgent ?? '')?.[1];
  } finally { rpc.close(); }
}

async function daemonRecord(dir: string): Promise<any> {
  try { return JSON.parse(await readFile(join(dir, 'daemon.json'), 'utf8')); } catch { return undefined; }
}
/** What `agent-link stop` would interrupt. Not being able to tell counts as in use. */
export async function inUse(dir: string): Promise<string[]> {
  const daemon = await daemonRecord(dir), using: string[] = [];
  if (daemon && !gone({ pid: daemon.pid, start: daemon.start })) {
    // The daemon's own record says where it listens; a socket setting in this shell may be about another one.
    const tools = daemon.sockets?.[0]?.path;
    try {
      const status = await call(tools, { method: 'status' }), open = (await call(tools, { method: 'list' })).filter((e: any) => e.harness === 'codex' || e.harness === 'grok');
      for (const e of open) using.push(`${e.name} in ${e.cwd}`);
      const waiting = (status.codex_linked ?? 0) - open.filter((e: any) => e.harness === 'codex').length;
      if (waiting > 0) using.push(`${waiting} open Codex window${waiting > 1 ? 's' : ''} without a session yet`);
    } catch (error) { return [`the daemon (process ${daemon.pid}), which does not say what it is doing: ${error instanceof Error ? error.message : String(error)}`]; }
  }
  for (const r of await records(dir)) if (!gone(r)) {
    const working = await threads(upstream(dir, r.n)).then(t => t.working, () => undefined);
    if (working === undefined) using.push(`a Codex server (process ${r.pid}) that does not answer`);
    else if (working && !using.length) using.push(`${working} running Codex turn${working > 1 ? 's' : ''} without a window`);
  }
  return using;
}
/** `agent-link stop`: the servers a stopped daemon left running. */
export async function stopServers(dir: string): Promise<number> {
  const running = (await records(dir)).filter(r => observe(r) === 'same');
  for (const r of running) { await end(r); await clear(upstream(dir, r.n)).catch(() => {}); }
  await unlink(recordFile(dir)).catch(() => {});
  return running.length;
}
/** After a daemon ended, however it ended: stops each server it left once Codex has unloaded its sessions, unless a new
 * daemon has taken over. Without a daemon no TUI is connected, so nothing is taken from anybody. */
export async function reap(dir: string, every = CHECK_MS) {
  const daemonRuns = async () => { const d = await daemonRecord(dir); return !!d && !gone({ pid: d.pid, start: d.start }); };
  for (;; await sleep(every)) {
    const left = await records(dir);
    if (!left.length || await daemonRuns()) return;
    for (const r of left) {
      const seen = observe(r);
      if (seen === 'unknown' || (seen === 'same' && (await threads(upstream(dir, r.n)).catch(() => ({ loaded: 1 }))).loaded)) continue;
      if (await daemonRuns()) return;
      if (seen === 'same') await end(r);
      await clear(upstream(dir, r.n)).catch(() => {});
      await writeRecords(dir, (await records(dir)).filter(x => x.n !== r.n));
    }
  }
}

/** The Codex app-servers that agent-link owns, for `agent-link codex`. One per Codex program, version and CODEX_HOME, shared
 * by all terminals that match, each behind its own proxy socket. Started by the first launch, stopped once no TUI is
 * connected and Codex has unloaded every thread. Codex's own background server is never involved. */
export class CodexServers {
  private entries: Entry[] = [];
  /** Servers that are ending: a launch waits for them. */
  private closing = new Map<string, Promise<void>>();
  /** Recorded servers that could not be judged, or run without answering. Left alone, kept on record and looked at again. */
  private unclear = new Map<string, Record_>();
  private reaper?: ChildProcess;
  private checked = 0; private checking = false; private stopped = false;
  constructor(readonly dir: string, readonly tools: string, readonly codex: Codex, readonly recordSocket: (path: string) => Promise<void>,
    readonly keep = KEEP_MS) {}

  list() { return this.entries.map(e => ({ version: e.version, home: e.home, pid: e.pid ?? null, linked: this.codex.linked(e.proxy) })); }

  /** `{ bin, version, home, env }` from the launcher -> the proxy socket to connect the TUI to. */
  async open(request: any): Promise<{ proxy: string; version: string; pid: number }> {
    const { bin, version, home, env } = request;
    if ([bin, version, home].some(v => typeof v !== 'string' || !v) || !env || typeof env !== 'object')
      throw new APIError('INVALID_ARGUMENT', 'codex.serve requires bin, version, home and env');
    if (!codexAdmitted(version, this.codex.admitted))
      throw new APIError('UNTESTED_VERSION', `Codex ${version} is outside the tested ${admittedRange(this.codex.admitted)} range`);
    if (this.stopped) throw new APIError('STOPPING', 'the daemon is stopping');
    let entry = this.entries.find(e => e.bin === bin && e.version === version && e.home === home);
    if (!entry) {
      const n = nameOf({ bin, version, home });
      const doubt = this.unclear.get(n);
      if (doubt && !await this.settle(doubt)) throw new APIError('CODEX_SERVER_UNCLEAR', `the Codex server recorded for ${version} (process ${doubt.pid}) does not answer, and it may still be working, so it was left alone; try again, or end it yourself`);
      if (doubt) return this.open(request);
      if (this.closing.has(n)) { await this.closing.get(n); return this.open(request); }
      entry = this.entry({ bin, version, home });
      this.entries.push(entry); // before the first await: a second launch at the same moment shares it
      entry.starting = this.expose(entry);
    }
    entry.env = env; entry.used = Date.now(); entry.failed = undefined;
    try {
      await entry.starting; await this.ready(entry);
      await serverVersion(entry.up).catch(error => { throw new APIError('CODEX_SERVER_FAILED', `the running Codex server (process ${entry.pid}) does not answer: ${error instanceof Error ? error.message : String(error)}`); });
    } catch (error) {
      // One that runs but does not answer may still be working: it stays.
      if (!this.codex.linked(entry.proxy) && !this.alive(entry)) await this.drop(entry);
      throw error;
    }
    entry.used = Date.now();
    return { proxy: entry.proxy, version, pid: entry.pid! };
  }
  private entry({ bin, version, home }: { bin: string; version: string; home: string }): Entry {
    const n = nameOf({ bin, version, home });
    return { n, bin, version, home, up: upstream(this.dir, n), proxy: join(this.dir, `cx-${n}`), used: Date.now() };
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
    return e.pid !== undefined && !gone({ pid: e.pid, start: e.start! });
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
    if (e.known) await clear(e.up);
    else if (await lstat(e.up).then(() => true, () => false)) throw new APIError('SOCKET_IN_USE', `${e.up} exists, and no record says that agent-link made it; look at what it is before removing it`);
    e.known = true; this.guard();
    const file = join(this.dir, 'codex-server.log'), log = await open(file, 'a', 0o600), from = (await stat(file)).size;
    const set = (key: string, value: unknown) => ['-c', `mcp_servers.agent-link.${key}=${JSON.stringify(value)}`];
    // agent-link's tools come with the server, not from the user's config.toml. Nothing is pre-approved: Codex asks before
    // it uses one, as for any other server, and no approval, sandbox or hook setting is passed.
    const child = spawn(e.bin, ['app-server', '--listen', `unix://${e.up}`, ...set('command', process.execPath),
      ...set('args', [fileURLToPath(new URL('./mcp.js', import.meta.url))]),
      ...set('env.AGENT_LINK_STATE', this.dir), ...set('env.AGENT_LINK_SOCKET', this.tools)],
    { cwd: homedir(), env: e.env, detached: true, stdio: ['ignore', log.fd, log.fd] });
    await log.close();
    const failure = new Promise<string>(resolve => {
      child.once('error', error => resolve(String(error)));
      child.once('exit', (code, signal) => resolve(`it ended with ${signal ?? `status ${code}`}`));
    });
    e.child = child; e.pid = child.pid; e.start = child.pid ? readStart(child.pid) : undefined;
    child.once('exit', () => { if (e.child === child) { e.child = undefined; e.pid = undefined; if (this.entries.includes(e)) this.save().catch(error => console.error(String(error))); } });
    await this.save();
    let reason: string | undefined; void failure.then(r => { reason = r; });
    for (const until = Date.now() + START_MS; ;) {
      if (reason === undefined && await socketAlive(e.up)) return;
      if (reason !== undefined || Date.now() > until) break;
      await sleep(50);
    }
    if (reason === undefined && child.pid) { reason = `it did not answer within ${START_MS / 1000} s`; await end({ pid: child.pid, start: e.start ?? '' }, child); }
    const said = readFileSync(file).subarray(from).toString().replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-5).join('\n');
    throw new APIError('CODEX_SERVER_FAILED', `the Codex app-server (${e.bin}) did not start: ${reason}${said ? `\n${said}` : ''}`);
  }
  /** One write at a time: a server can end while another is being recorded. */
  private save(): Promise<void> { return this.saving = this.saving.catch(() => {}).then(() => this.write()); }
  private saving: Promise<void> = Promise.resolve();
  private write() {
    const running = this.entries.filter(e => e.pid !== undefined && e.start).map(({ n, bin, version, home, pid, start }) => ({ n, bin, version, home, pid: pid!, start: start! }));
    if (!running.length && !this.unclear.size && !this.entries.length) this.release();
    return writeRecords(this.dir, [...running, ...this.unclear.values()]);
  }
  /** A tiny process that only waits for this daemon to end, however it ends, and then runs the reaper. */
  private guard() {
    if (this.reaper) return;
    this.reaper = spawn('/bin/sh', ['-c', 'cat >/dev/null; exec "$@"', 'sh', process.execPath, fileURLToPath(new URL('./codex-reaper.js', import.meta.url)), this.dir],
      { cwd: '/', detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    this.reaper.on('error', error => console.error(String(error))); this.reaper.stdin!.on('error', () => {});
  }
  /** Lets that process go: it finds a running daemon, or cares for what is left, and ends. */
  private release() { this.reaper?.unref(); this.reaper?.stdin!.destroy(); this.reaper = undefined; }
  /** At start-up: takes over the servers that an earlier daemon left, so its TUIs reconnect to the same sessions. */
  async adopt() {
    for (const r of await records(this.dir)) this.unclear.set(r.n, r);
    for (const r of [...this.unclear.values()]) await this.settle(r);
    if (this.unclear.size) this.guard();
    await this.save();
  }
  /** Decides about a recorded server: one that answers is taken over, one that has ended is cleared away. False: neither is
   * certain, so nothing is done to it. */
  private async settle(r: Record_): Promise<boolean> {
    const entry = this.entry(r); entry.pid = r.pid; entry.start = r.start; entry.known = true;
    if (gone(r)) await clear(entry.up).catch(error => console.error(String(error)));
    else if (await serverVersion(entry.up).then(() => true, () => false)) {
      if (!this.unclear.delete(r.n)) return true; // another call was first
      this.entries.push(entry); entry.starting = this.expose(entry); await entry.starting; this.guard(); await this.save(); return true;
    } else return false;
    this.unclear.delete(r.n); await this.save(); return true;
  }
  /** Whether Codex still has a thread in memory. No answer counts as yes. */
  private async loaded(e: Entry): Promise<boolean> {
    try { return (await threads(e.up)).loaded > 0; } catch { return this.alive(e); }
  }
  /** From the daemon's step: stops each server that nobody uses. */
  step() {
    if (this.checking || this.stopped || Date.now() - this.checked < Math.min(CHECK_MS, this.keep)) return;
    this.checking = true;
    void (async () => {
      for (const r of [...this.unclear.values()]) await this.settle(r);
      for (const e of [...this.entries]) {
        const unused = () => { if (this.codex.linked(e.proxy) || e.starting) e.used = Date.now(); return Date.now() - e.used >= this.keep; };
        if (unused() && !(await this.loaded(e)) && unused() && !this.stopped) await this.drop(e);
      }
    })().catch(error => console.error(String(error))).finally(() => { this.checked = Date.now(); this.checking = false; });
  }
  private async drop(e: Entry) {
    if (!this.entries.includes(e)) return this.closing.get(e.n);
    this.entries = this.entries.filter(x => x !== e);
    const done = (async () => {
      await this.codex.unlisten(e.proxy);
      const ended = e.pid !== undefined; // a server of ours was here, so its socket file is ours too
      if (ended && this.alive(e)) await end({ pid: e.pid!, start: e.start ?? '' }, e.child);
      if (ended) await clear(e.up).catch(error => console.error(String(error)));
      await this.save();
    })().finally(() => { this.closing.delete(e.n); });
    this.closing.set(e.n, done); await done;
  }
  /** The daemon stops. A server with a TUI or a loaded thread keeps running for the next daemon; the others end. */
  async close() {
    this.stopped = true;
    while (this.checking) await sleep(20);
    for (const e of [...this.entries]) {
      await e.starting?.catch(() => {});
      if (this.codex.linked(e.proxy) || await this.loaded(e)) e.child?.unref(); else await this.drop(e);
    }
    await this.save();
    if (!this.entries.length && !this.unclear.size) await unlink(recordFile(this.dir)).catch(() => {});
    this.release();
  }
}
