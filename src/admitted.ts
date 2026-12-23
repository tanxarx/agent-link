import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Codex releases admitted by hand on schema, launcher and live evidence (docs/findings-*-codex-*.md).
 * 0.173.x: admitted on evidence that it behaves like the watcher-admitted 0.167.2 in every live step
 * (docs/findings-2026-12-03-codex-0169-0173.md).
 * 0.178.0 (exact: a later 0.178 patch still goes through the watcher): its only difference from 0.177.4 is two renamed
 * definitions that agent-link never uses, and every live check passes (docs/findings-2026-12-16-codex-0178.md).
 * 0.180.0 (exact, likewise): its only relied-upon difference from 0.179.0 is an optional `agentMessage` field that
 * agent-link never reads (docs/findings-2026-12-24-codex-0180.md). */
export const BUILTIN_CODEX = ['0.162.x', '0.163.x', '0.164.x', '0.173.x', '0.178.0', '0.180.0'];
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
/** The refusal names the full admitted set so the owner sees what would join. Built-in minors that follow each
 * other print as one range ("0.162.x–0.164.x"); a gap starts a new entry, so no unadmitted minor looks admitted. */
export const admittedRange = (extra: Admission[]) => {
  const runs: string[][] = [];
  for (const p of [...BUILTIN_CODEX].sort(compareVersions)) {
    const last = runs.at(-1)?.at(-1);
    if (last && parts(last)[0] === parts(p)[0] && parts(p)[1] === parts(last)[1] + 1) runs.at(-1)!.push(p); else runs.push([p]);
  }
  const entries = [...runs.map(r => ({ from: r[0], label: r.length > 1 ? `${r[0]}–${r.at(-1)}` : r[0] })),
    // A watcher admission the built-in list already covers is not listed twice.
    ...extra.filter(a => !BUILTIN_CODEX.some(p => matches(a.version, p))).map(a => ({ from: a.version, label: a.version }))];
  return entries.sort((a, b) => compareVersions(a.from, b.from)).map(e => e.label).join(', ');
};
