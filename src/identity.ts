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
export const validStart = (start: unknown): start is string => moment(start) !== undefined;
/** The start as UTC milliseconds, or undefined unless it is a valid C-layout start. Starts are compared as moments, so
 * a change in padding ("Dec  9" / "Dec 09") is never read as another process. */
export function moment(start: unknown): number | undefined {
  const m = typeof start === 'string' ? START.exec(start) : null;
  if (!m) return;
  const [, weekday, month, day, hours, minutes, seconds, year] = m;
  const fields = [Number(year), MONTHS.indexOf(month), Number(day), Number(hours), Number(minutes), Number(seconds)] as const;
  const at = new Date(Date.UTC(...fields));
  const real = at.getUTCFullYear() === fields[0] && at.getUTCMonth() === fields[1] && at.getUTCDate() === fields[2] &&
    at.getUTCHours() === fields[3] && at.getUTCMinutes() === fields[4] && at.getUTCSeconds() === fields[5] && DAYS[at.getUTCDay()] === weekday;
  return real ? at.getTime() : undefined;
}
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
  const now = moment(read);
  if (now === undefined) return 'unknown';
  const then = moment(expected);
  if (then !== undefined) return now === then ? 'same' : 'different';
  return legacyMatch(read, expected, probe.legacyStart?.(pid)) ? 'same' : 'unknown';
}
/** A previous-release start (written under some locale, e.g. de_DE "Mi.  9 Dez. 11:21:17 2026", ko_KR "2026년 12월  9일
 * 수요일 11시 21분 17초") matches only if `ps` in the caller's locale prints exactly it now, and its numbers carry the same
 * moment as the C-layout read: the year, the hour, minute and second in that order, and the day of the month. Equal
 * text alone is not a start. */
export function legacyMatch(read: string, expected: unknown, legacy: string | undefined) {
  const m = START.exec(read);
  if (!m || typeof expected !== 'string' || !expected || legacy !== expected) return false;
  const [, , , day, hours, minutes, seconds, year] = m;
  const numbers = (expected.match(/\d+/g) ?? []).map(Number);
  const clock = numbers.findIndex((n, i) => n === Number(hours) && numbers[i + 1] === Number(minutes) && numbers[i + 2] === Number(seconds));
  if (clock < 0) return false;
  const rest = numbers.filter((_, i) => i < clock || i > clock + 2);
  const at = rest.indexOf(Number(year));
  if (at < 0) return false;
  rest.splice(at, 1);
  return rest.includes(Number(day));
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
