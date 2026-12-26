import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One verified release: `version` is what is accepted, exactly, unless it ends in `.x` (any patch; `tested` is then the one
 * that was checked). `evidence` is a file of this repository or a pull request; `run` names a watcher run (WORKFLOW.md, section 9). */
export type Verified = { version: string; date: string; evidence: string; tested?: string; run?: string };
/** The Codex releases that this agent-link accepts, oldest first: the one source for the gate, the refusal text and the tables in
 * docs/compatibility.md and the README. After a change run `node scripts/compat.mjs write`. New entries are exact releases. */
export const VERIFIED_CODEX: Verified[] = [
  { version: '0.162.x', tested: '0.162.1', date: '2026-10-15', evidence: 'docs/findings-2026-10-15-acceptance.md' },
  { version: '0.163.x', tested: '0.163.0', date: '2026-10-16', evidence: 'docs/findings-2026-10-16-codex-0163.md' },
  { version: '0.164.x', tested: '0.164.0', date: '2026-10-24', evidence: 'docs/findings-2026-10-24-codex-0164.md' },
  { version: '0.173.x', tested: '0.173.0', date: '2026-12-03', evidence: 'docs/findings-2026-12-03-codex-0169-0173.md' },
  { version: '0.178.0', date: '2026-12-16', evidence: 'docs/findings-2026-12-16-codex-0178.md' },
  { version: '0.180.0', date: '2026-12-24', evidence: 'docs/findings-2026-12-24-codex-0180.md' },
];
export const BUILTIN_CODEX = VERIFIED_CODEX.map(v => v.version);
/** Claude Code is not gated by version. These are the releases that were run against agent-link itself, with the Codex beside them. */
export const VERIFIED_CLAUDE: (Verified & { codex: string })[] = [
  { version: '2.1.358', codex: '0.180.0', date: '2026-12-25', evidence: 'https://github.com/tanxarx/agent-link/pull/39' },
];
/** The first Claude Code whose sessions can write to each other the way agent-link relies on (README, Prerequisites). */
export const FIRST_CLAUDE = '2.1.224';
/** Exact releases the watcher (src/codex-watch.ts) admitted on the same evidence. */
export type Admission = { version: string; admitted_at: string; evidence: string };
export const admittedFile = (state: string) => join(state, 'codex-admitted.json');

/** Unreadable or malformed means nothing extra is admitted; the built-in range still applies. */
export function readAdmitted(file: string | undefined): Admission[] {
  if (!file) return [];
  try {
    const list = JSON.parse(readFileSync(file, 'utf8')).versions;
    return Array.isArray(list) ? list.filter(a => typeof a?.version === 'string' && /^\d+\.\d+\.\d+$/.test(a.version)) : [];
  } catch { return []; }
}
/** "0.163.x" admits any 0.163 patch; anything else is exact. */
export const matches = (version: string, pattern: string) =>
  pattern.endsWith('.x') ? version.startsWith(pattern.slice(0, -1)) : version === pattern;
export const codexAdmitted = (version: unknown, extra: Admission[]) => typeof version === 'string' &&
  [...BUILTIN_CODEX, ...extra.map(a => a.version)].some(p => matches(version, p));
const parts = (v: string) => v.split('.').map(n => n === 'x' ? -1 : Number(n));
export const compareVersions = (a: string, b: string) => {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};
/** The newest admitted release, one pattern as Loadout's SetupChecks matches it. */
export const testedCodex = (extra: Admission[]) =>
  [...BUILTIN_CODEX, ...extra.map(a => a.version)].sort(compareVersions).at(-1)!;
/** Everything admitted, oldest first. A watcher admission the built-in list already covers is not listed twice. */
export const admittedList = (extra: Admission[]) =>
  [...BUILTIN_CODEX, ...extra.map(a => a.version).filter(v => !BUILTIN_CODEX.some(p => matches(v, p)))].sort(compareVersions);
/** The refusal names the full admitted set so the owner sees what would join. Whole minors that follow each other print as one
 * range ("0.162.x–0.164.x"). Exact releases never do, and a gap starts a new entry, so nothing unadmitted looks admitted. */
export const admittedRange = (extra: Admission[]) => {
  const runs: string[][] = [];
  for (const p of admittedList(extra)) {
    const last = runs.at(-1)?.at(-1);
    if (last?.endsWith('.x') && p.endsWith('.x') && parts(last)[0] === parts(p)[0] && parts(p)[1] === parts(last)[1] + 1) runs.at(-1)!.push(p);
    else runs.push([p]);
  }
  return runs.map(r => r.length > 1 ? `${r[0]}–${r.at(-1)}` : r[0]).join(', ');
};
