// What a user is told when their Codex release is not verified: one text for `candidates`, `spawn` and the launcher.
import { dirname } from 'node:path';
import WebSocket from 'ws';
import { admittedFile, admittedList, admittedRange, codexAdmitted, readAdmitted, VERIFIED_CODEX, type Admission } from './admitted.js';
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
    const release = await serverRelease(backend, 2000);
    const admitted = readAdmitted(admittedFile(dirname(proxy)));
    return release && !codexAdmitted(release, admitted) ? codexRefusal(release, admitted).reason : undefined;
  } catch { return; }
}
/** The release in an app-server's `initialize` reply ("codex-tui/0.175.0 (…)"), prerelease part included. One limit for the connection
 * and the reply, after which nothing is left open: the launcher waits until this process ends. */
function serverRelease(socket: string, limit: number): Promise<string | undefined> {
  return new Promise(resolve => {
    const ws = new WebSocket(`ws+unix://${socket}:/`);
    const done = (release?: string) => { clearTimeout(timer); ws.terminate(); resolve(release); };
    const timer = setTimeout(done, limit);
    ws.on('error', () => done()); ws.on('close', () => done());
    ws.on('open', () => ws.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-link', title: null, version }, capabilities: { experimentalApi: true } } })));
    ws.on('message', data => {
      try { const m = JSON.parse(data.toString()); if (m.id === 1) done(/\/(\d+\.\d+\.\d+[^\s();]*)/.exec(m.result?.userAgent ?? '')?.[1]); } catch { done(); }
    });
  });
}
