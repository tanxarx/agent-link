// Tests and live checks signal only what they can still prove to be theirs, by the same proofs as the product: a recorded start
// time that matches now, or a Codex server's own random socket path on the command line.
import { serverProcesses } from '../dist/codex-server.js';
import { observe } from '../dist/identity.js';

/** `process`: `{ pid, start }` from a record that the process itself, or its parent, wrote. */
export function signalOwn({ pid, start }, signal) {
  const seen = observe({ pid, start });
  if (seen !== 'same') throw new Error(`process ${pid} is not the recorded one (${seen}); nothing was signalled`);
  process.kill(pid, signal);
}
/** A Codex server's process, by the servers in codex-servers.json. */
export async function signalServer(record, pid, signal) {
  if (!(await Promise.all((record?.servers ?? []).filter(r => r.server).map(r => serverProcesses(r.server)))).flat().includes(pid)) throw new Error(`process ${pid} is no recorded Codex server; nothing was signalled`);
  process.kill(pid, signal);
}
/** For cleaning up: the ones that still run. */
export const endOwn = list => { for (const p of list) if (p?.pid && observe(p) === 'same') try { process.kill(p.pid, 'SIGKILL'); } catch { /* it ended just now */ } };
