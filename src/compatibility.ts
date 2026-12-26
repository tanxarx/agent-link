// What a user is told when their Codex release is not verified: one text for `candidates`, `spawn`, `ensure` and `agent-link codex`.
import { dirname } from 'node:path';
import { admittedFile, admittedList, admittedRange, codexAdmitted, readAdmitted, VERIFIED_CODEX, type Admission } from './admitted.js';
import { serverVersion } from './app-server.js';
import { call } from './ipc.js';
import { toolSocket } from './paths.js';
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
    const release = await serverVersion(backend);
    const admitted = readAdmitted(admittedFile(dirname(proxy)));
    return release && !codexAdmitted(release, admitted) ? codexRefusal(release, admitted).reason : undefined;
  } catch { return; }
}
