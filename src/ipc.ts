import { connect, createServer, type Server, type Socket } from 'node:net';
import { APIError, wireError } from './errors.js';
import { chmod, lstat, mkdir, open, rmdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function privateDirectory(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = await lstat(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077))
    throw new Error(`not a private owned directory: ${dir}`);
}
/** The longest socket path a system takes, in bytes. Codex and Claude Code keep one byte of the kernel's field for the end mark. */
export const socketPathMax = (platform: NodeJS.Platform = process.platform) => platform === 'linux' ? 107 : 103;
/** Node cuts a longer path short without an error, and the socket then exists under another name. */
export function checkSocketPath(socket: string, platform: NodeJS.Platform = process.platform) {
  const size = Buffer.byteLength(socket), max = socketPathMax(platform);
  if (size > max) throw new Error(`socket path is ${size} bytes and this system allows ${max}: ${socket}; use a shorter folder (AGENT_LINK_STATE sets the state directory)`);
}
/** The name other parts of agent-link know it by (docs/launcher.md). */
export const socketFits = checkSocketPath;
export async function listen(socket: string, handler: (request: any) => Promise<unknown>,
  stream?: (request: any, conn: Socket) => boolean): Promise<Server> {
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
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(socket, resolve); });
  await chmod(socket, 0o600);
  return server;
}
/** `born`, when recorded, must match too: Linux gives a deleted file's inode number to the next new file. */
export async function removeOwnedSocket(socket: string, inode: number, born?: number) {
  const s = await lstat(socket).catch(() => undefined);
  if (s?.isSocket() && s.ino === inode && (born === undefined || s.birthtimeMs === born) && s.uid === process.getuid?.()) await unlink(socket);
}
/** Makes a new private file. Resolves to what tells it from another one, read from the open file: the path could name another by then. */
export async function createFile(path: string, text: string): Promise<{ ino: number; birthtimeMs: number }> {
  const file = await open(path, 'wx', 0o600);
  try {
    const { ino, birthtimeMs } = await file.stat();
    try { await file.writeFile(text); } catch (error) { await removeMade(path, { ino, birthtimeMs }); throw error; }
    return { ino, birthtimeMs };
  } finally { await file.close(); }
}
/** Removes a file or an empty folder that is still the one its maker saw (`made`). Resolves to whether it did. */
export async function removeMade(path: string, made?: { ino: number; birthtimeMs: number }): Promise<boolean> {
  const now = await lstat(path).catch(() => undefined);
  if (!now || now.ino !== made?.ino || now.birthtimeMs !== made.birthtimeMs) return false;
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
