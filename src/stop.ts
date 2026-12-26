import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { stopLeft } from './codex-server.js';
import { observe } from './identity.js';
import { call } from './ipc.js';

const inUse = (using: string[]) => new Error(`nothing was stopped, because this is in use:\n  ${using.join('\n  ')}\nClose it and try again. Codex keeps the sessions.`);

/** `agent-link stop`: stops the daemon that this state directory's own record names, and the Codex servers it owns, unless a
 * linked session uses them. The daemon itself decides, with new connections held off, so none can slip in. Resolves to its
 * pid, or undefined if none runs, and to how many Codex servers ended. */
export async function stopDaemon(dir: string, wait = 30_000): Promise<{ pid?: number; servers: number }> {
  const path = join(dir, 'daemon.json');
  const file = await lstat(path).catch(e => { if (e.code === 'ENOENT') return; throw e; });
  if (file && (!file.isFile() || file.uid !== process.getuid?.())) throw new Error(`unsafe daemon ownership record: ${path}`);
  const record = file && JSON.parse(await readFile(path, 'utf8')), { pid, start } = record ?? {};
  const over = () => ['absent', 'different'].includes(observe({ pid, start }));
  if (!record || over()) {
    const { using, ended } = await stopLeft(dir);
    if (using.length) throw inUse(using);
    return { servers: ended };
  }
  let servers = 0;
  // The daemon's own record says where it listens; a socket setting in this shell may be about another one.
  const tools = record.sockets?.[0]?.path;
  try {
    if (!tools) throw new Error('its record names no socket');
    const answer = await call(tools, { method: 'daemon.stop' }, wait);
    if (answer.using?.length) throw inUse(answer.using);
    servers = answer.servers ?? 0;
  } catch (error) {
    if ((error as { code?: string }).code !== 'UNKNOWN_METHOD') {
      if (error instanceof Error && error.message.startsWith('nothing was stopped')) throw error;
      throw inUse([`the daemon (process ${pid}), which does not say what it is doing: ${error instanceof Error ? error.message : String(error)}`]);
    }
    // A daemon from before this method: it owns no Codex server. It closes on SIGTERM, as it does for launchd.
    const open = (await call(tools, { method: 'list' })).filter((e: any) => e.harness === 'codex' || e.harness === 'grok');
    if (open.length) throw inUse(open.map((e: any) => `${e.name} in ${e.cwd}`));
    if (observe({ pid, start }) !== 'same') throw new Error(`could not confirm that process ${pid} is the daemon recorded in ${path}; nothing was stopped`);
    process.kill(pid, 'SIGTERM');
  }
  for (const end = Date.now() + wait; Date.now() < end; await sleep(50)) if (over()) return { pid, servers };
  throw new Error(`the daemon (process ${pid}) was asked to stop and is still running after ${wait / 1000} s`);
}
