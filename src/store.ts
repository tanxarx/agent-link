import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { APIError, integer } from './errors.js';

export type Candidate = { harness: Harness; pid: number | null; cwd: string; native?: string; code: string; reason: string; since: number;
  /** Only for a Codex release that is not verified (src/compatibility.ts). */
  observed?: string | null; supported?: string[]; suggested?: string };
export type Event = { seq: number; type: string; data: any };

export type Harness = 'claude' | 'pi' | 'codex' | 'grok' | 'service';
export type Endpoint = {
  id: string; native: string; harness: Harness; generation: number; name: string;
  cwd: string; joined: boolean; seen: number; binding: string;
  left_at?: number | null; activity?: 'idle' | 'busy' | 'unknown'; pid?: number | null;
  /** A Codex subagent thread (Codex sets `parentThreadId` or `source.subAgent`), not a session's main thread. */
  subagent?: boolean;
};
export type Message = {
  id: string; conversation_id: string; in_reply_to: string | null;
  kind: 'notification' | 'request'; from_id: string; from_gen: number;
  to_id: string; to_gen: number; body: string; hop: number; created: number;
  expires_at: number; state: 'queued' | 'delivered' | 'failed' | 'unknown' | 'resolved';
  reason: string | null; turn_id: string | null;
  request_state: 'open' | 'answered' | 'unanswered' | null;
  updated_seq?: number; resent_from?: string | null;
};
export type WorkerState = 'spawning' | 'starting' | 'ready' | 'failed' | 'killed' | 'exited';
/** A Codex TUI that `agent-link spawn` started in tmux; its endpoint is bound by pid, never by name or cwd. */
export type Worker = {
  id: string; name: string; request_id: string | null; state: WorkerState; reason: string | null;
  created: number; updated: number; cwd: string; worktree: string | null; branch: string | null;
  scope_path: string | null; scope_sha256: string | null; orchestrator: string | null; hang_minutes: number;
  endpoint_id: string | null; thread_id: string | null; pid: number | null; pid_start: string | null;
  tmux_session: string | null; tmux_socket: string | null; pane_id: string | null; pane_pid: number | null; pane_start?: string | null;
  codex_bin: string | null; kickoff_turn: string | null; joined_ms: number | null; ready_ms: number | null;
  /** Absolute tmux binary the spawn used, so the daemon (launchd's PATH) can reach the same server. */
  tmux_bin: string | null;
  /** 1 when spawn tagged the tmux session with AGENT_LINK_WORKER=<id>; such a session is killed only if it carries the tag. */
  tmux_tag?: number | null;
  /** The spawn CLI's lease: while it is a live process with this start time, it owns a spawning/starting worker. */
  spawner_pid: number | null; spawner_start: string | null;
};
export const LIVE_WORKER: WorkerState[] = ['spawning', 'starting', 'ready'];
const WORKER_FIELDS = ['state', 'reason', 'worktree', 'branch', 'endpoint_id', 'thread_id', 'pid', 'pid_start', 'tmux_session', 'tmux_socket',
  'pane_id', 'pane_pid', 'pane_start', 'codex_bin', 'kickoff_turn', 'joined_ms', 'ready_ms', 'tmux_bin', 'tmux_tag'] as const;
export const uid = (prefix: string) => `${prefix}_${randomUUID()}`;
const endpointRow = (e: any): Endpoint => ({ ...e, joined: Boolean(e.joined), subagent: Boolean(e.subagent) });

/** The mailbox reads, by name: the Store runs exactly these, and tests check their query plans. Frozen: no importer can
 * substitute a statement for the Store to run on its private connection. */
export const READS = Object.freeze({
  queued: "SELECT * FROM messages WHERE state='queued' ORDER BY created,rowid",
  queueHead: "SELECT * FROM messages WHERE state='queued' AND to_id=? ORDER BY created,rowid LIMIT 1",
  // Steps from one recipient to the next through queue_target, then finds each one's first row by a search on that index:
  // the cost grows with the recipients that have queued mail, not with the queue.
  queueHeads: `WITH RECURSIVE recipients(id) AS (
      SELECT min(to_id) FROM messages INDEXED BY queue_target WHERE state='queued'
      UNION ALL
      SELECT (SELECT min(to_id) FROM messages INDEXED BY queue_target WHERE state='queued' AND to_id>r.id)
        FROM recipients r WHERE r.id IS NOT NULL)
    SELECT m.* FROM recipients r CROSS JOIN messages m ON m.rowid=(
      SELECT rowid FROM messages INDEXED BY queue_target WHERE state='queued' AND to_id=r.id ORDER BY created,rowid LIMIT 1)
    WHERE r.id IS NOT NULL ORDER BY m.created,m.rowid`,
  inbox: `SELECT m.* FROM messages m WHERE m.state='queued' AND m.to_id=? AND m.to_gen=? AND m.expires_at>?
    AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.message_id=m.id AND a.outcome='pending') ORDER BY m.created,m.rowid LIMIT ?`,
  inboxCount: `SELECT COUNT(*) AS n FROM messages m WHERE m.state='queued' AND m.to_id=? AND m.to_gen=? AND m.expires_at>?
    AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.message_id=m.id AND a.outcome='pending')`,
  live: "SELECT * FROM messages WHERE (state='queued' OR request_state='open') ORDER BY created,rowid",
  expiryRows: "SELECT id,to_id,to_gen,expires_at,state,request_state FROM messages WHERE (state='queued' OR request_state='open') ORDER BY created,rowid",
  count: 'SELECT COUNT(*) AS n FROM messages WHERE state=?',
  pair: 'SELECT COUNT(*) AS n FROM messages WHERE from_id=? AND to_id=? AND created>?',
  sentSince: 'SELECT 1 FROM messages WHERE from_id=? AND to_id=? AND created>=? LIMIT 1',
  sentBetween: 'SELECT 1 FROM messages WHERE from_id=? AND to_id=? AND created>=? AND created<? LIMIT 1',
  inFlight: "SELECT 1 FROM attempts WHERE message_id=? AND outcome='pending'",
  forTarget: "SELECT * FROM messages WHERE (state='queued' OR request_state='open') AND to_id=? ORDER BY created,rowid",
  queuedCount: "SELECT COUNT(*) AS n FROM messages WHERE state='queued' AND to_id=?",
  unsent: 'SELECT * FROM notices WHERE sent=0 ORDER BY rowid',
  // Endpoint reads for the discovery, tick and delivery paths: left endpoints are never deleted (messages and workers
  // name them), so these must not grow with them. rowid order is the order of the whole-table read (a rowid table).
  endpointById: 'SELECT * FROM endpoints WHERE id=?',
  endpointByNative: 'SELECT * FROM endpoints WHERE harness=? AND native=?',
  joinedEndpoints: 'SELECT * FROM endpoints WHERE joined=1 ORDER BY rowid',
  // Lookups by a caller's text select candidates only; the Store then compares each value it read back with ===. The two
  // differ: node:sqlite binds a lone surrogate as U+FFFD, and some Node versions (22) read a stored text only up to its
  // first NUL, others (26) all of it. So the candidates for X are X and X followed by a NUL and anything: the range from X
  // up to X with a character 1 added. Different stored texts may or may not read back alike: check every candidate.
  joinedAliases: `SELECT * FROM endpoints WHERE joined=1 AND
    ((name>=? AND name<?||char(1)) OR (native>=? AND native<?||char(1))) ORDER BY rowid`,
  // Worker reads for the monitor, lookups and reservations: ended workers are never deleted. The states are LIVE_WORKER,
  // written as in the workers_live index, which SQLite uses only for the same condition.
  liveWorkers: "SELECT * FROM workers WHERE state IN ('spawning','starting','ready') ORDER BY created,rowid",
  workerById: 'SELECT * FROM workers WHERE id=?',
  workerByRequest: 'SELECT * FROM workers WHERE request_id>=? AND request_id<?||char(1) ORDER BY created,rowid',
  // Candidates by name or id, the most recent first. Of the rows with exactly this name only the newest: the same stored
  // text always reads back the same, so the rest of a long history of one name could not match if that one does not.
  workerByName: `SELECT * FROM workers WHERE rowid IN (
      SELECT * FROM (SELECT rowid FROM workers WHERE name=? ORDER BY created DESC,rowid DESC LIMIT 1)
      UNION ALL SELECT rowid FROM workers WHERE name>? AND name<?||char(1)
      UNION ALL SELECT rowid FROM workers WHERE id>=? AND id<?||char(1))
    ORDER BY created DESC,rowid DESC`,
  noticesFor: 'SELECT reason,sent FROM notices WHERE message_id=?',
  traceAttempts: 'SELECT * FROM attempts WHERE message_id=?',
  traceNotices: 'SELECT * FROM notices WHERE message_id=?',
  traceActions: 'SELECT * FROM owner_actions WHERE message_id=? OR new_message_id=? ORDER BY created,rowid',
} as const);

/** Only the daemon opens this database. Every acceptance and reply closure is atomic. */
export class Store {
  /** Private at run time, not only in types: every read and write of the mailbox goes through this class. */
  readonly #db: DatabaseSync;
  /** Open transaction frames: 0 outside, 1 inside BEGIN IMMEDIATE, more inside savepoints. */
  #depth = 0;
  private diagnostics = new Map<string, Candidate[]>();
  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS endpoints (
        id TEXT PRIMARY KEY, native TEXT NOT NULL, harness TEXT NOT NULL,
        generation INTEGER NOT NULL, name TEXT NOT NULL, cwd TEXT NOT NULL,
        joined INTEGER NOT NULL, seen INTEGER NOT NULL, binding TEXT NOT NULL,
        UNIQUE(harness, native));
      CREATE INDEX IF NOT EXISTS endpoints_joined ON endpoints(joined);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, in_reply_to TEXT,
        kind TEXT NOT NULL, from_id TEXT NOT NULL, from_gen INTEGER NOT NULL,
        to_id TEXT NOT NULL, to_gen INTEGER NOT NULL, body TEXT NOT NULL,
        hop INTEGER NOT NULL, created INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        state TEXT NOT NULL, reason TEXT, turn_id TEXT, request_state TEXT);
      CREATE INDEX IF NOT EXISTS queue ON messages(state, created);
      CREATE TABLE IF NOT EXISTS invocations (
        caller TEXT NOT NULL, key TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(caller,key));
      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, started INTEGER NOT NULL,
        outcome TEXT NOT NULL, native_turn TEXT);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notices (
        id TEXT PRIMARY KEY, message_id TEXT NOT NULL, reason TEXT NOT NULL,
        sent INTEGER NOT NULL DEFAULT 0, UNIQUE(message_id,reason));
      CREATE TABLE IF NOT EXISTS workers (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, request_id TEXT UNIQUE, state TEXT NOT NULL, reason TEXT,
        created INTEGER NOT NULL, updated INTEGER NOT NULL, cwd TEXT NOT NULL, worktree TEXT, branch TEXT,
        scope_path TEXT, scope_sha256 TEXT, orchestrator TEXT, hang_minutes REAL NOT NULL,
        endpoint_id TEXT, thread_id TEXT, pid INTEGER, pid_start TEXT, tmux_session TEXT, tmux_socket TEXT,
        pane_id TEXT, pane_pid INTEGER, codex_bin TEXT, kickoff_turn TEXT, joined_ms INTEGER, ready_ms INTEGER);
    `);
    // Additive, atomic migration of pre-owner-API mailboxes.
    this.transaction(() => {
    const add = (table: string, column: string, declaration: string) => {
      if (!(this.#db.prepare(`PRAGMA table_info(${table})`).all() as any[]).some(c => c.name === column))
        this.#db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`);
    };
    add('endpoints', 'left_at', 'INTEGER'); add('endpoints', 'activity', "TEXT NOT NULL DEFAULT 'unknown'"); add('endpoints', 'pid', 'INTEGER');
    add('endpoints', 'subagent', 'INTEGER NOT NULL DEFAULT 0');
    add('messages', 'updated_seq', 'INTEGER NOT NULL DEFAULT 0'); add('messages', 'resent_from', 'TEXT');
    add('workers', 'tmux_bin', 'TEXT'); add('workers', 'spawner_pid', 'INTEGER'); add('workers', 'spawner_start', 'TEXT'); add('workers', 'tmux_tag', 'INTEGER');
    // The pane process's start, read by the daemon when the pane is reported: worker.bind checks the pane is still it.
    add('workers', 'pane_start', 'TEXT');
    this.#db.exec(`CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS message_changes ON messages(updated_seq);
      CREATE TABLE IF NOT EXISTS owner_actions (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, action TEXT NOT NULL,
        created INTEGER NOT NULL, new_message_id TEXT, previous_state TEXT NOT NULL, confirm_duplicate INTEGER NOT NULL);
      -- One stable token per Grok native session (src/grok.ts): a leader keeps an attached MCP server (and its env) across reloads.
      CREATE TABLE IF NOT EXISTS grok_tokens (native TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE);
      -- The reads below on a large history: in-flight checks, pair windows, deadlines, unsent notices.
      CREATE INDEX IF NOT EXISTS attempt_message ON attempts(message_id, outcome);
      CREATE INDEX IF NOT EXISTS pair ON messages(from_id, to_id, created);
      CREATE INDEX IF NOT EXISTS owner_action_message ON owner_actions(message_id);
      CREATE INDEX IF NOT EXISTS owner_action_resend ON owner_actions(new_message_id);
      CREATE INDEX IF NOT EXISTS due ON messages(expires_at) WHERE state='queued' OR request_state='open';
      -- One recipient's queued mail in arrival order; the live workers; the workers that have had a name.
      CREATE INDEX IF NOT EXISTS queue_target ON messages(to_id, created) WHERE state='queued';
      CREATE INDEX IF NOT EXISTS workers_live ON workers(created) WHERE state IN ('spawning','starting','ready');
      CREATE INDEX IF NOT EXISTS workers_name ON workers(name, created);
      -- Keyed on the constant sent column, so its entries are in rowid order: the unsent notices in the order they were raised.
      CREATE INDEX IF NOT EXISTS unsent ON notices(sent) WHERE sent=0;`);
    // SQL triggers cover all mutation paths, including recovery and adapter-owned writes.
    const json = (table: string, prefix: string) => (this.#db.prepare(`PRAGMA table_info(${table})`).all() as any[])
      .map(c => `'${c.name}',${prefix}.${c.name}`).join(',');
    // An endpoint event carries every column the trigger was built with: rebuild a trigger that predates a column.
    const columns = (this.#db.prepare('PRAGMA table_info(endpoints)').all() as any[]).map(c => c.name as string);
    for (const op of ['INSERT', 'UPDATE']) {
      const trigger = this.#db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(`owner_endpoint_${op}`) as any;
      if (trigger && columns.some(c => !String(trigger.sql).includes(`'${c}',NEW.${c}`))) this.#db.exec(`DROP TRIGGER owner_endpoint_${op}`);
    }
    for (const op of ['INSERT', 'UPDATE'] as const) {
      this.#db.exec(`CREATE TRIGGER IF NOT EXISTS owner_message_${op} AFTER ${op === 'UPDATE' ? 'UPDATE OF state,reason,turn_id,request_state' : op} ON messages
        ${op === 'UPDATE' ? 'WHEN OLD.state IS NOT NEW.state OR OLD.reason IS NOT NEW.reason OR OLD.turn_id IS NOT NEW.turn_id OR OLD.request_state IS NOT NEW.request_state' : ''}
        BEGIN
          INSERT INTO events(type,data) VALUES('message.${op === 'INSERT' ? 'created' : 'changed'}','{}');
          UPDATE messages SET updated_seq=last_insert_rowid() WHERE id=NEW.id;
          UPDATE events SET data=(SELECT json_object(${json('messages', 'm')}) FROM messages m WHERE m.id=NEW.id) WHERE seq=last_insert_rowid();
        END;`);
      this.#db.exec(`CREATE TRIGGER IF NOT EXISTS owner_endpoint_${op} AFTER ${op} ON endpoints
        ${op === 'UPDATE' ? 'WHEN OLD.joined IS NOT NEW.joined OR OLD.generation IS NOT NEW.generation OR OLD.name IS NOT NEW.name OR OLD.cwd IS NOT NEW.cwd OR OLD.activity IS NOT NEW.activity OR OLD.pid IS NOT NEW.pid OR OLD.seen IS NOT NEW.seen OR OLD.binding IS NOT NEW.binding OR OLD.left_at IS NOT NEW.left_at OR OLD.subagent IS NOT NEW.subagent' : ''}
        BEGIN INSERT INTO events(type,data) VALUES(${op === 'INSERT' ? "'endpoint.joined'" : "CASE WHEN OLD.joined=0 AND NEW.joined=1 THEN 'endpoint.joined' WHEN OLD.joined=1 AND NEW.joined=0 THEN 'endpoint.left' ELSE 'endpoint.changed' END"},json_object(${json('endpoints', 'NEW')})); END;`);
      for (const [table, type] of [['attempts', 'attempt'], ['notices', 'notice'], ['settings', 'paused']]) {
        this.#db.exec(`CREATE TRIGGER IF NOT EXISTS owner_${table}_${op} AFTER ${op} ON ${table}
          ${table === 'settings' ? "WHEN NEW.key='paused'" : ''}
          BEGIN INSERT INTO events(type,data) VALUES('${type}',json_object(${json(table, 'NEW')})); END;`);
      }
    }
    this.#db.exec(`INSERT INTO events(type,data) SELECT 'message.created',json_object(${json('messages', 'm')}) FROM messages m WHERE updated_seq=0;
      UPDATE messages SET updated_seq=(SELECT seq FROM events WHERE json_extract(data,'$.id')=messages.id AND type='message.created' ORDER BY seq DESC LIMIT 1) WHERE updated_seq=0;
      UPDATE events SET data=json_set(data,'$.updated_seq',seq) WHERE type='message.created' AND json_extract(data,'$.updated_seq')=0;`);
    // A pending attempt is not proof of a safe-to-retry queue entry.
    this.#db.exec(`UPDATE messages SET state='unknown', reason='daemon restarted during submission'
      WHERE id IN (SELECT message_id FROM attempts WHERE outcome='pending');
      UPDATE attempts SET outcome='unknown' WHERE outcome='pending';`);
    for (const m of this.#db.prepare("SELECT * FROM messages WHERE state='unknown' ORDER BY created,rowid").all() as Message[]) this.notice(m, 'submission unknown after restart; not retried');
    });
  }
  /** Run `work` atomically. The outermost frame is BEGIN IMMEDIATE … COMMIT; a frame opened inside it is a SAVEPOINT,
   * released on success and rolled back on a throw (then the error is rethrown), so an inner failure never leaves partial
   * writes even if a caller catches it and carries on. A body that returns a promise is refused: it would run outside. */
  transaction<T>(work: () => T): T {
    // An async function is refused before it runs: everything after its first await would run outside this transaction.
    if ((work as any)?.constructor?.name === 'AsyncFunction') throw new TypeError('a transaction body must be synchronous; an async body would run outside the transaction');
    const depth = this.#depth, savepoint = `frame_${depth}`;
    this.#db.exec(depth === 0 ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.#depth = depth + 1;
    try {
      const value = work();
      if (typeof (value as any)?.then === 'function') throw new TypeError('a transaction body must be synchronous; an async body would run outside the transaction');
      this.#db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${savepoint}`);
      return value;
    } catch (error) {
      // The body's error is the one reported. SQLite may already have ended the transaction (an I/O or disk-full error,
      // a RAISE(ROLLBACK)); a rollback that then fails is attached to it, never put in its place.
      try { this.#db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}`); }
      catch (rollback) {
        const why = String((rollback as Error)?.message ?? rollback);
        // Attached when the error can carry it; otherwise logged. Never thrown in the body's error's place.
        try { if (error instanceof Error && Object.isExtensible(error)) (error as any).rollbackError = why; else console.error(`rollback after a failed transaction also failed: ${why}`); }
        catch { console.error(`rollback after a failed transaction also failed: ${why}`); }
      }
      throw error;
    } finally { this.#depth = depth; }
  }
  close() { this.#db.close(); }
  /** Every endpoint, joined and left: grows with history. Owner reads only; hot paths use the narrow reads below. */
  endpoints(): Endpoint[] {
    return (this.#db.prepare('SELECT * FROM endpoints').all() as any[]).map(endpointRow);
  }
  /** Joined endpoints only, in the same order as endpoints(). */
  joinedEndpoints(): Endpoint[] {
    return (this.#db.prepare(READS.joinedEndpoints).all() as any[]).map(endpointRow);
  }
  findEndpoint(id: string): Endpoint | undefined {
    const e = this.#db.prepare(READS.endpointById).get(id);
    return e ? endpointRow(e) : undefined;
  }
  /** The one endpoint (joined or left) for a native session of a harness: UNIQUE(harness, native). */
  endpointFor(harness: Endpoint['harness'], native: string): Endpoint | undefined {
    const e = this.#db.prepare(READS.endpointByNative).get(harness, native);
    return e ? endpointRow(e) : undefined;
  }
  endpoint(id: string): Endpoint {
    const e = this.findEndpoint(id);
    if (!e) throw new APIError('UNKNOWN_ENDPOINT', 'unknown endpoint');
    return e;
  }
  join(input: Omit<Endpoint, 'id' | 'generation' | 'joined'>): Endpoint {
    const old = this.endpointFor(input.harness, input.native);
    const nativePeer = input.harness === 'claude' || input.harness === 'pi';
    const generation = old ? old.generation + (old.binding !== input.binding || (!old.joined && !nativePeer) ? 1 : 0) : 1;
    const row = { ...input, id: old?.id ?? uid('ep'), generation, joined: true, left_at: null,
      activity: input.activity ?? 'unknown', pid: input.pid ?? null, subagent: Boolean(input.subagent) };
    this.#db.prepare(`INSERT INTO endpoints(id,native,harness,generation,name,cwd,joined,seen,binding,left_at,activity,pid,subagent) VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?,?)
      ON CONFLICT(harness,native) DO UPDATE SET generation=excluded.generation,
      name=excluded.name,cwd=excluded.cwd,joined=1,seen=excluded.seen,binding=excluded.binding,
      left_at=NULL,activity=excluded.activity,pid=excluded.pid,subagent=excluded.subagent`)
      .run(row.id, row.native, row.harness, generation, row.name, row.cwd, 1, row.seen, row.binding, row.activity, row.pid, row.subagent ? 1 : 0);
    return row;
  }
  rename(id: string, name: string) { this.#db.prepare('UPDATE endpoints SET name=? WHERE id=?').run(name, id); }
  leave(id: string) { this.#db.prepare("UPDATE endpoints SET joined=0,left_at=?,activity='unknown' WHERE id=? AND joined=1").run(Date.now(), id); }
  activity(id: string, activity: Endpoint['activity']) {
    this.#db.prepare('UPDATE endpoints SET activity=? WHERE id=? AND joined=1').run(activity ?? 'unknown', id);
  }
  resolve(value: string): Endpoint {
    // The message frame names a sender as `<id>@<generation>`; a model answering it often copies that whole token.
    const at = /^(ep_[^@\s]+)@(\d+)$/.exec(value);
    if (at) {
      const e = this.findEndpoint(at[1]);
      if (!e?.joined || e.id !== at[1]) throw new Error(`no joined target: ${value}`);
      if (e.generation !== Number(at[2])) throw new Error(`target ${at[1]} restarted (now generation ${e.generation}, not ${at[2]}); it may not know this conversation`);
      return e;
    }
    if (typeof value !== 'string') throw new Error(`no joined target: ${value}`);
    const exact = this.findEndpoint(value);
    if (exact?.joined && exact.id === value) return exact;
    const hits = (this.#db.prepare(READS.joinedAliases).all(value, value, value, value) as any[]).map(endpointRow)
      .filter(e => e.name === value || e.native === value);
    if (hits.length !== 1) throw new Error(hits.length ?
      `ambiguous target: ${hits.map(e => `${e.name} (${e.id})`).join(', ')}` : `no joined target: ${value}`);
    return hits[0];
  }
  message(id: string): Message {
    const m = this.#db.prepare('SELECT * FROM messages WHERE id=?').get(id) as Message | undefined;
    if (!m) throw new APIError('UNKNOWN_MESSAGE', 'unknown message');
    return m;
  }
  /** The whole history, in arrival order (`trace` with no id). Every other read below is its own query. */
  messages(): Message[] { return this.#db.prepare('SELECT * FROM messages ORDER BY created,rowid').all() as Message[]; }
  /** Queued messages in arrival order (created, then rowid): the tick's delivery candidates. */
  queued(): Message[] { return this.#db.prepare(READS.queued).all() as Message[]; }
  /** The first queued message to an endpoint in arrival order, whatever its generation or deadline. */
  queueHead(to: string): Message | undefined { return this.#db.prepare(READS.queueHead).get(to) as Message | undefined; }
  /** Each recipient's first queued message (its queueHead), all in arrival order. */
  queueHeads(): Message[] { return this.#db.prepare(READS.queueHeads).all() as Message[]; }
  /** A caller's live inbox: queued for this endpoint at this generation, not expired, with no native submission in flight;
   * the first `limit` in arrival order, and how many more are waiting. */
  inboxBatch(endpoint: string, generation: number, now: number, limit: number): { rows: Message[]; remaining: number } {
    const rows = this.#db.prepare(READS.inbox).all(endpoint, generation, now, limit) as Message[];
    if (rows.length < limit) return { rows, remaining: 0 }; // the count has the same condition: these are all of them
    const total = Number(this.#db.prepare(READS.inboxCount).get(endpoint, generation, now)!.n);
    return { rows, remaining: total - rows.length };
  }
  /** The live mailbox in arrival order: every message expiry can still act on (queued, or a request still open). The
   * deadline is checked by the caller row by row, so a deadline that passes during its pass is seen as before. */
  live(): Message[] { return this.#db.prepare(READS.live).all() as Message[]; }
  /** The rows of live(), in the same order, with only the columns expiry uses (no bodies). */
  expiryRows(): Pick<Message, 'id' | 'to_id' | 'to_gen' | 'expires_at' | 'state' | 'request_state'>[] {
    return this.#db.prepare(READS.expiryRows).all() as any[];
  }
  counts(): { queued: number; unknown: number } {
    const n = (state: string) => Number(this.#db.prepare(READS.count).get(state)!.n);
    return { queued: n('queued'), unknown: n('unknown') };
  }
  /** Messages either way between two endpoints created after `since` (the pair budget's window); an endpoint writing to
   * itself is one direction, counted once. */
  recentPairCount(a: string, b: string, since: number): number {
    const one = (from: string, to: string) => Number(this.#db.prepare(READS.pair).get(from, to, since)!.n);
    return a === b ? one(a, a) : one(a, b) + one(b, a);
  }
  /** Whether `from` sent `to` a message created in [since, until); an infinite `until` has no upper bound. */
  sentBetween(from: string, to: string, since: number, until: number): boolean {
    if (!Number.isFinite(until)) return !!this.#db.prepare(READS.sentSince).get(from, to, since);
    return !!this.#db.prepare(READS.sentBetween).get(from, to, since, until);
  }
  /** Whether a native submission of this message is in flight (a pending attempt). */
  inFlight(id: string): boolean { return !!this.#db.prepare(READS.inFlight).get(id); }
  /** Messages to an endpoint that a kill may still act on: queued, or a request still open; arrival order. */
  forTarget(endpoint: string): Message[] { return this.#db.prepare(READS.forTarget).all(endpoint) as Message[]; }
  queuedCount(endpoint: string): number { return Number(this.#db.prepare(READS.queuedCount).get(endpoint)!.n); }
  unsentNotices(): { id: string; message_id: string; reason: string; sent: number }[] { return this.#db.prepare(READS.unsent).all() as any[]; }
  noticesFor(id: string): { reason: string; sent: number }[] { return this.#db.prepare(READS.noticesFor).all(id) as any[]; }
  /** One message with its attempts, notices and the owner actions on either side of a resend. */
  trace(id: string) {
    return { message: this.message(id), attempts: this.#db.prepare(READS.traceAttempts).all(id),
      notices: this.#db.prepare(READS.traceNotices).all(id), owner_actions: this.#db.prepare(READS.traceActions).all(id, id) };
  }
  /** The process id of a joined endpoint, once its connection's peer is known. */
  endpointPid(id: string, pid: number | null) { this.#db.prepare('UPDATE endpoints SET pid=? WHERE id=?').run(pid, id); }
  grokToken(native: string): string | undefined {
    return (this.#db.prepare('SELECT token FROM grok_tokens WHERE native=?').get(native) as { token: string } | undefined)?.token;
  }
  grokNative(token: string): string | undefined {
    return (this.#db.prepare('SELECT native FROM grok_tokens WHERE token=?').get(token) as { native: string } | undefined)?.native;
  }
  saveGrokToken(native: string, token: string) { this.#db.prepare('INSERT INTO grok_tokens VALUES (?,?)').run(native, token); }
  insert(m: Message) {
    this.#db.prepare(`INSERT INTO messages(id,conversation_id,in_reply_to,kind,from_id,from_gen,to_id,to_gen,body,hop,created,expires_at,state,reason,turn_id,request_state,resent_from)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      m.id, m.conversation_id, m.in_reply_to, m.kind, m.from_id, m.from_gen,
      m.to_id, m.to_gen, m.body, m.hop, m.created, m.expires_at, m.state,
      m.reason, m.turn_id, m.request_state, m.resent_from ?? null
    );
  }
  patch(id: string, changes: Partial<Pick<Message, 'state' | 'reason' | 'turn_id' | 'request_state' | 'expires_at'>>) {
    const entries = Object.entries(changes);
    for (const [key] of entries) if (!['state', 'reason', 'turn_id', 'request_state', 'expires_at'].includes(key)) throw new Error('invalid message patch');
    if (entries.length) this.#db.prepare(`UPDATE messages SET ${entries.map(([key]) => `${key}=?`).join(',')} WHERE id=?`)
      .run(...entries.map(([, value]) => value ?? null), id);
  }
  result(caller: string, key: string): any | undefined {
    const row = this.#db.prepare('SELECT result FROM invocations WHERE caller=? AND key=?').get(caller, key);
    return row ? JSON.parse(row.result as string) : undefined;
  }
  record(caller: string, key: string, result: unknown) {
    this.#db.prepare('INSERT INTO invocations VALUES (?,?,?)').run(caller, key, JSON.stringify(result));
  }
  /** Start a native submission, only from `queued`: a pending attempt and the message `unknown` ("native submission
   * pending"). Undefined, and nothing written, when the message is no longer queued. */
  beginSubmission(id: string): string | undefined {
    return this.transaction(() => {
      if (this.message(id).state !== 'queued') return undefined;
      const attempt = uid('attempt');
      this.#db.prepare('INSERT INTO attempts VALUES (?,?,?,?,NULL)').run(attempt, id, Date.now(), 'pending');
      this.patch(id, { state: 'unknown', reason: 'native submission pending' });
      return attempt;
    });
  }
  /** End one pending attempt with its message's new state and any notice, in that order. `deadline`: an open request's
   * answer window runs to at least this. False, and nothing written, if the attempt is not pending any more. */
  finishSubmission(attempt: string, id: string, result: { outcome: string; turn?: string | null;
    message: Partial<Pick<Message, 'state' | 'reason' | 'turn_id'>>; deadline?: number; notice?: string }): boolean {
    return this.transaction(() => {
      const row = this.#db.prepare('SELECT outcome FROM attempts WHERE id=? AND message_id=?').get(attempt, id) as { outcome: string } | undefined;
      if (row?.outcome !== 'pending') return false;
      this.#db.prepare('UPDATE attempts SET outcome=?,native_turn=? WHERE id=?').run(result.outcome, result.turn ?? null, attempt);
      const current = this.message(id);
      this.patch(id, { ...result.message, ...(result.deadline !== undefined && current.request_state === 'open'
        ? { expires_at: Math.max(current.expires_at, result.deadline) } : {}) });
      if (result.notice !== undefined) this.notice(current, result.notice);
      return true;
    });
  }
  /** A message that will not be delivered, with its notice. */
  failMessage(id: string, reason: string, notice: string) {
    this.transaction(() => { this.patch(id, { state: 'failed', reason }); this.notice(this.message(id), notice); });
  }
  /** An open request whose answer window closed, with its notice. */
  expireRequest(id: string, notice: string) {
    this.transaction(() => { this.patch(id, { request_state: 'unanswered' }); this.notice(this.message(id), notice); });
  }
  /** A pull read: each row's delivery receipt (an `inbox` attempt) and its delivery (an open request's window runs to at
   * least `deadline`), then the replayable result under the caller's invocation key. */
  recordInboxRead(caller: string, key: string, rows: Message[], now: number, deadline: number, result: unknown) {
    this.transaction(() => {
      for (const m of rows) {
        this.#db.prepare('INSERT INTO attempts VALUES (?,?,?,?,NULL)').run(uid('attempt'), m.id, now, 'inbox');
        this.patch(m.id, { state: 'delivered', reason: 'read via inbox', turn_id: null,
          ...(m.request_state === 'open' ? { expires_at: Math.max(m.expires_at, deadline) } : {}) });
      }
      this.record(caller, key, result);
    });
  }
  /** An owner's resolve: the resend's new message, or the original's change and its notice; then the audit row. */
  recordOwnerAction(m: Message, action: string, effect: { resend?: Message; change?: Parameters<Store['patch']>[1]; notice?: string }, confirmDuplicate: boolean): string {
    return this.transaction(() => {
      if (effect.resend) this.insert(effect.resend);
      if (effect.change) this.patch(m.id, effect.change);
      if (effect.notice !== undefined) this.notice(m, effect.notice);
      const audit = uid('owner_action');
      this.#db.prepare('INSERT INTO owner_actions VALUES (?,?,?,?,?,?,?)')
        .run(audit, m.id, action, Date.now(), effect.resend?.id ?? null, m.state, confirmDuplicate ? 1 : 0);
      return audit;
    });
  }
  /** A notice delivered: its service message (if one is sent) and the notice marked sent. */
  markNoticeSent(notice: string, service: Message | null) {
    this.transaction(() => {
      if (service) this.insert(service);
      this.#db.prepare('UPDATE notices SET sent=1 WHERE id=?').run(notice);
    });
  }
  /** Close an endpoint's mailbox: its queued mail fails with `queued.notice`; with `requests`, its open requests become
   * unanswered with that notice; with `worker`, that row changes first. One transaction; returns the failed ids. */
  closeMailbox(endpoint: string, close: { reason: string; queuedNotice: string; requestNotice?: string;
    worker?: { id: string; changes: Parameters<Store['updateWorker']>[1] } }): string[] {
    return this.transaction(() => {
      if (close.worker) this.updateWorker(close.worker.id, close.worker.changes);
      const dropped: string[] = [];
      for (const m of this.forTarget(endpoint)) {
        if (m.state === 'queued') { this.patch(m.id, { state: 'failed', reason: close.reason }); this.notice(m, close.queuedNotice); dropped.push(m.id); }
        if (close.requestNotice && m.request_state === 'open') { this.patch(m.id, { request_state: 'unanswered' }); this.notice(m, close.requestNotice); }
      }
      return dropped;
    });
  }
  notice(message: Message, reason: string) {
    this.#db.prepare('INSERT OR IGNORE INTO notices(id,message_id,reason) VALUES (?,?,?)').run(uid('notice'), message.id, reason);
  }
  seq(): number { return Number(this.#db.prepare('SELECT COALESCE(MAX(seq),0) AS seq FROM events').get()!.seq); }
  changes(after: unknown, limit: unknown, conversation?: unknown) {
    const cursor = integer(after, 0, 'after_seq'); const size = integer(limit, 100, 'limit', 1, 1000);
    if (conversation !== undefined && typeof conversation !== 'string') throw new APIError('INVALID_ARGUMENT', 'conversation must be a string');
    if (cursor > this.seq()) throw new APIError('INVALID_CURSOR', 'cursor is ahead of this mailbox; take a new snapshot');
    const rows = this.#db.prepare(`SELECT * FROM messages WHERE updated_seq>? ${conversation === undefined ? '' : 'AND conversation_id=?'} ORDER BY updated_seq LIMIT ?`)
      .all(...(conversation === undefined ? [cursor, size + 1] : [cursor, conversation, size + 1])) as Message[];
    const messages: Message[] = []; let bytes = 0;
    for (const row of rows.slice(0, size)) {
      const length = Buffer.byteLength(JSON.stringify(row));
      if (messages.length && bytes + length > 1024 * 1024) break;
      messages.push(row); bytes += length;
    }
    const more = rows.length > messages.length;
    return { messages, seq: more ? messages.at(-1)!.updated_seq! : this.seq(), more };
  }
  events(after: number, limit = 256): Event[] {
    return (this.#db.prepare('SELECT * FROM events WHERE seq>? ORDER BY seq LIMIT ?').all(after, limit) as any[])
      .map(e => {
        const data = JSON.parse(e.data);
        if (e.type.startsWith('endpoint.')) { data.joined = Boolean(data.joined); data.subagent = Boolean(data.subagent); }
        return { seq: e.seq, type: e.type, data };
      });
  }
  eventFloor(): number { return Number(this.#db.prepare('SELECT COALESCE(MIN(seq),0) AS seq FROM events').get()!.seq); }
  pruneEvents() { this.#db.prepare('DELETE FROM events WHERE seq <= ?').run(this.seq() - 10_000); }
  candidates() { return [...this.diagnostics.values()].flat(); }
  candidatesFrom(source: string, rows: Omit<Candidate, 'since'>[]) {
    const prior = this.diagnostics.get(source) ?? [];
    if (!rows.length) { this.diagnostics.delete(source); return; }
    this.diagnostics.set(source, rows.slice(0, 1000).map(row => ({ ...row, since: prior.find(p => p.harness === row.harness && p.pid === row.pid && p.native === row.native && p.code === row.code)?.since ?? Date.now() })));
  }
  /** Every worker, live and ended: grows with history. For the full listing only; other callers use the narrow reads below. */
  workers(): Worker[] { return this.#db.prepare('SELECT * FROM workers ORDER BY created,rowid').all() as Worker[]; }
  /** Workers in a LIVE_WORKER state, in the same order as workers(). */
  liveWorkers(): Worker[] { return this.#db.prepare(READS.liveWorkers).all() as Worker[]; }
  /** The worker a name or id means: the last live one with it in workers() order, else the last one. */
  findWorker(value: unknown): Worker | undefined {
    if (typeof value !== 'string') return undefined;
    const matches = (w: Worker) => w.name === value || w.id === value;
    return this.liveWorkers().findLast(matches)
      ?? (this.#db.prepare(READS.workerByName).all(value, value, value, value, value) as Worker[]).find(matches);
  }
  workerById(id: string): Worker | undefined { return this.#db.prepare(READS.workerById).get(id) as Worker | undefined; }
  /** The worker a spawn request reserved, whatever its state: request_id is unique. */
  workerByRequest(id: string): Worker | undefined {
    return (this.#db.prepare(READS.workerByRequest).all(id, id) as Worker[]).find(w => w.request_id === id);
  }
  insertWorker(w: Worker) {
    const keys = Object.keys(w) as (keyof Worker)[];
    this.#db.prepare(`INSERT INTO workers(${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map(k => w[k] as any));
  }
  updateWorker(id: string, changes: Partial<Pick<Worker, typeof WORKER_FIELDS[number]>>) {
    const entries = Object.entries(changes);
    for (const [key] of entries) if (!(WORKER_FIELDS as readonly string[]).includes(key)) throw new Error('invalid worker patch');
    this.#db.prepare(`UPDATE workers SET ${[...entries.map(([key]) => `${key}=?`), 'updated=?'].join(',')} WHERE id=?`)
      .run(...entries.map(([, value]) => (value ?? null) as any), Date.now(), id);
  }
  candidatesPid(source: string, pid: number | null) {
    for (const row of this.diagnostics.get(source) ?? []) if (row.pid === null) row.pid = pid;
  }
  paused() { return this.#db.prepare("SELECT value FROM settings WHERE key='paused'").get()?.value === 'true'; }
  pause(value: boolean) {
    this.#db.prepare("INSERT INTO settings VALUES('paused',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(String(value));
  }
}
