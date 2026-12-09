import { execFileSync } from 'node:child_process';

/** A process as recorded: its pid and its `ps -o lstart=` start time in UTC (the string daemon.json and the workers table
 * store). A null start is an old record with no baseline. */
export type Identity = { pid: number; start: string | null | undefined };
/** same: the recorded process is running. different: the pid now belongs to another process (the recorded one is gone).
 * absent: no process has the pid (ESRCH). unknown: anything that is not positive evidence of the other three. */
export type Observation = 'same' | 'different' | 'absent' | 'unknown';
export type Presence = 'present' | 'absent' | 'unknown';
/** The two OS reads an observation is made of; injectable so callers can be tested against a failing `ps`. */
export type Probe = {
  /** A signal-0 presence check: only ESRCH is absent; EPERM is present (someone else's process). */
  presence(pid: number): Presence;
  /** Raw start strings by pid from one `ps` run. A pid that is not listed is missing from the map, whether it is gone or
   * `ps` failed: the caller tells the two apart with a second presence check. */
  starts(pids: number[]): Map<number, string>;
  /** The pid's start as the previous release read it (`ps` in the caller's locale, TZ=UTC), for a start on record in
   * another layout; undefined when `ps` fails. */
  legacyStart?(pid: number): string | undefined;
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const START = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([ \d]\d) (\d\d):(\d\d):(\d\d) (\d{4})$/;
/** A start as `ps -o lstart=` prints it under TZ=UTC and LC_ALL=C, e.g. "Wed Dec  9 05:05:42 2026", and a real moment:
 * the date exists and its weekday matches. Anything else is not evidence. */
export const validStart = (start: unknown): start is string => {
  const m = typeof start === 'string' ? START.exec(start) : null;
  if (!m) return false;
  const [, weekday, month, day, hours, minutes, seconds, year] = m;
  const fields = [Number(year), MONTHS.indexOf(month), Number(day), Number(hours), Number(minutes), Number(seconds)] as const;
  const at = new Date(Date.UTC(...fields));
  return at.getUTCFullYear() === fields[0] && at.getUTCMonth() === fields[1] && at.getUTCDate() === fields[2] &&
    at.getUTCHours() === fields[3] && at.getUTCMinutes() === fields[4] && at.getUTCSeconds() === fields[5] && DAYS[at.getUTCDay()] === weekday;
};
/** `ps` prints lstart in the caller's time zone and locale (en_GB "Wed  9 Dec …", de_DE "Mi.  9 Dez. …"): pin both, so
 * every read gives the one layout already on record (C / en_US under UTC). */
export const psEnv = () => ({ ...process.env, TZ: 'UTC', LC_ALL: 'C' });
const validPid = (pid: unknown): pid is number => Number.isSafeInteger(pid) && (pid as number) > 0;

/** Parse `pid lstart` lines. */
export function parseStarts(text: string) {
  const out = new Map<number, string>();
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(.*?)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]);
  }
  return out;
}

export const systemProbe: Probe = {
  presence(pid) {
    try { process.kill(pid, 0); return 'present'; }
    catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return code === 'ESRCH' ? 'absent' : code === 'EPERM' ? 'present' : 'unknown';
    }
  },
  starts(pids) {
    if (!pids.length) return new Map();
    // `ps` from PATH, as the start strings already on record were read; launchd's minimal PATH has /bin.
    // Any failure is no evidence: with several pids `ps` exits 0 if it lists any, and 1 with nothing listed.
    try { return parseStarts(execFileSync('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 10_000, env: psEnv() })); }
    catch { return new Map(); }
  },
  legacyStart(pid) {
    try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, TZ: 'UTC' } }).trim() || undefined; }
    catch { return; }
  },
};

/** Judge a start read from `ps` against the one on record. A record in another layout (written by the previous release
 * under a non-C locale) matches only as that release compared it; a mismatch there cannot tell reuse from layout. */
export function judge(pid: number, read: string, expected: string | null | undefined, probe: Probe): 'same' | 'different' | 'unknown' {
  if (!validStart(read)) return 'unknown';
  if (validStart(expected)) return read === expected ? 'same' : 'different';
  if (typeof expected === 'string' && expected && probe.legacyStart?.(pid) === expected) return 'same';
  return 'unknown';
}

/** Observe each expected identity with one `ps` run. A live pid alone never proves it is the recorded process:
 * same and different need a start that was read and parsed, and an expected start to compare it with. */
export function observeAll(expected: Identity[], probe: Probe = systemProbe): Observation[] {
  const presence = expected.map(e => validPid(e.pid) ? probe.presence(e.pid) : 'unknown');
  const ask = [...new Set(expected.filter((e, i) => validPid(e.pid) && presence[i] !== 'absent').map(e => e.pid))];
  const starts = ask.length ? probe.starts(ask) : new Map<number, string>();
  return expected.map((e, i): Observation => {
    if (!validPid(e.pid)) return 'unknown';
    if (presence[i] === 'absent') return 'absent';
    const start = starts.get(e.pid);
    // Not listed: gone since the presence check (ESRCH now), or `ps` failed (still there, or cannot tell).
    if (start === undefined) return probe.presence(e.pid) === 'absent' ? 'absent' : 'unknown';
    return judge(e.pid, start, e.start, probe);
  });
}
export const observe = (expected: Identity, probe: Probe = systemProbe) => observeAll([expected], probe)[0];

/** This pid's start, only if `ps` listed it with a well-formed start; undefined otherwise (gone, or `ps` failed). */
export function readStart(pid: number, probe: Probe = systemProbe): string | undefined {
  if (!validPid(pid)) return;
  const start = probe.starts([pid]).get(pid);
  return validStart(start) ? start : undefined;
}
