import { createServer, type Server } from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { lstat, readFile, writeFile, link, unlink, mkdir, chmod } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { processStart, stripEnvelope } from './peers.js';
import type { Peers } from './peers.js';
import { Router } from './router.js';
import type { Endpoint } from './store.js';
import { checkSocketLength, removeOwnedSocket, privateDirectory } from './ipc.js';

type Stub = { endpoint: Endpoint; socket: string; inode: number; server: Server; anchor: ChildProcess; registry: string; owner: string };
// The real PID a stub's registry entry names. It only blocks on our pipe, so it exits when the daemon ends the pipe or dies.
// macOS: cat does that in about 1 MB instead of a Node process; argv0 keeps it recognisable in ps and pgrep -f.
export function spawnAnchor(platform: NodeJS.Platform = process.platform): ChildProcess {
  if (platform === 'darwin') return spawn('/bin/cat', [], { argv0: 'agent-link-anchor', stdio: ['pipe', 'ignore', 'ignore'] });
  return spawn(process.execPath, [fileURLToPath(new URL('./anchor.js', import.meta.url))], { stdio: ['pipe', 'ignore', 'ignore'] });
}
export class Stubs {
  readonly rows = new Map<string, Stub>();
  constructor(readonly router: Router, readonly peers: Peers, readonly registry: string, readonly socketDir: string) {}
  socket(id: string) { return this.rows.get(id)?.socket; }
  async refresh() {
    const joined = this.router.store.joinedEndpoints().filter(e => ['codex', 'grok', 'service'].includes(e.harness));
    // A renamed endpoint (a spawned worker's pinned name) re-registers so Claude addresses it by that name.
    for (const [id, stub] of this.rows) if (!joined.some(e => e.id === id && e.generation === stub.endpoint.generation && e.name === stub.endpoint.name)) await this.remove(stub);
    for (const e of joined) if (!this.rows.has(e.id)) await this.add(e);
  }
  private async add(endpoint: Endpoint) {
    await privateDirectory(this.socketDir);
    await mkdir(this.registry, { recursive: true, mode: 0o700 });
    const rs = await lstat(this.registry);
    if (!rs.isDirectory() || rs.isSymbolicLink() || rs.uid !== process.getuid?.() || (rs.mode & 0o022)) throw new Error('unsafe Claude registry directory');
    const anchor = spawnAnchor();
    await new Promise<void>((resolve, reject) => { anchor.once('spawn', resolve); anchor.once('error', reject); });
    const socket = join(this.socketDir, `${anchor.pid}.sock`);
    const registry = join(this.registry, `${anchor.pid}.json`);
    const owner = randomUUID(); let server: Server | undefined; let inode: number | undefined;
    try {
      // Never unlink or overwrite an existing process/socket, even one with our chosen name.
      if (await lstat(socket).then(() => true, () => false)) throw new Error(`stub socket collision: ${socket}`);
      checkSocketLength(socket);
      server = createServer(conn => {
        let buffer = ''; conn.setEncoding('utf8'); conn.setTimeout(5000, () => conn.destroy()); conn.on('error', () => {});
        conn.on('data', chunk => {
          buffer += chunk;
          if (Buffer.byteLength(buffer) > 128 * 1024) { conn.destroy(); return; }
          let newline;
          while ((newline = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
            try { this.accept(endpoint, JSON.parse(line)); } catch (error) { console.error(`stub refused: ${String(error)}`); }
          }
        });
        conn.on('end', () => conn.end());
      });
      await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(socket, resolve); });
      await chmod(socket, 0o600); inode = (await lstat(socket)).ino;
      const entry = { pid: anchor.pid, sessionId: endpoint.id, cwd: endpoint.cwd, startedAt: Date.now(),
        procStart: processStart(anchor.pid!), version: 'agent-link/0.1', peerProtocol: 1, kind: 'interactive',
        entrypoint: 'agent-link', messagingSocketPath: socket, name: endpoint.name, nameSource: 'derived', status: 'idle', agentLinkOwner: owner };
      const temporary = join(dirname(registry), `.agent-link-${owner}.tmp`);
      await writeFile(temporary, JSON.stringify(entry, null, 2), { flag: 'wx', mode: 0o600 });
      try { await link(temporary, registry); } finally { await unlink(temporary); }
      const stub = { endpoint, socket, registry, inode, server, anchor, owner };
      this.rows.set(endpoint.id, stub);
      anchor.once('exit', () => { if (this.rows.get(endpoint.id) === stub) void this.remove(stub); });
    } catch (error) {
      server?.close(); anchor.stdin?.end(); anchor.kill();
      if (inode !== undefined) await removeOwnedSocket(socket, inode);
      throw error;
    }
  }
  private accept(target: Endpoint, frame: any) {
    if (frame.type !== 'user' || frame.msgV !== 1) return; // native controls never become model input
    const current = this.router.store.endpoint(target.id);
    if (!current.joined || current.generation !== target.generation) throw new Error('destination binding ended');
    if (typeof frame.from !== 'string' || !frame.from.startsWith('uds:') || !frame.msg_id || typeof frame.message?.content !== 'string')
      throw new Error('invalid peer frame');
    const sender = this.peers.rows.find(p => `uds:${p.sock}` === frame.from && processStart(p.pid) === p.procStart);
    if (!sender) throw new Error('unknown or dead native sender');
    const endpoint = this.router.store.endpointFor(sender.harness, sender.sessionId);
    if (!endpoint?.joined) throw new Error('sender no longer joined');
    this.router.inbound(endpoint, target, `peer:${sender.sessionId}:${frame.msg_id}`, stripEnvelope(frame.message.content));
    // No synthetic "delivered" control receipt: Claude interprets that status as approval release.
    // Socket close means transport accepted; durable delivery state is inspected via message_status/trace.
  }
  private async remove(stub: Stub) {
    if (this.rows.get(stub.endpoint.id) !== stub) return;
    this.rows.delete(stub.endpoint.id);
    stub.server.close(); stub.anchor.stdin?.end(); stub.anchor.kill('SIGTERM');
    try {
      const entry = JSON.parse(await readFile(stub.registry, 'utf8'));
      if (entry.agentLinkOwner === stub.owner && entry.messagingSocketPath === stub.socket) await unlink(stub.registry);
    } catch { /* only remove our own still-identical entry */ }
    await removeOwnedSocket(stub.socket, stub.inode);
  }
  async close() { for (const stub of [...this.rows.values()]) await this.remove(stub); }
}
