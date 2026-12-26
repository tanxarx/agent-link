// What differs between the systems the suite runs on, and the only way a test may leave one out: by a named reason, which
// TAP prints beside it. Whole files that do not run on Linux are named in .github/plan.mjs.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const linux = process.platform === 'linux';
export const macOnly = reason => ({ skip: process.platform === 'darwin' ? false : `macOS only: ${reason}` });
export const notOnLinux = reason => ({ skip: linux && `not on Linux: ${reason}` });

/** The start time Claude Code writes in its registry, worked out here without agent-link's code. Linux: field 22 of
 * /proc/<pid>/stat (read from Claude Code 2.1.224 for linux-x64). macOS: ps's date in UTC. */
export const claudeStart = pid => linux ? readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ')[19]
  : execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }).trim();
/** A well-formed start of some other process, as this system's daemon record holds it. */
export const otherStart = linux ? 'boot 00000000-0000-4000-8000-000000000000 +1' : 'Wed Dec  9 05:05:42 2015';
