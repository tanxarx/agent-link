// The daemon's request handling as functions of their dependencies: tool calls (with the harness-derived identity of
// their sender) and owner methods. The daemon wires these to its socket and does nothing else with a request.
import { join } from 'node:path';
import type { Store, Endpoint } from './store.js';
import type { Router } from './router.js';
import type { Codex } from './codex.js';
import type { Peers } from './peers.js';
import type { Grok } from './grok.js';
import type { Workers } from './workers.js';
import type { CodexServers } from './codex-server.js';
import { ownerRead } from './owner.js';
import { APIError } from './errors.js';

export type Deps = {
  store: Store; router: Router; workers: Workers; codex?: Codex; servers?: CodexServers; peers?: Peers; grok?: Grok;
  /** The daemon's state directory, the admission file `hello` reads, and the Codex backend it was configured with. */
  /** What a stop would cut off. */
  using?: () => Promise<string[]>;
  /** Stops the daemon unless something is in use. */
  stop?: (force: boolean) => Promise<{ using: string[]; servers: number }>;
  dir: string; admitted: string; backend?: string; managedBackend: string;
};

/** Who is calling a tool, from what the harness set (never from the tool's arguments), and the call's stable key. */
export function toolCaller(deps: Pick<Deps, 'store' | 'router' | 'grok'>, request: any): { endpoint: Endpoint; key: string } {
  const { store, router, grok } = deps;
  if (request.grokToken !== undefined) {
    const identity = grok?.authenticate(request.grokToken);
    if (!identity || typeof request.invocation !== 'string') throw new Error('Grok session is not joined at an authenticated native binding');
    const endpoint = router.caller(identity.id, identity.generation);
    return { endpoint, key: `grok:${endpoint.native}:${request.invocation}` };
  }
  const meta = request.meta;
  const native = meta?.['x-codex-turn-metadata']?.thread_id;
  if (typeof native !== 'string' || typeof meta?.callId !== 'string' ||
      (meta.threadId && meta.threadId !== native)) throw new Error('missing or inconsistent harness-set Codex thread/call metadata');
  const endpoint = store.endpointFor('codex', native);
  if (!endpoint?.joined) throw new Error('Codex thread is not joined; start a visible TUI through the agent-link launcher. Embedded, exec, helper and direct-upstream threads cannot use agent-link');
  return { endpoint, key: `${native}:${meta.callId}` };
}

export function dispatchTool(deps: Pick<Deps, 'store' | 'router' | 'grok'>, request: any): unknown {
  const { store, router } = deps;
  const { endpoint: e, key } = toolCaller(deps, request);
  const args = request.args ?? {};
  switch (request.tool) {
    case 'list_agents': return store.joinedEndpoints().filter(p => !args.filter || p.name.includes(args.filter));
    case 'send': return router.send(e.id, key, args);
    case 'reply': return router.reply(e.id, key, args.message_id, args.body);
    case 'message_status': return router.status(e.id, args.message_id);
    case 'inbox': return router.inbox(e.id, key, args.limit);
    default: throw new Error('unknown tool');
  }
}

/** The owner methods, in the order `hello` advertises them. `subscribe` is the streaming path, served before dispatch. */
const STREAM = 'stream' as const;
export const OWNER_HANDLERS: Record<string, ((deps: Deps, request: any) => unknown) | typeof STREAM> = {
  hello: (d, r) => ownerRead(d.store, d.router, r, { admitted: d.admitted }),
  endpoints: (d, r) => ownerRead(d.store, d.router, r, { admitted: d.admitted }),
  candidates: (d, r) => ownerRead(d.store, d.router, r, { admitted: d.admitted }),
  messages: (d, r) => ownerRead(d.store, d.router, r, { admitted: d.admitted }),
  subscribe: STREAM,
  resolve: (d, r) => d.router.ownerResolve(r),
  list: d => d.store.joinedEndpoints(),
  trace: (d, r) => r.id ? d.store.trace(r.id) : d.store.messages(),
  status: d => ({ paused: d.store.paused(), endpoints: d.store.joinedEndpoints().length,
    ...d.store.counts(),
    proxy: d.codex ? join(d.dir, 'codex.sock') : null,
    codex_backend: d.backend ?? null, managed_backend: d.backend === d.managedBackend, codex_linked: d.codex?.linked() ?? 0, codex_servers: d.servers?.list() ?? [],
    readiness: { codex: !!d.codex, peers: !!d.peers, grok: !!d.grok } }),
  pause: d => { d.store.pause(true); return { paused: true }; },
  resume: d => { d.store.pause(false); return { paused: false }; },
  workers: (d, r) => d.workers.list(r),
  escalations: d => d.workers.escalations(),
  /** `agent-link codex`: the proxy socket of an app-server that agent-link owns, started if it is not running. */
  'codex.serve': (d, r) => { if (!d.servers) throw new APIError('CODEX_DISABLED', 'Codex is turned off in config.json'); return d.servers.open(r); },
  /** What `daemon.stop` would cut off now. Changes nothing. */
  'daemon.usage': async d => ({ using: await d.using?.() ?? [] }),
  /** `agent-link stop`: `using` says what is in use. If it is empty, or with `force`, the daemon ends right after this answer. */
  'daemon.stop': (d, r) => { if (!d.stop) throw new APIError('UNKNOWN_METHOD', 'this daemon cannot be stopped this way'); return d.stop(r.force === true); },
  'worker.reserve': (d, r) => d.workers.reserve(r),
  'worker.bind': (d, r) => d.workers.bind(r),
  'worker.update': (d, r) => d.workers.update(r),
  'worker.kill': (d, r) => d.workers.kill(r),
};
export const OWNER_METHODS = Object.keys(OWNER_HANDLERS);

export function dispatchOwner(deps: Deps, request: any): unknown {
  const handler = Object.hasOwn(OWNER_HANDLERS, request.method) ? OWNER_HANDLERS[request.method] : undefined;
  if (!handler || handler === STREAM) throw new APIError('UNKNOWN_METHOD', 'unknown owner-control method');
  return handler(deps, request);
}

/** The daemon's request gate: nothing is served until start-up is complete; then tool calls and owner methods. */
export async function serve(deps: Deps | undefined, request: any): Promise<unknown> {
  if (!deps) throw new APIError('STARTING', 'daemon is starting');
  return request.method === 'tool' ? dispatchTool(deps, request) : dispatchOwner(deps, request);
}
