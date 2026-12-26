import { connect, createServer, type Server, type Socket } from 'node:net';
import { APIError, wireError } from './errors.js';
import { chmodSync, linkSync, lstatSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function privateDirectory(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = await lstat(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077))
    throw new Error(`not a private owned directory: ${dir}`);
}
/** The longest socket path a system takes, in bytes. Codex and Claude Code keep one byte of the kernel's field for the end mark. */
export const socketPathMax = (platform: NodeJS.Platform = process.platform) => platform === 'linux' ? 107 : 103;
/** For a socket of somebody else's. Node cuts a longer path short without an error, and the socket then exists under another name. */
export function checkSocketLength(socket: string, platform: NodeJS.Platform = process.platform) {
  const size = Buffer.byteLength(socket), max = socketPathMax(platform);
  if (size > max) throw new Error(`socket path is ${size} bytes and this system allows ${max}: ${socket}; use a shorter folder (AGENT_LINK_STATE sets the state directory)`);
}
/** What agent-link needs after the folder of a socket that it makes: it binds the socket in a new private folder beside the path, and moves it
 * to its place only when it is on record (`openSocket`). A name of nine characters or more takes this much anyway, as all of agent-link's own do. */
const BESIDE = '/.XXXXXX/s';
/** For a socket that agent-link makes: the path fits, and so does that name beside it. */
export function checkSocketPath(socket: string, platform: NodeJS.Platform = process.platform) {
  checkSocketLength(socket, platform);
  const max = socketPathMax(platform), folder = Buffer.byteLength(dirname(socket)), room = max - BESIDE.length;
  if (folder > room) throw new Error(`socket path is ${Buffer.byteLength(socket)} bytes, and its folder leaves too little room: this system allows ${max}, of which agent-link needs ${BESIDE.length} after the folder, so the folder may have ${room} and has ${folder}: ${socket}; use a shorter folder (AGENT_LINK_SOCKET sets this path)`);
}
/** The name other parts of agent-link know it by (docs/launcher.md). */
export const socketFits = checkSocketPath;
/** What tells a file from another one made later at the same path. */
export type Made = { ino: number; birthtimeMs: number };
const differs = (now: Made, made?: Made) => now.ino !== made?.ino || now.birthtimeMs !== made.birthtimeMs;
/** Puts a socket on record, before it appears at its path. */
export type Recorder = (path: string, made: Made) => Promise<void>;
/** A server on a private socket. `bound`: the name it was bound to, gone since then. `shut` stops listening and removes the path, if it
 * is still this socket; `over`: when the server has closed. */
export type Open<S extends Server = Server> = { server: S; bound: string; shut(): Promise<void>; over: Promise<void> };
/** Has a server listen at `path`. It is bound in a new private folder beside the path and then linked to it: a link never replaces what is
 * there. The socket's identity is read in the same step that binds it, and checked in the same step that links it, so that nothing
 * else can be taken for it, short of a program that replaces it within that step (docs/launcher.md). `record` comes before the link: a daemon that is killed in between would leave a socket that its successor
 * cannot place. */
export async function openSocket<S extends Server>(server: S, path: string, record?: Recorder): Promise<Open<S>> {
  checkSocketPath(path);
  const folder = await mkdtemp(`${dirname(path)}/.`), bound = `${folder}/s`, own = await lstat(folder); let made: Made | undefined;
  let done!: () => void; const over = new Promise<void>(resolve => { done = resolve; });
  const here = () => lstatSync(bound, { throwIfNoEntry: false });
  /** Node removes the name it bound when a server closes, whatever is there by now. If that is somebody else's file, the server is only
   * let go. */
  const letGo = () => {
    const now = here();
    if (now && made && differs(now, made)) { server.unref(); done(); console.error(`agent-link: left ${bound} alone: it is not agent-link's`); } else server.close(() => done());
  };
  try {
    const ready = new Promise<void>((resolve, reject) => { server.once('error', reject); server.once('listening', resolve); });
    server.listen(bound); // binds at once; only the event comes later
    if (server.listening) { const { ino, birthtimeMs } = lstatSync(bound); made = { ino, birthtimeMs }; chmodSync(bound, 0o600); }
    await ready;
    await record?.(path, made!);
    const now = here(); if (!now || differs(now, made)) throw new Error(`${bound} is not agent-link's socket any more; nothing listens at ${path}`);
    linkSync(bound, path);
    return { server, bound, over, shut: async () => { letGo(); await removeOwnedSocket(path, made!.ino, made!.birthtimeMs); } };
  } catch (error) { letGo(); throw error; }
  finally { await removeMade(bound, made); await removeMade(folder, own); }
}
export async function listen(socket: string, handler: (request: any) => Promise<unknown>,
  stream?: (request: any, conn: Socket) => boolean, record?: Recorder): Promise<Open> {
  await privateDirectory(dirname(socket));
  // Never unlink an unknown socket (including another live daemon's).
  const exists = await lstat(socket).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });
  if (exists) throw new Error(`socket already exists; inspect its owner before removing: ${socket}`);
  const server = createServer({ allowHalfOpen: true, highWaterMark: 128 * 1024 }, conn => {
    let buf = ''; let served = false;
    conn.setEncoding('utf8'); conn.setTimeout(10_000, () => conn.destroy());
    conn.on('error', () => {});
    conn.on('data', chunk => {
      if (served) return;
      buf += chunk;
      if (Buffer.byteLength(buf) > 128 * 1024) { conn.destroy(); return; }
      if (!buf.includes('\n') || served) return;
      // The idle timeout guards a partial request; a long handler (a worker kill) must not cut off its own answer.
      served = true; conn.setTimeout(0);
      void (async () => {
        try {
          let request;
          try { request = JSON.parse(buf.slice(0, buf.indexOf('\n'))); }
          catch { throw new APIError('INVALID_JSON', 'request must be a JSON object followed by a newline'); }
          if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.method !== 'string')
            throw new APIError('INVALID_ARGUMENT', 'request.method must be a string');
          if (stream?.(request, conn)) return;
          const result = await handler(request); conn.end(JSON.stringify({ result }) + '\n');
        }
        catch (error) { conn.end(JSON.stringify({ error: wireError(error) }) + '\n'); }
      })();
    });
    conn.on('end', () => { if (!served) conn.end(); });
  });
  return openSocket(server, socket, record);
}
/** `born`, when recorded, must match too: Linux gives a deleted file's inode number to the next new file. */
export async function removeOwnedSocket(socket: string, inode: number, born?: number) {
  const s = await lstat(socket).catch(() => undefined);
  if (s?.isSocket() && s.ino === inode && (born === undefined || s.birthtimeMs === born) && s.uid === process.getuid?.()) await unlink(socket);
}
/** Makes a new private file. Resolves to what tells it from another one, read from the open file: the path could name another by then. */
export async function createFile(path: string, text: string): Promise<Made> {
  const file = await open(path, 'wx', 0o600);
  try {
    const { ino, birthtimeMs } = await file.stat();
    try { await file.writeFile(text); } catch (error) { await removeMade(path, { ino, birthtimeMs }); throw error; }
    return { ino, birthtimeMs };
  } finally { await file.close(); }
}
/** Removes a file or an empty folder that is still the one its maker saw (`made`). Resolves to whether it did. */
export async function removeMade(path: string, made?: Made): Promise<boolean> {
  const now = await lstat(path).catch(() => undefined);
  if (!now || differs(now, made)) return false;
  return (now.isDirectory() ? rmdir : unlink)(path).then(() => true, () => false);
}
export function call(socket: string, request: unknown, timeout = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    const conn = connect(socket); let buf = '';
    conn.setEncoding('utf8');
    conn.setTimeout(timeout, () => conn.destroy(new Error('agent-link tool endpoint timed out')));
    conn.on('error', reject);
    conn.on('connect', () => conn.write(JSON.stringify(request) + '\n'));
    conn.on('data', chunk => {
      buf += chunk;
      if (Buffer.byteLength(buf) > 4 * 1024 * 1024) { conn.destroy(new Error('response too large')); return; }
      if (!buf.includes('\n')) return;
      try {
        const response = JSON.parse(buf.slice(0, buf.indexOf('\n')));
        if (response.error) {
          const e = response.error;
          reject(Object.assign(new Error(typeof e === 'string' ? e : e.message), { code: typeof e === 'string' ? undefined : e.code }));
        } else resolve(response.result);
      } catch (error) { reject(error); }
      conn.destroy();
    });
    conn.on('end', () => { if (!buf.includes('\n')) reject(new Error('endpoint closed without a result')); });
  });
}
