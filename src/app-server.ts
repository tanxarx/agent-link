import { execFile } from 'node:child_process';
import { PROBE } from './codex-env.js';
import { RPC } from './rpc.js';
import { version as own } from './version.js';

/** The version of a Codex program, if that is what `bin` is: it answers `--version` as Codex does. `said`: what it said instead. A
 * script that leads back to `agent-link codex` ends at once (PROBE). */
export const programVersion = (bin: string, env: NodeJS.ProcessEnv): Promise<{ version?: string; said: string }> => new Promise(done =>
  execFile(bin, ['--version'], { env: { ...env, [PROBE]: '1' }, encoding: 'utf8', timeout: 60_000 }, (error, out, err) =>
    done({ version: /^codex-cli (\d+\.\d+\.\d+\S*)$/m.exec(out)?.[1], said: (err || (error && typeof error.code !== 'number' ? String(error) : '')).trim() })));

/** How long a server may take to accept a connection and say what it is. */
const ANSWER_MS = 3000;
/** What agent-link asks a Codex app-server, over its socket or through a proxy in front of it. Nothing here changes a session. */
async function ask<T>(socket: string, question: (rpc: RPC, hello: any) => Promise<T>): Promise<T> {
  const until = Date.now() + ANSWER_MS, rpc = await RPC.websocket(socket, ANSWER_MS);
  try {
    const hello = await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version: own }, capabilities: { experimentalApi: true } }, Math.max(1, until - Date.now()));
    rpc.notify('initialized');
    return await question(rpc, hello);
  } finally { rpc.close(true); }
}
/** The release of the server that answers ("codex-tui/0.175.0 (…)"), prerelease part included. Throws when none does in time; nothing is
 * left open then. */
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
