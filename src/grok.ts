import { execFile } from 'node:child_process';
import { readFile, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Store, type Endpoint, type Message, type Candidate } from './store.js';
import { Router, type Adapter, type Delivery } from './router.js';
import { RPC, NativeError } from './rpc.js';
import { version as packageVersion } from './version.js';

/** Grok builds whose leader protocol was observed live (docs/findings-2026-10-15-grok.md). */
export const VALIDATED_GROK = /^1\.0\.52$/;

export type GrokOptions = {
  /** agent-link MCP server script, started by the Grok leader once per joined session. */
  mcpScript: string;
  /** daemon tool socket, passed to the MCP server as AGENT_LINK_SOCKET. */
  toolSocket: string;
  /** `grok` executable used for `grok agent --leader stdio`. */
  binary?: string;
  /** leader sockets to join through. Default: Grok's own `~/.grok/leader.sock`. */
  leaderSockets?: string[];
  /** Grok's native open-session registry. Default: `~/.grok/active_sessions.json`. */
  registry?: string;
  /** Node executable for the MCP server. Default: this process's. */
  node?: string;
  diagnostic?: (s: string) => void;
  stallMs?: number;
  submitMs?: number;
  interactionMs?: number;
  /** After a leader process is refused for an untested version, wait this long before handshaking with it again.
   * A different leader process is tried at once. Default 10 minutes. */
  versionRetryMs?: number;
};

type Registered = { session_id: string; pid: number; pid_start: number; cwd: string };
type Roster = { sessionId: string; cwd?: string; activity?: string; resident?: boolean };
type Live = { session: string; socket: string; leaderPid: number; tui: number; cwd: string; activity: string; binding: string };
type Loaded = { history: number; loading: boolean; done: Promise<void> };
type UnixSocket = { addr: string; name: string };

class Leader {
  rpc?: RPC;
  connecting?: Promise<RPC | undefined>;
  version?: string;
  refusal?: { code: string; reason: string };
  /** The leader process last refused for an untested version, and when: discovery does not restart a stdio client for it every pass. */
  untested?: { pid: number; at: number; refusal: { code: string; reason: string } };
  loaded = new Map<string, Loaded>();
  constructor(readonly socket: string) {}
}

class Turn {
  prompt?: string;
  answer = '';
  clean = true;
  running = false;
  echoed = false;
  complete = false;
  stalled = false;
  failed = false;
  returned = false;
  until?: number;
  last = Date.now();
  tools = new Set<string>();
  waiting = new Map<string, NodeJS.Timeout>();
  accept!: (prompt: string) => void;
  refuse!: (error: Error) => void;
  accepted = new Promise<string>((resolve, reject) => { this.accept = resolve; this.refuse = reject; });
  constructor(readonly message: string, readonly session: string, readonly text: string, readonly leader: Leader) {
    this.accepted.catch(() => {});
  }
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise(done => execFile(file, args, { env: { ...process.env, LC_ALL: 'C' }, maxBuffer: 8 * 1024 * 1024 },
    (_error, stdout) => done(String(stdout ?? ''))));
}
/** Start time in whole seconds and the command line; both are needed before a pid counts. */
async function processFacts(pid: number): Promise<{ start: number; command: string } | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const line = (await run('ps', ['-o', 'lstart=,command=', '-p', String(pid)])).trim();
  const start = Date.parse(line.slice(0, 24));
  return Number.isFinite(start) ? { start: Math.floor(start / 1000), command: line.slice(24).trim() } : undefined;
}
const isGrok = (command: string) => /(^|\/)grok[\w.-]*(\s|$)/.test(command);
const nativeActivity = (value?: string): Endpoint['activity'] => value === 'idle' ? 'idle' : ['working', 'busy', 'active'].includes(value ?? '') ? 'busy' : 'unknown';
/** Unix sockets per pid from lsof: own address and either a bound path or `->peer`. */
async function unixSockets(pids: number[]): Promise<Map<number, UnixSocket[]>> {
  const out = new Map<number, UnixSocket[]>();
  if (!pids.length) return out;
  let pid = 0; let addr = '';
  for (const line of (await run('lsof', ['-U', '-n', '-P', '-a', '-p', [...new Set(pids)].join(','), '-F', 'pdn'])).split('\n')) {
    const value = line.slice(1);
    if (line[0] === 'p') { pid = Number(value); out.set(pid, out.get(pid) ?? []); }
    else if (line[0] === 'd') addr = value;
    else if (line[0] === 'n' && pid) out.get(pid)!.push({ addr, name: value });
  }
  return out;
}

/** Grok leader client: joins only sessions proven live in a visible TUI on a known leader.
 * Saved sessions (`session/list`) and leader residency alone are never membership.
 * Peer turns run in the human's own session; native requests are never answered with consent.
 */
export class Grok implements Adapter {
  private leaders = new Map<string, Leader>();
  private turns = new Map<string, Turn>();
  private versions = new Set<string>();
  private closed = false;
  private readonly binary: string;
  private readonly sockets: string[];
  private readonly registry: string;
  private readonly diagnostic: (s: string) => void;
  private readonly stallMs: number;
  private readonly submitMs: number;
  private readonly interactionMs: number;
  private readonly versionRetryMs: number;
  constructor(readonly store: Store, readonly router: Router, readonly options: GrokOptions) {
    this.binary = options.binary ?? 'grok';
    this.sockets = (options.leaderSockets ?? [join(homedir(), '.grok', 'leader.sock')]).map(s => resolve(s));
    this.registry = options.registry ?? join(homedir(), '.grok', 'active_sessions.json');
    this.diagnostic = options.diagnostic ?? console.error;
    this.stallMs = options.stallMs ?? 300_000;
    this.submitMs = options.submitMs ?? 15_000;
    this.interactionMs = options.interactionMs ?? 10_000;
    this.versionRetryMs = options.versionRetryMs ?? 600_000;
    for (const socket of this.sockets) this.leaders.set(socket, new Leader(socket));
    // One stable token per native session (the Store's grok_tokens): a leader keeps an attached MCP server (and its env) across reloads.
  }

  /** Identity for a Grok MCP call comes only from the per-session token in its process environment. */
  authenticate(token: string): { id: string; generation: number } | undefined {
    if (typeof token !== 'string' || token.length < 32) return;
    const native = this.store.grokNative(token);
    const e = native ? this.store.endpointFor('grok', native) : undefined;
    if (!e?.joined) return undefined;
    return { id: e.id, generation: e.generation };
  }

  async refresh() {
    const joined = new Set<string>();
    const rejected: Omit<Candidate, 'since'>[] = [];
    for (const live of await this.discover()) {
      const refuse = (code: string, reason: string) => rejected.push({ harness: 'grok', pid: live.tui, cwd: live.cwd, native: live.session, code, reason });
      let loaded: Loaded;
      try { loaded = await this.load(live); }
      catch (error) { this.diagnostic(`Grok session ${live.session} not joined: load failed: ${String(error)}`); refuse('LOAD_FAILED', 'native conversation could not be loaded'); continue; }
      // A conversation with no turn yet is not on screen (the TUI shows its home view): not a visible recipient.
      if (loaded.history < 1) { refuse('HOME_SCREEN', 'Grok home screen has no conversation turn yet'); continue; }
      const old = this.store.endpointFor('grok', live.session);
      const e = this.store.join({ native: live.session, harness: 'grok', name: `grok-${live.session.slice(-8)}`, cwd: live.cwd,
        binding: live.binding, seen: live.activity === 'idle' && old?.joined && old.binding === live.binding ? old.seen : Date.now(),
        pid: live.tui, activity: nativeActivity(live.activity) });
      joined.add(e.id);
    }
    for (const e of this.store.joinedEndpoints()) if (e.harness === 'grok' && !joined.has(e.id)) this.store.leave(e.id);
    this.store.candidatesFrom('grok-load', rejected);
    this.flush();
  }

  /** Every check fails closed: one registry entry per session and per TUI, matching process start,
   * a socket connection from that TUI to exactly one configured leader, and leader residency. */
  private async discover(): Promise<Live[]> {
    const rows = await this.readRegistry();
    const rejected: Omit<Candidate, 'since'>[] = [];
    const refuse = (r: Registered, code: string, reason: string) => rejected.push({ harness: 'grok', pid: r.pid, cwd: r.cwd, native: r.session_id, code, reason });
    const perPid = new Map<number, number>(); const perSession = new Map<string, number>();
    for (const r of rows) { perPid.set(r.pid, (perPid.get(r.pid) ?? 0) + 1); perSession.set(r.session_id, (perSession.get(r.session_id) ?? 0) + 1); }
    const leaders: { leader: Leader; pid: number; roster: Map<string, Roster> }[] = [];
    const unavailable: { leader: Leader; pid: number }[] = [];
    for (const leader of this.leaders.values()) {
      try {
        const pid = Number((await readFile(leader.socket.replace(/\.sock$/, '') + '.lock', 'utf8')).trim());
        const facts = await processFacts(pid);
        if (!facts || !isGrok(facts.command)) { leader.refusal = { code: 'LEADER_UNAVAILABLE', reason: 'configured leader PID is not a live Grok process' }; continue; }
        unavailable.push({ leader, pid });
        // Same refused leader process within the back-off: keep its refusal, start no new handshake.
        // The refusal is kept with it: a transient lookup failure in between overwrites leader.refusal, not the back-off.
        const untested = leader.untested;
        if (!leader.rpc && untested?.pid === pid && Date.now() - untested.at < this.versionRetryMs) { leader.refusal = untested.refusal; continue; }
        const rpc = await this.connect(leader);
        if (!rpc) { if (leader.refusal?.code === 'UNTESTED_VERSION') leader.untested = { pid, at: Date.now(), refusal: leader.refusal }; continue; }
        leader.untested = undefined;
        const result = await rpc.call('_x.ai/sessions/list', {}, 5000);
        const sessions = result?.result?.sessions;
        if (!Array.isArray(sessions)) throw new Error('unexpected roster shape');
        leader.refusal = undefined;
        leaders.push({ leader, pid, roster: new Map(sessions.filter((s: any) => typeof s?.sessionId === 'string').map((s: any) => [s.sessionId, s])) });
      } catch (error) {
        leader.refusal ??= { code: 'LEADER_UNAVAILABLE', reason: 'configured native leader is unavailable or failed its handshake' };
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.diagnostic(`Grok leader ${leader.socket} skipped: ${String(error)}`);
      }
    }
    const sockets = await unixSockets([...rows.map(r => r.pid), ...unavailable.map(l => l.pid)]);
    const live: Live[] = [];
    for (const r of rows) {
      if (perPid.get(r.pid) !== 1 || perSession.get(r.session_id) !== 1) { refuse(r, 'AMBIGUOUS_TUI', 'multiple registry sessions share a TUI or a session has multiple windows'); continue; }
      const facts = await processFacts(r.pid);
      if (!facts || !isGrok(facts.command)) { refuse(r, 'PROCESS_GONE', 'registry PID is not a live Grok TUI'); continue; }
      if (Math.abs(facts.start - Math.floor(r.pid_start / 1e6)) > 1) { refuse(r, 'START_TIME_MISMATCH', 'Grok TUI start time does not match the registry'); continue; }
      const homes = leaders.filter(l => l.roster.get(r.session_id)?.resident === true && this.connected(sockets, r.pid, l.pid, l.leader.socket));
      if (homes.length !== 1) {
        const linked = unavailable.filter(l => this.connected(sockets, r.pid, l.pid, l.leader.socket));
        const refusal = linked.length === 1 ? linked[0].leader.refusal : undefined;
        refuse(r, refusal?.code ?? 'NO_UNIQUE_LEADER', refusal?.reason ?? 'TUI is not resident on exactly one connected configured leader (wrong leader, closed or nonresident)'); continue;
      }
      const home = homes[0];
      const entry = home.roster.get(r.session_id)!;
      if (entry.cwd && resolve(entry.cwd) !== resolve(r.cwd)) { refuse(r, 'CWD_MISMATCH', 'leader and TUI registry disagree about the working directory'); continue; }
      live.push({ session: r.session_id, socket: home.leader.socket, leaderPid: home.pid, tui: r.pid, cwd: r.cwd,
        // The leader pid is verified above but not bound: a new `--leader` TUI can replace the leader process
        // while every conversation stays in the same window.
        activity: entry.activity ?? 'unknown', binding: `${home.leader.socket}|tui:${r.pid}:${r.pid_start}` });
    }
    this.store.candidatesFrom('grok-discovery', rejected);
    this.store.candidatesFrom('grok-leaders', [...this.leaders.values()].filter(l => l.refusal).map(l => ({ harness: 'grok', pid: null, cwd: dirname(l.socket), ...l.refusal! })));
    return live;
  }
  private connected(sockets: Map<number, UnixSocket[]>, tui: number, leader: number, path: string) {
    const bound = new Set((sockets.get(leader) ?? []).filter(s => s.name === path).map(s => s.addr));
    return bound.size > 0 && (sockets.get(tui) ?? []).some(s => s.name.startsWith('->') && bound.has(s.name.slice(2)));
  }
  private async readRegistry(): Promise<Registered[]> {
    try {
      const s = await lstat(this.registry);
      if (!s.isFile() || s.uid !== process.getuid?.() || (s.mode & 0o022)) throw new Error('registry is not a private file owned by this user');
      const rows = JSON.parse(await readFile(this.registry, 'utf8'));
      if (!Array.isArray(rows)) throw new Error('registry is not a list');
      this.store.candidatesFrom('grok-registry', []);
      return rows.filter((r: any) => typeof r?.session_id === 'string' && /^[0-9a-f-]{36}$/i.test(r.session_id) &&
        Number.isSafeInteger(r.pid) && r.pid > 0 && Number.isFinite(r.pid_start) && typeof r.cwd === 'string');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.diagnostic(`Grok registry unusable; no Grok session joins: ${String(error)}`);
        this.store.candidatesFrom('grok-registry', [{ harness: 'grok', pid: null, cwd: dirname(this.registry), code: 'INVALID_REGISTRY', reason: 'native registry is invalid or not safely owned by this user' }]);
      } else this.store.candidatesFrom('grok-registry', []);
      return [];
    }
  }

  private connect(leader: Leader): Promise<RPC | undefined> {
    if (leader.rpc) return Promise.resolve(leader.rpc);
    if (this.closed) return Promise.resolve(undefined);
    return leader.connecting ??= (async () => {
      const rpc = RPC.stdio(this.binary, ['agent', '--leader', 'stdio', '--leader-socket', leader.socket], dirname(leader.socket));
      leader.refusal = undefined;
      rpc.on('diagnostic', text => {
        if (/sandbox.*profile|profile.*sandbox/i.test(String(text))) leader.refusal = { code: 'SANDBOX_PROFILE', reason: 'native Grok leader rejected a sandbox profile; agent-link does not change permissions' };
      });
      rpc.on('native', m => this.native(leader, rpc, m));
      rpc.on('lost', () => this.lost(leader, rpc));
      try {
        const init = await rpc.call('initialize', { protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'agent-link', version: packageVersion } });
        const version = String(init?._meta?.agentVersion ?? 'unknown');
        if (!VALIDATED_GROK.test(version)) {
          if (!this.versions.has(version)) this.diagnostic(`Grok ${version} not validated; native joining refused`);
          this.versions.add(version); leader.refusal = { code: 'UNTESTED_VERSION', reason: `Grok ${version} is outside the tested 1.0.52 version` }; rpc.close(); return undefined;
        }
        leader.version = version; leader.rpc = rpc;
        return rpc;
      } catch (error) { rpc.close(); throw error; }
    })().finally(() => { leader.connecting = undefined; });
  }
  private lost(leader: Leader, rpc: RPC) {
    if (leader.rpc !== rpc) return;
    leader.rpc = undefined; leader.loaded.clear();
    for (const t of this.turns.values()) if (t.leader === leader) this.abandon(t, 'Grok leader connection lost; answer will not be forwarded automatically');
  }
  private abandon(t: Turn, reason: string) {
    t.refuse(new Error(`${reason}; submission unknown`));
    if (t.complete) return;
    t.clean = false; t.complete = true;
    if (t.prompt) this.notice(t, reason);
    setImmediate(() => this.flush());
  }
  private notice(t: Turn, reason: string) {
    try { this.store.notice(this.store.message(t.message), reason); } catch { /* message unknown to this store */ }
  }

  private token(native: string): string {
    const known = this.store.grokToken(native);
    if (known) return known;
    const token = randomBytes(32).toString('base64url');
    this.store.saveGrokToken(native, token);
    return token;
  }
  /** Attach this session's own MCP server; the replay tells whether the conversation has any turn yet. */
  private async load(live: Live): Promise<Loaded> {
    const leader = this.leaders.get(live.socket)!;
    const rpc = await this.connect(leader);
    if (!rpc) throw new Error('leader not connected');
    const existing = leader.loaded.get(live.session);
    if (existing) { await existing.done; return existing; }
    const env = [{ name: 'AGENT_LINK_GROK_TOKEN', value: this.token(live.session) }, { name: 'AGENT_LINK_SOCKET', value: this.options.toolSocket }];
    const record = { history: 0, loading: true } as Loaded;
    record.done = rpc.call('session/load', { sessionId: live.session, cwd: live.cwd,
      mcpServers: [{ name: 'agent-link', command: this.options.node ?? process.execPath, args: [this.options.mcpScript], env }] }, 60_000)
      .then(() => { record.loading = false; }, error => { leader.loaded.delete(live.session); throw error; });
    leader.loaded.set(live.session, record);
    await record.done;
    return record;
  }

  private native(leader: Leader, rpc: RPC, m: any) {
    const p = m.params ?? {};
    if (m.method === '_x.ai/sessions/changed') {
      for (const row of p.upserted ?? []) {
        const e = typeof row.sessionId === 'string' ? this.store.endpointFor('grok', row.sessionId) : undefined;
        if (e?.joined && e.binding.startsWith(`${leader.socket}|`)) this.store.activity(e.id, nativeActivity(row.activity));
      }
    }
    if (m.id !== undefined) {
      // Agent-to-client request. Approvals belong to the human in the TUI: refuse visibly, never consent.
      const t = typeof p.sessionId === 'string' ? this.turns.get(p.sessionId) : undefined;
      if (t && !t.complete) { t.clean = false; this.notice(t, `Grok native request ${m.method} refused by agent-link (no consent given); continue in the Grok TUI`); }
      try { rpc.reject(m.id, 'agent-link does not answer Grok native requests; no consent granted'); } catch { /* connection closing */ }
      return;
    }
    if (m.method === 'x.ai/leader_reconnected' || m.method === '_x.ai/leader_reconnected') {
      leader.loaded.clear();
      for (const t of this.turns.values()) if (t.leader === leader) this.abandon(t, 'Grok leader reconnected during the turn; answer will not be forwarded automatically');
      return;
    }
    const session = p.sessionId;
    if (typeof session !== 'string') return;
    const t = this.turns.get(session);
    if (m.method === '_x.ai/queue/changed') {
      if (!t || t.leader !== leader) return;
      if (!t.prompt) {
        const entry = (p.entries ?? []).find((e: any) => e?.text === t.text);
        const id = entry?.id ?? (p.runningText === t.text ? p.runningPromptId : undefined);
        if (typeof id === 'string') { t.prompt = id; t.accept(id); }
      }
      if (t.prompt && p.runningPromptId === t.prompt) t.running = true;
      return;
    }
    const u = p.update;
    if (!u) return;
    const record = leader.loaded.get(session);
    if (record?.loading && u.sessionUpdate === 'user_message_chunk') record.history++;
    if (record && !record.loading && u.sessionUpdate === 'turn_completed') record.history++;
    if (!t || t.leader !== leader || !t.prompt || t.complete) return;
    const prompt = u.prompt_id ?? p._meta?.promptId ?? u._meta?.promptId;
    switch (u.sessionUpdate) {
      case 'user_message_chunk':
        if (!t.running) return;
        // Our own prompt echoes once; any other input inside our turn is human contamination.
        if (!t.echoed && u.content?.text === t.text) t.echoed = true; else t.clean = false;
        break;
      case 'agent_message_chunk':
        if (prompt !== t.prompt) return;
        if (u.content?.type === 'text') t.answer += u.content.text ?? '';
        break;
      case 'tool_call':
        if (prompt !== t.prompt) return;
        t.answer = ''; // the answer is the text after the last tool call
        if (typeof u.toolCallId === 'string') t.tools.add(u.toolCallId);
        break;
      case 'pending_interaction':
        if (!t.tools.has(u.tool_call_id)) return;
        t.waiting.set(u.tool_call_id, setTimeout(() => {
          t.clean = false;
          this.notice(t, `waiting on human/native request in the Grok TUI: ${u.kind ?? 'interaction'}`);
        }, this.interactionMs));
        break;
      case 'interaction_resolved':
        clearTimeout(t.waiting.get(u.tool_call_id)); t.waiting.delete(u.tool_call_id);
        break;
      case 'turn_completed':
        if (prompt !== t.prompt) return;
        this.finish(t, u.stop_reason);
        break;
      default:
        if (prompt !== t.prompt) return;
    }
    t.last = Date.now();
  }
  private finish(t: Turn, stop: unknown) {
    if (t.complete) return;
    t.complete = true;
    if (stop !== 'end_turn') t.clean = false;
    for (const timer of t.waiting.values()) clearTimeout(timer);
    setImmediate(() => this.flush());
  }

  /** Liveness and idleness without submitting anything; deliver() still revalidates before the prompt. */
  async probe(endpoint: Endpoint): Promise<'idle' | 'busy' | 'gone'> {
    const live = (await this.discover()).find(l => l.session === endpoint.native);
    if (!live || live.binding !== endpoint.binding) return 'gone';
    this.store.activity(endpoint.id, nativeActivity(live.activity));
    const prior = this.turns.get(endpoint.native);
    if (prior && !prior.complete && Date.now() - prior.last < this.stallMs) return 'busy';
    return live.activity === 'idle' ? 'idle' : 'busy';
  }

  async deliver(endpoint: Endpoint, message: Message, text: string): Promise<Delivery> {
    // Revalidate the exact native binding immediately before submission; never re-resolve to another session.
    const live = (await this.discover()).find(l => l.session === endpoint.native);
    if (!live || live.binding !== endpoint.binding)
      return { state: 'gone', reason: 'Grok session is no longer live at this binding (closed, restarted, switched or ambiguous)' };
    const prior = this.turns.get(endpoint.native);
    if (prior && !prior.complete) {
      if (Date.now() - prior.last < this.stallMs) return { state: 'busy' };
      prior.clean = false; prior.complete = true; this.turns.delete(endpoint.native);
    }
    if (live.activity !== 'idle') return { state: 'busy' };
    const loaded = await this.load(live);
    if (loaded.history < 1) return { state: 'gone', reason: 'Grok conversation is not on screen yet' };
    const leader = this.leaders.get(live.socket)!;
    const rpc = leader.rpc;
    if (!rpc) return { state: 'gone', reason: 'Grok leader connection is not available' };
    const replaced = this.turns.get(endpoint.native);
    if (replaced?.complete) {
      // Its deferred flush may not have run yet, and the entry is replaced below: forward its answer now. A failure
      // here is about the old answer: flush() tries that one again, and this delivery goes on.
      if (this.flushTurn(replaced) === 'failed') this.unforwarded.add(replaced);
    }
    const t = new Turn(message.id, endpoint.native, text, leader);
    this.turns.set(endpoint.native, t);
    const timer = setTimeout(() => t.refuse(new Error('Grok did not acknowledge the prompt; submission unknown')), this.submitMs);
    rpc.call('session/prompt', { sessionId: endpoint.native, prompt: [{ type: 'text', text }] }, 24 * 3600_000).then(result => {
      const id = result?._meta?.promptId;
      if (typeof id === 'string' && !t.prompt) { t.prompt = id; t.accept(id); }
      if (id !== t.prompt) { t.refuse(new Error('Grok prompt result did not match the acknowledged prompt; submission unknown')); t.clean = false; }
      this.finish(t, result?.stopReason);
    }, error => {
      t.refuse(error);
      if (t.prompt) this.abandon(t, `Grok prompt ended with an error: ${String(error)}`);
    });
    try {
      return { state: 'delivered', turn: await t.accepted };
    } catch (error) {
      if (this.turns.get(endpoint.native) === t) this.turns.delete(endpoint.native);
      if (error instanceof NativeError) return /busy|already|in progress/i.test(error.message) ? { state: 'busy' } : { state: 'refused', reason: error.message };
      throw error;
    } finally { clearTimeout(timer); t.returned = true; }
  }

  /** Replaced turns whose answer could not be forwarded: flush() tries them again. Memory only: after a restart such a
   * request expires unanswered. */
  private unforwarded = new Set<Turn>();
  /** Forward an automatic answer only for the exact, clean, completed turn whose submission is committed. */
  flush() {
    for (const t of this.unforwarded) if (this.flushTurn(t) !== 'failed') this.unforwarded.delete(t);
    for (const [session, t] of this.turns) if (this.flushTurn(t) === 'done') this.turns.delete(session);
  }
  /** One turn: its stall notice while it runs, or its answer once it is complete. Never throws: a failure is logged once
   * per turn, and until the request has expired the caller keeps the turn for the next flush. */
  private flushTurn(t: Turn): 'done' | 'waiting' | 'failed' {
    if (!t.complete) {
      if (!t.stalled && t.prompt && Date.now() - t.last > this.stallMs) {
        t.stalled = true; t.clean = false;
        this.notice(t, 'native turn stalled for five minutes; awaiting confirmed idle');
      }
      return 'waiting';
    }
    try {
      const m = this.store.message(t.message);
      if (this.store.inFlight(m.id)) return 'waiting'; // the router's submission result is not committed yet
      if (m.state === 'delivered' && t.prompt && m.turn_id === t.prompt) this.router.completed(m.id, t.prompt, t.answer.trim(), t.clean);
      return 'done';
    } catch (error) {
      if (!t.failed) console.error(`Grok turn for ${t.message} not settled; trying again: ${String(error)}`);
      t.failed = true;
      // The answer of a finished turn is no use once its request has expired. That is at most one ttl from here, provided
      // that deliver() has returned: the request's answer window starts then.
      if (t.complete && t.returned && Date.now() >= (t.until ??= Date.now() + this.router.limits.ttl)) return 'done';
      return 'failed';
    }
  }

  async close() {
    this.closed = true;
    for (const t of this.turns.values()) { t.clean = false; for (const timer of t.waiting.values()) clearTimeout(timer); t.refuse(new Error('adapter closed; submission unknown')); }
    for (const leader of this.leaders.values()) { await leader.connecting?.catch(() => undefined); leader.rpc?.close(); leader.rpc = undefined; leader.loaded.clear(); }
  }
}
