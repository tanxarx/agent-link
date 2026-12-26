import { lstat, readFile, writeFile, unlink, rename } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { judge, observe, readStart, systemProbe, validStart, type Probe } from './identity.js';
import { removeOwnedSocket } from './ipc.js';

/** Recovery only removes exact recorded socket inodes owned by a daemon proven gone: its pid is free (ESRCH) or now
 * belongs to another process. A record whose daemon cannot be confirmed gone is left untouched. */
export async function acquireLock(dir: string, probe: Probe = systemProbe) {
  const path = join(dir, 'daemon.json');
  // This daemon's own start comes first: without it there is no record to write, so nothing stale is touched either.
  const start = readStart(process.pid, probe);
  if (!start) throw new Error('agent-linkd could not read its own process start time (ps failed); nothing was changed, try again');
  const prior = await lstat(path).catch(e => { if (e.code === 'ENOENT') return; throw e; });
  if (prior) {
    if (!prior.isFile() || prior.isSymbolicLink() || prior.uid !== process.getuid?.()) throw new Error('unsafe daemon ownership record');
    const record = JSON.parse(await readFile(path, 'utf8'));
    // A record with no start came from a daemon that started while `ps` was failing (JSON drops an undefined start).
    if (!Number.isSafeInteger(record.pid) || (record.start !== undefined && record.start !== null && typeof record.start !== 'string') || !record.owner)
      throw new Error('invalid daemon ownership record; inspect manually');
    // A record carrying this daemon's own pid: its start was just read, so it is judged without a second read. A record
    // with no usable start has no baseline even then (unknown), like any other.
    const seen = record.pid === process.pid ? judge(start, record.start) : observe({ pid: record.pid, start: record.start }, probe);
    if (seen === 'same') throw new Error('agent-linkd is already running');
    if (seen === 'unknown') {
      // Decided from the record alone: with a valid start, unknown can only mean a read failed now; without one, the
      // record has no baseline and retrying cannot settle it.
      if (validStart(record.start))
        throw new Error(`agent-linkd could not confirm whether the recorded daemon (pid ${record.pid}) is still running (ps failed or gave no usable start time); its lock and sockets were left alone, try again`);
      throw new Error(`the daemon record ${path} has no usable start time and its pid ${record.pid} is still running, so agent-linkd cannot tell whether that process is a daemon; check pid ${record.pid}, and remove ${path} if it is not agent-linkd`);
    }
    for (const entry of record.sockets ?? []) {
      if (dirname(entry.path) !== dir || !Number.isSafeInteger(entry.inode)) throw new Error('invalid recorded socket');
      await removeOwnedSocket(entry.path, entry.inode);
    }
    const current = await lstat(path);
    if (current.ino !== prior.ino) throw new Error('daemon record changed concurrently');
    await unlink(path);
  }
  const record = { pid: process.pid, start, owner: randomUUID(), sockets: [] as { path: string; inode: number }[] };
  await writeFile(path, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  // One at a time: two sockets recorded at once would share the temporary file.
  let last: Promise<void> = Promise.resolve();
  const add = async (socket: string, inode?: number) => {
    record.sockets.push({ path: socket, inode: inode ?? (await lstat(socket)).ino });
    const temporary = `${path}.${record.owner}.tmp`;
    await writeFile(temporary, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  };
  return {
    /** `inode`: from whoever made the socket, when it is known. */
    socket(socket: string, inode?: number) { return last = last.catch(() => {}).then(() => add(socket, inode)); },
    async release() {
      const current = JSON.parse(await readFile(path, 'utf8').catch(() => '{}'));
      if (current.owner === record.owner) await unlink(path);
    },
  };
}
