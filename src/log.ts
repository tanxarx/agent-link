// The daemon's own errors, one line each with its time, in a file that nothing else writes to. So no line in it can be a part of a quoted text,
// and `agent-link logs` can show it redacted. Standard error has them too, beside what Node writes and what older versions wrote.
import { appendFileSync, lstatSync, statSync } from 'node:fs';
import { join } from 'node:path';

export const ERRORS = 'errors.log';
/** Where standard error goes: started by agent-link, and by launchd. */
export const RAW = ['daemon.log', 'agentlinkd.log'];
/** One line, whatever the text has in it. */
export const oneLine = (text: string) => text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ⏎ ');
export const logLine = (text: string, now = new Date()) => `${now.toISOString()} ${oneLine(text)}`;

/** For the daemon's process. The first line of a new file says how long the other files were by then: what they had is from an earlier version. */
export function errorLog(dir: string) {
  const size = (file: string) => { try { return statSync(join(dir, file)).size; } catch { return 0; } };
  const file = join(dir, ERRORS), before = Object.fromEntries(RAW.map(f => [f, size(f)]));
  /** Never the reason that a daemon fails, and nothing is written into a folder that is not private. */
  const write = (line?: string) => {
    try {
      const s = lstatSync(dir); if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o077)) return;
      if (!size(ERRORS)) appendFileSync(file, JSON.stringify({ log: 1, before }) + '\n', { mode: 0o600 });
      if (line !== undefined) appendFileSync(file, line + '\n', { mode: 0o600 });
    } catch { /* standard error has it */ }
  };
  return { started: () => write(), error: (text: string) => write(logLine(text)) };
}

/** The fixed messages of agent-link and SQLite that an earlier version logged, each as the whole line. Its lines do not show where a quoted text
 * ends, so nothing is ever copied from one: a line that is exactly one of these is told in the words written here. */
const FIXED = ['database is locked', 'database table is locked', 'database or disk is full', 'disk I/O error', 'attempt to write a readonly database', 'database disk image is malformed',
  'unable to open database file', 'file is not a database', 'agent-linkd is already running', 'unsafe daemon ownership record', 'invalid daemon ownership record; inspect manually',
  'daemon record changed concurrently', 'peer socket timeout; submission may be unknown'];
const EARLIER = new Map(FIXED.map(message => [`Error: ${message}`, message]));
/** Our words for a line of an earlier version, or undefined. The only variable part is a release: digits and dots. */
export function recognise(line: string): string | undefined {
  const release = /^(Codex|Grok) (\d{1,4})\.(\d{1,4})\.(\d{1,6}) not validated; native joining refused$/.exec(line);
  return release ? `${release[1] === 'Codex' ? 'Codex' : 'Grok'} ${release.slice(2).map(Number).join('.')} not validated; native joining refused` : EARLIER.get(line);
}
