import { spawn, type ChildProcess } from 'node:child_process';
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
import { socketFits } from './ipc.js';
import { socketAlive } from './peers.js';
import { RPC } from './rpc.js';
import { version as own } from './version.js';

/** What is on disk about a running server, so that a later daemon or `agent-link stop` can find it. Never its environment. */
type Record_ = { n: number; bin: string; version: string; home: string; pid: number; start: string };
type Entry = { n: number; bin: string; version: string; home: string; up: string; proxy: string;
  /** The environment for the next start: the latest launch's. A server taken over from an earlier daemon has none. */
  env?: NodeJS.ProcessEnv; pid?: number; start?: string; child?: ChildProcess;
  starting?: Promise<void>; failed?: number; used: number };

const recordFile = (dir: string) => join(dir, 'codex-servers.json');
const upstream = (dir: string, n: number) => join(dir, `up-${n}.sock`);
/** After a launch or a closed TUI, how long an unused server is kept at least. */
const KEEP_MS = 15_000, CHECK_MS = 5000, START_MS = 20_000;

async function records(dir: string): Promise<Record_[]> {
  try {
    const list = JSON.parse(await readFile(recordFile(dir), 'utf8')).servers;
    return Array.isArray(list) ? list.filter(r => Number.isSafeInteger(r?.n) && Number.isSafeInteger(r.pid) && typeof r.start === 'string') : [];
  } catch { return []; }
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
/** `agent-link stop`: the servers a stopped daemon left running because a session was using them. */
export async function stopServers(dir: string): Promise<number> {
  const running = (await records(dir)).filter(r => observe(r) === 'same');
  for (const r of running) { await end(r); await unlink(upstream(dir, r.n)).catch(() => {}); }
  await unlink(recordFile(dir)).catch(() => {});
  return running.length;
}

/** The Codex app-servers that agent-link owns, for `agent-link codex`. One per Codex program, version and CODEX_HOME, shared
 * by all terminals that match, each behind its own proxy socket. Started by the first launch, stopped once no TUI is
 * connected and Codex has unloaded every thread. Codex's own background server is never involved. */
export class CodexServers {
  private entries: Entry[] = [];
  private closing = new Set<number>();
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
      let n = 1; while (this.closing.has(n) || this.entries.some(e => e.n === n)) n++;
      entry = this.entry(n, { bin, version, home });
      this.entries.push(entry); // before the first await: a second launch at the same moment shares it
      entry.starting = this.expose(entry);
    }
    entry.env = env; entry.used = Date.now(); entry.failed = undefined;
    try { await entry.starting; await this.ready(entry); }
    catch (error) { if (!this.codex.linked(entry.proxy)) await this.drop(entry); throw error; }
    entry.used = Date.now();
    return { proxy: entry.proxy, version, pid: entry.pid! };
  }
  private entry(n: number, of: { bin: string; version: string; home: string }): Entry {
    return { n, bin: of.bin, version: of.version, home: of.home, up: upstream(this.dir, n), proxy: join(this.dir, `cx-${n}.sock`), used: Date.now() };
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
    // The daemon's lock makes this directory ours alone, and the process that bound this path is gone.
    await unlink(e.up).catch(() => {});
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
  private async write() {
    const servers = this.entries.filter(e => e.pid !== undefined && e.start).map(({ n, bin, version, home, pid, start }) => ({ n, bin, version, home, pid, start }));
    const file = recordFile(this.dir), temporary = `${file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ servers }), { mode: 0o600 }); await rename(temporary, file);
  }
  /** At start-up: takes over the servers that an earlier daemon left, so its TUIs reconnect to the same sessions. */
  async adopt() {
    for (const r of await records(this.dir)) {
      const seen = observe(r);
      if (seen === 'unknown') { this.closing.add(r.n); continue; } // cannot tell: leave it, and its number, alone
      const entry = this.entry(r.n, r); entry.pid = r.pid; entry.start = r.start;
      if (seen === 'same' && await socketAlive(entry.up)) { this.entries.push(entry); await this.expose(entry); }
      else { if (seen === 'same') await end(r); await unlink(entry.up).catch(() => {}); }
    }
    await this.save();
  }
  /** Whether Codex still has a thread in memory. It unloads one about a minute after its last TUI left, and never while a
   * turn runs. No answer counts as yes. */
  private async loaded(e: Entry): Promise<boolean> {
    let rpc: RPC | undefined;
    try {
      rpc = await RPC.websocket(e.up);
      await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version: own }, capabilities: { experimentalApi: true } }, 5000);
      rpc.notify('initialized');
      return (await rpc.call('thread/loaded/list', {}, 5000)).data.length > 0;
    } catch { return this.alive(e); } finally { rpc?.close(); }
  }
  /** From the daemon's step: stops each server that nobody uses. */
  step() {
    if (this.checking || this.stopped || Date.now() - this.checked < Math.min(CHECK_MS, this.keep)) return;
    this.checking = true;
    void (async () => {
      for (const e of [...this.entries]) {
        const unused = () => { if (this.codex.linked(e.proxy) || e.starting) e.used = Date.now(); return Date.now() - e.used >= this.keep; };
        if (unused() && !(await this.loaded(e)) && unused() && !this.stopped) await this.drop(e);
      }
    })().catch(error => console.error(String(error))).finally(() => { this.checked = Date.now(); this.checking = false; });
  }
  private async drop(e: Entry) {
    if (!this.entries.includes(e)) return;
    this.entries = this.entries.filter(x => x !== e); this.closing.add(e.n);
    await this.codex.unlisten(e.proxy);
    if (e.pid !== undefined && this.alive(e)) await end({ pid: e.pid, start: e.start ?? '' }, e.child);
    await unlink(e.up).catch(() => {});
    this.closing.delete(e.n); await this.save();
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
    if (!this.entries.length) await unlink(recordFile(this.dir)).catch(() => {});
  }
}
