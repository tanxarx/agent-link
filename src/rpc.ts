import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import WebSocket, { type ClientOptions } from 'ws';
import { connect } from 'node:net';
import { checkSocketLength } from './ipc.js';

export class NativeError extends Error {
  constructor(readonly detail: any) { super(detail?.message ?? JSON.stringify(detail)); }
}
/** A WebSocket on a unix socket. Not a `ws+unix:` URL: that percent-encodes the path, so a space or an accent never connects. */
export const overSocket = (path: string, options: ClientOptions) => {
  checkSocketLength(path); // a longer one would be cut short, and could then reach another server
  return new WebSocket('ws://localhost/', { ...options, createConnection: (of: { timeout?: number }) => connect({ path, timeout: of.timeout }) } as ClientOptions); // the timeout: `handshakeTimeout`
};
/** Each instance performs a fresh handshake. Lost calls are rejected, never replayed. */
export class RPC extends EventEmitter {
  private serial = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private writer!: (data: string) => void;
  private closer!: (now?: boolean) => void;
  private closed = false;
  child?: ChildProcessWithoutNullStreams;
  static async websocket(socket: string, limit = 5000): Promise<RPC> {
    const rpc = new RPC();
    const ws = overSocket(socket, { maxPayload: 16 * 1024 * 1024, handshakeTimeout: limit });
    await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
    rpc.writer = data => ws.send(data);
    rpc.closer = now => now ? ws.terminate() : ws.close();
    ws.on('message', data => rpc.receive(data.toString()));
    ws.on('close', () => rpc.lost()); ws.on('error', () => rpc.lost());
    return rpc;
  }
  static stdio(command: string, args: string[], cwd?: string): RPC {
    const rpc = new RPC();
    const child = spawn(command, args, { cwd, stdio: 'pipe' }); rpc.child = child;
    child.stderr.on('data', data => rpc.emit('diagnostic', data.toString()));
    const lines = createInterface({ input: child.stdout });
    lines.on('line', data => { if (Buffer.byteLength(data) <= 16 * 1024 * 1024) rpc.receive(data); else rpc.lost(); });
    child.on('error', () => rpc.lost()); child.on('exit', () => rpc.lost());
    child.stdin.on('error', () => rpc.lost());
    rpc.writer = data => { child.stdin.write(data + '\n'); };
    rpc.closer = () => { lines.close(); child.kill('SIGTERM'); };
    return rpc;
  }
  private receive(data: string) {
    let m: any; try { m = JSON.parse(data); } catch { this.emit('diagnostic', 'invalid native JSON'); return; }
    if (m.method) this.emit('native', m);
    else if (m.id !== undefined) {
      const p = this.pending.get(m.id); if (!p) return;
      clearTimeout(p.timer); this.pending.delete(m.id);
      if (m.error) p.reject(new NativeError(m.error)); else p.resolve(m.result);
    }
  }
  private lost() {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('native connection lost; submission may be unknown')); }
    this.pending.clear(); this.emit('lost');
  }
  send(value: unknown) { if (this.closed) throw new Error('native connection is closed'); this.writer(JSON.stringify(value)); }
  notify(method: string, params: unknown = {}) { this.send({ jsonrpc: '2.0', method, params }); }
  call(method: string, params: unknown = {}, timeout = 30_000): Promise<any> {
    const id = ++this.serial;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`native ${method} timed out; submission may be unknown`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ jsonrpc: '2.0', id, method, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  reject(id: number | string, message = 'agent-link does not implement this request; no consent granted') {
    this.send({ jsonrpc: '2.0', id, error: { code: -32601, message } });
  }
  /** `now`: without waiting for the other side to agree, which a server that does not answer never does. */
  close(now = false) { this.closer?.(now); this.lost(); }
}
