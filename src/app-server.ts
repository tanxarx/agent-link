import { RPC } from './rpc.js';
import { version as own } from './version.js';

/** What agent-link asks a Codex app-server, over its socket or through a proxy in front of it. Nothing here changes a session. */
async function ask<T>(socket: string, question: (rpc: RPC, hello: any) => Promise<T>): Promise<T> {
  const rpc = await RPC.websocket(socket);
  try {
    const hello = await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version: own }, capabilities: { experimentalApi: true } }, 5000);
    rpc.notify('initialized');
    return await question(rpc, hello);
  } finally { rpc.close(); }
}
/** The version of the server that answers. Throws when none does. */
export const serverVersion = (socket: string): Promise<string | undefined> =>
  ask(socket, async (_, hello) => /^[^/]+\/(\d+\.\d+\.\d+[^\s();]*)/.exec(hello?.userAgent ?? '')?.[1]);
/** `loaded`: threads in the server's memory; Codex unloads one about a minute after its last window left, and never while a turn
 * runs. `working`: the ones whose turn is running. `waiting`: the ones whose turn waits for a person (an approval, a question). */
export const threads = (socket: string): Promise<{ loaded: number; working: string[]; waiting: string[] }> => ask(socket, async rpc => {
  const { data } = await rpc.call('thread/loaded/list', {}, 5000);
  const working: string[] = [], waiting: string[] = [];
  for (const threadId of data) {
    const status = (await rpc.call('thread/read', { threadId }, 5000)).thread?.status;
    if (status?.type === 'active') (status.activeFlags?.length ? waiting : working).push(threadId);
  }
  return { loaded: data.length, working, waiting };
});

/** How long a turn may go on after its daemon ended (src/codex-keeper.ts). */
export const LINGER_MS = 600_000;
