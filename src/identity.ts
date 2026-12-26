import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

/** A process as recorded: its pid and its start (the string daemon.json and the workers table store): on macOS the
 * `ps -o lstart=` time in UTC, on Linux the boot and the kernel's own count (`linuxProbe`). A null start is an old record
 * with no baseline. */
export type Identity = { pid: number; start: string | null | undefined };
/** same: the recorded process is running. different: the pid now belongs to another process (the recorded one is gone).
 * absent: no process has the pid (ESRCH). unknown: anything that is not positive evidence of the other three. */
export type Observation = 'same' | 'different' | 'absent' | 'unknown';
export type Presence = 'present' | 'absent' | 'unknown';
/** The two OS reads an observation is made of; injectable so callers can be tested against a failing read. */
export type Probe = {
  /** A signal-0 presence check: only ESRCH is absent; EPERM is present (someone else's process). */
  presence(pid: number): Presence;
  /** Raw start strings by pid from one read. A pid that is not listed is missing from the map, whether it is gone or the
   * read failed: the caller tells the two apart with a second presence check. */
  starts(pids: number[]): Map<number, string>;
  /** Linux only: the `ps` dates that builds before 0.4.0 recorded there. */
  dates?(pids: number[]): Map<number, string>;
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const START = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) ([ \d]\d) (\d\d):(\d\d):(\d\d) (\d{4})$/;
/** A Linux start: the boot's id and the clock ticks from that boot to the process's start. */
const TICKS = /^boot [0-9a-f-]{36} \+\d+$/;
/** A start that is evidence: a Linux one, or one as `ps -o lstart=` prints it under TZ=UTC and LC_ALL=C, e.g.
 * "Wed Dec  9 05:05:42 2026", and a real moment: the date exists and its weekday matches. Anything else is not. */
export const validStart = (start: unknown): start is string => typeof start === 'string' && (TICKS.test(start) || moment(start) !== undefined);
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

function presence(pid: number): Presence {
  try { process.kill(pid, 0); return 'present'; }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ESRCH' ? 'absent' : code === 'EPERM' ? 'present' : 'unknown';
  }
}
const psProbe: Probe = {
  presence,
  starts(pids) {
    if (!pids.length) return new Map();
    // `ps` from PATH, as the start strings already on record were read; launchd's minimal PATH has /bin.
    // Any failure is no evidence: with several pids `ps` exits 0 if it lists any, and 1 with nothing listed.
    try { return parseStarts(execFileSync('ps', ['-o', 'pid=,lstart=', '-p', pids.join(',')], { encoding: 'utf8', timeout: 10_000, env: psEnv() })); }
    catch { return new Map(); }
  },
};

/** A Linux process as the kernel reports it in /proc/<pid>/stat: its parent and its start, in clock ticks since boot (field
 * 22, the string Claude Code records on Linux). Undefined if there is no such process or no readable /proc. */
export function readStat(pid: number, proc = '/proc'): { parent: number; ticks: string } | undefined {
  let text: string;
  try { text = readFileSync(`${proc}/${pid}/stat`, 'utf8'); } catch { return; }
  // The second field is the command in parentheses, and may itself hold spaces and parentheses: count from the last one.
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return /^\d+$/.test(fields[1] ?? '') && /^\d+$/.test(fields[19] ?? '') ? { parent: Number(fields[1]), ticks: fields[19] } : undefined;
}
/** Linux needs no `ps`. Its `lstart` is worked out from the wall clock, so it changes for a running process whenever the clock
 * is set (WSL does that after the computer sleeps); ticks since a named boot never do, and never match after a restart. */
export function linuxProbe(proc = '/proc'): Probe & { all(): { parents: Map<number, number>; starts: Map<number, string> } } {
  const boot = () => readFileSync(`${proc}/sys/kernel/random/boot_id`, 'utf8').trim();
  return {
    presence,
    dates: psProbe.starts,
    starts(pids) {
      const out = new Map<number, string>();
      try {
        const id = boot();
        for (const pid of pids) { const stat = readStat(pid, proc); if (stat) out.set(pid, `boot ${id} +${stat.ticks}`); }
      } catch { /* no evidence */ }
      return out;
    },
    /** Every process: its parent and its start. Throws if /proc cannot be read. */
    all() {
      const id = boot(); const parents = new Map<number, number>(); const starts = new Map<number, string>();
      for (const name of readdirSync(proc)) {
        const stat = /^\d+$/.test(name) ? readStat(Number(name), proc) : undefined;
        if (stat) { parents.set(Number(name), stat.parent); starts.set(Number(name), `boot ${id} +${stat.ticks}`); }
      }
      return { parents, starts };
    },
  };
}
export const probeFor = (platform: NodeJS.Platform): Probe => platform === 'linux' ? linuxProbe() : psProbe;
export const systemProbe: Probe = probeFor(process.platform);
/** What a failed start read means here, for messages. */
export const startSource = (platform: NodeJS.Platform = process.platform) => platform === 'linux' ? '/proc could not be read' : 'ps failed';

/** Judge a start just read against the one on record: Linux starts as written, dates as moments. A record whose start is not
 * valid (missing, or written under another locale by an earlier release), or is of the other kind, has no baseline: a live
 * pid is unknown. */
export function judge(read: string, expected: string | null | undefined): 'same' | 'different' | 'unknown' {
  if (TICKS.test(read) && TICKS.test(expected ?? '')) return read === expected ? 'same' : 'different';
  const now = moment(read); const then = moment(expected);
  if (now === undefined || then === undefined) return 'unknown';
  return now === then ? 'same' : 'different';
}

/** Observe each expected identity with one read. A live pid alone never proves it is the recorded process:
 * same and different need a start that was read and parsed, and an expected start to compare it with. */
export function observeAll(expected: Identity[], probe: Probe = systemProbe): Observation[] {
  const presence = expected.map(e => validPid(e.pid) ? probe.presence(e.pid) : 'unknown');
  const ask = [...new Set(expected.filter((e, i) => validPid(e.pid) && presence[i] !== 'absent').map(e => e.pid))];
  const starts = ask.length ? probe.starts(ask) : new Map<number, string>();
  return expected.map((e, i): Observation => {
    if (!validPid(e.pid)) return 'unknown';
    if (presence[i] === 'absent') return 'absent';
    const start = starts.get(e.pid);
    // Not listed: gone since the presence check (ESRCH now), or the read failed (still there, or cannot tell).
    if (start === undefined) return probe.presence(e.pid) === 'absent' ? 'absent' : 'unknown';
    const seen = judge(start, e.start);
    // An earlier build's record on Linux. The same date is the same process; another date proves nothing, since the clock may
    // have been set in between.
    if (seen === 'unknown' && TICKS.test(start) && moment(e.start) !== undefined) {
      const date = probe.dates?.([e.pid]).get(e.pid);
      if (date !== undefined && judge(date, e.start) === 'same') return 'same';
    }
    return seen;
  });
}
export const observe = (expected: Identity, probe: Probe = systemProbe) => observeAll([expected], probe)[0];

/** This pid's start, only if it was read and is well formed; undefined otherwise (gone, or the read failed). */
export function readStart(pid: number, probe: Probe = systemProbe): string | undefined {
  if (!validPid(pid)) return;
  const start = probe.starts([pid]).get(pid);
  return validStart(start) ? start : undefined;
}
