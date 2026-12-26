// Boundary owner: scripts/compare-codex.mjs's verdict on union definitions where agent-link uses one variant
// (UserInput text sent, ThreadItem agentMessage read), on synthetic saved surfaces (no Codex binary).
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { resolve, join } from 'node:path';

const relied = ['Thread', 'ThreadStatus', 'ThreadSource', 'ThreadStartResponse', 'ThreadResumeResponse', 'ThreadForkResponse',
  'ThreadReadParams', 'TurnStartParams', 'TurnStartResponse', 'Turn', 'TurnStatus', 'TurnStartedNotification',
  'TurnCompletedNotification', 'ThreadStatusChangedNotification', 'ItemCompletedNotification', 'MessagePhase',
  'ThreadUnsubscribeParams', 'TurnSteerParams', 'TurnSteerResponse', 'TurnInterruptParams'];
const variant = (type, props) => ({ type: 'object', title: type, required: ['type', ...Object.keys(props)],
  properties: { type: { type: 'string', enum: [type] }, ...props } });
const str = { type: 'string' };
const base = () => ({
  UserInput: { oneOf: [variant('text', { text: str }), variant('audio', { url: str }), variant('image', { url: str })] },
  ThreadItem: { oneOf: [variant('agentMessage', { text: str }), variant('imageGeneration', { url: str })] },
});
const methods = ms => ({ oneOf: ms.map(m => ({ properties: { method: { enum: [m] } } })) });

async function surface(root, version, unions, commands = ['resume', 'fork']) {
  const dir = join(root, version); await mkdir(dir, { recursive: true });
  const v2 = { ...unions, ThreadReadResponse: { properties: { thread: { $ref: '#/definitions/Thread' } }, required: ['thread'] } };
  for (const k of relied) v2[k] = { type: 'object', properties: { id: str } };
  await writeFile(join(dir, 'codex_app_server_protocol.v2.schemas.json'), JSON.stringify({ definitions: v2 }));
  await writeFile(join(dir, 'codex_app_server_protocol.schemas.json'), JSON.stringify({ definitions: { InitializeParams: {}, InitializeResponse: {} } }));
  await writeFile(join(dir, 'ClientRequest.json'), JSON.stringify(methods(['initialize', 'thread/start', 'thread/resume', 'thread/fork',
    'thread/read', 'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt'])));
  await writeFile(join(dir, 'ServerNotification.json'), JSON.stringify(methods(['turn/started', 'turn/completed', 'thread/status/changed', 'item/completed'])));
  await writeFile(join(dir, 'ServerRequest.json'), JSON.stringify(methods(['item/tool/requestUserInput'])));
  await writeFile(join(dir, 'help.txt'), `Usage: codex\n\nCommands:\n${commands.map(c => `  ${c}  ${c}\n`).join('')}\nOptions:\n`);
  await writeFile(join(dir, 'version.txt'), `codex-cli ${version}`);
}

async function compare(t, change, both = () => {}) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = base(); both(before); const after = base(); both(after); change(after);
  await surface(dir, '9.0.0', before); await surface(dir, '9.1.0', after);
  try {
    const out = execFileSync(process.execPath, [resolve('scripts/compare-codex.mjs'), '9.0.0', '9.1.0'], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, AGENT_LINK_SURFACES: dir, CODEX_PACKAGES: join(dir, 'none') } });
    return { code: 0, out };
  } catch (e) { return { code: e.status, out: String(e.stdout) }; }
}

test('compare-codex: an unchanged surface passes', async t => {
  const r = await compare(t, () => {});
  assert.equal(r.code, 0, r.out); assert.match(r.out, /RESULT: relied-upon surface unchanged/);
});

test('compare-codex: a changed UserInput variant agent-link never sends is compatible (Codex 0.167 audio fileId)', async t => {
  const r = await compare(t, u => { u.UserInput.oneOf[1] = { ...variant('audio', {}), required: ['type'],
    anyOf: [{ properties: { url: str }, required: ['url'] }, { properties: { fileId: str }, required: ['fileId'] }] }; });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /UserInput: unused variants audio/);
});

test('compare-codex: a changed UserInput text variant differs', async t => {
  const r = await compare(t, u => { u.UserInput.oneOf[0] = variant('text', { text: str, required_new: str }); });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL UserInput text variant changed/);
});

test('compare-codex: a removed UserInput variant differs', async t => {
  const r = await compare(t, u => { u.UserInput.oneOf.pop(); });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL UserInput variant image removed/);
});

test('compare-codex: ThreadItem keeps its rule (agentMessage relied upon, others compatible)', async t => {
  let r = await compare(t, u => { u.ThreadItem.oneOf[1] = variant('imageGeneration', { url: str, fileId: str }); });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /ThreadItem: unused variants imageGeneration/);
  r = await compare(t, u => { u.ThreadItem.oneOf[0] = variant('agentMessage', { content: str }); });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL ThreadItem agentMessage variant changed/);
});

// Goal steering reads ThreadGoal.status === 'active'; a release that changes the goal surface must not be admitted silently.
const goals = u => { u.ThreadGoalStatus = { type: 'string', enum: ['active', 'paused', 'complete'] };
  u.ThreadGoal = { type: 'object', properties: { status: { $ref: '#/definitions/ThreadGoalStatus' }, threadId: str } }; };
test('compare-codex: an unchanged goal surface passes; a changed goal status differs', async t => {
  const same = await compare(t, () => {}, goals);
  assert.equal(same.code, 0, same.out);
  const changed = await compare(t, u => { u.ThreadGoalStatus = { type: 'string', enum: ['running', 'paused', 'complete'] }; }, goals);
  assert.equal(changed.code, 1, changed.out); assert.match(changed.out, /FAIL ThreadGoalStatus changed or removed/);
  const removed = await compare(t, u => { delete u.ThreadGoal; }, goals);
  assert.equal(removed.code, 1, removed.out); assert.match(removed.out, /FAIL ThreadGoal changed or removed/);
});

// Subcommands removed by a release (Codex 0.175.0 dropped `apply` and `cloud`). The new release is a stub binary
// that serves its saved surface and answers `<word> --help` with an unrecognized-subcommand error for the words in
// `refuses`, and with the help (a prompt to the TUI) for any other word.
async function removed(t, { beforeCmds, afterCmds, refuses, killed, stdoutRefuses, slow, split, otherWord, warns, bareRefuses, binary = true }) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cmp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await surface(dir, '9.0.0', base(), beforeCmds); await surface(dir, '9.1.0', base(), afterCmds);
  const packages = join(dir, 'packages');
  if (binary) {
    const bin = join(packages, 'standalone', 'releases', `9.1.0-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'codex'), `#!${process.execPath}
const { cpSync, readFileSync } = process.getBuiltinModule('node:fs'); const { join } = process.getBuiltinModule('node:path');
const src = ${JSON.stringify(join(dir, '9.1.0'))}, refuses = ${JSON.stringify(refuses)}, a = process.argv.slice(2);
if (a[0] === 'app-server') { cpSync(src, a[a.indexOf('--out') + 1], { recursive: true }); process.exit(0); }
if (a[0] === '--version') { console.log('codex-cli 9.1.0'); process.exit(0); }
if (refuses.includes(a[0])) { console.error("error: unrecognized subcommand '" + a[0] + "'"); process.exit(2); }
if (${JSON.stringify(bareRefuses ?? [])}.includes(a[0])) { console.error("unrecognized subcommand '" + a[0] + "'"); process.exit(2); }
if (${JSON.stringify(stdoutRefuses ?? [])}.includes(a[0])) { console.log('error: unrecognized subcommand "' + a[0] + '"'); process.exit(2); }
if (${JSON.stringify(split ?? [])}.includes(a[0])) { console.log("'" + a[0] + "' accepted as a prompt"); process.stderr.write('renderer failed: unrecognized subcommand '); process.exit(2); }
if (${JSON.stringify(otherWord ?? [])}.includes(a[0])) { console.error("error: unrecognized subcommand '" + a[0] + '"preview' + "'"); process.exit(2); }
if (${JSON.stringify(warns ?? [])}.includes(a[0])) { console.error("warning: treating unrecognized subcommand '" + a[0] + "' as a prompt"); process.exit(1); }
if (${JSON.stringify(slow ?? [])}.includes(a[0])) { process.on('SIGTERM', () => process.exit(2)); console.error("checking unrecognized subcommand '" + a[0] + "'");
  setTimeout(() => { process.stdout.write(readFileSync(join(src, 'help.txt'), 'utf8')); process.exit(0); }, 5000); }
else if (${JSON.stringify(killed ?? [])}.includes(a[0])) { console.error("error: unrecognized subcommand '" + a[0] + "'"); process.kill(process.pid, 'SIGTERM'); }
else process.stdout.write(readFileSync(join(src, 'help.txt'), 'utf8'));
`);
    await chmod(join(bin, 'codex'), 0o755);
  }
  try {
    // Only a probe that hangs needs the short limit. Starting Node alone has taken over a second on a hosted Mac.
    const out = execFileSync(process.execPath, [resolve('scripts/compare-codex.mjs'), '9.0.0', '9.1.0'], { cwd: dir, encoding: 'utf8',
      env: { ...process.env, AGENT_LINK_SURFACES: dir, CODEX_PACKAGES: packages, CODEX_PROBE_MS: slow ? '1000' : '30000' } });
    return { code: 0, out };
  } catch (e) { return { code: e.status, out: String(e.stdout) }; }
}
const all = ['resume', 'fork', 'apply', 'cloud', 'exec'];

test('compare-codex: removed passthrough subcommands the new release refuses pass (Codex 0.175.0 apply, cloud)', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec'], refuses: ['apply', 'cloud'] });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /RESULT: relied-upon surface unchanged/);
  assert.match(r.out, /removed passthrough subcommand apply: refused by 9\.1\.0/);
  assert.match(r.out, /removed passthrough subcommand cloud: refused by 9\.1\.0/);
});

test('compare-codex: a removed passthrough subcommand the new release takes as a prompt differs', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand apply removed but 9\.1\.0 does not refuse it/);
});

test('compare-codex: a removed TUI subcommand differs even when refused', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['fork', 'apply', 'cloud', 'exec'], refuses: ['resume'] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand resume removed \(not passthrough\)/);
});

test('compare-codex: a removed subcommand with no new binary to ask differs', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'apply', 'exec'], refuses: ['cloud'], binary: false });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand cloud removed \(no 9\.1\.0 binary to ask\)/);
});

test('compare-codex: a probe killed by a signal is not a refusal, whatever it printed', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [], killed: ['apply'] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand apply removed but 9\.1\.0 does not refuse it/);
});

test('compare-codex: a refusal on stdout or with double quotes still counts', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [], stdoutRefuses: ['apply'] });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /removed passthrough subcommand apply: refused by 9\.1\.0/);
});

test('compare-codex: a probe that times out is not a refusal, even if it then exits with an error', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [], slow: ['apply'] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand apply removed but 9\.1\.0 does not refuse it/);
});

// Review F4, F5: a refusal is read within one stream and names exactly this word.
test('compare-codex: text split across stdout and stderr is not a refusal', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [], split: ['apply'] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand apply removed but 9\.1\.0 does not refuse it/);
});

test('compare-codex: a refusal of a different word (mismatched quotes) is not a refusal of this one', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [], otherWord: ['apply'] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand apply removed but 9\.1\.0 does not refuse it/);
});

// Review (rev 2) F1: the phrase inside another message is not a refusal; only an `error:` line is.
test('compare-codex: a warning that mentions the word is not a refusal', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec', 'cloud'], refuses: [], warns: ['apply'] });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL documented subcommand apply removed but 9\.1\.0 does not refuse it/);
});

// Review (rev 2) F2: a refusal without clap's `error: ` prefix, still at a line start, counts.
test('compare-codex: a refusal line without the error prefix still counts', async t => {
  const r = await removed(t, { beforeCmds: all, afterCmds: ['resume', 'fork', 'exec'], refuses: [], bareRefuses: ['apply', 'cloud'] });
  assert.equal(r.code, 0, r.out); assert.match(r.out, /removed passthrough subcommand cloud: refused by 9\.1\.0/);
});

// Build 2: a release that drops a relied-upon definition is a completed difference naming it (exit 1, a `different`
// verdict), never a crash; a surface that cannot be read as these files is an incomplete check (exit 2).
async function verdictRun(t, change, { breakFiles, both = () => {}, verdictAt, binary } = {}) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cmv-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const before = base(); both(before); const after = base(); both(after); change(after);
  await surface(dir, '9.0.0', before); await surface(dir, '9.1.0', after);
  await breakFiles?.(join(dir, '9.1.0'));
  const verdict = verdictAt ?? join(dir, 'out', 'verdict.json');
  let code = 0, out = '';
  try { out = execFileSync(process.execPath, [resolve('scripts/compare-codex.mjs'), '9.0.0', '9.1.0', '--verdict', verdict], { cwd: dir, encoding: 'utf8',
    env: { ...process.env, AGENT_LINK_SURFACES: dir, CODEX_PACKAGES: binary ?? join(dir, 'none') }, timeout: 20_000 }); }
  catch (e) { code = e.status ?? e.signal; out = String(e.stdout); }
  let v; try { v = JSON.parse(await readFile(verdict, 'utf8')); } catch { v = undefined; }
  return { code, out, v, dir };
}

test('compare-codex: removing a relied-upon definition (Thread), union (UserInput) or ThreadReadResponse differs and names it', async t => {
  // Removed from the written v2 schema of the new release (surface() adds the ordinary relied-upon names itself).
  const drop = name => async d => {
    const file = join(d, 'codex_app_server_protocol.v2.schemas.json'), schema = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(schema.definitions[name], `${name} was there to remove`); delete schema.definitions[name]; await writeFile(file, JSON.stringify(schema));
  };
  for (const name of ['Thread', 'UserInput', 'ThreadReadResponse']) {
    const r = await verdictRun(t, () => {}, { breakFiles: drop(name) });
    assert.equal(r.code, 1, `${name}: ${r.out}`); assert.match(r.out, new RegExp(`FAIL ${name} absent in 9\\.1\\.0`)); assert.match(r.out, /RESULT: differs/);
    assert.equal(r.v.verdict, 'different'); assert.ok(r.v.failures.includes(`${name} absent in 9.1.0`), JSON.stringify(r.v.failures));
    assert.equal(r.v.baseline, '9.0.0'); assert.equal(r.v.candidate, '9.1.0'); assert.equal(r.v.format, 1);
  }
});

test('compare-codex: removing a since-release definition or method (kill, goal) differs and names it', async t => {
  const kill = u => { u.ThreadBackgroundTerminal = { type: 'object', properties: { processId: str } }; };
  let r = await verdictRun(t, u => { delete u.ThreadBackgroundTerminal; }, { both: kill });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL ThreadBackgroundTerminal changed or removed/); assert.equal(r.v.verdict, 'different');
  r = await verdictRun(t, u => { delete u.ThreadGoalStatus; }, { both: goals });
  assert.equal(r.code, 1, r.out); assert.match(r.out, /FAIL ThreadGoalStatus changed or removed/); assert.equal(r.v.verdict, 'different');
  // A definition without properties (a string enum) changing to an object without them: a difference, not a crash.
  r = await verdictRun(t, u => { u.ThreadGoalStatus = { type: 'object' }; }, { both: goals });
  assert.equal(r.code, 1, r.out); assert.equal(r.v.verdict, 'different');
});

test('compare-codex: an unchanged surface writes a compatible verdict with the candidate surface', async t => {
  const r = await verdictRun(t, () => {});
  assert.equal(r.code, 0, r.out); assert.equal(r.v.verdict, 'compatible'); assert.deepEqual(r.v.failures, []);
  assert.equal(r.v.surface, join(r.dir, '9.1.0'));
});

test('compare-codex: an unreadable, malformed or missing surface file is an incomplete check (exit 2), never a difference', async t => {
  const cases = {
    'unparseable JSON': d => writeFile(join(d, 'codex_app_server_protocol.v2.schemas.json'), '{ not json'),
    'no definitions': d => writeFile(join(d, 'codex_app_server_protocol.v2.schemas.json'), '{}'),
    'methods not listed': d => writeFile(join(d, 'ClientRequest.json'), '{"oneOf":[{}]}'),
    'help without Commands': d => writeFile(join(d, 'help.txt'), 'Usage: codex\n'),
    'missing file': d => rm(join(d, 'ServerRequest.json')),
  };
  for (const [name, breakFiles] of Object.entries(cases)) {
    const r = await verdictRun(t, () => {}, { breakFiles });
    assert.equal(r.code, 2, `${name}: ${r.out}`); assert.equal(r.v?.verdict, 'incomplete', name); assert.equal(r.v.surface, null);
  }
  // A relied-upon union that is not a union of typed variants: the rules cannot read it.
  const r = await verdictRun(t, u => { u.UserInput = { oneOf: [{ type: 'object' }] }; });
  assert.equal(r.code, 2, r.out); assert.equal(r.v.verdict, 'incomplete'); assert.match(r.v.failures[0], /UserInput in 9\.1\.0 is not a union/);
});

test('compare-codex: a verdict left at the target path is removed at start, so a run that dies leaves none', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cms-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await surface(dir, '9.0.0', base());
  // The new release's binary hangs while generating its schema; the run is killed.
  const bin = join(dir, 'packages', 'standalone', 'releases', `9.1.0-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`, 'bin');
  await mkdir(bin, { recursive: true });
  // Kill only after the generator has started. The fixture exits as soon as its parent dies.
  const ready = join(dir, 'ready');
  await writeFile(join(bin, 'codex'), `#!${process.execPath}
const parent = process.ppid;
process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(ready)}, '');
const wait = setInterval(() => { if (process.ppid !== parent) clearInterval(wait); }, 25);
setTimeout(() => process.exit(1), 60_000).unref();
`); await chmod(join(bin, 'codex'), 0o755);
  const verdict = join(dir, 'verdict.json');
  await writeFile(verdict, JSON.stringify({ format: 1, baseline: '9.0.0', candidate: '9.1.0', verdict: 'compatible', failures: [], notes: [], surface: dir }));
  const child = spawn(process.execPath, [resolve('scripts/compare-codex.mjs'), '9.0.0', '9.1.0', '--verdict', verdict],
    { cwd: dir, env: { ...process.env, AGENT_LINK_SURFACES: dir, CODEX_PACKAGES: join(dir, 'packages') }, timeout: 10_000, killSignal: 'SIGKILL', stdio: 'ignore' });
  const exited = once(child, 'exit');
  while (!existsSync(ready) && child.exitCode === null && child.signalCode === null) await sleep(10);
  assert.ok(existsSync(ready), 'the generator started before its deadline');
  assert.ok(child.kill('SIGKILL'));
  assert.deepEqual(await exited, [null, 'SIGKILL']);
  await assert.rejects(readFile(verdict, 'utf8'), { code: 'ENOENT' }, 'the earlier verdict is gone');
});

test('compare-codex: a file the release\'s generator did not write is incomplete, and the message keeps the cause and the path', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cmg-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await surface(dir, '9.0.0', base()); await surface(dir, '9.1.0-src', base());
  const bin = join(dir, 'packages', 'standalone', 'releases', `9.1.0-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, 'codex'), `#!${process.execPath}
const { cpSync, rmSync, readFileSync } = process.getBuiltinModule('node:fs'); const { join } = process.getBuiltinModule('node:path');
const a = process.argv.slice(2), src = ${JSON.stringify(join(dir, '9.1.0-src'))};
if (a[0] === 'app-server') { const out = a[a.indexOf('--out') + 1]; cpSync(src, out, { recursive: true }); rmSync(join(out, 'codex_app_server_protocol.v2.schemas.json')); }
else if (a[0] === '--version') console.log('codex-cli 9.1.0');
else process.stdout.write(readFileSync(join(src, 'help.txt'), 'utf8'));
`);
  await chmod(join(bin, 'codex'), 0o755);
  let code = 0, out = '';
  try { out = execFileSync(process.execPath, [resolve('scripts/compare-codex.mjs'), '9.0.0', '9.1.0', '--verdict', join(dir, 'v.json')], { cwd: dir, encoding: 'utf8',
    env: { ...process.env, AGENT_LINK_SURFACES: dir, CODEX_PACKAGES: join(dir, 'packages') } }); }
  catch (e) { code = e.status; out = String(e.stdout); }
  assert.equal(code, 2, out);
  assert.match(out, /ERROR Codex 9\.1\.0: codex_app_server_protocol\.v2\.schemas\.json is unreadable: ENOENT: no such file or directory, open '[^']*codex_app_server_protocol\.v2\.schemas\.json'/);
  assert.equal(JSON.parse(await readFile(join(dir, 'v.json'), 'utf8')).verdict, 'incomplete');
});
