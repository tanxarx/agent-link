import { lstat, readFile, unlink, rename } from 'node:fs/promises';
import { isAbsolute, join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { judge, observe, readStart, startSource, systemProbe, validStart, type Probe } from './identity.js';
import { createFile, removeMade, removeOwnedSocket } from './ipc.js';

/** What tells a socket from another one made later at the same path. */
export type Made = { ino: number; birthtimeMs: number };
/** Recovery only removes the exact recorded sockets owned by a daemon proven gone: its pid is free (ESRCH) or now
 * belongs to another process. A record whose daemon cannot be confirmed gone is left untouched. */
export async function acquireLock(dir: string, probe: Probe = systemProbe) {
  const path = join(dir, 'daemon.json');
  // This daemon's own start comes first: without it there is no record to write, so nothing stale is touched either.
  const start = readStart(process.pid, probe);
  if (!start) throw new Error(`agent-linkd could not read its own process start time (${startSource()}); nothing was changed, try again. ` +
    `It needs this to tell its own daemon from another process${process.platform === 'linux' ? '' : ': check that this shell can run `ps` (a sandbox can block it)'}`);
  const prior = await lstat(path).catch(e => { if (e.code === 'ENOENT') return; throw e; });
  if (prior) {
    if (!prior.isFile() || prior.isSymbolicLink() || prior.uid !== process.getuid?.()) throw new Error('unsafe daemon ownership record');
    const text = await readFile(path, 'utf8'); const record = JSON.parse(text);
    // A record with no start came from a daemon that started while `ps` was failing (JSON drops an undefined start).
    if (!Number.isSafeInteger(record.pid) || (record.start !== undefined && record.start !== null && typeof record.start !== 'string') || !record.owner)
      throw new Error('invalid daemon ownership record; inspect manually');
    // A record carrying this daemon's own pid: its start was just read, so it is judged without a second read. A record
    // with no usable start has no baseline even then (unknown), like any other.
    const seen = record.pid === process.pid ? judge(start, record.start) : observe({ pid: record.pid, start: record.start }, probe);
    if (seen === 'same') throw new Error('agent-linkd is already running');
    if (seen === 'unknown') {
      // Decided from the record alone: with a start of the kind this system reads now, unknown can only mean a read failed;
      // without one, the record has no baseline and retrying cannot settle it.
      if (validStart(record.start) && judge(start, record.start) !== 'unknown')
        throw new Error(`agent-linkd could not confirm whether the recorded daemon (pid ${record.pid}) is still running (${startSource()} or gave no usable start time); its lock and sockets were left alone, try again`);
      throw new Error(`the daemon record ${path} has no usable start time and its pid ${record.pid} is still running, so agent-linkd cannot tell whether that process is a daemon; check pid ${record.pid}, and remove ${path} if it is not agent-linkd`);
    }
    for (const entry of record.sockets ?? []) {
      // Elsewhere only a socket setting (AGENT_LINK_SOCKET) puts one, and then its birth time is on record too.
      if (!isAbsolute(entry.path) || (dirname(entry.path) !== dir && typeof entry.born !== 'number') || !Number.isSafeInteger(entry.inode)) throw new Error('invalid recorded socket');
      await removeOwnedSocket(entry.path, entry.inode, entry.born);
    }
    const current = await lstat(path);
    // Another start may have recovered it meanwhile and written its own record, on Linux even with the same inode number.
    if (current.ino !== prior.ino || await readFile(path, 'utf8') !== text) throw new Error('daemon record changed concurrently');
    await unlink(path);
  }
  const record = { pid: process.pid, start, owner: randomUUID(), sockets: [] as { path: string; inode: number; born: number }[] };
  /** The record as this daemon wrote it last. Another file at that path, or a link, is not replaced or removed. */
  let mine: Made = await createFile(path, JSON.stringify(record));
  // One at a time: two sockets recorded at once would share the temporary file.
  let last: Promise<void> = Promise.resolve();
  const add = async (socket: string, made?: Made) => {
    const { ino, birthtimeMs } = made ?? await lstat(socket);
    // As it was given: to shorten `x/..` would name another place where x is a link.
    record.sockets.push({ path: isAbsolute(socket) ? socket : `${process.cwd()}/${socket}`, inode: ino, born: birthtimeMs });
    const temporary = `${path}.${record.owner}.tmp`;
    const next = await createFile(temporary, JSON.stringify(record)), now = await lstat(path).catch(() => undefined);
    if (now?.ino !== mine.ino || now.birthtimeMs !== mine.birthtimeMs) { await removeMade(temporary, next); throw new Error(`${path} is not this daemon's record any more, so it was left alone`); }
    await rename(temporary, path); mine = next;
  };
  return {
    /** `made`: the socket as whoever made it saw it, when that is known: by now the path could hold another one. */
    socket(socket: string, made?: Made) { return last = last.catch(() => {}).then(() => add(socket, made)); },
    async release() {
      await removeMade(path, mine);
    },
  };
}
