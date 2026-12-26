// The parent of one Codex app-server that agent-link owns. The daemon (src/codex-server.ts) starts it, one per server.
//
//   It starts Codex as its own child, listening in a folder that it makes, and tells the daemon where.
//   It watches the pipe from the daemon. "end": it ends its child now. Closed: the daemon died or was restarted, and the windows are
//   cut off, so it waits while a turn is still running, LINGER_MS at most, and then ends its child. A turn that waits for a person
//   does not count: nobody can answer it here any more. Codex keeps the sessions, and a window resumes them on a new server.
//   When its child has ended, for whatever reason, it clears its folder and ends too.
//
//   It never signals anything but its own child, by the handle it holds. It removes nothing but the link that its child made, if it
//   is still the same one and nothing answers there, and its own folder, if that is empty then.
//
// usage: codex-keeper.js <start of the folder's path> <codex program> [app-server options...]     its output on stdout: one JSON line
import { spawn } from 'node:child_process';
import type { Stats } from 'node:fs';
import { lstat, mkdtemp, rmdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { LINGER_MS, threads } from './app-server.js';
import { socketAlive } from './peers.js';

const START_MS = 20_000, linger = Number(process.env.AGENT_LINK_LINGER_MS ?? LINGER_MS);
const [prefix, program, ...options] = process.argv.slice(2) as [string, string, ...string[]];
const folder = await mkdtemp(prefix), socket = join(folder, 's');
process.stdout.on('error', () => {}); // the daemon is gone
const tell = (what: object) => process.stdout.write(JSON.stringify(what) + '\n');

let over = false, ending: Promise<void> | undefined, link: Stats | undefined;
const { AGENT_LINK_LINGER_MS: _, ...env } = process.env;
const server = spawn(program, ['app-server', '--listen', `unix://${socket}`, ...options], { cwd: homedir(), env, stdio: ['ignore', 2, 2] });
const ended = new Promise<void>(resolve => {
  const finish = async (why: string) => {
    if (over) return; over = true;
    if (!link) tell({ failed: why });
    // Codex removes its link when it closes. One that was killed leaves it. If something still answers there, the child was only a
    // script around a Codex that goes on: its link stays, and the daemon says so.
    const left = await socketAlive(socket) ? undefined : await lstat(socket).catch(() => undefined);
    if (link && left?.ino === link.ino && left.birthtimeMs === link.birthtimeMs) await unlink(socket).catch(() => {});
    await rmdir(folder).catch(error => console.error(`agent-link: left ${folder} alone: ${String(error)}`));
    resolve();
  };
  server.once('error', error => finish(String(error)));
  server.once('exit', (code, signal) => finish(`it ended with ${signal ?? `status ${code}`}`));
});
function end() {
  return ending ??= (async () => {
    if (!over) server.kill('SIGTERM');
    await Promise.race([ended, sleep(5000)]);
    if (!over) server.kill('SIGKILL');
    await ended;
  })();
}
async function orphaned() {
  for (const until = Date.now() + linger; link && !over && !ending && Date.now() < until; await sleep(1000))
    if (await threads(socket).then(t => t.working === 0, () => false)) break; // no answer: it may be working, so it gets its time
  await end();
}
let said = '';
process.stdin.on('data', data => { said += data; if (said.includes('end\n')) void end(); });
process.stdin.on('close', () => { if (!ending) void orphaned(); });
process.stdin.on('error', () => {});
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => void end());

for (const until = Date.now() + START_MS; !over && !ending; await sleep(50)) {
  if (await socketAlive(socket)) { link = await lstat(socket).catch(() => undefined); if (link) { tell({ socket, pid: server.pid }); break; } }
  else if (Date.now() > until) { tell({ failed: `it did not answer within ${START_MS / 1000} s` }); await end(); }
}
await ended;
process.exit();
