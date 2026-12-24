// Codex auto-qualification: when Codex's install changes, qualify the new release on the same evidence as the
// hand approvals (scripts/compare-codex.mjs, scripts/tui-steady.mjs --joins, scripts/live-codex.mjs) and admit it
// by writing <state>/codex-admitted.json, which the running daemon re-reads. A protocol difference never admits, and
// any other failure is retried; a difference, or a failure that persists, is handed to the repair (src/codex-repair.ts).
// What the repair cannot prove waits for the owner.
// Usage: node dist/codex-watch.js [--force <version>] [--baseline <version>] [--reset <version>]
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  readlinkSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readAdmitted, admittedFile, codexAdmitted, compareVersions, type Admission } from './admitted.js';
import { stateDir } from './paths.js';
import { parseSurface, PRODUCTION_RULES, SURFACE_FILES } from './codex-compare.js';
import { deploy, liveDaemon, repair, type RepairOutcome, type Pin, type RepairRequest, type RepairTools } from './codex-repair.js';
import { launchdLabel } from './install.js';

export type Candidate = { version: string; binary: string; daemon: boolean };
export type Outcome = { ok: boolean; differs?: boolean; skipped?: boolean; detail: string; surface?: string };
export type Context = { state: string; root: string; packages: string; baseline?: string; runDir: string; timeouts?: Timeouts };
/** Per-step time limits in ms; today's values when absent. */
export type Timeouts = Partial<Record<'compare' | 'steady' | 'live', number>>;
export type Step = { name: string; run: (c: Candidate, ctx: Context) => Promise<Outcome> };
/** merged: a repair is on main and only its deploy is left. */
export type Entry = { state: 'admitted' | 'needs-owner' | 'retrying' | 'merged'; failures: number; attempts: number; last_run: string;
  reason: string; evidence?: string; notified?: boolean; repairs?: number; repair?: RepairOutcome;
  /** How many times in a row the live checks failed, as opposed to anything a repair could not help. */
  live?: number };
export type Repairer = { repair: (q: Omit<RepairRequest, 'root'>) => Promise<RepairOutcome>; deploy: (runDir: string, pin: Pin) => Promise<RepairOutcome> };
export type Options = { state: string; packages: string; root: string; steps?: Step[]; force?: string; baseline?: string;
  notify?: (title: string, body: string) => void | Promise<void>; settleMs?: number; log?: (line: string) => void; timeouts?: Timeouts; repairer?: Repairer;
  /** Releases whose repair this process deployed: it still runs the build from before, so the next one judges what is live. */
  deployed?: Set<string> };

/** Consecutive transient failures before the owner hears about them; retries continue after that. */
export const NOTIFY_AFTER = 3;
/** Repairs started per release. More than one only when no worker did any work (an unclean checkout, a login, a usage limit). */
export const MAX_REPAIRS = 3;
const INSTALLS = ['app-server-daemon', 'standalone'];
const release = (dir: string) => /^(\d+\.\d+\.\d+)-/.exec(basename(dir))?.[1];

/** The releases Codex runs now: what the managed daemon and the standalone CLI's `current` links point at. */
export function installed(packages: string): Candidate[] {
  const found = new Map<string, Candidate>();
  for (const install of INSTALLS) {
    let target: string;
    try { target = readlinkSync(join(packages, install, 'current')); } catch { continue; }
    const version = release(target);
    if (!version) continue;
    const old = found.get(version);
    found.set(version, { version, binary: old?.binary ?? join(target, 'bin', 'codex'), daemon: Boolean(old?.daemon) || install === 'app-server-daemon' });
  }
  return [...found.values()];
}
/** Every release still on disk, plus every saved surface: what a comparison can use as its baseline. */
export function comparable(packages: string, surfaces: string): string[] {
  const versions = new Set<string>();
  for (const install of INSTALLS) {
    try { for (const d of readdirSync(join(packages, install, 'releases'))) { const v = release(d); if (v) versions.add(v); } } catch { /* absent */ }
  }
  try { for (const v of readdirSync(surfaces)) if (/^\d+\.\d+\.\d+$/.test(v)) versions.add(v); } catch { /* none saved */ }
  return [...versions];
}
/** The newest admitted release below the candidate; failing that, the newest admitted one. */
export function baselineFor(candidate: string, available: string[], admitted: Admission[]): string | undefined {
  const usable = available.filter(v => v !== candidate && codexAdmitted(v, admitted)).sort(compareVersions);
  return usable.filter(v => compareVersions(v, candidate) < 0).at(-1) ?? usable.at(-1);
}

function run(ctx: Context, name: string, args: string[], env: Record<string, string>, timeout: number): Promise<{ code: number | null; output: string; timedOut: boolean }> {
  return new Promise(resolve => {
    const log = createWriteStream(join(ctx.runDir, `${name}.log`));
    const child = spawn(process.execPath, args, { cwd: ctx.root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = ''; let timedOut = false;
    const take = (d: Buffer) => { log.write(d); output = (output + d.toString()).slice(-65536); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    const timer = setTimeout(() => { timedOut = true; output += `\nTIMEOUT after ${timeout / 1000}s`; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); }, timeout);
    child.on('error', e => { output += `\n${e}`; });
    child.on('close', code => { clearTimeout(timer); log.end(); resolve({ code, output, timedOut }); });
  });
}
const tail = (s: string, lines = 6) => s.trim().split('\n').slice(-lines).join('\n');

/** The hand-approval evidence, in order: protocol first (it decides differs vs not), then the real-TUI checks. */
export const defaultSteps: Step[] = [
  { name: 'compare', run: async (c, ctx) => {
    if (!ctx.baseline) return { ok: false, detail: 'no admitted Codex release on disk or saved to compare against' };
    // The decision comes from the comparator's verdict file, never from its (bounded) output.
    const verdictFile = join(ctx.runDir, 'compare-verdict.json');
    const r = await run(ctx, 'compare', ['scripts/compare-codex.mjs', ctx.baseline, c.version, '--verdict', verdictFile],
      { AGENT_LINK_SURFACES: join(ctx.state, 'codex-surface'), CODEX_PACKAGES: ctx.packages }, ctx.timeouts?.compare ?? 5 * 60_000);
    const retry = (why: string): Outcome => ({ ok: false, detail: `comparison ${why} (exit ${r.code}): ${tail(r.output)}` });
    if (r.timedOut) return retry('timed out');
    const v = readJSON<any>(verdictFile, undefined);
    if (!v || typeof v !== 'object') return retry('gave no readable verdict');
    if (v.format !== 1 || v.baseline !== ctx.baseline || v.candidate !== c.version) return retry(`verdict is not for ${ctx.baseline} vs ${c.version}`);
    const failures = Array.isArray(v.failures) && v.failures.every((f: unknown) => typeof f === 'string' && f) ? v.failures as string[] : undefined;
    // Only a completed comparison that reports a difference waits for the owner; anything else is retried.
    if (v.verdict === 'different' && r.code === 1 && failures?.length)
      return { ok: false, differs: true, surface: keepSurface(v.surface, join(ctx.runDir, 'surface')), detail: `differs from ${ctx.baseline}: ${failures.join('; ')}\n${failures.map(f => `FAIL ${f}`).join('\n')}` };
    if (v.verdict !== 'compatible' || r.code !== 0 || !Array.isArray(v.failures) || v.failures.length) return retry(`is incomplete (verdict ${String(v.verdict)})`);
    // Keep this run's own copy now: the comparator's directory can be rewritten by a later comparison.
    const copy = join(ctx.runDir, 'surface');
    if (typeof v.surface !== 'string' || !completeSurface(v.surface)) return retry('verdict has no complete surface');
    try { copySurface(v.surface, copy); }
    catch (e) { return retry(`surface could not be kept: ${String(e)}`); }
    if (!completeSurface(copy)) return retry('surface copy is incomplete');
    return { ok: true, detail: `unchanged vs ${ctx.baseline}`, surface: copy };
  } },
  // Only meaningful for the release the owner's daemon serves: its threads report that version.
  { name: 'steady', run: async (c, ctx) => {
    if (!c.daemon) return { ok: true, skipped: true, detail: 'not the managed daemon release' };
    const r = await run(ctx, 'steady', ['scripts/tui-steady.mjs', '--joins'], { AGENT_LINK_QUALIFY: c.version }, ctx.timeouts?.steady ?? 2 * 60_000);
    return r.code === 0 ? { ok: true, detail: 'real TUI joined through an isolated proxy' } : { ok: false, detail: `steady TUI check failed: ${tail(r.output)}` };
  } },
  ...(['lifecycle', 'resume-fork'] as const).map(mode => ({ name: mode, run: async (c: Candidate, ctx: Context): Promise<Outcome> => {
    // The isolated app-server is the candidate: `codex` resolves to it first.
    const shim = join(ctx.state, 'codex-watch', 'bin', c.version); mkdirSync(shim, { recursive: true });
    rmSync(join(shim, 'codex'), { force: true }); symlinkSync(c.binary, join(shim, 'codex'));
    const r = await run(ctx, mode, ['scripts/live-codex.mjs', `--${mode}`],
      { PATH: `${shim}:${process.env.PATH ?? ''}`, AGENT_LINK_QUALIFY: c.version }, ctx.timeouts?.live ?? 10 * 60_000);
    return r.code === 0 ? { ok: true, detail: `live ${mode} passed` } : { ok: false, detail: `live ${mode} failed: ${tail(r.output)}` };
  } })),
];

/** A copy of the release's surface for a repair to read and, once the release works, to save; undefined if unusable. */
function keepSurface(from: unknown, to: string): string | undefined {
  try { if (typeof from === 'string' && completeSurface(from)) { copySurface(from, to); return completeSurface(to) ? to : undefined; } } catch { /* unusable */ }
}
/** A surface the comparator can later read as a baseline, by the comparator's own definition (`parseSurface`). */
export function completeSurface(dir: string) {
  const files: Partial<Record<string, string>> = {};
  for (const f of SURFACE_FILES) { try { files[f] = readFileSync(join(dir, f), 'utf8'); } catch { /* unreadable */ } }
  return 'surface' in parseSurface(basename(dir), files, Object.keys(PRODUCTION_RULES.unions));
}
/** Copy the surface files' contents (never links: a later change at the source must not change the copy). */
function copySurface(from: string, to: string) {
  mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const f of SURFACE_FILES) writeFileSync(join(to, f), readFileSync(join(from, f)), { mode: 0o600 });
}
function readJSON<T>(file: string, fallback: T): T { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeAtomic(file: string, value: unknown) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 }); renameSync(tmp, file);
}
export const statusFile = (state: string) => join(state, 'codex-watch.json');
export const readStatus = (state: string): Record<string, Entry> => readJSON(statusFile(state), { versions: {} }).versions ?? {};

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e: any) { return e.code === 'EPERM'; } };
/** One exclusive run; a concurrent run returns at once. Each run first registers its own claim (named by its pid)
 * and then lists the claims: it proceeds only if no other claim belongs to a live process. Of two runs that both
 * proceeded, the later registration would have been listed by the other, so at most one proceeds (two exact
 * contemporaries may both back off; the next trigger runs). Only claims of dead processes are ever removed. */
export function lock(state: string): (() => void) | undefined {
  const dir = join(state, 'codex-watch.claims'); mkdirSync(dir, { recursive: true, mode: 0o700 });
  const mine = join(dir, `${process.pid}.${randomUUID()}`); writeFileSync(mine, '', { mode: 0o600 });
  const release = () => { try { unlinkSync(mine); } catch { /* gone */ } };
  for (const claim of readdirSync(dir)) {
    if (join(dir, claim) === mine) continue;
    const pid = Number(claim.split('.')[0]);
    if (pid && alive(pid)) { release(); return undefined; }
    try { unlinkSync(join(dir, claim)); } catch { /* removed by another run */ }
  }
  return release;
}

export async function watchOnce(o: Options): Promise<void> {
  const log = o.log ?? (() => {});
  mkdirSync(o.state, { recursive: true, mode: 0o700 });
  const unlock = lock(o.state);
  if (!unlock) { log('another watcher run is in progress'); return; }
  try {
    const admitted = readAdmitted(admittedFile(o.state));
    const status = readStatus(o.state);
    const all = installed(o.packages);
    const candidates = o.force
      ? [all.find(c => c.version === o.force) ?? { version: o.force, binary: comparableBinary(o.packages, o.force), daemon: false }]
      // A merged repair still has to be deployed, whatever the allowlist says.
      : all.filter(c => !codexAdmitted(c.version, status[c.version]?.state === 'merged' ? [] : admitted));
    // A repair that waited for a person to deploy it is finished once this build itself admits the release; neither the
    // allowlist nor a run for another release says that. One that was live but could not be recorded is recorded now.
    const settled = new Set<string>();
    for (const [version, entry] of Object.entries(status)) if (entry.state === 'merged' && codexAdmitted(version, []) && all.some(c => c.version === version)) {
      settled.add(version);
      await concluded(o, status, version, entry, live(entry) ? entry.repair! : { ...entry.repair!, result: 'deployed', detail: 'its deploy was completed by hand' }, join(entry.evidence!, 'surface'), log);
    }
    if (!candidates.length) { log(`nothing to qualify (running: ${all.map(c => c.version).join(', ') || 'none'})`); return; }
    for (const c of candidates) {
      if (settled.has(c.version) || o.deployed?.has(c.version)) continue;
      const entry = status[c.version];
      if (entry?.state === 'needs-owner') { log(`${c.version}: waiting for the owner (${entry.reason.split('\n')[0]}); --reset ${c.version} to retry`); continue; }
      if (entry?.state === 'merged' && live(entry)) {
        await concluded(o, status, c.version, entry, { ...entry.repair!, result: 'rolled-back', detail: 'it was deployed, but the build that runs now does not admit the release' }, undefined, log);
        continue;
      }
      if (entry?.state === 'retrying' && entry.repairs && !entry.repair) {
        await concluded(o, status, c.version, entry, { result: 'failed', detail: `the repair was interrupted; what it did is in ${entry.evidence} and may be in a pull request` }, undefined, log);
        continue;
      }
      if (entry?.state === 'merged' && entry.repair?.commit) {
        // Its repair is on main: what is missing is the deploy, not another check or repair, by hand (--force) either.
        if (!o.repairer) { log(`${c.version}: its repair is merged and waits to be deployed (${entry.reason})`); continue; }
        const outcome = await o.repairer.deploy(entry.evidence!, { commit: entry.repair.commit, version: c.version, hold: entry.repair.hold });
        await concluded(o, status, c.version, { ...entry, last_run: new Date().toISOString() }, outcome, join(entry.evidence!, 'surface'), log);
        continue;
      }
      await settle(o, log);
      const runDir = join(o.state, 'codex-watch', 'runs', `${c.version}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
      mkdirSync(runDir, { recursive: true, mode: 0o700 });
      const ctx: Context = { state: o.state, root: o.root, packages: o.packages, runDir, timeouts: o.timeouts,
        baseline: o.baseline ?? baselineFor(c.version, comparable(o.packages, join(o.state, 'codex-surface')), admitted) };
      log(`${c.version}: qualifying against ${ctx.baseline ?? 'no baseline'} (evidence ${runDir})`);
      let failure: Outcome | undefined, surface: string | undefined, failed = '';
      if (!existsSync(c.binary)) { failure = { ok: false, detail: `binary missing: ${c.binary}` }; failed = 'install'; }
      for (const step of o.steps ?? defaultSteps) {
        if (failure) break;
        const outcome = await step.run(c, ctx).catch((e): Outcome => ({ ok: false, detail: String(e) }));
        log(`${c.version}: ${step.name} ${outcome.ok ? (outcome.skipped ? 'skipped' : 'pass') : 'FAIL'} — ${outcome.detail.split('\n')[0]}`);
        if (!outcome.ok) { failure = outcome; failed = step.name; }
        surface ??= outcome.surface;
      }
      const now = new Date().toISOString(), attempts = (entry?.attempts ?? 0) + 1, before = entry?.state === 'retrying' ? entry : undefined;
      // Admission holds the invariant: no set of steps admits without a complete surface saved for later comparisons.
      if (!failure) {
        const kept = surface && completeSurface(surface) ? saveSurface(o.state, c.version, surface) : 'no complete surface from the checks';
        if (kept !== true) { failure = { ok: false, detail: kept }; failed = 'surface'; }
      }
      // A worker can fix neither a missing install, nor a comparison that gave no verdict, nor a surface that was not saved.
      const lives = failure && !failure.differs && !['install', 'compare', 'surface'].includes(failed) ? (before?.live ?? 0) + 1 : 0;
      if (!failure) {
        const list = readAdmitted(admittedFile(o.state)).filter(a => a.version !== c.version);
        writeAtomic(admittedFile(o.state), { versions: [...list, { version: c.version, admitted_at: now, evidence: runDir }] });
        status[c.version] = { state: 'admitted', failures: 0, attempts, last_run: now, reason: `passed against ${ctx.baseline}`, evidence: runDir };
        await tell(o, log, `Codex ${c.version} admitted`, `It passed agent-link's checks against ${ctx.baseline}; its sessions now join.`);
      // Without the release's complete surface there is nothing to repair against and no baseline to admit it with.
      } else if (o.repairer && surface && completeSurface(surface) && (failure.differs || lives >= NOTIFY_AFTER) && (entry?.repairs ?? 0) < MAX_REPAIRS) {
        const started: Entry = { state: 'retrying', failures: failure.differs ? 0 : NOTIFY_AFTER, attempts, last_run: now,
          reason: failure.differs ? failure.detail : `${failed}: ${failure.detail}`, evidence: runDir, repairs: (entry?.repairs ?? 0) + 1, live: lives };
        // Counted before it starts, so a watcher that dies during a repair cannot start it over and over.
        status[c.version] = started; writeAtomic(statusFile(o.state), { versions: status });
        const base = ctx.baseline && join(o.state, 'codex-surface', ctx.baseline);
        const outcome = await o.repairer.repair({ version: c.version, kind: failure.differs ? 'differs' : 'failing', reason: started.reason, baseline: ctx.baseline,
          evidence: runDir, before: base && existsSync(base) ? base : undefined, after: surface, runDir });
        await concluded(o, status, c.version, started, outcome, surface, log);
        continue;
      } else if (failure.differs) {
        status[c.version] = { state: 'needs-owner', failures: 0, attempts, last_run: now, reason: failure.detail, evidence: runDir, notified: true };
        await tell(o, log, `Codex ${c.version} needs your review`, `Not admitted: its protocol ${failure.detail.split('\n')[0]}. Details: ${runDir}`);
      } else {
        const failures = (before?.failures ?? 0) + 1;
        // What was already tried stays on record, or the same repair would start over.
        status[c.version] = { state: 'retrying', failures, live: lives, attempts, last_run: now, reason: `${failed}: ${failure.detail}`, evidence: runDir,
          ...(entry?.repairs ? { repairs: entry.repairs, repair: entry.repair } : {}) };
        if (failures === NOTIFY_AFTER) await tell(o, log, `Codex ${c.version} checks keep failing`,
          `${failed} failed ${failures} times in a row; agent-link keeps retrying. Last: ${failure.detail.split('\n')[0]}`);
      }
      log(`${c.version}: ${status[c.version].state}`);
      writeAtomic(statusFile(o.state), { versions: status });
    }
  } finally { unlock(); }
}
/** Tells the owner. A notification that fails must not undo or repeat what it is about. */
async function tell(o: Options, log: (s: string) => void, title: string, body: string) {
  try { await o.notify?.(title, body); } catch (e) { log(`notification failed: ${String(e)}`); }
}
/** A repair that is deployed but not yet recorded as admitted. */
const live = (e: Entry) => e.repair?.result === 'deployed';
/** Records what a repair or a later deploy came to, admits the release if it is live, and tells the owner. */
async function concluded(o: Options, status: Record<string, Entry>, version: string, entry: Entry, r: RepairOutcome, surface: string | undefined, log: (s: string) => void) {
  const next: Entry = { ...entry, repair: r }, pr = r.pr ?? entry.repair?.pr; if (pr) next.repair = { ...r, pr };
  let note: [string, string] | undefined;
  const first = r.detail.split('\n')[0]!, where = pr ? ` ${pr}` : '';
  if (r.result === 'deployed') {
    o.deployed?.add(version);
    // The build that was deployed admits the release by itself; the file also makes it the next release's baseline, so it
    // is recorded only with its surface. Until that is saved the release stays `merged`, and every run tries again.
    const kept = surface && completeSurface(surface) ? saveSurface(o.state, version, surface) : 'no complete surface was kept';
    if (kept === true) {
      const list = readAdmitted(admittedFile(o.state)).filter(a => a.version !== version);
      writeAtomic(admittedFile(o.state), { versions: [...list, { version, admitted_at: new Date().toISOString(), evidence: entry.evidence! }] });
    }
    Object.assign(next, kept === true ? { state: 'admitted', failures: 0, reason: `repaired: ${first}` } : { state: 'merged', reason: `deployed, but not recorded as admitted: ${kept}` });
    if (!live(entry)) note = [`Codex ${version} repaired`, `agent-link was fixed for it, merged and deployed.${r.warning ? ` Please look: ${r.warning}.` : ''}${where}`];
  } else if (r.result === 'merged') {
    if (entry.state !== 'merged') note = [`Codex ${version} fix is merged`, `${r.hold ? 'It needs you to deploy it' : 'It deploys at the next chance'}: ${first}.${where}`];
    Object.assign(next, { state: 'merged', reason: first });
  } else if (r.result === 'environment' && entry.repairs! < MAX_REPAIRS) {
    // No worker did anything yet: qualify again, and repair only if it still fails.
    Object.assign(next, { state: 'retrying', reason: `repair could not run: ${first}` });
  } else {
    // A failed live check may still pass later without a repair; a difference or an undone deploy will not change by itself.
    const waits = entry.failures === 0 || r.result === 'rolled-back';
    Object.assign(next, { state: waits ? 'needs-owner' : 'retrying', notified: true, reason: `repair ${r.result}: ${r.detail}`, repairs: MAX_REPAIRS });
    note = [`Codex ${version} needs you`, `${r.result === 'rolled-back' ? 'Its fix was merged but undone' : 'It could not be repaired safely'}: ${first}.${where}`];
  }
  status[version] = next; log(`${version}: ${next.state} (${r.result}: ${next.state === 'merged' ? next.reason : first})`);
  writeAtomic(statusFile(o.state), { versions: status });
  if (note) await tell(o, log, ...note);
}
/** Runs until nothing is worth retrying soon: a failed live check is tried again after `retryMs`, not at the next
 * scheduled run hours later, until it passes or has failed often enough to be repaired. */
export async function watch(o: Options, retryMs = 10 * 60_000): Promise<void> {
  o = { ...o, deployed: new Set() };
  for (let n = 1; ; n++) {
    await watchOnce(o);
    const status = readStatus(o.state), running = installed(o.packages).map(c => c.version);
    if (n >= NOTIFY_AFTER || !running.some(v => status[v]?.state === 'retrying' && status[v]!.failures < NOTIFY_AFTER && !status[v]!.repairs)) return;
    await sleep(retryMs);
  }
}
/** Copy a release's surface into codex-surface/<version>, replacing it whole; true, or why it could not. */
function saveSurface(state: string, version: string, from: string): true | string {
  const saved = join(state, 'codex-surface', version), tmp = `${saved}.${process.pid}.tmp`;
  try {
    rmSync(tmp, { recursive: true, force: true }); copySurface(from, tmp);
    if (!completeSurface(tmp)) throw new Error('copy is incomplete');
    rmSync(saved, { recursive: true, force: true }); renameSync(tmp, saved);
    return true;
  } catch (e) {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* the failure below is what is reported */ }
    return `surface could not be saved: ${String(e)}`;
  }
}
function comparableBinary(packages: string, version: string) {
  for (const install of INSTALLS) {
    try {
      const d = readdirSync(join(packages, install, 'releases')).find(d => d.startsWith(`${version}-`));
      if (d) return join(packages, install, 'releases', d, 'bin', 'codex');
    } catch { /* absent */ }
  }
  return join(packages, 'missing', version);
}
/** launchd fires as soon as an install link changes; give the updater time to finish. */
async function settle(o: Options, log: (s: string) => void) {
  const ms = o.settleMs ?? 120_000;
  for (const install of INSTALLS) {
    try {
      const age = Date.now() - lstatSync(join(o.packages, install, 'current')).mtimeMs;
      if (age < ms) { log(`waiting ${Math.ceil((ms - age) / 1000)}s for the ${install} update to settle`); await sleep(ms - age); }
    } catch { /* absent */ }
  }
}

/** The real repair: the live checks of the watcher itself, run on the repaired checkout, and the owner's daemon. */
function repairer(o: { state: string; packages: string; root: string; log: (s: string) => void }): Repairer {
  const tools = (version?: string): RepairTools => ({ log: o.log, daemon: liveDaemon(o.state, o.root, launchdLabel),
    live: async (root, runDir) => {
      const c = installed(o.packages).find(c => c.version === version);
      if (!c) return { ok: false, detail: `Codex ${version} is no longer installed` };
      for (const step of defaultSteps.slice(1)) {
        const r = await step.run(c, { state: o.state, root, packages: o.packages, runDir });
        o.log(`${version}: repaired ${step.name} ${r.ok ? (r.skipped ? 'skipped' : 'pass') : 'FAIL'}`);
        if (!r.ok) return r;
      }
      return { ok: true, detail: 'all live checks passed' };
    } });
  return { repair: q => repair({ ...q, root: o.root }, tools(q.version)), deploy: (runDir, pin) => deploy(o.root, runDir, tools(), pin) };
}

export function notifier(): (title: string, body: string) => void {
  const file = process.env.AGENT_LINK_NOTIFY;
  if (file) return (title, body) => appendFileSync(file, JSON.stringify({ title, body, at: new Date().toISOString() }) + '\n');
  const quote = (s: string) => `"${s.replace(/[\\"]/g, c => `\\${c}`).replace(/\n/g, ' ')}"`;
  return (title, body) => {
    const child = spawn('osascript', ['-e', `display notification ${quote(body.slice(0, 240))} with title "agent-link" subtitle ${quote(title)}`], { stdio: 'ignore' });
    child.on('error', () => {});
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), flag = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const state = stateDir(), logFile = join(state, 'codex-watch.log');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const log = (line: string) => { const l = `${new Date().toISOString()} ${line}`; console.log(l); appendFileSync(logFile, l + '\n'); };
  const reset = flag('--reset');
  if (reset) {
    const status = readStatus(state); delete status[reset]; writeAtomic(statusFile(state), { versions: status }); log(`${reset}: status cleared`);
  } else {
    const root = dirname(dirname(fileURLToPath(import.meta.url))), packages = process.env.CODEX_PACKAGES ?? join(homedir(), '.codex', 'packages');
    // Repairs merge and deploy with nobody reading them, so the owner has to turn them on. Only the live install does them, and
    // only its scheduled run: not a worktree, not a manual --force.
    const enabled = !flag('--force') && readJSON<any>(join(state, 'config.json'), {})?.codexRepair === true && existsSync(join(root, '.git')) && lstatSync(join(root, '.git')).isDirectory();
    await watch({ state, packages, root, repairer: enabled ? repairer({ state, packages, root, log }) : undefined, force: flag('--force'), baseline: flag('--baseline'), notify: notifier(), log,
      settleMs: process.env.AGENT_LINK_SETTLE_MS !== undefined ? Number(process.env.AGENT_LINK_SETTLE_MS) : undefined })
      .catch(e => { log(`watcher error: ${e?.stack ?? e}`); process.exitCode = 1; });
  }
}
