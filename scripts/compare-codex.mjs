// Evidence for widening the Codex version gate: compares two installed Codex releases on exactly the
// app-server protocol surface and launcher subcommands agent-link relies on. Additive protocol changes are
// reported but allowed; any change to a relied-upon definition or method fails.
// Usage: node scripts/compare-codex.mjs <old-version> <new-version>
// A release whose binary is gone is read from AGENT_LINK_SURFACES/<version>, the snapshot the watcher saved
// when it admitted it. Exit: 0 unchanged where relied upon, 1 differs, 2 a release could not be read.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { codexPassthrough } from '../dist/install.js';

const [before, after] = process.argv.slice(2);
if (!before || !after) { console.error('usage: compare-codex.mjs <old-version> <new-version>'); process.exit(2); }
// The managed app-server daemon can update before the standalone CLI does, so either install may hold a release.
const packages = process.env.CODEX_PACKAGES ?? join(homedir(), '.codex/packages');
const bin = v => ['standalone', 'app-server-daemon'].map(p => join(packages, p, 'releases',
  `${v}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin/bin/codex`)).find(existsSync) ?? `codex ${v} not installed`;
const out = resolve('.build/schema-cmp');
let failed = false;
const fail = message => { failed = true; console.log(`FAIL ${message}`); };

// Exactly the files read below; a saved snapshot is these files.
const SURFACE_FILES = ['codex_app_server_protocol.v2.schemas.json', 'codex_app_server_protocol.schemas.json',
  'ClientRequest.json', 'ServerNotification.json', 'ServerRequest.json', 'help.txt', 'version.txt'];
function surface(v) {
  if (existsSync(bin(v))) {
    const dir = join(out, v); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
    execFileSync(bin(v), ['app-server', 'generate-json-schema', '--experimental', '--out', dir], { stdio: 'ignore' });
    writeFileSync(join(dir, 'help.txt'), execFileSync(bin(v), ['--help'], { encoding: 'utf8' }));
    writeFileSync(join(dir, 'version.txt'), execFileSync(bin(v), ['--version'], { encoding: 'utf8' }).trim());
    return dir;
  }
  const saved = process.env.AGENT_LINK_SURFACES && join(process.env.AGENT_LINK_SURFACES, v);
  if (saved && SURFACE_FILES.every(f => existsSync(join(saved, f)))) return saved;
  console.log(`ERROR Codex ${v}: no binary and no saved surface`); process.exit(2);
}
function schemas(dir) {
  const read = f => JSON.parse(readFileSync(join(dir, f), 'utf8'));
  const methods = s => (s.oneOf ?? s.anyOf).map(x => x.properties.method.enum[0]);
  return { v2: read('codex_app_server_protocol.v2.schemas.json').definitions, all: read('codex_app_server_protocol.schemas.json').definitions,
    client: methods(read('ClientRequest.json')), notifications: methods(read('ServerNotification.json')), requests: methods(read('ServerRequest.json')),
    help: readFileSync(join(dir, 'help.txt'), 'utf8'), version: readFileSync(join(dir, 'version.txt'), 'utf8').trim() };
}
const dirs = [surface(before), surface(after)];
const a = schemas(dirs[0]), b = schemas(dirs[1]);
console.log(`Codex ${a.version} vs ${b.version}`);
console.log(`SURFACE ${dirs[1]}`);

// src/codex.ts: thread.{id,cwd,cliVersion,ephemeral,threadSource,status.type,name}; start/resume/fork results;
// thread/read; turn/start; turn/started|completed; thread/status/changed; item/completed agentMessage final_answer;
// TUI-originated thread/unsubscribe and turn/start|steer|interrupt (threadId); opt-in peer turn/steer
// (threadId, expectedTurnId, input -> turnId).
const relied = ['Thread', 'ThreadStatus', 'ThreadSource', 'ThreadStartResponse', 'ThreadResumeResponse', 'ThreadForkResponse',
  'ThreadReadParams', 'TurnStartParams', 'TurnStartResponse', 'UserInput', 'Turn', 'TurnStatus', 'TurnStartedNotification',
  'TurnCompletedNotification', 'ThreadStatusChangedNotification', 'ItemCompletedNotification', 'ThreadItem', 'MessagePhase',
  'ThreadUnsubscribeParams', 'TurnSteerParams', 'TurnSteerResponse', 'TurnInterruptParams'];
// Descriptions are documentation. Optional properties added beside unchanged ones are harmless: agent-link
// only builds params from properties it knows and only reads fields it knows.
const bare = x => JSON.stringify(x, (k, v) => k === 'description' ? undefined : v);
const additive = [];
function compatible(k, x, y) {
  if (bare(x) === bare(y)) { if (JSON.stringify(x) !== JSON.stringify(y)) additive.push(`${k}: descriptions`); return true; }
  if (!x.properties || !y.properties || bare({ ...x, properties: 0 }) !== bare({ ...y, properties: 0 })) return false;
  const added = Object.keys(y.properties).filter(p => !(p in x.properties));
  if (Object.keys(x.properties).some(p => bare(x.properties[p]) !== bare(y.properties[p]))) return false;
  additive.push(`${k}: optional ${added.join(', ')}`); return true;
}
// Unions where agent-link touches one variant: it reads only ThreadItem agentMessage (item/completed final
// answer) and sends only UserInput text (turn/start, turn/steer). Other variants may change; none may vanish.
const unions = { ThreadItem: 'agentMessage', UserInput: 'text' };
const variants = d => Object.fromEntries(d.oneOf.map(v => [v.properties.type.enum[0], v]));
for (const k of relied) {
  if (!a.v2[k]) fail(`${k} absent in ${before}`);
  else if (unions[k]) {
    const used = unions[k], x = variants(a.v2[k]), y = variants(b.v2[k]);
    for (const t of Object.keys(x)) if (!y[t]) fail(`${k} variant ${t} removed`);
    if (bare(x[used]) !== bare(y[used])) fail(`${k} ${used} variant changed`);
    const other = Object.keys(x).filter(t => t !== used && y[t] && JSON.stringify(x[t]) !== JSON.stringify(y[t]));
    if (other.length) additive.push(`${k}: unused variants ${other.join(', ')}`);
  } else if (!compatible(k, a.v2[k], b.v2[k])) fail(`${k} changed`);
}
// src/workers.ts (kill, waiting-on-human): used where the release has them (0.164+); calls degrade to errors before that.
const sinceRelease = ['ThreadBackgroundTerminal', 'ThreadBackgroundTerminalsListParams', 'ThreadBackgroundTerminalsListResponse',
  'ThreadBackgroundTerminalsTerminateParams', 'ServerRequestResolvedNotification'];
for (const k of sinceRelease) if (a.v2[k] && (!b.v2[k] || !compatible(k, a.v2[k], b.v2[k]))) fail(`${k} changed or removed`);
for (const m of ['thread/backgroundTerminals/list', 'thread/backgroundTerminals/terminate'])
  if (a.client.includes(m) && !b.client.includes(m)) fail(`client request ${m} removed`);
if (a.notifications.includes('serverRequest/resolved') && !b.notifications.includes('serverRequest/resolved')) fail('notification serverRequest/resolved removed');
// src/codex.ts goal steering: a busy thread whose goal status is `active` is steered without opt-in. Read from
// thread/goal/updated|cleared and thread/goal/get (threadId -> goal.status); where a release lacks them, an
// error reads as "no goal".
const goalSurface = ['ThreadGoal', 'ThreadGoalStatus', 'ThreadGoalGetParams', 'ThreadGoalGetResponse',
  'ThreadGoalUpdatedNotification', 'ThreadGoalClearedNotification'];
for (const k of goalSurface) if (a.v2[k] && (!b.v2[k] || !compatible(k, a.v2[k], b.v2[k]))) fail(`${k} changed or removed`);
if (a.client.includes('thread/goal/get') && !b.client.includes('thread/goal/get')) fail('client request thread/goal/get removed');
for (const m of ['thread/goal/updated', 'thread/goal/cleared'])
  if (a.notifications.includes(m) && !b.notifications.includes(m)) fail(`notification ${m} removed`);
if (additive.length) console.log('relied-upon, compatible', JSON.stringify(additive));
for (const k of ['InitializeParams', 'InitializeResponse'])
  if (JSON.stringify(a.all[k]) !== JSON.stringify(b.all[k])) fail(`${k} changed`);
// thread/read: only result.thread is read. Additional optional siblings are harmless.
for (const [x, y] of [[a.v2.ThreadReadResponse, b.v2.ThreadReadResponse]]) {
  if (JSON.stringify(x.properties.thread) !== JSON.stringify(y.properties.thread) || JSON.stringify(x.required) !== JSON.stringify(y.required))
    fail('ThreadReadResponse.thread or its required set changed');
}
for (const m of ['initialize', 'thread/start', 'thread/resume', 'thread/fork', 'thread/read', 'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt'])
  if (!b.client.includes(m)) fail(`client request ${m} missing`);
for (const m of ['turn/started', 'turn/completed', 'thread/status/changed', 'item/completed'])
  if (!b.notifications.includes(m)) fail(`notification ${m} missing`);
// Attention detection matches requestApproval|requestUserInput|elicitation on server-request method names.
if (JSON.stringify(a.requests) !== JSON.stringify(b.requests)) fail(`server requests changed: ${a.requests} -> ${b.requests}`);
const diffList = (x, y) => ({ added: y.filter(m => !x.includes(m)), removed: x.filter(m => !y.includes(m)) });
const defs = { added: Object.keys(b.v2).filter(k => !a.v2[k]), removed: Object.keys(a.v2).filter(k => !b.v2[k]),
  changed: Object.keys(a.v2).filter(k => b.v2[k] && JSON.stringify(a.v2[k]) !== JSON.stringify(b.v2[k])) };
console.log('definitions', JSON.stringify(defs));
console.log('client requests', JSON.stringify(diffList(a.client, b.client)));
console.log('notifications', JSON.stringify(diffList(a.notifications, b.notifications)));
console.log('server requests', JSON.stringify(diffList(a.requests, b.requests)));
if (defs.removed.length) fail(`definitions removed: ${defs.removed}`);

// Launcher: every subcommand of the new release must be classified exactly as before.
function subcommands(help) {
  const block = help.split(/\nCommands:\n/)[1].split(/\n\n/)[0];
  return block.split('\n').map(l => /^  (\S+)/.exec(l)?.[1]).filter(Boolean); // wrapped descriptions are indented further
}
const sa = subcommands(a.help), sb = subcommands(b.help);
console.log('subcommands', JSON.stringify(diffList(sa, sb)));
// A new subcommand is allowed only once the launcher classifies it (checked below). A removed one fails unless the
// launcher passes it through and the new release refuses it as an unrecognized subcommand: then the word still never
// reaches a TUI. A release that took the word as a prompt would print the help for `<word> --help` and exit 0.
const tui = ['resume', 'fork'];
function refused(c) {
  if (!existsSync(bin(after))) return false;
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
for (const c of sa.filter(c => !sb.includes(c))) {
  if (!codexPassthrough.includes(c)) fail(`documented subcommand ${c} removed (not passthrough)`);
  else if (!existsSync(bin(after))) fail(`documented subcommand ${c} removed (no ${after} binary to ask)`);
  else if (!refused(c)) fail(`documented subcommand ${c} removed but ${after} does not refuse it`);
  else console.log(`removed passthrough subcommand ${c}: refused by ${after}`);
}
for (const c of sb) if (!tui.includes(c) && !codexPassthrough.includes(c)) fail(`subcommand ${c} is neither TUI nor passthrough`);
for (const c of ['responses-api-proxy', 'stdio-to-uds', 'execpolicy']) {
  if (!existsSync(bin(after))) { console.log(`hidden subcommand ${c}: not checked (no ${after} binary)`); continue; }
  try { execFileSync(bin(after), [c, '--help'], { stdio: 'ignore' }); } catch { fail(`hidden subcommand ${c} gone`); }
}
console.log(failed ? 'RESULT: differs' : 'RESULT: relied-upon surface unchanged');
process.exit(failed ? 1 : 0);
