#!/usr/bin/env node
import { lstat, readFile, open } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { Store, type Endpoint } from './store.js';
import { Router } from './router.js';
import { listen, privateDirectory, removeOwnedSocket } from './ipc.js';
import { stateDir, toolSocket } from './paths.js';
import { admittedFile } from './admitted.js';
import { Codex } from './codex.js';
import { Peers } from './peers.js';
import { Stubs } from './stubs.js';
import { acquireLock } from './lock.js';
import { Grok, type GrokOptions } from './grok.js';
import { ownerRead, Subscriptions } from './owner.js';
import { APIError } from './errors.js';
import { Workers, type WorkerOptions } from './workers.js';

export type Configuration = {
  codex?: false | { backend?: string; steer?: boolean };
  peers?: false | { registry?: string; socketDir?: string };
  grok?: false | Omit<GrokOptions, 'mcpScript' | 'toolSocket'>;
  /** Owner scope files for `spawn --scope <name>`; default ~/.config/agent-link/scopes. */
  scopes?: string;
  workers?: Omit<WorkerOptions, 'scopes'>;
};
async function configuration(): Promise<Configuration> {
  try { return JSON.parse(await readFile(join(stateDir(), 'config.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
}
export async function startDaemon() {
  const dir = stateDir(); await privateDirectory(dir);
  const config = await configuration();
  const lock = await acquireLock(dir);
  let store: Store | undefined; let router: Router | undefined;
  let peers: Peers | undefined; let stubs: Stubs | undefined; let codex: Codex | undefined; let grok: Grok | undefined;
  let workers: Workers | undefined;
  const managedBackend = join(homedir(), '.codex', 'app-server-control', 'app-server-control.sock');
  const backend = config.codex === false ? undefined : config.codex?.backend ?? managedBackend;
  let ready = false; let stopping = false; let subscriptions: Subscriptions | undefined;
  const server = await listen(toolSocket(), async request => {
    if (!store || !router || !ready) throw new APIError('STARTING', 'daemon is starting');
    switch (request.method) {
      case 'hello': case 'endpoints': case 'candidates': case 'messages': return ownerRead(store, router, request);
      case 'resolve': return router.ownerResolve(request);
      case 'workers': return workers!.list(request);
      case 'escalations': return workers!.escalations();
      case 'worker.reserve': return workers!.reserve(request);
      case 'worker.bind': return workers!.bind(request);
      case 'worker.update': return workers!.update(request);
      case 'worker.kill': return workers!.kill(request);
      case 'list': return store.endpoints().filter(e => e.joined);
      case 'pause': store.pause(true); return { paused: true };
      case 'resume': store.pause(false); return { paused: false };
      case 'trace': return request.id ? store.trace(request.id) : store.messages();
      case 'status': return { paused: store.paused(), endpoints: store.endpoints().filter(e => e.joined).length,
        ...store.counts(),
        proxy: codex ? join(dir, 'codex.sock') : null,
        codex_backend: backend ?? null, managed_backend: backend === managedBackend,
        readiness: { codex: !!codex, peers: !!peers, grok: !!grok } };
      case 'tool': {
        const meta = request.meta;
        let e: Endpoint | undefined, key: string;
        if (request.grokToken !== undefined) {
          const identity = grok?.authenticate(request.grokToken);
          if (!identity || typeof request.invocation !== 'string') throw new Error('Grok session is not joined at an authenticated native binding');
          e = router.caller(identity.id, identity.generation);
          key = `grok:${e.native}:${request.invocation}`;
        } else {
          const native = meta?.['x-codex-turn-metadata']?.thread_id;
          if (typeof native !== 'string' || typeof meta?.callId !== 'string' ||
              (meta.threadId && meta.threadId !== native)) throw new Error('missing or inconsistent harness-set Codex thread/call metadata');
          e = store.endpoints().find(e => e.harness === 'codex' && e.native === native && e.joined);
          if (!e) throw new Error('Codex thread is not joined; start a visible TUI through the agent-link launcher. Embedded, exec, helper and direct-upstream threads cannot use agent-link');
          key = `${native}:${meta.callId}`;
        }
        const args = request.args ?? {};
        switch (request.tool) {
          case 'list_agents': return store.endpoints().filter(p => p.joined && (!args.filter || p.name.includes(args.filter)));
          case 'send': return router.send(e.id, key, args);
          case 'reply': return router.reply(e.id, key, args.message_id, args.body);
          case 'message_status': return router.status(e.id, args.message_id);
          case 'inbox': return router.inbox(e.id, key, args.limit);
          default: throw new Error('unknown tool');
        }
      }
      default: throw new APIError('UNKNOWN_METHOD', 'unknown owner-control method');
    }
  }, (request, conn) => {
    if (request.method !== 'subscribe') return false;
    if (!ready || !subscriptions) throw new APIError('STARTING', 'daemon is starting');
    subscriptions.subscribe(request, conn); return true;
  }).catch(async error => { await lock.release(); throw error; });
  await lock.socket(toolSocket());
  const inode = (await lstat(toolSocket())).ino;
  let interval: NodeJS.Timeout | undefined; let discovery: Promise<void> | undefined; let projection: Promise<void> | undefined;
  try {
    // Bind first: another daemon must not open/recover this database during a submission.
    const db = await open(join(dir, 'mail.sqlite'), 'a', 0o600); await db.close();
    store = new Store(join(dir, 'mail.sqlite')); router = new Router(store);
    subscriptions = new Subscriptions(store);
    // The gateway consumes status acknowledgements without ever starting an answer turn.
    router.adapters.set('service', { async deliver() { return { state: 'delivered' as const }; } });
    for (const e of store.endpoints()) if (e.harness !== 'service') store.leave(e.id);
    const service = store.join({ native: 'agent-link-status', harness: 'service', name: 'agent-link', cwd: process.cwd(), binding: 'local-service', seen: Date.now() });
    if (config.peers !== false) {
      const registry = config.peers?.registry ?? join(homedir(), '.claude', 'sessions');
      const dirs = [join(tmpdir(), 'cc-socks'), `/tmp/cc-socks`, `/tmp/cc-socks-${process.getuid?.()}`];
      let socketDir = config.peers?.socketDir;
      if (!socketDir) {
        for (const dir of dirs) {
          const stat = await lstat(dir).catch(() => undefined);
          if (stat?.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o077)) { socketDir = dir; break; }
        }
        socketDir ??= `/tmp/cc-socks-${process.getuid?.()}`;
      }
      peers = new Peers(store, registry, [...dirs, socketDir], id => stubs?.socket(id));
      stubs = new Stubs(router, peers, registry, socketDir);
      router.adapters.set('claude', peers); router.adapters.set('pi', peers);
    }
    if (config.codex !== false) {
      codex = new Codex(store, router, join(dir, 'codex.sock'), backend!, undefined, admittedFile(dir));
      codex.steering = config.codex?.steer === true;
      await codex.start(); await lock.socket(join(dir, 'codex.sock')); router.adapters.set('codex', codex);
    }
    if (config.grok !== false) {
      grok = new Grok(store, router, { ...config.grok, mcpScript: fileURLToPath(new URL('./mcp.js', import.meta.url)), toolSocket: toolSocket() });
      router.adapters.set('grok', grok);
    }
    workers = new Workers(store, router, codex, service, { ...config.workers, scopes: config.scopes }, backend);
    let lastDiscovery = 0;
    const tick = () => {
      if (stopping) return;
      if (!discovery && Date.now() - lastDiscovery > 2000) {
        // Registry/leader loading can be slow. Never hold unrelated queues and expiry behind it.
        discovery = Promise.all([peers?.refresh(), grok?.refresh()]).then(() => {})
          .catch(error => console.error(String(error))).finally(() => { lastDiscovery = Date.now(); discovery = undefined; });
      }
      if (stubs && !projection) projection = stubs.refresh().catch(error => console.error(String(error))).finally(() => { projection = undefined; });
      // One expiry pass per step. Its notices are drained before delivery, so their service messages are delivered in
      // this step; a second drain after delivery has started sends the notices its synchronous part raised (a recipient
      // that left). A delivery that resolves later raises its notice for the next step. The delivery promise is
      // handled before anything else can throw.
      store!.pruneEvents(); codex?.flush(); grok?.flush(); workers!.tick(); router!.expire(); router!.drainNotices(service);
      const delivering = router!.tick({ expire: false });
      void delivering.catch(error => console.error(String(error)));
      router!.drainNotices(service);
    };
    ready = true;
    tick();
    interval = setInterval(() => { try { tick(); } catch (error) { console.error(String(error)); } }, 300);
  } catch (error) {
    stopping = true; await codex?.close(); await grok?.close(); await discovery; await projection; await router?.settle(); await stubs?.close(); subscriptions?.close(); server.close(); store?.close();
    await removeOwnedSocket(toolSocket(), inode); await lock.release(); throw error;
  }
  async function close() {
    if (stopping) return; stopping = true;
    if (interval) clearInterval(interval);
    await codex?.close(); await grok?.close(); await discovery; await projection; await router?.settle(); await stubs?.close();
    subscriptions?.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store?.close(); await removeOwnedSocket(toolSocket(), inode); await lock.release();
  }
  return { store, router, workers, close };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startDaemon().then(daemon => {
    console.log(`agent-linkd listening on ${toolSocket()}`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void daemon.close(); });
  }).catch(error => { console.error(String(error)); process.exitCode = 1; });
}
