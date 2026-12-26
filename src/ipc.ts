import { connect, createServer, type Server, type Socket } from 'node:net';
import { APIError, wireError } from './errors.js';
import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

export async function privateDirectory(dir: string) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = await lstat(dir);
  if (!s.isDirectory() || s.isSymbolicLink() || s.uid !== process.getuid?.() || (s.mode & 0o077))
    throw new Error(`not a private owned directory: ${dir}`);
}
/** A unix socket path has a small fixed limit (macOS 104 bytes, Linux 108, with the closing NUL). Said before anything
 * starts, because the system's own error ("invalid argument") does not name the cause. */
export function socketFits(path: string, platform: NodeJS.Platform = process.platform) {
  const limit = platform === 'darwin' ? 103 : 107, length = Buffer.byteLength(path);
  if (length > limit) throw new APIError('SOCKET_PATH_TOO_LONG', `the socket path ${path} is ${length} bytes long and this system allows ${limit}; set AGENT_LINK_STATE to a shorter folder that only you can open`);
}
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
export async function removeOwnedSocket(socket: string, inode: number) {
  const s = await lstat(socket).catch(() => undefined);
  if (s?.isSocket() && s.ino === inode && s.uid === process.getuid?.()) await unlink(socket);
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
