// The daemon's own errors, one line each with its time, in a file that nothing else writes to. So no line in it can be a part of a quoted text,
// and `agent-link logs` can show it redacted. Standard error stays as it was: it also has what Node writes, and what older versions wrote.
import { appendFileSync, lstatSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ERRORS = 'errors.log';
/** Where standard error goes: started by agent-link, and by launchd. */
export const RAW = ['daemon.log', 'agentlinkd.log'];
/** One line, whatever the text has in it. */
export const logLine = (text: string, now = new Date()) => `${now.toISOString()} ${text.replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ⏎ ')}`;

/** For the daemon's process. The first line of a new file says how long the other files were by then: what they had is from an earlier version. */
export function errorLog(dir: string) {
  const size = (file: string) => { try { return statSync(join(dir, file)).size; } catch { return 0; } };
  const file = join(dir, ERRORS), before = Object.fromEntries(RAW.map(f => [f, size(f)]));
  /** Never the reason that a daemon fails, and nothing is written into a folder that is not private. */
  const write = (line?: string) => {
    try {
      const s = lstatSync(dir); if (!s.isDirectory() || s.uid !== process.getuid?.() || (s.mode & 0o077)) return;
      try { writeFileSync(file, JSON.stringify({ log: 1, before }) + '\n', { flag: 'wx', mode: 0o600 }); } catch { /* it is there */ }
      if (line !== undefined) appendFileSync(file, line + '\n', { mode: 0o600 });
    } catch { /* standard error has it */ }
  };
  return { started: () => write(), error: (text: string) => write(logLine(text)) };
}
