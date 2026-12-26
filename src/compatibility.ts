// What a user is told when their Codex release is not verified: one text for `candidates`, `spawn` and the launcher.
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { admittedFile, admittedList, admittedRange, codexAdmitted, readAdmitted, VERIFIED_CODEX, type Admission } from './admitted.js';
import { call } from './ipc.js';
import { toolSocket } from './paths.js';
import { RPC } from './rpc.js';
import { version } from './version.js';

/** The published page: the versions of the newest agent-link, and how to update. Shown to people; nothing here fetches it. */
export const GUIDE = 'https://github.com/tanxarx/agent-link/blob/main/docs/compatibility.md';

/** `observed`: null when Codex did not say. `suggested`: the newest release that agent-link ships as verified. */
export function codexRefusal(release: unknown, extra: Admission[]): { reason: string; observed: string | null; supported: string[]; suggested: string } {
  const observed = typeof release === 'string' ? release : null, newest = VERIFIED_CODEX.at(-1)!, suggested = newest.tested ?? newest.version;
  return { observed, supported: admittedList(extra), suggested,
    // codex-repair and older readers match the start of this sentence.
    reason: `Codex ${observed ?? 'unknown'} is outside the tested ${admittedRange(extra)} range of agent-link ${version}, so agent-link does not link its sessions. ` +
      `Codex itself keeps working. To link them, either update agent-link, if ${GUIDE} lists ${observed ?? 'your release'} by now, ` +
      `or use Codex ${suggested} (npm install -g @openai/codex@${suggested}). That page has the steps for both.` };
}

/** The same text for the Codex server behind the running daemon, before a session opens. Undefined when its release is verified,
 * and when it does not say in time: the launch goes on, and a session of an unverified release is still refused when it opens. */
export async function backendRefusal(): Promise<string | undefined> {
  try {
    const { codex_backend: backend, proxy } = await call(toolSocket(), { method: 'status' });
    if (!backend || !proxy) return;
    const release = await Promise.race([serverRelease(backend), sleep(3000, undefined, { ref: false })]);
    const admitted = readAdmitted(admittedFile(dirname(proxy)));
    return release && !codexAdmitted(release, admitted) ? codexRefusal(release, admitted).reason : undefined;
  } catch { return; }
}
/** The release in an app-server's `initialize` reply ("codex-tui/0.175.0 (…)"), prerelease part included. */
async function serverRelease(socket: string): Promise<string | undefined> {
  const rpc = await RPC.websocket(socket);
  try {
    const { userAgent } = await rpc.call('initialize', { clientInfo: { name: 'agent-link', title: null, version }, capabilities: { experimentalApi: true } }, 3000);
    return /\/(\d+\.\d+\.\d+[^\s();]*)/.exec(userAgent ?? '')?.[1];
  } finally { rpc.close(); }
}
