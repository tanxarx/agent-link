// Claude peer wire format derived from pi-claude-link (MIT); see THIRD_PARTY.md.
import { readdir, readFile, lstat } from 'node:fs/promises';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { Store, type Endpoint, type Message, type Candidate } from './store.js';
import type { Adapter, Delivery } from './router.js';
import { readStat } from './identity.js';

export type Peer = { pid: number; sessionId: string; name: string; cwd: string; sock: string; procStart: string; harness: 'pi' | 'claude'; status: string };
const psStart = (pid: number, env: NodeJS.ProcessEnv) => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env }).trim();
/** A process's start as Claude Code writes it in its registry: on Linux the kernel's tick count, elsewhere a UTC date. */
export function processStart(pid: number): string | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  if (process.platform === 'linux') return readStat(pid)?.ticks;
  try { return psStart(pid, { ...process.env, TZ: 'UTC' }) || undefined; }
  catch { return; }
}
function startMatches(pid: number, claimed: string, own: string): boolean {
  if (claimed === own) return true;
  if (process.platform === 'linux') {
    // A tick count that differs is another process. pi-claude-link writes a date on every system.
    if (/^\d+$/.test(claimed)) return false;
    try { if (claimed === psStart(pid, { ...process.env, TZ: 'UTC' })) return true; } catch { return false; }
  }
  // Claude stores UTC; pi-claude-link historically inherited the process timezone.
  // Verify that exact local representation too, never treat an arbitrary date as a live PID.
  try { return claimed === psStart(pid, process.env); }
  catch { return false; }
}
/** Where Claude Code puts its session sockets, in its own order: $XDG_RUNTIME_DIR (set in most Linux logins, WSL included),
 * $CLAUDE_CODE_TMPDIR or the temp folder, and /tmp/cc-socks-<uid> when those cannot be used. The daemon may have been started
 * without the variable a session has, so the usual Linux runtime folder is listed by its path too. */
export function claudeSocketDirs(env: NodeJS.ProcessEnv, tmp: string, uid: number | undefined, platform: NodeJS.Platform = process.platform): string[] {
  const bases = [env.XDG_RUNTIME_DIR, env.CLAUDE_CODE_TMPDIR, tmp, platform === 'linux' ? `/run/user/${uid}` : undefined, '/tmp'];
  return [...new Set([...bases.filter((b): b is string => !!b && isAbsolute(b)).map(b => join(b, 'cc-socks')), `/tmp/cc-socks-${uid}`])];
}
/** The folder for agent-link's own sockets: the first of those that is already there and private, so that Claude finds a
 * peer's socket beside its own. A runtime folder is private by definition, so there it is made when Claude has not yet. */
export async function chooseSocketDir(env: NodeJS.ProcessEnv, dirs: string[], uid: number | undefined): Promise<string> {
  const own = async (path: string) => { const s = await lstat(path).catch(() => undefined); return !!s?.isDirectory() && s.uid === uid && !(s.mode & 0o077); };
  // Claude does not use a folder that would make a socket path longer than 103 bytes, on any system.
  const short = dirs.filter(dir => Buffer.byteLength(join(dir, '4194304.sock')) <= 103);
  for (const dir of short) {
    if (await own(dir)) return dir;
    if (env.XDG_RUNTIME_DIR && dir === join(env.XDG_RUNTIME_DIR, 'cc-socks') && await own(dirname(dir)) &&
      !await lstat(dir).catch(() => undefined)) return dir;
  }
  return `/tmp/cc-socks-${uid}`;
}
export async function socketAlive(socket: string): Promise<boolean> {
  return new Promise(resolve => {
    const c = connect(socket);
    const done = (result: boolean) => { c.destroy(); resolve(result); };
    c.setTimeout(300, () => done(false)); c.on('error', () => done(false)); c.on('connect', () => done(true));
  });
}
export async function scanPeers(registry: string, allowedDirs: string[], rejected?: (row: Omit<Candidate, 'since'>) => void): Promise<Peer[]> {
  return readPeers(registry, allowedDirs, await readdir(registry).catch(() => []), rejected);
}
const privateFolder = async (dir: string) => { const s = await lstat(dir); return s.isDirectory() && s.uid === process.getuid?.() && !(s.mode & 0o077); };
/** Reads and validates the named registry files only; the registry is not listed. */
async function readPeers(registry: string, allowedDirs: string[], files: string[], rejected?: (row: Omit<Candidate, 'since'>) => void): Promise<Peer[]> {
  const rows: Peer[] = [];
  for (const file of files) {
    if (!/^\d+\.json$/.test(file)) continue;
    let input: any;
    const refuse = (code: string, reason: string) => rejected?.({ harness: input?.entrypoint === 'pi' ? 'pi' : 'claude',
      pid: Number(file.slice(0, -5)), cwd: typeof input?.cwd === 'string' ? input.cwd : '?',
      ...(typeof input?.sessionId === 'string' ? { native: input.sessionId } : {}), code, reason });
    try {
      const f = join(registry, file); const stat = await lstat(f);
      // Claude writes its entry with the user's umask (group-writable on Ubuntu) in a folder only the user can enter.
      if (!stat.isFile() || stat.uid !== process.getuid?.() || ((stat.mode & 0o022) && !await privateFolder(registry))) { refuse('UNSAFE_REGISTRY', 'registry entry is not a safe file owned by this user'); continue; }
      const e = input = JSON.parse(await readFile(f, 'utf8'));
      if (e.entrypoint === 'agent-link') continue;
      if (String(e.pid) !== file.slice(0, -5) || !e.sessionId || e.peerProtocol !== 1) { refuse('INVALID_REGISTRY', 'PID/session/protocol does not match the registry entry'); continue; }
      const sock = e.messagingSocketPath;
      if (typeof sock !== 'string' || !allowedDirs.map(resolveDir => resolve(resolveDir)).includes(dirname(resolve(sock)))) { refuse('SOCKET_OUTSIDE_ALLOWED_DIR', 'peer socket is outside the allowed directories'); continue; }
      const s = await lstat(sock);
      if (!s.isSocket() || s.uid !== process.getuid?.() || (s.mode & 0o077)) { refuse('UNSAFE_SOCKET', 'peer socket is not private and owned by this user'); continue; }
      const start = processStart(e.pid);
      if (!start) { refuse('PROCESS_GONE', 'peer process is no longer live'); continue; }
      if (e.procStart && !startMatches(e.pid, e.procStart, start)) { refuse('START_TIME_MISMATCH', 'peer PID start time does not match the registry'); continue; }
      if (!(await socketAlive(sock))) { refuse('SOCKET_UNREACHABLE', 'peer socket is not accepting connections'); continue; }
      rows.push({ pid: e.pid, sessionId: e.sessionId, name: e.name ?? `pid-${e.pid}`, cwd: e.cwd ?? '?', sock,
        procStart: start, harness: e.entrypoint === 'pi' ? 'pi' : 'claude', status: e.status ?? 'unknown' });
    } catch { refuse('INVALID_OR_STALE_ENTRY', 'entry or socket is invalid, stale or concurrently replaced'); }
  }
  return rows;
}
export function envelope(body: string, from: string, name: string) {
  const escaped = body.replace(/<\/(?=cross-session-message(?:[>\s/]|$))/gi, '<\\/');
  return `<cross-session-message from="${from.replace(/["<>]/g, '')}" from-name="${name.replace(/["<>]/g, '')}">\n${escaped}\n</cross-session-message>`;
}
export function stripEnvelope(content: string): string {
  const m = /^<cross-session-message(?:\s+[a-z-]+="[^"]*")*>\n([\s\S]*)\n<\/cross-session-message>$/.exec(content);
  return m ? m[1].replace(/<\\\/(?=cross-session-message(?:[>\s/]|$))/gi, '</') : content;
}
export function writeFrame(socket: string, frame: unknown): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = connect(socket);
    c.setTimeout(5000, () => c.destroy(new Error('peer socket timeout; submission may be unknown')));
    c.on('error', reject); c.on('connect', () => c.end(JSON.stringify(frame) + '\n'));
    c.on('close', hadError => { if (!hadError) resolve(); });
  });
}
export class Peers implements Adapter {
  rows: Peer[] = [];
  private misses = new Map<string, number>();
  constructor(readonly store: Store, readonly registry: string, readonly dirs: string[], readonly senderSocket: (id: string) => string | undefined,
    /** The stub projection in progress, if any: a sender that has just joined gets its socket from it. */
    private readonly projection?: () => Promise<void> | undefined) {}
  async refresh() {
    const diagnostics: Omit<Candidate, 'since'>[] = [];
    const fresh = await scanPeers(this.registry, this.dirs, row => diagnostics.push(row));
    this.store.candidatesFrom('peers', diagnostics);
    for (const old of this.rows) {
      const key = `${old.harness}:${old.sessionId}`;
      if (fresh.some(p => p.harness === old.harness && p.sessionId === old.sessionId)) { this.misses.delete(key); continue; }
      const misses = (this.misses.get(key) ?? 0) + 1; this.misses.set(key, misses);
      if (misses < 3 && processStart(old.pid) === old.procStart) fresh.push(old);
    }
    this.rows = fresh;
    const joined = new Set<string>();
    for (const p of this.rows) {
      const old = this.store.endpointFor(p.harness, p.sessionId);
      const binding = `${p.pid}:${p.procStart}:${p.sock}`;
      const e = this.store.join({ native: p.sessionId, harness: p.harness, name: p.name, cwd: p.cwd,
        binding, seen: p.status === 'idle' && old?.binding === binding ? old.seen : Date.now(), pid: p.pid,
        activity: p.status === 'idle' ? 'idle' : ['busy', 'working', 'active'].includes(p.status) ? 'busy' : 'unknown' });
      joined.add(e.id);
    }
    for (const e of this.store.joinedEndpoints()) if ((e.harness === 'claude' || e.harness === 'pi') && !joined.has(e.id)) this.store.leave(e.id);
  }
  async deliver(e: Endpoint, m: Message, text: string): Promise<Delivery> {
    // Wait for a new sender's socket before validating the recipient, never between validation and submission.
    // A failed projection leaves the sender without a socket, which is refused below.
    const pending = this.projection?.();
    if (pending && !this.senderSocket(m.from_id)) await pending.catch(() => {});
    // The recipient is validated again before using the stored address; names are not re-resolved. An entry is accepted
    // only under its own pid, so the one file that can produce this binding is the one the binding's pid names.
    const pid = /^(\d+):/.exec(e.binding)?.[1];
    const rows = pid ? await readPeers(this.registry, this.dirs, [`${pid}.json`]) : await scanPeers(this.registry, this.dirs);
    const p = rows.find(p => p.sessionId === e.native && `${p.pid}:${p.procStart}:${p.sock}` === e.binding);
    if (!p) {
      const known = this.rows.find(p => p.sessionId === e.native && `${p.pid}:${p.procStart}:${p.sock}` === e.binding);
      if (known && processStart(known.pid) === known.procStart) return { state: 'busy', reason: 'native peer temporarily unreachable; retrying discovery' };
      return { state: 'gone', reason: 'native peer binding is no longer live' };
    }
    const sender = this.store.endpoint(m.from_id);
    const socket = this.senderSocket(sender.id);
    if (!socket) return { state: 'refused', reason: 'sender has no live peer stub' };
    await writeFrame(p.sock, { msgV: 1, msg_id: m.id, type: 'user', priority: 'next', from: `uds:${socket}`,
      message: { role: 'user', content: envelope(text, `uds:${socket}`, sender.name) } });
    // Socket submission only. Never claim the model read or acted on this message.
    return { state: 'delivered' };
  }
}
