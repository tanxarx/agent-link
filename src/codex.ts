import { createServer, type Server } from 'node:http';
import { lstat, chmod, link, mkdtemp } from 'node:fs/promises';
import { lstatSync, watchFile, unwatchFile } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Socket } from 'node:net';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { Store, type Endpoint, type Message } from './store.js';
import { Router, type Adapter, type Delivery } from './router.js';
import { privateDirectory, removeMade, removeOwnedSocket } from './ipc.js';
import type { Made } from './lock.js';
import { overSocket, RPC, NativeError } from './rpc.js';
import { peerPid } from './peer-pid.js';
import { readAdmitted, codexAdmitted, type Admission } from './admitted.js';
import { codexRefusal } from './compatibility.js';
import { needsHuman } from './attention.js';
import { version } from './version.js';

type Pending = { resolve: (r: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
/** One line of at most `max` characters (a terminal's command in a stop report). */
const one = (text: string, max: number) => { const flat = text.replace(/\s+/g, ' ').trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
/** A turn's final answer text: an agentMessage item with no phase or the final_answer phase. */
const finalAnswer = (item: any) => item?.type === 'agentMessage' && (!item.phase || item.phase === 'final_answer');
/** What a thread is doing, as the status view saw it: a detached copy, safe to keep and to change. */
export type ThreadStatus = { active?: string; started?: number; busy_since?: number; last_event: number;
  completed?: Completion; first?: Completion; completions: Completion[]; waiting: { request_id: string; method: string; since: number }[] };
/** What stopping a thread did: how it reached the app-server, the turn it interrupted, each background terminal, and every
 * step that failed (a partial stop reports what it did and what it could not). */
export type ThreadStop = { via: 'none' | 'tui' | 'backend'; interrupted: string | null;
  terminals: { processId: string; osPid: number | null; command: string; terminated: boolean; error?: string }[];
  errors: { step: 'interrupt' | 'terminals'; error: string }[] };
/** What the proxy has seen of one native thread's turns, kept across tunnel reconnects for worker status. */
export type Completion = { id: string; status: string; answer: string; started: number | null; at: number };
export type Track = {
  active?: string; started?: number; busy_since?: number; last_event: number; answer: string;
  completed?: Completion;
  /** The thread's first completed turn: for a spawned worker, its kickoff. */
  first?: Completion;
  /** Recent completions, oldest first, so turns that end close together each get their own worker event. */
  completions: Completion[];
  /** Native server requests (approvals, user input) the TUI has not answered yet. */
  waiting: Map<string, { method: string; since: number }>;
};
const GOAL_FRESH_MS = 30_000;
type Owned = { message: string; turn?: string; answer: string; clean: boolean; complete: boolean; last: number; stalled: boolean; steers: number; failed?: boolean; returned?: boolean; until?: number };
class Tunnel {
  current?: string;
  /** The real thread last refused as UNTESTED_VERSION, re-bound if its version is admitted later. */
  untested?: any;
  pid: number | null = null;
  readonly diagnosticKey = `codex:${randomUUID()}`;
  initialized = false;
  pending = new Map<string, Pending>();
  requests = new Map<string, string>();
  owned?: Owned;
  /** The thread's running turn, from turn/started or our own turn/start; steering needs its exact id. */
  active?: string;
  /** A turn that refused turn/steer is not steered again; its messages wait for idle. */
  steerRefused?: string;
  alive = true;
  /** `backend`: the app-server socket this TUI is connected to; `listener`: the proxy socket it came in on. */
  constructor(readonly downstream: WebSocket, readonly upstream: WebSocket, readonly owner: Codex, readonly backend: string, readonly listener: string) {}
  call(method: string, params: unknown, timeout = 30_000): Promise<any> {
    const id = `agent-link:${randomUUID()}`;
    return new Promise((resolve, reject) => {
      if (!this.alive || this.upstream.readyState !== WebSocket.OPEN) { reject(new Error('TUI tunnel is disconnected')); return; }
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`native ${method} timed out; submission unknown`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.upstream.send(JSON.stringify({ id, method, params }), error => {
        if (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
      });
    });
  }
  close() {
    if (!this.alive) return;
    this.alive = false; this.owner.unbind(this);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('TUI tunnel disconnected; native submission may be unknown')); }
    this.pending.clear(); this.owner.store.candidatesFrom(this.diagnosticKey, []); this.upstream.close(); this.downstream.close();
  }
  fromTUI(data: WebSocket.RawData, binary: boolean) {
    try {
      const m = JSON.parse(data.toString());
      if (m.id !== undefined && m.method) this.requests.set(String(m.id), m.method);
      if (m.id !== undefined && !m.method && this.current) this.owner.track(this.current).waiting.delete(String(m.id));
      if (m.method === 'thread/unsubscribe' && m.params?.threadId === this.current) this.owner.unbind(this);
      if (/^turn\/(start|steer|interrupt)$/.test(m.method ?? '') && m.params?.threadId === this.current)
        this.owner.contaminate(this.current);
    } catch { /* transparent forwarding: the native server validates its own protocol */ }
    if (this.upstream.readyState === WebSocket.OPEN) this.upstream.send(data, { binary });
  }
  fromServer(data: WebSocket.RawData, binary: boolean) {
    try {
      const m = JSON.parse(data.toString());
      const p = m.id !== undefined ? this.pending.get(String(m.id)) : undefined;
      if (p && !m.method) {
        clearTimeout(p.timer); this.pending.delete(String(m.id));
        if (m.error) p.reject(new NativeError(m.error)); else p.resolve(m.result);
        return; // only daemon-injected RPC responses are consumed; all native requests pass through
      }
      if (!m.method && m.id !== undefined) {
        const method = this.requests.get(String(m.id)); this.requests.delete(String(m.id));
        if (method === 'initialize' && !m.error) this.initialized = true;
        if (['thread/start', 'thread/resume', 'thread/fork'].includes(method ?? '') && m.result?.thread)
          this.owner.bind(this, m.result.thread);
      }
      this.owner.event(this, m);
    } catch (error) { this.owner.diagnostic(String(error)); }
    if (this.downstream.readyState === WebSocket.OPEN) this.downstream.send(data, { binary });
  }
}

/** Puts a socket on record, before it appears at its path. */
type Recorder = (path: string, made: Made) => Promise<void>;
/** A proxy socket: what listens, the name it was bound to, and what tells it from another one at its path. */
type Open = { server: Server; bound: string; made: Made };
/** Native protocol proxy, not a TUI wrapper. A live TUI transport is the membership proof.
 * Peer turns use that SAME native client, so approvals are routed normally and never answered here.
 */
export class Codex implements Adapter {
  tunnels = new Set<Tunnel>();
  private open?: Open;
  private stopping = false;
  /** `agent-link stop` is deciding: a TUI that connects now is turned away and tries again. */
  held = false;
  private versions = new Set<string>();
  admitted: Admission[] = [];
  /** Owner opt-in (`config.codex.steer`): deliver into a busy thread's running turn with turn/steer. */
  steering = false;
  /** `allowlist`: the watcher's codex-admitted.json, re-read when it changes; none admits only the built-in range. */
  constructor(readonly store: Store, readonly router: Router, readonly socket: string, readonly backend: string,
    readonly diagnostic: (s: string) => void = console.error, readonly allowlist?: string) {}
  readonly tracks = new Map<string, Track>();
  /** The app-server each thread was last joined on: a stop without its TUI has to reach that one. */
  private origins = new Map<string, string>();
  private extra = new Map<string, Open>();
  /**
   * Each thread's goal status (`active`, `paused`, ...; null when it has none), from thread/goal/updated|cleared or
   * the probe's thread/goal/get. A thread with an active goal starts its next turn itself the moment one ends, so it
   * is never idle; such a thread is steered without the owner's `codex.steer` opt-in.
   */
  readonly goals = new Map<string, { status: string | null; at: number }>();
  track(native: string): Track {
    let track = this.tracks.get(native);
    if (!track) this.tracks.set(native, track = { last_event: Date.now(), answer: '', waiting: new Map(), completions: [] });
    return track;
  }
  tunnel(native: string) { return [...this.tunnels].find(t => t.alive && t.current === native); }
  /** A detached snapshot of what the thread is doing, or undefined if the proxy has seen nothing of it. */
  status(native: string): ThreadStatus | undefined {
    const t = this.tracks.get(native);
    if (!t) return;
    const copy = (c?: Completion) => c ? { ...c } : undefined;
    return { active: t.active, started: t.started, busy_since: t.busy_since, last_event: t.last_event,
      completed: copy(t.completed), first: copy(t.first), completions: t.completions.map(c => ({ ...c })),
      waiting: [...t.waiting.entries()].map(([request_id, x]) => ({ request_id, method: x.method, since: x.since })) };
  }
  /** Close the thread's TUI connection (the last step of a worker kill). */
  disconnect(native: string) { this.tunnel(native)?.close(); }
  /** Interrupt the thread's running turn and terminate its background terminals: through the TUI's own connection, or,
   * when that is gone or drops mid-way, a direct app-server connection (the shared app-server keeps running the thread
   * without its TUI). A native refusal on the TUI connection is that step's error and is not retried; any other failure
   * there switches to the backend for the rest of the stop. */
  async stop(native: string): Promise<ThreadStop> {
    const report: ThreadStop = { via: 'none', interrupted: null, terminals: [], errors: [] };
    let tunnel = this.tunnel(native); let direct: RPC | undefined;
    const call = async (method: string, params: unknown) => {
      if (tunnel?.alive) {
        report.via = 'tui';
        try { return await tunnel.call(method, params, 10_000); }
        catch (error) { if (error instanceof NativeError) throw error; tunnel = undefined; }
      }
      const backend = this.origins.get(native) ?? this.backend;
      if (!backend) throw new Error('no app-server backend configured');
      report.via = 'backend';
      if (!direct) {
        direct = await RPC.websocket(backend);
        await direct.call('initialize', { clientInfo: { name: 'agent-link', title: null, version }, capabilities: { experimentalApi: true } }, 10_000);
        direct.notify('initialized');
      }
      return direct.call(method, params, 10_000);
    };
    try {
      let turn: string | null | undefined = this.tracks.get(native)?.active ?? tunnel?.active;
      if (!turn) {
        try {
          const { thread: t } = await call('thread/read', { threadId: native, includeTurns: true });
          turn = (t?.turns ?? []).findLast((x: any) => x.status === 'inProgress')?.id;
        } catch (error) {
          // The interrupt cannot be aimed; the background terminals need only the thread id, so their clean-up goes on.
          report.errors.push({ step: 'interrupt', error: `could not read the thread's turns: ${String(error)}` });
          turn = null;
        }
      }
      if (turn) {
        try { await call('turn/interrupt', { threadId: native, turnId: turn }); report.interrupted = turn; }
        catch (error) { report.errors.push({ step: 'interrupt', error: String(error) }); }
      } else if (turn !== null) report.interrupted = 'no active turn';
      try {
        const { data = [] } = await call('thread/backgroundTerminals/list', { threadId: native }) ?? {};
        for (const term of data) {
          // Formatted here, inside this step's error handling: a malformed row ends the terminal step, never the stop.
          const row: ThreadStop['terminals'][number] = { processId: term.processId, osPid: term.osPid ?? null, command: one(term.command ?? '', 120), terminated: false };
          try { await call('thread/backgroundTerminals/terminate', { threadId: native, processId: term.processId }); row.terminated = true; }
          catch (error) { row.terminated = false; row.error = String(error); report.errors.push({ step: 'terminals', error: `${term.processId}: ${String(error)}` }); }
          report.terminals.push(row);
        }
      } catch (error) { report.errors.push({ step: 'terminals', error: String(error) }); }
    } finally { direct?.close(); }
    return report;
  }
  /** Re-reads the allowlist and joins open sessions whose refused version it now admits, without a reconnect. The others are
   * refused again: their reason names what is supported now. */
  readmit() {
    this.admitted = readAdmitted(this.allowlist);
    for (const t of this.tunnels) if (t.alive && t.untested) {
      const { status: _stale, ...thread } = t.untested; // activity is re-probed before any delivery
      this.bind(t, thread);
    }
  }
  async start(record?: Recorder) {
    if (this.allowlist) { this.admitted = readAdmitted(this.allowlist); watchFile(this.allowlist, { interval: 2000 }, () => this.readmit()); }
    this.open = await this.serve(this.socket, this.backend, record);
  }
  /** One more proxy socket, in front of another app-server. `backend` may start that server first; when it cannot, the TUI
   * is disconnected and tries again; without a reason (undefined) nothing is logged. */
  async listen(socket: string, backend: () => Promise<string>, record?: Recorder): Promise<void> {
    this.extra.set(socket, await this.serve(socket, backend, record));
  }
  async unlisten(socket: string) {
    const open = this.extra.get(socket); this.extra.delete(socket);
    for (const t of this.tunnels) if (t.listener === socket) t.close();
    if (open) await this.shut(socket, open);
  }
  /** How many TUIs are connected, through one proxy socket or through any. */
  linked(socket?: string) { return [...this.tunnels].filter(t => t.alive && (!socket || t.listener === socket)).length; }
  private async serve(path: string, backend: string | (() => Promise<string>), record?: Recorder): Promise<Open> {
    await privateDirectory(dirname(path));
    if (await lstat(path).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; }))
      throw new Error(`Codex proxy socket already exists: ${path}`);
    const server = createServer((_request, response) => { response.writeHead(400); response.end('WebSocket upgrade required'); });
    // No size cap of our own: the native TUI and app-server enforce theirs, and a cap here drops the whole tunnel
    // (Codex 0.163's plugin/list reply alone is over 16 MiB). The socket is owner-only.
    const wss = new WebSocketServer({ noServer: true, maxPayload: 0 });
    server.on('upgrade', (request, socket, head) => {
      const connect = (target: string) => {
        const upstream = overSocket(target, { handshakeTimeout: 5000, maxPayload: 0 });
        upstream.once('error', () => socket.destroy());
        socket.on('error', () => upstream.terminate());
        upstream.once('open', () => {
          if (socket.destroyed || this.stopping || this.held) { upstream.close(); socket.destroy(); return; }
          wss.handleUpgrade(request, socket, head, downstream => this.attach(new Tunnel(downstream, upstream, this, target, path), request.socket));
        });
      };
      if (this.stopping || this.held) { socket.destroy(); return; }
      if (typeof backend === 'string') { connect(backend); return; }
      const lost = () => socket.destroy(); socket.on('error', lost);
      backend().then(target => {
        socket.off('error', lost);
        if (this.stopping || this.held || socket.destroyed) socket.destroy(); else connect(target);
      }, error => { if (error) this.diagnostic(String(error)); socket.destroy(); });
    });
    // Bound in a folder of its own, inside the state directory, and then linked to the path. A link never replaces what is
    // there. The identity is read before anybody else can reach the socket.
    const folder = await mkdtemp(`${dirname(path)}/.`), bound = join(folder, 's'), own = await lstat(folder); let made: Made | undefined;
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(bound, resolve); });
      const { ino, birthtimeMs } = lstatSync(bound); made = { ino, birthtimeMs };
      await chmod(bound, 0o600);
      await record?.(path, made); // first: a daemon that is killed in between would leave a socket that its successor cannot place
      await link(bound, path);
      return { server, bound, made };
    } catch (error) { this.letGo(server, bound, made); throw error; }
    finally { await removeMade(bound, made); await removeMade(folder, own); }
  }
  /** Closes a server. Node then removes the name it bound, whatever is there by now: if that is somebody else's file, the server is
   * only let go, and false comes back. */
  private letGo(server: Server, bound: string, made?: Made): boolean {
    const now = lstatSync(bound, { throwIfNoEntry: false }), other = now && made && (now.ino !== made.ino || now.birthtimeMs !== made.birthtimeMs);
    if (other) { server.unref(); this.diagnostic(`left ${bound} alone: it is not agent-link's`); } else server.close();
    return !other;
  }
  private async shut(path: string, { server, bound, made }: Open): Promise<boolean> {
    const closed = this.letGo(server, bound, made);
    await removeOwnedSocket(path, made.ino, made.birthtimeMs);
    return closed;
  }
  private attach(tunnel: Tunnel, socket: Socket) {
    const { downstream, upstream } = tunnel; this.tunnels.add(tunnel);
    void peerPid(socket).then(pid => {
      tunnel.pid = pid;
      // A refusal recorded before the lookup finished still names the refused process.
      if (tunnel.alive) this.store.candidatesPid(tunnel.diagnosticKey, pid);
      if (!tunnel.alive || !tunnel.current) return;
      const e = this.store.endpointFor('codex', tunnel.current);
      if (e?.joined) this.store.endpointPid(e.id, pid);
    });
    downstream.on('message', (data, binary) => tunnel.fromTUI(data, binary));
    upstream.on('message', (data, binary) => tunnel.fromServer(data, binary));
    for (const ws of [upstream, downstream]) {
      ws.on('close', () => { tunnel.close(); this.tunnels.delete(tunnel); });
      ws.on('error', () => { tunnel.close(); this.tunnels.delete(tunnel); });
    }
  }
  bind(t: Tunnel, thread: any) {
    const refuse = (code: string, reason: string, more = {}) => this.store.candidatesFrom(t.diagnosticKey, [{ harness: 'codex', pid: t.pid,
      cwd: thread.cwd ?? '?', ...(typeof thread.id === 'string' ? { native: thread.id } : {}), code, reason, ...more }]);
    // Codex loads an ephemeral title-helper thread beside the visible one. It is not a peer, and it must not
    // replace the tunnel's real refusal reason or unbind the visible thread it serves.
    if (thread.ephemeral || thread.threadSource === 'thread_title') return;
    t.untested = undefined;
    if (!t.initialized || !thread.id) {
      this.unbind(t); refuse('INELIGIBLE_THREAD', 'thread is uninitialized or has no id'); return;
    }
    if (!codexAdmitted(thread.cliVersion, this.admitted)) {
      this.unbind(t); t.untested = thread;
      this.versions.add(thread.cliVersion); this.diagnostic(`Codex ${thread.cliVersion} not validated; native joining refused`);
      const { reason, ...more } = codexRefusal(thread.cliVersion, this.admitted);
      refuse('UNTESTED_VERSION', reason, more); return;
    }
    if (t.current !== thread.id) this.unbind(t);
    t.current = thread.id; this.origins.set(thread.id, t.backend);
    this.store.candidatesFrom(t.diagnosticKey, []);
    const old = this.store.endpointFor('codex', thread.id);
    // The native id is never inferred from timing/cwd. A successful TUI RPC response names it.
    // The first name seen (or the one spawn pinned) is kept: Codex retitles threads, and peers address by name.
    // A subagent thread opened in the TUI still joins as a peer; the flag lets owners (the Paradev pane reporter) tell
    // it from the session's main thread.
    const subagent = typeof thread.parentThreadId === 'string' || (typeof thread.source === 'object' && thread.source !== null && 'subAgent' in thread.source);
    this.store.join({ native: thread.id, harness: 'codex', name: old?.name ?? (thread.name || `codex-${thread.id.slice(-8)}`),
      cwd: thread.cwd, binding: `${t.backend}:${thread.id}`, seen: old?.seen ?? Date.now(), pid: t.pid, subagent,
      activity: thread.status?.type === 'idle' ? 'idle' : thread.status?.type === 'active' ? 'busy' : 'unknown' });
  }
  unbind(t: Tunnel) {
    const previous = t.current; t.current = undefined; t.active = undefined;
    if (t.owned) t.owned.clean = false;
    if (previous && ![...this.tunnels].some(other => other !== t && other.alive && other.current === previous)) {
      const e = this.store.endpointFor('codex', previous);
      if (e) this.store.leave(e.id);
    }
  }
  contaminate(native: string | undefined) {
    for (const t of this.tunnels) if (t.current === native && t.owned) t.owned.clean = false;
  }
  event(t: Tunnel, event: any) {
    const p = event.params ?? {}; const owned = t.owned;
    if (t.current && (!p.threadId || p.threadId === t.current)) {
      if (event.method === 'turn/started') t.active = p.turn?.id ?? p.turnId;
      if (event.method === 'turn/completed' || (event.method === 'thread/status/changed' && p.status?.type !== 'active')) t.active = undefined;
      if (event.method === 'thread/goal/updated') this.goals.set(t.current, { status: p.goal?.status ?? null, at: Date.now() });
      if (event.method === 'thread/goal/cleared') this.goals.set(t.current, { status: null, at: Date.now() });
      this.observe(this.track(t.current), event);
      const found = this.store.endpointFor('codex', t.current); const e = found?.joined ? found : undefined;
      if (e) {
        if (event.method === 'turn/started') this.store.activity(e.id, 'busy');
        if (event.method === 'turn/completed') this.store.activity(e.id, 'idle');
        if (event.method === 'thread/status/changed') this.store.activity(e.id, p.status?.type === 'idle' ? 'idle' : p.status?.type === 'active' ? 'busy' : 'unknown');
      }
    }
    if (!owned) return;
    if (p.threadId && p.threadId !== t.current) return;
    // Approval requests are forwarded untouched. The daemon records attention, never consent.
    if (event.id !== undefined && (p.turnId === owned.turn || !p.turnId) && needsHuman(event.method)) {
      this.store.notice(this.store.message(owned.message), `waiting on human/native request: ${event.method}`);
    }
    // Forwarding prefers the event's own turnId and requires it to match the owned turn; the status view above (`active`)
    // and `observe` prefer turn.id and accept a missing one. Different rules for different questions: do not merge them.
    const turn = p.turnId ?? p.turn?.id;
    if (!owned.turn && event.method === 'turn/started') owned.turn = turn;
    if (!turn || turn !== owned.turn) return;
    owned.last = Date.now();
    if (event.method === 'item/completed' && finalAnswer(p.item)) owned.answer = p.item.text ?? '';
    if (event.method === 'turn/completed') {
      owned.complete = true;
      if (p.turn?.status !== 'completed') owned.clean = false;
      setImmediate(() => this.flush());
    }
  }
  private observe(track: Track, event: any) {
    if (!event.method) return; // responses to the TUI's own requests are not turn progress
    const p = event.params ?? {}; const now = Date.now(); track.last_event = now;
    if (event.id !== undefined && needsHuman(event.method))
      track.waiting.set(String(event.id), { method: event.method, since: now });
    if (event.method === 'serverRequest/resolved' && p.requestId !== undefined) track.waiting.delete(String(p.requestId));
    if (event.method === 'turn/started') {
      track.active = p.turn?.id ?? p.turnId; track.started = now; track.busy_since ??= now; track.answer = '';
    }
    // Status accepts an answer without a turnId, or before the turn is known; forwarding (above) requires the match.
    if (event.method === 'item/completed' && finalAnswer(p.item) &&
      (!p.turnId || !track.active || p.turnId === track.active)) track.answer = p.item.text ?? '';
    if (event.method === 'turn/completed') {
      const id = p.turn?.id ?? p.turnId ?? track.active;
      if (id) {
        track.completed = { id, status: p.turn?.status ?? 'unknown', answer: track.answer, started: track.active === id ? track.started ?? null : null, at: now };
        track.completions = [...track.completions, track.completed].slice(-20);
        track.first ??= track.completed;
      }
      track.active = undefined; track.started = undefined; track.busy_since = undefined; track.answer = ''; track.waiting.clear();
    }
    if (event.method === 'thread/status/changed') {
      if (p.status?.type === 'active') track.busy_since ??= now; else track.busy_since = undefined;
    }
  }
  /** Replaced turns whose answer could not be forwarded: flush() tries them again. Memory only: after a restart such a
   * request expires unanswered. */
  private unforwarded = new Set<Owned>();
  flush() {
    for (const w of this.unforwarded) if (this.flushOwned(w) !== 'failed') this.unforwarded.delete(w);
    for (const t of this.tunnels) if (t.owned && this.flushOwned(t.owned) === 'done') t.owned = undefined;
  }
  /** One owned turn: its stall notice while it runs, then its answer once the turn is complete and its submission
   * committed. Never throws: a failure is logged once per turn, and until the request has expired the caller keeps the
   * record for the next flush. */
  private flushOwned(w: Owned): 'done' | 'waiting' | 'failed' {
    try {
      const m = this.store.message(w.message);
      if (!w.complete && !w.stalled && Date.now() - w.last > 300_000) {
        w.stalled = true; w.clean = false;
        this.store.notice(m, 'native turn stalled for five minutes; awaiting confirmed idle');
      }
      // A steer still in flight decides whether the turn carries peer input; its answer waits for that outcome.
      if (!w.complete || w.steers || m.state !== 'delivered' || w.turn !== m.turn_id) return 'waiting';
      this.router.completed(m.id, w.turn!, w.answer, w.clean);
      return 'done';
    } catch (error) {
      if (!w.failed) console.error(`Codex turn for ${w.message} not settled; trying again: ${String(error)}`);
      w.failed = true;
      // The answer of a finished turn is no use once its request has expired. That is at most one ttl from here, provided
      // that deliver() has returned: the request's answer window starts then.
      if (w.complete && w.returned && Date.now() >= (w.until ??= Date.now() + this.router.limits.ttl)) return 'done';
      return 'failed';
    }
  }
  async probe(endpoint: Endpoint): Promise<'idle' | 'busy' | 'gone'> {
    const t = [...this.tunnels].find(t => t.alive && t.current === endpoint.native);
    if (!t) return 'gone';
    try {
      const { thread } = await t.call('thread/read', { threadId: endpoint.native, includeTurns: false }, 3000);
      if (!t.alive || t.current !== endpoint.native) return 'gone';
      const activity = thread.status?.type === 'idle' ? 'idle' : thread.status?.type === 'active' ? 'busy' : 'unknown';
      this.store.activity(endpoint.id, activity);
      if (activity === 'busy' && !this.steering) await this.goal(t, endpoint.native);
      return thread.status?.type === 'idle' ? 'idle' : 'busy';
    } catch { return t.alive && t.current === endpoint.native ? 'busy' : 'gone'; }
  }
  /** Learns a busy thread's goal status when no notification has said it within the last 30 s. */
  private async goal(t: Tunnel, native: string) {
    const known = this.goals.get(native);
    if (known && Date.now() - known.at < GOAL_FRESH_MS) return;
    // A goal notification that arrives while the lookup is in flight is newer than its answer, and wins.
    const settle = (status: string | null) => { if (this.goals.get(native) === known) this.goals.set(native, { status, at: Date.now() }); };
    try {
      const { goal } = await t.call('thread/goal/get', { threadId: native }, 3000);
      settle(goal?.status ?? null);
    } catch { settle(null); } // no goal surface, or no answer: not a goal thread
  }
  async deliver(endpoint: Endpoint, message: Message, text: string): Promise<Delivery> {
    const t = [...this.tunnels].find(t => t.alive && t.current === endpoint.native);
    if (!t) return { state: 'gone', reason: 'no TUI is attached through the agent-link native proxy' };
    if (t.owned?.complete) {
      // Its deferred flush may not have run yet, and the record is replaced below: forward its answer now. A failure
      // here is about the old answer: flush() tries that one again, and this delivery goes on.
      if (this.flushOwned(t.owned) === 'failed') this.unforwarded.add(t.owned);
    }
    if (t.owned && !t.owned.complete) {
      // A stalled/uncertain turn must be confirmed idle; never forward its output as a clean answer.
      t.owned.clean = false; t.owned = undefined;
    }
    const owned: Owned = { message: message.id, answer: '', clean: true, complete: false, last: Date.now(), stalled: false, steers: 0 };
    t.owned = owned;
    try {
      const result = await t.call('turn/start', { threadId: endpoint.native, input: [{ type: 'text', text }] });
      owned.turn = result.turn.id; t.active = owned.turn;
      return { state: 'delivered', turn: owned.turn };
    } catch (error) {
      owned.clean = false;
      if (error instanceof NativeError && /busy|active turn|already.*running/i.test(error.message)) { t.owned = undefined; return { state: 'busy' }; }
      if (error instanceof NativeError) { t.owned = undefined; return { state: 'refused', reason: error.message }; }
      throw error;
    } finally { owned.returned = true; }
  }
  canSteer(endpoint: Endpoint) {
    const t = [...this.tunnels].find(t => t.alive && t.current === endpoint.native);
    const goal = this.goals.get(endpoint.native)?.status === 'active';
    return (this.steering || goal) && !!t?.active && t.steerRefused !== t.active;
  }
  /** Peer input joins the running turn; only threadId, expectedTurnId and input are sent, never settings. */
  async steer(endpoint: Endpoint, message: Message, text: string): Promise<Delivery> {
    const t = [...this.tunnels].find(t => t.alive && t.current === endpoint.native);
    if (!t) return { state: 'gone', reason: 'no TUI is attached through the agent-link native proxy' };
    const turn = t.active;
    if (!turn) return { state: 'busy' };
    // The turn may complete before Codex answers the steer, so its automatic answer is held until then.
    const owned = t.owned && (!t.owned.turn || t.owned.turn === turn) ? t.owned : undefined;
    if (owned) owned.steers++;
    try {
      const result = await t.call('turn/steer', { threadId: endpoint.native, expectedTurnId: turn, input: [{ type: 'text', text }] });
      // The turn now carries peer input, so its final answer is no longer one request's answer.
      if (owned) owned.clean = false;
      return { state: 'delivered', turn: result?.turnId ?? turn };
    } catch (error) {
      // Refused (turn ended, review/compact turn, ...): nothing was added; wait for idle and turn/start.
      if (error instanceof NativeError) { t.steerRefused = turn; return { state: 'busy' }; }
      if (owned) owned.clean = false; // uncertain: the input may have been added
      throw error;
    } finally {
      if (owned) { owned.steers--; setImmediate(() => this.flush()); }
    }
  }
  async close() {
    this.stopping = true;
    if (this.allowlist) unwatchFile(this.allowlist);
    for (const t of this.tunnels) { t.close(); t.upstream.terminate(); t.downstream.terminate(); }
    for (const socket of [...this.extra.keys()]) await this.unlisten(socket);
    if (this.open) { const closed = once(this.open.server, 'close'); if (await this.shut(this.socket, this.open)) await closed; }
  }
}
