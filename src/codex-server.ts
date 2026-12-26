import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, open, readdir, readFile, realpath, rename, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Codex } from './codex.js';
import { codexAdmitted } from './admitted.js';
import { LINGER_MS, programVersion, serverVersion, threads } from './app-server.js';
import { ownServerEnv } from './codex-env.js';
import { codexRefusal } from './compatibility.js';
import { APIError } from './errors.js';
import { observeAll, readStart, startSource, systemProbe } from './identity.js';
import { checkSocketLength, checkSocketPath, createFile, removeMade, type Made } from './ipc.js';
import { socketAlive } from './peers.js';
import { processes } from './procs.js';
export { serverVersion } from './app-server.js';

/** What makes a server the right one for a launch. */
type Which = { bin: string; version: string; home: string };
/** A terminal's Codex process: the launcher, which became it. With its start time, so that a reused pid is not taken for it. */
type Window = Which & { real?: string; pid: number; start: string };
/** A running server, as its keeper (src/codex-keeper.ts) reports it. The keeper is the only one that can end it: `end` asks it to,
 * and resolves to whether it did. `kept`: false once the keeper is gone although its server still answers. */
type Server = { socket: string; pid: number; version: string; kept: boolean; end(): Promise<boolean>; release(): void };
type Entry = Which & { name: string; proxy: string; env: NodeJS.ProcessEnv;
  /** The release behind `bin` when it is a link to one, as Codex's own installer makes it. An update moves the link; a window that is
   * open then still needs the release it runs. */
  real?: string; server?: Server; starting?: Promise<Server>; failed?: number; used: number;
  /** A server that failed at the start and could not be ended either. Only a new launch tries again: a window that reconnects every
   * second would leave one more each time. */
  stuck?: boolean;
  /** Its Codex is another, unverified release now: what `agent-link candidates` says for each window that cannot come back. */
  refused?: ReturnType<typeof codexRefusal>;
  /** The last failed start, in words: said once, not at every try of a window that reconnects. */
  said?: string;
  /** Launches that are waiting for it. */
  opening: number;
  /** Until no server that an earlier daemon started for this can hold a session any more. */
  earlier?: Promise<void> };

/** The proxy socket is named after what makes a server the right one, never after a free number: a window that reconnects by path
 * after a restart must not reach another account's server. Every use compares the three values themselves too. */
const nameOf = ({ bin, version, home }: Which) => createHash('sha256').update(JSON.stringify([bin, version, home])).digest('hex').slice(0, 12);
/** Where servers with this name listen: `<state>/u<6 of the name><6 random>/s`, never longer than the proxy's path. */
const folderOf = (name: string) => `u${name.slice(0, 6)}`;
/** Whether the sockets of an owned server fit in a state directory. Their length is the same for every name. */
export function checkServerSockets(dir: string, name = 'XXXXXXXXXXXX') { checkSocketPath(join(dir, `cx-${name}`)); checkSocketLength(join(dir, `${folderOf(name)}XXXXXX`, 's')); }
/** After a launch or a closed window, how long an unused server is kept at least. */
const KEEP_MS = 15_000, CHECK_MS = 5000;
const report = (error: unknown) => console.error(error instanceof Error ? String(error) : `agent-link: ${error}`);
const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** The windows that still run, or may. */
const still = (list: Window[]) => { const seen = list.length ? observeAll(list) : []; return list.filter((_, i) => !['absent', 'different'].includes(seen[i])); };

/** Starts a keeper and with it a server. Rejects with the reason when the server does not come up. */
async function startServer(dir: string, tools: string, { name }: Entry, { bin, version }: { bin: string; version: string }, env: NodeJS.ProcessEnv, gone: (server: Server) => void): Promise<Server> {
  const file = join(dir, 'codex-server.log'), log = await open(file, 'a', 0o600), from = (await stat(file)).size;
  const set = (key: string, value: unknown) => ['-c', `mcp_servers.agent-link.${key}=${JSON.stringify(value)}`];
  // agent-link's tools come with the server, not from the user's config.toml. Nothing is pre-approved: Codex asks before it uses
  // one, as for any other server, and no approval, sandbox or hook setting is passed.
  const keeper: ChildProcess = spawn(process.execPath, [fileURLToPath(new URL('./codex-keeper.js', import.meta.url)), join(dir, folderOf(name)), bin, ...set('command', process.execPath), ...set('args', [fileURLToPath(new URL('./mcp.js', import.meta.url))]),
    ...set('env.AGENT_LINK_STATE', dir), ...set('env.AGENT_LINK_SOCKET', tools)], { cwd: '/', env, detached: true, stdio: ['pipe', 'pipe', log.fd] });
  await log.close();
  keeper.stdin!.on('error', () => {});
  const ended = new Promise<void>(resolve => { keeper.once('exit', () => resolve()); keeper.once('error', () => resolve()); });
  const first = await new Promise<any>(resolve => {
    let text = ''; keeper.stdout!.on('data', d => { text += d; if (text.includes('\n')) try { resolve(JSON.parse(text.split('\n')[0]!)); } catch { resolve({ failed: text }); } });
    keeper.once('error', error => resolve({ failed: String(error) })); keeper.once('close', () => resolve({ failed: 'its keeper ended' }));
  });
  if (!first.socket) {
    await ended;
    const said = readFileSync(file).subarray(from).toString().replace(/\x1b\[[0-9;]*m/g, '').trim().split('\n').slice(-5).join('\n');
    throw new APIError('CODEX_SERVER_FAILED', `the Codex app-server (${bin}) did not start: ${first.failed}${said ? `\n${said}` : ''}`);
  }
  const server: Server = {
    socket: first.socket, pid: first.pid, version, kept: true,
    async end() {
      keeper.stdin!.end('end\n');
      return Promise.race([ended.then(async () => !await socketAlive(server.socket)), sleep(10_000, false, { ref: false })]);
    },
    // Closed without "end": the keeper then waits for running work.
    release() { keeper.stdin!.destroy(); keeper.stdout!.destroy(); keeper.unref(); },
  };
  void ended.then(() => { server.kept = false; gone(server); });
  return server;
}

/** The Codex app-servers that agent-link owns, for `agent-link codex`. One per Codex program, version and CODEX_HOME, shared by all
 * terminals that match, each behind its own proxy socket. Started by the first launch, ended once its windows are closed and Codex
 * has unloaded every thread. Codex's own background server is never involved.
 *
 * No server outlives its daemon for long: its keeper ends it. What a daemon leaves to the next one is only which windows are open
 * (codex-windows.json), so that they find their proxy again. Nothing is ever ended or removed because of that file. */
export class CodexServers {
  private entries = new Map<string, Entry>();
  private windows: Window[] = [];
  /** Entries that are ending: a launch waits for them. */
  private closing = new Map<string, Promise<void>>();
  private readonly file: string;
  /** codex-windows.json as this daemon read or wrote it last. Another file at that path is not replaced. */
  private saving: Promise<void> = Promise.resolve(); private saved = '[]'; private made?: Made;
  private checked = 0; private checking = false; private stopped = false;
  /** `agent-link stop` is deciding: no new launch gets in between. */
  held = false;
  constructor(readonly dir: string, readonly tools: string, readonly codex: Codex, readonly recordSocket: (path: string, made: Made) => Promise<void>,
    readonly keep = KEEP_MS) { this.file = join(dir, 'codex-windows.json'); }

  list() { return [...this.entries.values()].map(e => ({ version: e.server?.version ?? e.version, home: e.home, pid: e.server?.pid ?? null, linked: this.codex.linked(e.proxy) })); }

  /** `{ bin, version, home, env, pid }` from the launcher -> `{ proxy }`, the socket to connect the TUI to. `pid`: the launcher, which
   * becomes the TUI, so the daemon knows its window. */
  async open(request: any): Promise<{ proxy: string }> {
    const { bin, version, home, env, pid } = request, which: Which = { bin, version, home };
    if ([bin, version, home].some(v => typeof v !== 'string' || !v) || !env || typeof env !== 'object' || !Number.isSafeInteger(pid))
      throw new APIError('INVALID_ARGUMENT', 'codex.serve requires bin, version, home, env and pid');
    if (!codexAdmitted(version, this.codex.admitted))
      throw new APIError('UNTESTED_VERSION', codexRefusal(version, this.codex.admitted).reason);
    const start = await this.startOf(pid), name = nameOf(which);
    const real = await realpath(bin).then(path => path !== bin && basename(path) === basename(bin) ? { real: path } : {}, () => ({}));
    while (this.closing.has(name)) await this.closing.get(name);
    if (this.stopped || this.held) throw new APIError('STOPPING', 'the daemon is being stopped; try again');
    const other = this.entries.get(name);
    if (other && (other.bin !== bin || other.version !== version || other.home !== home))
      throw new APIError('CODEX_SERVER_MISMATCH', `the Codex server at ${name} is for Codex ${other.version} with the home ${other.home}, not for ${version} with ${home}; it is not shared`);
    const window = start === undefined ? undefined : { ...which, ...real, pid, start };
    if (window) this.windows.push(window);
    let entry: Entry | undefined;
    try {
      entry = other ?? await this.offer(which, env); entry.opening++;
      Object.assign(entry, { env, real: undefined, ...real, failed: undefined, stuck: false, said: undefined });
      // On record before it opens: a window that is not would find nothing to come back to after a restart.
      await this.save().catch(error => { throw new APIError('CODEX_WINDOW_UNSAVED', `could not write ${this.file}, which open windows need when the daemon restarts: ${error instanceof Error ? error.message : String(error)}`); });
      if (entry.earlier && !await Promise.race([entry.earlier.then(() => true), sleep(8000, false, { ref: false })]))
        throw new APIError('CODEX_SERVER_ENDING', 'the agent-link daemon was restarted while a Codex turn was running; its Codex server ends when that turn is over, 10 minutes after the restart at the latest. Try again then');
      await this.ready(entry);
      return { proxy: entry.proxy };
    } catch (error) { this.windows = this.windows.filter(w => w !== window); throw error; }
    finally { if (entry) { entry.opening--; entry.used = Date.now(); } }
  }
  /** When the launcher started. One that runs and cannot be identified would be missing from what is in use. */
  private async startOf(pid: number): Promise<string | undefined> {
    for (let i = 0; i < 5; i++, await sleep(100)) {
      const start = readStart(pid); if (start) return start;
      if (systemProbe.presence(pid) === 'absent') return;
    }
    throw new APIError('WINDOW_UNKNOWN', `could not read when process ${pid} started (${startSource()}), so this window could not be recorded; try again`);
  }
  /** The proxy socket for one kind of server. The server itself starts when the first window connects or a launch asks for it. */
  private offering = new Map<string, Promise<Entry>>();
  private offer(which: Which, env: NodeJS.ProcessEnv, real?: string): Promise<Entry> {
    const name = nameOf(which);
    let offered = this.offering.get(name);
    if (!offered) this.offering.set(name, offered = (async () => {
      const entry: Entry = { ...which, real, name, env, proxy: join(this.dir, `cx-${name}`), used: Date.now(), opening: 0 };
      checkServerSockets(this.dir, name);
      entry.earlier = this.earlierEnded(name).catch(report).finally(() => { entry.earlier = undefined; }); // before anyone can connect
      await this.codex.listen(entry.proxy, async () => {
        if (entry.earlier) throw undefined; // the window tries again every second
        return (await this.ready(entry)).socket;
      }, this.recordSocket);
      this.entries.set(name, entry); return entry;
    })().finally(() => { this.offering.delete(name); }));
    return offered;
  }
  /** Codex lets one server at a time hold a session, and a window that asks a second one for it is told that the session is
   * unavailable, for good. So a new server waits until the earlier ones, which only their keepers can end, are gone or hold no
   * session. What this looks at is their folders and what answers in them; it changes nothing there. */
  private async earlierEnded(name: string) {
    for (let last = Date.now(), end = last + LINGER_MS + 30_000; Date.now() < end && !this.stopped;) {
      const folders = (await readdir(this.dir)).filter(f => f.startsWith(folderOf(name)));
      const held = await Promise.all(folders.map(async f => {
        const socket = join(this.dir, f, 's');
        return threads(socket).then(t => t.loaded > 0, async () => await socketAlive(socket) || undefined);
      }));
      if (held.includes(true)) last = Date.now();
      // Silent, with its folder still there: it is closing, or its keeper was killed and nothing will clear the folder.
      else if (!held.includes(undefined) || Date.now() - last > 6000) return;
      await sleep(held.includes(true) ? 1000 : 100, undefined, { ref: false });
    }
  }
  /** The entry's server, started if none runs. One start at a time: whoever comes meanwhile gets the same one. */
  private ready(e: Entry): Promise<Server> {
    if (e.server) return Promise.resolve(e.server);
    if (e.starting) return e.starting;
    if (this.stopped || this.closing.has(e.name) || this.entries.get(e.name) !== e) return Promise.reject(new Error('the Codex server is being ended'));
    if (e.stuck || (e.failed && Date.now() - e.failed < 3000)) return Promise.reject(undefined); // said already
    return e.starting = this.program(e).then(program => startServer(this.dir, this.tools, e, program, e.env, server => { void this.lost(e, server); }))
      .then(async server => {
        const wrong = await this.unfit(e, server.socket);
        if (wrong) { e.stuck = !await this.endServer(server); throw wrong; }
        e.used = Date.now(); e.refused = undefined; this.refuse(e); return e.server = server;
      }).catch(error => {
        e.failed = Date.now(); if (error?.code === 'UNTESTED_VERSION') this.refuse(e);
        if (e.said === String(error)) throw undefined;
        e.said = String(error); throw error;
      })
      .finally(() => { e.starting = undefined; });
  }
  /** What to run for this entry, asked right before every start: the program may have been updated since the last one, and an untested
   * release would let the window in unlinked. */
  private async program(e: Entry): Promise<{ bin: string; version: string }> {
    const bin = e.real && existsSync(e.real) ? e.real : e.bin, { version, said } = await programVersion(bin, e.env);
    if (!version) throw new APIError('CODEX_SERVER_FAILED', `${bin} did not answer --version as Codex does${said ? `: ${said}` : ''}`);
    if (codexAdmitted(version, this.codex.admitted)) return { bin, version };
    throw this.replaced(e, version);
  }
  /** The owner accepted this limit (docs/launcher.md): a window cannot come back to a release that agent-link has not verified. Codex
   * shows no text of ours in the window, so `agent-link candidates` and the log have to say what to do. */
  private replaced(e: Entry, version: unknown): APIError {
    const { reason, ...more } = codexRefusal(version, this.codex.admitted);
    e.refused = { ...more, reason: `${reason} ${e.bin} was Codex ${e.version} when this window was opened and has been replaced since, so its Codex server cannot be started again. ` +
      'Close the window and open its session again; it is kept: agent-link codex resume, with a verified Codex, or codex resume, without agent-link.' };
    return new APIError('UNTESTED_VERSION', e.refused.reason);
  }
  private refuse(e: Entry) {
    const { refused } = e;
    this.codex.store.candidatesFrom(`codex-server:${e.name}`, refused ? this.of(e).map(w => ({ harness: 'codex' as const, pid: w.pid, cwd: '?', code: 'UNTESTED_VERSION', ...refused })) : []);
  }
  /** Why a server that has just started is not to be used. The program's word is not enough: a script can name one release and run another. */
  private async unfit(e: Entry, socket: string): Promise<APIError | undefined> {
    let version; // asked again: on a busy computer a server that has just started can need longer than one question may take
    for (let i = 0; i < 3 && (version === undefined || version instanceof Error); i++) version = await serverVersion(socket).catch(error => error as Error);
    if (version instanceof Error) return new APIError('CODEX_SERVER_FAILED', `the Codex app-server (${e.bin}) started and did not answer: ${version.message}`);
    if (!codexAdmitted(version, this.codex.admitted)) return this.replaced(e, version);
  }
  /** A keeper ended. Its server ended too, unless the keeper was killed or the server is behind a script that ended alone: then it is
   * used for as long as it answers, and nobody ends it. */
  private async lost(e: Entry, server: Server) {
    if (await socketAlive(server.socket)) report(`the keeper of the Codex server with process ${server.pid} ended before it; the server goes on, and agent-link will not end it`);
    while (await socketAlive(server.socket)) { if (this.stopped || this.entries.get(e.name) !== e) return; await sleep(2000, undefined, { ref: false }); }
    if (e.server === server) e.server = undefined; // the next window that connects gets a new one
  }

  /** At start-up: offers the windows that an earlier daemon left open their proxy, where they already try to reconnect. */
  async restore() {
    const file = await lstat(this.file).catch(error => { if (error.code !== 'ENOENT') throw error; }); if (!file) return;
    const text = file.isFile() ? await readFile(this.file, 'utf8') : ''; let list: any; try { list = JSON.parse(text).windows; } catch { /* below */ }
    if (!Array.isArray(list) || !list.every(w => [w?.bin, w?.version, w?.home, w?.start, w?.real ?? ''].every(v => typeof v === 'string') && Number.isSafeInteger(w.pid))) {
      report(`${this.file} is not a list of windows that this agent-link can read, so it was left alone; no window can be opened until it is moved away`); return;
    }
    this.made = file; this.saved = JSON.stringify(list); this.windows = still(list);
    // The first daemon's environment is not on disk; until the next launch, this daemon's own has to do.
    for (const w of this.windows) if (!this.entries.has(nameOf(w))) await this.offer({ bin: w.bin, version: w.version, home: w.home }, { ...ownServerEnv(), CODEX_HOME: w.home }, w.real).catch(report);
    await this.save().catch(this.unsaved);
  }
  private save(): Promise<void> {
    return this.saving = this.saving.catch(() => {}).then(async () => {
      const windows = JSON.stringify(this.windows); if (windows === this.saved) return;
      const temporary = `${this.file}.${randomBytes(6).toString('hex')}`; let made: Made | undefined;
      try {
        made = await createFile(temporary, `{"windows":${windows}}`);
        const there = await lstat(this.file).catch(error => { if (error.code !== 'ENOENT') throw error; });
        if (there && (there.ino !== this.made?.ino || there.birthtimeMs !== this.made.birthtimeMs)) throw new Error('another file is there, and it was left alone');
        await rename(temporary, this.file); this.made = made; this.saved = windows;
      } catch (error) { await removeMade(temporary, made); throw error; }
    });
  }
  /** Says once why the list is not up to date: the daemon tries again at every step. */
  private said = '';
  private unsaved = (error: unknown) => { if (this.said !== String(error)) report(`could not write ${this.file}: ${this.said = String(error)}`); };
  private of(e: Entry) { return this.windows.filter(w => nameOf(w) === e.name); }

  /** What `agent-link stop` would cut off here, besides the windows that are connected. Not being able to tell is an answer too. */
  async using(): Promise<string[]> {
    const cut: string[] = []; this.windows = still(this.windows);
    for (const e of this.entries.values()) {
      // The daemon names the connected ones. Which these are is known by process on macOS; elsewhere only how many.
      const all = this.of(e), pids = this.codex.pids(e.proxy); let away = all.filter(w => !pids.includes(w.pid));
      if (pids.includes(null)) away = away.slice(0, Math.max(0, all.length - pids.length));
      else if (away.length && pids.length) { // Codex may run as the launcher's child (src/launch.ts, become). One that is on record itself is a window of its own, also when
        // it was started from inside another window.
        let parents = new Map<number, number>(); try { parents = processes(); } catch { /* then such a window is named twice, not left out */ }
        const up = pids.filter(pid => !all.some(w => w.pid === pid)).map(pid => parents.get(pid!)); away = away.filter(w => !up.includes(w.pid));
      }
      const open = away.length;
      if (open) cut.push(count(open, 'open Codex window'));
      else if (e.starting || e.opening) cut.push('a Codex server that is starting');
      if (e.server) await threads(e.server.socket).then(({ working, waiting }) => {
        const alone = [...working, ...waiting].filter(id => !this.codex.store.endpointFor('codex', id)?.joined).length;
        if (alone) cut.push(`${count(alone, 'running Codex turn')} without a window`);
      }, () => { if (e.server) cut.push(`a Codex server (process ${e.server.pid}) that does not answer`); });
    }
    return cut;
  }
  /** From the daemon's step: ends each server that nobody uses. */
  step() {
    if (this.checking || this.stopped || this.held || Date.now() - this.checked < Math.min(CHECK_MS, this.keep)) return;
    this.checking = true;
    void (async () => {
      this.windows = still(this.windows);
      for (const e of [...this.entries.values()]) {
        if (e.refused) this.refuse(e); // for the windows that are still open
        const fresh = () => { if (this.codex.linked(e.proxy) || e.starting || e.opening) e.used = Date.now(); return Date.now() - e.used < this.keep; };
        if (fresh() || this.of(e).length) continue;
        if (e.server && !await threads(e.server.socket).then(t => t.loaded === 0, () => !e.server)) continue;
        if (!fresh() && !this.of(e).length && !this.stopped && !this.held) await this.drop(e);
      }
      await this.save().catch(this.unsaved);
    })().catch(report).finally(() => { this.checked = Date.now(); this.checking = false; });
  }
  /** Has its keeper end it. What does not end is named, and left alone. */
  private async endServer(server: Server): Promise<boolean> {
    if (await server.end()) return true;
    this.left.push(`the Codex server with process ${server.pid}, which still answers: its keeper is gone or could not end it`); report(`left alone: ${this.left.at(-1)}`);
    return false;
  }
  private drop(e: Entry): Promise<void> {
    const closing = this.closing.get(e.name); if (closing) return closing;
    const done = (async () => {
      await this.codex.unlisten(e.proxy).catch(report); await e.starting?.catch(() => {});
      if (e.server) await this.endServer(e.server);
      this.entries.delete(e.name); e.refused = undefined; this.refuse(e);
    })().finally(() => { this.closing.delete(e.name); });
    this.closing.set(e.name, done); return done;
  }
  /** Servers that nobody ends any more, in words. */
  readonly left: string[] = [];
  /** The daemon stops. `all`: every server ends now (`agent-link stop`). Otherwise each keeper lets running work finish first. */
  async close(all = false) {
    this.stopped = true;
    while (this.checking) await sleep(20);
    await Promise.all(this.offering.values()).catch(() => {});
    await Promise.all([...this.entries.values()].map(async e => { if (all) await this.drop(e); else { void e.starting?.then(server => server.release(), () => {}); e.server?.release(); } }));
    await Promise.all(this.closing.values());
    this.windows = still(this.windows); await this.save().catch(this.unsaved);
  }
}
