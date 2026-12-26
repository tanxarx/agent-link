// Tests and live checks signal by pid only what they can still prove to be theirs: the recorded start time has to match now.
import { observe } from '../dist/identity.js';

/** `process`: `{ pid, start }` from a record that the process itself, or its parent, wrote. */
export function signalOwn({ pid, start }, signal) {
  const seen = observe({ pid, start });
  if (seen !== 'same') throw new Error(`process ${pid} is not the recorded one (${seen}); nothing was signalled`);
  process.kill(pid, signal);
}
/** For cleaning up: the ones that still run. */
export const endOwn = list => { for (const p of list) if (p?.pid && observe(p) === 'same') try { process.kill(p.pid, 'SIGKILL'); } catch { /* it ended just now */ } };
