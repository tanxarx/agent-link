import type { Socket } from 'node:net';
import { Store, type Endpoint } from './store.js';
import { Router, BODY_MAX } from './router.js';
import { APIError, integer } from './errors.js';
import { readAdmitted, admittedFile, testedCodex } from './admitted.js';
import { stateDir } from './paths.js';
import { installRoot, ownBuild, version } from './version.js';
import { OWNER_METHODS } from './dispatch.js';
/** The advertised owner methods (derived from src/dispatch.ts's handler table), still importable from here. */
export { OWNER_METHODS };

/** Codex: the newest admitted release in the admission file, including ones the watcher admitted since start-up. The
 * daemon passes the file it resolved at start-up; without one, the environment's state directory, as before. */
export const tested = (admitted: string = admittedFile(stateDir())) => ({ codex: testedCodex(readAdmitted(admitted)), grok: '1.0.52' });
export const publicEndpoint = (e: Endpoint) => ({ ...e, joined: Boolean(e.joined) });
/** Which daemon answers. `commit`: null when it cannot be told. `service`: launchd's name for the job, when launchd started it (it sets this
 * variable; in a terminal it is empty, "0" or the terminal's own). */
export const running = () => {
  const { commit, modified, release } = ownBuild(), job = process.env.XPC_SERVICE_NAME;
  return { commit: commit ?? null, modified: modified ?? false, release, install: installRoot, process: process.pid, service: job?.startsWith('local.agent-link.') ? job : null };
};
/** The daemon passes the admission file it resolved at start-up. Without one (a caller outside the daemon), the
 * environment's state directory is used, as before. */
export function ownerRead(store: Store, router: Router, request: any, options: { admitted?: string } = {}): unknown {
  switch (request.method) {
    case 'hello': return { api: 1, version, build: running(), seq: store.seq(), methods: OWNER_METHODS, limits: { ...router.limits, body_max: BODY_MAX },
      tested: tested(options.admitted),
      events: { retained: 10_000, batch: 256, buffer_max: 128 * 1024 }, pid: { codex: 'best-effort macOS kernel socket-pair lookup via lsof; null if unavailable or ambiguous' } };
    case 'endpoints':
      if (request.include_left !== undefined && typeof request.include_left !== 'boolean') throw new APIError('INVALID_ARGUMENT', 'include_left must be boolean');
      return (request.include_left ? store.endpoints() : store.joinedEndpoints()).map(publicEndpoint);
    case 'candidates': return store.candidates();
    case 'messages': return store.changes(request.after_seq, request.limit, request.conversation);
    default: throw new APIError('UNKNOWN_METHOD', 'unknown owner-control method');
  }
}

/** Durable replay, bounded batches and bounded transport memory; never queues events per client. */
export class Subscriptions {
  private clients = new Map<Socket, number>();
  private timer: NodeJS.Timeout;
  constructor(readonly store: Store) {
    this.timer = setInterval(() => this.pump(), 50); this.timer.unref();
  }
  subscribe(request: any, conn: Socket) {
    const after = integer(request.after_seq, 0, 'after_seq');
    conn.setTimeout(0);
    this.clients.set(conn, after);
    conn.once('close', () => this.clients.delete(conn));
    conn.once('end', () => { this.clients.delete(conn); conn.end(); });
    this.pump();
  }
  private resync(conn: Socket, reason: string) {
    this.clients.delete(conn);
    conn.end(JSON.stringify({ type: 'resync', seq: this.store.seq(), data: { reason } }) + '\n');
    // Even the resync cannot be guaranteed received by a peer that never reads.
    const timer = setTimeout(() => conn.destroy(), 1000); timer.unref(); conn.once('close', () => clearTimeout(timer));
  }
  private pump() {
    const high = this.store.seq(); const floor = this.store.eventFloor();
    for (const [conn, after] of this.clients) {
      if (after > high || (floor > 0 && after < floor - 1)) { this.resync(conn, 'cursor outside retained history; refresh endpoints and messages'); continue; }
      let bytes = 0;
      for (const event of this.store.events(after)) {
        const line = JSON.stringify(event) + '\n';
        const size = Buffer.byteLength(line);
        if (bytes && bytes + size > 64 * 1024) break;
        bytes += size;
        if (conn.writableLength + size > 128 * 1024 - 1024 || !conn.write(line)) {
          this.resync(conn, 'slow subscriber; refresh endpoints and messages'); break;
        }
        this.clients.set(conn, event.seq);
      }
    }
  }
  close() {
    clearInterval(this.timer);
    for (const conn of this.clients.keys()) conn.destroy();
    this.clients.clear();
  }
}
