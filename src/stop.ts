import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { observe } from './identity.js';

/** Stops the daemon that this state directory's own record names, and nothing else: the pid must still be the process that
 * wrote the record. The daemon closes on SIGTERM as it does for launchd. Resolves to its pid, or undefined if none runs. */
export async function stopDaemon(dir: string, wait = 15_000): Promise<number | undefined> {
  const path = join(dir, 'daemon.json');
  const file = await lstat(path).catch(e => { if (e.code === 'ENOENT') return; throw e; });
  if (!file) return;
  if (!file.isFile() || file.uid !== process.getuid?.()) throw new Error(`unsafe daemon ownership record: ${path}`);
  const { pid, start } = JSON.parse(await readFile(path, 'utf8'));
  const seen = observe({ pid, start });
  if (seen === 'absent' || seen === 'different') return;
  if (seen === 'unknown') throw new Error(`could not confirm that process ${pid} is the daemon recorded in ${path}; nothing was stopped`);
  process.kill(pid, 'SIGTERM');
  for (const end = Date.now() + wait; Date.now() < end; await sleep(50))
    if (['absent', 'different'].includes(observe({ pid, start }))) return pid;
  throw new Error(`the daemon (process ${pid}) was asked to stop and is still running after ${wait / 1000} s`);
}
