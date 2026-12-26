import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { call, privateDirectory, socketFits } from './ipc.js';
import { stateDir, toolSocket } from './paths.js';

/** Starts agent-linkd unless one (e.g. launchd's) answers; resolves to its Codex proxy socket path. */
export async function ensureDaemon(): Promise<string> {
  socketFits(toolSocket()); socketFits(join(stateDir(), 'codex.sock'));
  let status;
  try { status = await call(toolSocket(), { method: 'status' }); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!['ENOENT', 'ECONNREFUSED', 'STARTING'].includes(code)) throw error;
    // Another launch has just started one: wait for it below.
    if (code !== 'STARTING') await start();
    for (let i = 0; i < 100; i++) {
      try { status = await call(toolSocket(), { method: 'status' }, 500); break; }
      catch (error) {
        // The one just started may have found the lock taken for a moment (`agent-link stop` ends leftovers under it).
        if (i % 20 === 19 && ['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) await start();
        await sleep(100);
      }
    }
  }
  if (!status?.proxy) throw new Error(`Codex proxy unavailable; inspect ${join(stateDir(), 'daemon.log')}`);
  return status.proxy;
}
async function start() {
  await privateDirectory(stateDir());
  const log = await open(join(stateDir(), 'daemon.log'), 'a', 0o600);
  const daemon = spawn(process.execPath, [fileURLToPath(new URL('./daemon.js', import.meta.url))], {
    detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env,
  });
  daemon.on('error', error => console.error(String(error))); daemon.unref(); await log.close();
}
