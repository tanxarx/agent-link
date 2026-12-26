import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { call, checkSocketPath, privateDirectory } from './ipc.js';
import { stateDir, toolSocket } from './paths.js';
import { untimed } from './redact.js';

/** Starts agent-linkd unless one (e.g. launchd's) answers; resolves to its Codex proxy socket path. */
export async function ensureDaemon(): Promise<string> {
  checkSocketPath(toolSocket()); checkSocketPath(join(stateDir(), 'codex.sock'));
  let status;
  try { status = await call(toolSocket(), { method: 'status' }); }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (!['ENOENT', 'ECONNREFUSED', 'STARTING'].includes(code)) throw error;
    // STARTING: another launch has just started one, so only wait for it.
    let ended = false; if (code !== 'STARTING') (await start()).once('exit', () => { ended = true; });
    for (let i = 0; i < 100; i++) {
      try { status = await call(toolSocket(), { method: 'status' }, 500); break; }
      catch { await sleep(100); }
      // It gave up, and no other daemon (one started at the same moment) holds the state directory: nothing will answer.
      if (ended && !existsSync(join(stateDir(), 'daemon.json'))) break;
    }
  }
  if (!status) {
    // The daemon's own last words (for example that `ps` cannot run here) are the useful part.
    const last = untimed((await readFile(join(stateDir(), 'daemon.log'), 'utf8').catch(() => '')).trim().split('\n').at(-1)!);
    throw new Error(`the agent-link daemon did not start${last ? `: ${last}` : ''}\nFull log: ${join(stateDir(), 'daemon.log')}`);
  }
  if (!status.proxy) throw new Error(`Codex proxy unavailable; inspect ${join(stateDir(), 'daemon.log')}`);
  return status.proxy;
}
async function start() {
  await privateDirectory(stateDir());
  const log = await open(join(stateDir(), 'daemon.log'), 'a', 0o600);
  const daemon = spawn(process.execPath, [fileURLToPath(new URL('./daemon.js', import.meta.url))], {
    detached: true, stdio: ['ignore', log.fd, log.fd], env: process.env,
  });
  daemon.on('error', error => console.error(String(error))); daemon.unref(); await log.close();
  return daemon;
}
