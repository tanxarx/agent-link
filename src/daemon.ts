#!/usr/bin/env node
import { open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isEntry } from './entry.js';
import { Store } from './store.js';
import { Router } from './router.js';
import { checkSocketPath, listen, privateDirectory } from './ipc.js';
import { claudeConfigDir, codexHome, stateDir, toolSocket } from './paths.js';
import { admittedFile } from './admitted.js';
import { Codex } from './codex.js';
import { Peers, chooseSocketDir, claudeSocketDirs } from './peers.js';
import { Stubs } from './stubs.js';
import { acquireLock } from './lock.js';
import { Grok } from './grok.js';
import { configuration, type Configuration } from './config.js';
import { CodexServers } from './codex-server.js';
import { Subscriptions } from './owner.js';
import { APIError } from './errors.js';
import { serve, type Deps } from './dispatch.js';
import { Workers } from './workers.js';
import { ownBuild } from './version.js';
import { errorLog, oneLine } from './log.js';

export type { Configuration };
/** How a daemon is set up; each value is resolved once at start-up, with today's defaults. */
export type DaemonSettings = {
  /** The state directory (the mailbox, the lock, config.json). Default: AGENT_LINK_STATE or ~/.local/state/agent-link. */
  state?: string;
  /** The owner/tool socket. Default: <state>/tools.sock when `state` is given, else AGENT_LINK_SOCKET or that. */
  socket?: string;
  /** Router limits (pair budget and window, hop limit, message ttl), over today's values. */
  limits?: Partial<Router['limits']>;
  /** Milliseconds between steps (default 300); false runs no interval, only `step()`. Only when it is not given does a
   * message to a Codex or Grok recipient also start delivery as soon as it is accepted. */
  tickMs?: number | false;
  /** The admission file `hello` reports from. Default: <state>/codex-admitted.json. */
  admitted?: string;
};
export const DEFAULT_LIMITS: Router['limits'] = { pair: 20, window: 600_000, hop: 6, ttl: 600_000 };
export async function startDaemon(settings: DaemonSettings = {}) {
  // Resolved once; nothing below reads the environment for these again.
  const dir = resolve(settings.state ?? stateDir());
  const socket = settings.socket ?? (settings.state !== undefined ? join(dir, 'tools.sock') : toolSocket());
  const limits = { ...DEFAULT_LIMITS, ...settings.limits };
  const cadence = settings.tickMs, tickMs = cadence ?? 300;
  const admitted = settings.admitted ?? admittedFile(dir);
  checkSocketPath(socket);
  await privateDirectory(dir);
  ownBuild(); // what `hello` names is the code that starts now
  const config = await configuration(dir);
  if (config.codex !== false) checkSocketPath(join(dir, 'codex.sock'));
  const lock = await acquireLock(dir);
  let store: Store | undefined; let router: Router | undefined;
  let peers: Peers | undefined; let stubs: Stubs | undefined; let codex: Codex | undefined; let grok: Grok | undefined;
  let workers: Workers | undefined; let servers: CodexServers | undefined;
  const managedBackend = join(codexHome(), 'app-server-control', 'app-server-control.sock');
  const backend = config.codex === false ? undefined : config.codex?.backend ?? managedBackend;
  let stopping = false; let subscriptions: Subscriptions | undefined;
  /** Set once start-up is complete: until then every request is refused with STARTING. */
  let deps: Deps | undefined;
  const tools = await listen(socket, request => serve(deps, request), (request, conn) => {
    if (request.method !== 'subscribe') return false;
    if (!deps || !subscriptions) throw new APIError('STARTING', 'daemon is starting');
    subscriptions.subscribe(request, conn); return true;
  }, (path, made) => lock.socket(path, made)).catch(async error => { await lock.release(); throw error; });
  let interval: NodeJS.Timeout | undefined; let discovery: Promise<void> | undefined; let projection: Promise<void> | undefined;
  let step: () => void = () => {};
  try {
    // Bind first: another daemon must not open/recover this database during a submission.
    const db = await open(join(dir, 'mail.sqlite'), 'a', 0o600); await db.close();
    store = new Store(join(dir, 'mail.sqlite'));
    const flushTurns = () => { codex?.flush(); grok?.flush(); };
    // An explicit cadence stays under the caller's control: no wakes.
    router = new Router(store, limits, cadence === undefined ? flushTurns : undefined);
    subscriptions = new Subscriptions(store);
    // The gateway consumes status acknowledgements without ever starting an answer turn.
    router.adapters.set('service', { async deliver() { return { state: 'delivered' as const }; } });
    for (const e of store.joinedEndpoints()) if (e.harness !== 'service') store.leave(e.id);
    const service = store.join({ native: 'agent-link-status', harness: 'service', name: 'agent-link', cwd: process.cwd(), binding: 'local-service', seen: Date.now() });
    if (config.peers !== false) {
      const registry = config.peers?.registry ?? join(claudeConfigDir(), 'sessions');
      const dirs = claudeSocketDirs(process.env, tmpdir(), process.getuid?.());
      const socketDir = config.peers?.socketDir ?? await chooseSocketDir(process.env, dirs, process.getuid?.());
      peers = new Peers(store, registry, [...dirs, socketDir], id => stubs?.socket(id), () => projection);
      stubs = new Stubs(router, peers, registry, socketDir);
      router.adapters.set('claude', peers); router.adapters.set('pi', peers);
    }
    if (config.codex !== false) {
      codex = new Codex(store, router, join(dir, 'codex.sock'), backend!, undefined, admittedFile(dir));
      codex.steering = config.codex?.steer === true;
      await codex.start((path, made) => lock.socket(path, made)); router.adapters.set('codex', codex);
      servers = new CodexServers(dir, socket, codex, (path, made) => lock.socket(path, made)); await servers.restore();
    }
    if (config.grok !== false) {
      grok = new Grok(store, router, { ...config.grok, mcpScript: fileURLToPath(new URL('./mcp.js', import.meta.url)), toolSocket: socket });
      router.adapters.set('grok', grok);
    }
    workers = new Workers(store, router, codex, service, { ...config.workers, scopes: config.scopes });
    let lastDiscovery = 0;
    /** One scheduler step, the interval's body: discovery and projection started (never awaited), the adapters' flushes,
     * the workers tick, then one expiry pass, drain, delivery (started, not awaited), drain. A no-op once closing. */
    step = () => {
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
      store!.pruneEvents(); flushTurns(); workers!.tick(); servers?.step(); router!.expire(); router!.drainNotices(service);
      const delivering = router!.tick({ expire: false });
      void delivering.catch(error => console.error(String(error)));
      router!.drainNotices(service);
    };
    deps = { store, router, workers, codex, servers, peers, grok, dir, admitted, backend, managedBackend, stop, using };
    step();
    if (tickMs !== false) interval = setInterval(() => { try { step(); } catch (error) { console.error(String(error)); } }, tickMs);
  } catch (error) {
    stopping = true; router?.stopWakeups(); await servers?.close(); await codex?.close(); await grok?.close(); await discovery; await projection; await router?.settle(); await stubs?.close(); subscriptions?.close(); await tools.shut(); store?.close();
    await lock.release(); throw error;
  }
  /** What a stop would cut off, in words. */
  async function using(): Promise<string[]> {
    const open = store!.joinedEndpoints().filter(e => e.harness === 'codex' || e.harness === 'grok');
    const early = (codex?.linked() ?? 0) - open.filter(e => e.harness === 'codex').length;
    return [...open.map(e => `${e.name} in ${e.cwd}`), ...(early > 0 ? [`${early} open Codex window${early > 1 ? 's' : ''} without a session yet`] : []), ...await servers?.using() ?? []];
  }
  /** Decided with new TUIs and launches held off, so that none can connect between the look and the end. */
  async function stop(force: boolean, mail = false) {
    if (stopping) throw new APIError('STOPPING', 'the daemon is already stopping');
    const hold = (on: boolean) => { if (codex) codex.held = on; if (servers) servers.held = on; };
    hold(true);
    try {
      const used = await using(), waiting = mail ? store!.counts().queued : 0;
      if (waiting) used.push(`${waiting} message${waiting > 1 ? 's' : ''} waiting to be delivered`);
      if (used.length && !force) { hold(false); return { using: used, servers: 0, kept: [] }; }
      const owned = servers?.list().filter(s => s.pid !== null).length ?? 0;
      await servers?.close(true); const kept = servers?.left ?? [];
      setTimeout(() => { void close(); }, 50); // after the answer has left
      return { using: used, servers: Math.max(0, owned - kept.length), kept };
    } catch (error) { hold(false); throw error; }
  }
  async function close() {
    if (stopping) return; stopping = true;
    router?.stopWakeups();
    if (interval) clearInterval(interval);
    await servers?.close(); await codex?.close(); await grok?.close(); await discovery; await projection; await router?.settle(); await stubs?.close();
    subscriptions?.close();
    await tools.shut(); await tools.over;
    store?.close(); await lock.release();
  }
  return { store, router, workers, close, step: () => step(), settings: { state: dir, socket, limits, tickMs, admitted } };
}
if (isEntry(import.meta.url)) {
  const log = errorLog(stateDir()), plain = console.error;
  // One line on standard error as well: `ensure` tells the user the last one.
  console.error = (...said: unknown[]) => { const text = said.map(String).join(' '); plain('%s', oneLine(text)); log.error(text); };
  startDaemon().then(daemon => {
    log.started();
    console.log(`agent-linkd listening on ${daemon.settings.socket}`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void daemon.close(); });
  }).catch(error => { console.error(String(error)); process.exitCode = 1; });
}
