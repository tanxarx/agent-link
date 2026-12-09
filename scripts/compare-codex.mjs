// Evidence for widening the Codex version gate: compares two installed Codex releases on exactly the
// app-server protocol surface and launcher subcommands agent-link relies on. Additive protocol changes are
// reported but allowed; any change to a relied-upon definition or method fails.
// Usage: node scripts/compare-codex.mjs <old-version> <new-version> [--verdict <file>]
// A release whose binary is gone is read from AGENT_LINK_SURFACES/<version>, the snapshot the watcher saved
// when it admitted it. Exit: 0 unchanged where relied upon, 1 differs, 2 a release could not be read.
// It also writes a machine-readable verdict (default .build/schema-cmp/<old>-<new>.verdict.json), last, atomically:
// { format: 1, baseline, candidate, verdict: compatible | different | incomplete, failures, notes, surface }.
// The rules themselves are src/codex-compare.ts; this script collects the surfaces and asks the new binary.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { compareSurfaces, removedToProbe, PRODUCTION_RULES } from '../dist/codex-compare.js';

const args = process.argv.slice(2);
const at = args.indexOf('--verdict');
const verdictArg = at >= 0 ? args[at + 1] : undefined;
const [before, after] = args.filter((_, i) => at < 0 || (i !== at && i !== at + 1));
if (!before || !after || (at >= 0 && !verdictArg)) { console.error('usage: compare-codex.mjs <old-version> <new-version> [--verdict <file>]'); process.exit(2); }
const out = resolve('.build/schema-cmp');
const verdictFile = resolve(verdictArg ?? join(out, `${before}-${after}.verdict.json`));
// A verdict left at this path by an earlier (perhaps crashed) run must never look like this run's.
rmSync(verdictFile, { force: true });
/** The verdict is this run's last act: a crash before it leaves no verdict at all. */
function finish(verdict, failures, notes, surface, code) {
  mkdirSync(dirname(verdictFile), { recursive: true });
  const tmp = `${verdictFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ format: 1, baseline: before, candidate: after, verdict, failures, notes, surface }, null, 2) + '\n');
  renameSync(tmp, verdictFile);
  process.exit(code);
}
const incomplete = why => { console.log(`ERROR ${why}`); finish('incomplete', [why], [], null, 2); };

// The managed app-server daemon can update before the standalone CLI does, so either install may hold a release.
const packages = process.env.CODEX_PACKAGES ?? join(homedir(), '.codex/packages');
const bin = v => ['standalone', 'app-server-daemon'].map(p => join(packages, p, 'releases',
  `${v}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin/bin/codex`)).find(existsSync) ?? `codex ${v} not installed`;

// Exactly the files read below; a saved snapshot is these files.
const SURFACE_FILES = ['codex_app_server_protocol.v2.schemas.json', 'codex_app_server_protocol.schemas.json',
  'ClientRequest.json', 'ServerNotification.json', 'ServerRequest.json', 'help.txt', 'version.txt'];
function surface(v) {
  if (existsSync(bin(v))) {
    const dir = join(out, v); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    try {
      execFileSync(bin(v), ['app-server', 'generate-json-schema', '--experimental', '--out', dir], { stdio: 'ignore' });
      writeFileSync(join(dir, 'help.txt'), execFileSync(bin(v), ['--help'], { encoding: 'utf8' }));
      writeFileSync(join(dir, 'version.txt'), execFileSync(bin(v), ['--version'], { encoding: 'utf8' }).trim());
    } catch (e) { incomplete(`Codex ${v}: could not collect its surface: ${String(e?.message ?? e).split('\n')[0]}`); }
    return dir;
  }
  const saved = process.env.AGENT_LINK_SURFACES && join(process.env.AGENT_LINK_SURFACES, v);
  if (saved && SURFACE_FILES.every(f => existsSync(join(saved, f)))) return saved;
  incomplete(`Codex ${v}: no binary and no saved surface`);
}
/** Parse one release's files; anything not shaped as these files are is an incomplete check, never a difference. */
function schemas(v, dir) {
  const read = f => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { incomplete(`Codex ${v}: ${f} is unreadable: ${String(e?.message ?? e).split('\n')[0]}`); } };
  const definitions = f => { const d = read(f)?.definitions; if (!d || typeof d !== 'object' || Array.isArray(d)) incomplete(`Codex ${v}: ${f} has no definitions`); return d; };
  const methods = f => {
    const list = read(f)?.oneOf ?? read(f)?.anyOf;
    const names = Array.isArray(list) ? list.map(x => x?.properties?.method?.enum?.[0]) : [];
    if (!names.length || names.some(m => typeof m !== 'string')) incomplete(`Codex ${v}: ${f} does not list methods`);
    return names;
  };
  const text = f => { try { return readFileSync(join(dir, f), 'utf8'); } catch (e) { incomplete(`Codex ${v}: ${f} is unreadable`); } };
  const help = text('help.txt');
  const block = help.split(/\nCommands:\n/)[1]?.split(/\n\n/)[0];
  if (block === undefined) incomplete(`Codex ${v}: help.txt has no Commands: block`);
  return { version: v, versionText: text('version.txt').trim(), v2: definitions('codex_app_server_protocol.v2.schemas.json'),
    all: definitions('codex_app_server_protocol.schemas.json'), client: methods('ClientRequest.json'),
    notifications: methods('ServerNotification.json'), requests: methods('ServerRequest.json'),
    // wrapped descriptions are indented further
    subcommands: block.split('\n').map(l => /^  (\S+)/.exec(l)?.[1]).filter(Boolean) };
}
const dirs = [surface(before), surface(after)];
const a = schemas(before, dirs[0]), b = schemas(after, dirs[1]);
console.log(`Codex ${a.versionText} vs ${b.versionText}`);
console.log(`SURFACE ${dirs[1]}`);

// A release that took a removed word as a prompt would print the help for `<word> --help` and exit 0.
function refused(c) {
  try { execFileSync(bin(after), [c, '--help'], { stdio: 'pipe', timeout: Number(process.env.CODEX_PROBE_MS ?? 30_000) }); return false; }
  // Only the release's own exit with an error code counts (not a signal, a timeout or a spawn error), with the
  // refusal at a line start (clap's `error: unrecognized subcommand '<word>'`, the `error: ` optional) naming exactly this word, between
  // matching quotes, within one stream (never across stdout and stderr).
  catch (e) {
    const word = new RegExp(`^(?:error: )?unrecognized subcommand (['"])${c.replace(/[^\w-]/g, '\\$&')}\\1`, 'm');
    return Number.isInteger(e.status) && e.status > 0 && e.signal == null && e.code !== 'ETIMEDOUT' && !e.error
      && [e.stderr, e.stdout].some(stream => word.test(String(stream ?? '')));
  }
}
const hasBinary = existsSync(bin(after));
const probes = { removed: {}, hidden: {} };
for (const c of removedToProbe(a, b, PRODUCTION_RULES)) probes.removed[c] = !hasBinary ? 'no-binary' : refused(c) ? 'refused' : 'not-refused';
for (const c of PRODUCTION_RULES.hidden) {
  if (!hasBinary) { probes.hidden[c] = 'no-binary'; continue; }
  try { execFileSync(bin(after), [c, '--help'], { stdio: 'ignore' }); probes.hidden[c] = 'present'; } catch { probes.hidden[c] = 'gone'; }
}

const result = compareSurfaces(a, b, probes, PRODUCTION_RULES);
for (const line of result.lines) console.log(line);
if (result.verdict === 'incomplete') finish('incomplete', result.failures, [], null, 2);
const failed = result.verdict === 'different';
console.log(failed ? 'RESULT: differs' : 'RESULT: relied-upon surface unchanged');
finish(result.verdict, result.failures, result.lines.filter(l => !l.startsWith('FAIL ')), resolve(dirs[1]), failed ? 1 : 0);
