import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { observe } from './identity.js';
import { call } from './ipc.js';

const list = (using: string[]) => using.map(u => `\n  ${u}`).join('');
const refusal = (using: string[], more = '') => new Error(`nothing was stopped, because this is in use:${list(using)}\nClose it and try again, or cut it off with agent-link stop --force. Codex keeps the sessions.${more}`);
const LAUNCHD = '\nIf launchd runs this daemon, restart it there instead: launchctl kickstart -k gui/$(id -u)/local.agent-link.daemon';

/** `cut`: what was in use and was cut off (`force`). `kept`: Codex servers that were left running, because their keeper was killed. */
export type Stopped = { pid?: number; servers: number; cut: string[]; kept: string[] };
/** `agent-link stop`: stops the daemon that this state directory's own record names, which has its Codex servers ended first (one that does not answer cannot: they then end as after a crash). Without
 * `force` only if nothing uses them, and not being able to tell counts as in use. The daemon itself decides, with new
 * connections held off, so none can slip in. `mail`: queued messages count as in use too. */
export async function stopDaemon(dir: string, force = false, wait = 30_000, mail = false): Promise<Stopped> {
  const path = join(dir, 'daemon.json');
  const file = await lstat(path).catch(e => { if (e.code === 'ENOENT') return; throw e; });
  if (file && (!file.isFile() || file.uid !== process.getuid?.())) throw new Error(`unsafe daemon ownership record: ${path}`);
  const record = file && JSON.parse(await readFile(path, 'utf8')), { pid, start } = record ?? {};
  const over = () => ['absent', 'different'].includes(observe({ pid, start }));
  let cut: string[] = [], kept: string[] = [], servers = 0; const runs = !!record && !over();
  if (runs) {
    // The daemon's own record says where it listens; a socket setting in this shell may be about another one.
    // The path has to be that daemon's socket still: another one may have been put there since.
    const tools = record.sockets?.[0], there = tools && await lstat(tools.path).then(f => f.isSocket() && f.ino === tools.inode && (tools.born === undefined || f.birthtimeMs === tools.born), () => false);
    const answer = await (there ? call(tools.path, { method: 'daemon.stop', force, ...(mail ? { mail } : {}) }, wait) : Promise.reject(new Error('the socket in its record is not there any more'))).catch(error => ({ error }));
    if (answer.error) {
      const old = answer.error.code === 'UNKNOWN_METHOD';
      cut = [old ? `the daemon (process ${pid}) is from an older agent-link and cannot say which Codex windows are open` : `the daemon (process ${pid}) does not say what it is doing: ${answer.error.message}`];
      if (!force) throw refusal(cut, old ? LAUNCHD : '');
      // It closes on SIGTERM, as it does for launchd. One pid, and only while it is the process that wrote the record.
      if (observe({ pid, start }) !== 'same') throw new Error(`could not confirm that process ${pid} is the daemon recorded in ${path}; nothing was stopped`);
      process.kill(pid, 'SIGTERM');
      if (!old) kept = ['a Codex server in which a turn runs, if there is one: it ends by itself when the turn is over, after 10 minutes at the latest'];
    } else {
      cut = answer.using; servers = answer.servers; kept = answer.kept;
      if (cut.length && !force) throw refusal(cut);
    }
    for (const end = Date.now() + wait; Date.now() < end && !over(); await sleep(50));
    if (!over()) throw new Error(`the daemon (process ${pid}) was asked to stop and is still running after ${wait / 1000} s`);
  }
  return { ...(runs ? { pid } : {}), servers, cut, kept };
}
