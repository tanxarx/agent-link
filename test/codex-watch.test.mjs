// Boundary owner: the watcher's decisions (what to qualify, when to admit, retry, wait for the owner, notify),
// with the real-binary checks replaced by scripted steps. scripts/watch-e2e.mjs runs the real steps.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, cp, mkdtemp, mkdir, rm, writeFile, symlink, readFile } from 'node:fs/promises';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const SURFACE_FILES = ['codex_app_server_protocol.v2.schemas.json', 'codex_app_server_protocol.schemas.json',
  'ClientRequest.json', 'ServerNotification.json', 'ServerRequest.json', 'help.txt', 'version.txt'];
import { watchOnce, watch, readStatus, baselineFor, NOTIFY_AFTER, MAX_REPAIRS, lock, defaultSteps } from '../dist/codex-watch.js';
import { readAdmitted } from '../dist/admitted.js';

/** The smallest surface the comparator can read as a baseline (definitions, method lists, a Commands: block, version). */
async function usableSurface(dir) {
  await mkdir(dir, { recursive: true });
  const methods = JSON.stringify({ oneOf: [{ properties: { method: { enum: ['initialize'] } } }] });
  for (const file of SURFACE_FILES) await writeFile(join(dir, file), file.endsWith('schemas.json') ? '{"definitions":{}}'
    : file.endsWith('.json') ? methods : file === 'help.txt' ? 'Usage: codex\n\nCommands:\n  resume  resume\n\n' : 'codex-cli 0.965.0\n');
}
async function fixture(t, { daemon = '0.965.0', standalone = '0.164.0' } = {}) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cw-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const packages = join(dir, 'packages'), state = join(dir, 'state');
  const install = async (kind, version) => {
    const release = join(packages, kind, 'releases', `${version}-aarch64-apple-darwin`);
    await mkdir(join(release, 'bin'), { recursive: true }); await writeFile(join(release, 'bin', 'codex'), '');
    await rm(join(packages, kind, 'current'), { force: true }); await symlink(release, join(packages, kind, 'current'));
  };
  await install('app-server-daemon', daemon); await install('standalone', standalone);
  // A complete surface, as a passing comparison yields one: admission requires it.
  const surface = join(dir, 'surface'); await mkdir(surface);
  await usableSurface(surface);
  const f = { dir, packages, state, install, notes: [], ran: [], live: 'fail', compare: 'pass' };
  const steps = [
    { name: 'compare', run: async c => { f.ran.push(['compare', c.version]); return f.compare === 'differs' ? { ok: false, differs: true, detail: 'differs from 0.164.0:\nFAIL Thread changed', surface: f.noSurface ? undefined : surface } : { ok: true, detail: 'unchanged', surface }; } },
    { name: 'lifecycle', run: async c => { f.ran.push(['lifecycle', c.version]); if (f.slow) await sleep(f.slow); return f.live === 'pass' ? { ok: true, detail: 'live passed' } : { ok: false, detail: 'superset unavailable' }; } },
  ];
  f.steps = steps;
  f.once = (extra = {}) => watchOnce({ state, packages, root: process.cwd(), steps, settleMs: 0, notify: (title, body) => { f.notes.push(title); }, ...extra });
  return f;
}

test('watcher: transient failures retry, notify once on the 3rd, then a passing run admits', async t => {
  const f = await fixture(t);
  for (let n = 1; n <= NOTIFY_AFTER + 1; n++) {
    await f.once();
    const s = readStatus(f.state)['0.965.0'];
    assert.equal(s.state, 'retrying'); assert.equal(s.failures, n); assert.match(s.reason, /^lifecycle: superset unavailable/);
    assert.deepEqual(readAdmitted(join(f.state, 'codex-admitted.json')), []);
    assert.deepEqual(f.notes, n < NOTIFY_AFTER ? [] : ['Codex 0.965.0 checks keep failing'], `after run ${n}`);
  }
  // The standalone 0.164.0 is admitted by the built-in range and is never qualified.
  assert.ok(f.ran.every(([, v]) => v === '0.965.0'));
  f.live = 'pass'; await f.once();
  const s = readStatus(f.state)['0.965.0'];
  assert.equal(s.state, 'admitted'); assert.equal(s.attempts, NOTIFY_AFTER + 2);
  const admitted = readAdmitted(join(f.state, 'codex-admitted.json'));
  assert.deepEqual(admitted.map(a => a.version), ['0.965.0']); assert.ok(existsSync(admitted[0].evidence));
  assert.deepEqual(f.notes, ['Codex 0.965.0 checks keep failing', 'Codex 0.965.0 admitted']);
  // Unchanged install: a no-op run.
  const ran = f.ran.length; await f.once();
  assert.equal(f.ran.length, ran); assert.equal(f.notes.length, 2);
});

test('watcher: a protocol difference waits for the owner, notifies once, and is not re-run until reset', async t => {
  const f = await fixture(t); f.compare = 'differs';
  await f.once();
  const s = readStatus(f.state)['0.965.0'];
  assert.equal(s.state, 'needs-owner'); assert.match(s.reason, /FAIL Thread changed/);
  assert.deepEqual(f.ran, [['compare', '0.965.0']], 'live checks never run after a difference');
  assert.deepEqual(f.notes, ['Codex 0.965.0 needs your review']);
  await f.once(); await f.once({ force: '0.965.0' });
  assert.deepEqual(f.ran, [['compare', '0.965.0']]); assert.equal(f.notes.length, 1);
  assert.deepEqual(readAdmitted(join(f.state, 'codex-admitted.json')), []);
  // A newer release is qualified independently.
  await f.install('app-server-daemon', '0.965.1'); f.compare = 'pass'; f.live = 'pass';
  await f.once();
  assert.deepEqual(readAdmitted(join(f.state, 'codex-admitted.json')).map(a => a.version), ['0.965.1']);
  assert.equal(readStatus(f.state)['0.965.0'].state, 'needs-owner');
});

test('watcher: runs never overlap, and a lock left by a dead process is taken over', async t => {
  const f = await fixture(t); f.live = 'pass'; f.slow = 300;
  await Promise.all([f.once(), f.once()]);
  assert.deepEqual(f.ran.filter(([s]) => s === 'compare').length, 1);
  assert.deepEqual(readdirSync(join(f.state, 'codex-watch.claims')), []);
  await f.install('app-server-daemon', '0.966.0');
  await writeFile(join(f.state, 'codex-watch.claims', '999999.dead'), ''); f.slow = 0;
  await f.once();
  assert.equal(readStatus(f.state)['0.966.0'].state, 'admitted');
});

test('watcher: a missing binary is retried, not admitted', async t => {
  const f = await fixture(t); f.live = 'pass';
  await rm(join(f.packages, 'app-server-daemon', 'releases', '0.965.0-aarch64-apple-darwin', 'bin', 'codex'));
  await f.once();
  assert.equal(readStatus(f.state)['0.965.0'].state, 'retrying'); assert.deepEqual(f.ran, []);
});

test('watcher: the baseline is the newest admitted release below the candidate', () => {
  assert.equal(baselineFor('0.965.0', ['0.154.0', '0.163.0', '0.164.0', '0.965.0'], []), '0.164.0');
  assert.equal(baselineFor('0.966.0', ['0.164.0', '0.965.0'], [{ version: '0.965.0' }]), '0.965.0');
  assert.equal(baselineFor('0.966.0', ['0.164.0', '0.965.0'], []), '0.164.0', 'an unadmitted release is never a baseline');
  assert.equal(baselineFor('0.154.0', ['0.154.0', '0.163.0', '0.164.0'], []), '0.164.0', 'older candidate: newest admitted');
  assert.equal(baselineFor('0.965.0', ['0.161.0'], []), undefined);
});

test('watcher lock: live claims block, dead ones are cleared, and racing processes never overlap', async t => {
  const f = await fixture(t); await mkdir(f.state, { recursive: true });
  const claims = join(f.state, 'codex-watch.claims');
  const holder = spawn('sleep', ['30']); t.after(() => holder.kill());
  await mkdir(claims, { recursive: true }); await writeFile(join(claims, `${holder.pid}.other`), '');
  assert.equal(lock(f.state), undefined, 'a live claim blocks');
  assert.deepEqual(readdirSync(claims), [`${holder.pid}.other`], 'the blocked run withdrew its own claim');
  holder.kill(); await new Promise(r => holder.once('exit', r));
  await writeFile(join(claims, '999999.dead'), '');
  const unlock = lock(f.state); assert.ok(unlock, 'dead claims never block');
  assert.equal(readdirSync(claims).length, 1, 'dead claims were removed');
  assert.equal(lock(f.state), undefined, 'a held lock blocks a second run in the same process');
  unlock(); assert.deepEqual(readdirSync(claims), []);
  // Eight processes start together; each holds what it gets for 200 ms. Never two at once.
  for (let round = 0; round < 3; round++) {
    // Release every contender together after all have loaded, even on a busy runner.
    const child = `import { lock } from ${JSON.stringify(resolve('dist/codex-watch.js'))};
      import { once } from 'node:events';
      import { setTimeout as sleep } from 'node:timers/promises';
      const go = once(process, 'message'); process.send('ready'); await go;
      const unlock = lock(${JSON.stringify(f.state)}); const start = Date.now();
      if (unlock) { await sleep(200); unlock(); }
      console.log(JSON.stringify(unlock ? [start, Date.now()] : null));`;
    const ready = [];
    const results = await Promise.all(Array.from({ length: 8 }, () => new Promise((ok, fail) => {
      const p = spawn(process.execPath, ['--input-type=module', '-e', child],
        { stdio: ['ignore', 'pipe', 'inherit', 'ipc'], timeout: 15_000 });
      t.after(() => p.kill());
      p.once('error', fail);
      p.once('message', () => { if (ready.push(p) === 8) for (const racer of ready) racer.send('go'); });
      let out = '';
      p.stdout.on('data', d => { out += d; }); p.on('close', code => code === 0 ? ok(JSON.parse(out)) : fail(new Error(`exit ${code}`)));
    })));
    const holds = results.filter(Boolean).sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < holds.length; i++) assert.ok(holds[i][0] >= holds[i - 1][1], `overlapping holds: ${JSON.stringify(holds)}`);
    assert.deepEqual(readdirSync(claims), [], 'no claims left');
  }
  assert.ok(lock(f.state), 'free again after the races');
});

test('watcher: a comparison that crashes is retried, not sent to the owner', async t => {
  const f = await fixture(t);
  const root = join(f.dir, 'root'); await mkdir(join(root, 'scripts'), { recursive: true });
  const compare = defaultSteps.find(s => s.name === 'compare');
  const ctx = { state: f.state, root, packages: f.packages, baseline: '0.164.0', runDir: f.dir };
  const c = { version: '0.965.0', binary: '', daemon: true };
  await writeFile(join(root, 'scripts', 'compare-codex.mjs'), "throw new Error('schema generation crashed')");
  let r = await compare.run(c, ctx); assert.equal(r.ok, false); assert.notEqual(r.differs, true);
  // The comparator's contract is its verdict file (passed as --verdict); this fake writes a completed difference.
  await writeFile(join(root, 'scripts', 'compare-codex.mjs'), `const a = process.argv.slice(2), file = a[a.indexOf('--verdict') + 1];
    process.getBuiltinModule('node:fs').writeFileSync(file, JSON.stringify({ format: 1, baseline: a[0], candidate: a[1], verdict: 'different', failures: ['Thread changed'], notes: [], surface: null }));
    console.log('FAIL Thread changed'); console.log('RESULT: differs'); process.exit(1)`);
  r = await compare.run(c, ctx); assert.equal(r.differs, true); assert.match(r.detail, /^differs from 0\.164\.0: Thread changed/);
});

// Build 2: the watcher decides from the comparator's verdict file, never its output, and admits only with a complete
// surface it has saved. These run watchOnce with ONLY the `compare` step (from defaultSteps); `steady`, `lifecycle` and
// `resume-fork` open real TUIs on the owner's screen and must never run from the test suite.
const compareStep = defaultSteps.find(s => s.name === 'compare');
/** A stand-in comparator at <root>/scripts/compare-codex.mjs: prints `output`; writes to its --verdict path a format-1
 * verdict for the argv baseline and candidate with `verdict`'s fields over it (no file when `verdict` is undefined, the
 * `raw` text when given); waits `sleep` ms; exits `code`. */
async function fakeComparator(f, { code = 0, verdict, output = '', sleep: wait = 0, raw }) {
  const root = join(f.dir, `root-${Math.random().toString(36).slice(2)}`); await mkdir(join(root, 'scripts'), { recursive: true });
  await writeFile(join(root, 'scripts', 'compare-codex.mjs'), `const a = process.argv.slice(2), file = a[a.indexOf('--verdict') + 1];
    const fs = process.getBuiltinModule('node:fs'), over = ${JSON.stringify(verdict ?? null)}, raw = ${JSON.stringify(raw ?? null)};
    if (raw !== null) fs.writeFileSync(file, raw);
    else if (over) fs.writeFileSync(file, JSON.stringify({ format: 1, baseline: a[0], candidate: a[1], verdict: 'compatible', failures: [], notes: [], surface: null, ...over }));
    process.stdout.write(${JSON.stringify(output)});
    setTimeout(() => process.exit(${code}), ${wait});`);
  return root;
}
async function onlyCompare(f, root, extra = {}) {
  await f.once({ root, steps: [compareStep], baseline: '0.164.0', ...extra });
  return { status: readStatus(f.state)['0.965.0'], admitted: readAdmitted(join(f.state, 'codex-admitted.json')).map(a => a.version) };
}

test('watcher: exit 0 without a verdict, or with a verdict but no usable surface, retries and admits nothing', async t => {
  const f = await fixture(t);
  const partial = join(f.dir, 'partial'); await mkdir(partial);
  await writeFile(join(partial, 'help.txt'), 'Commands:\n'); // six files missing
  const shapeless = join(f.dir, 'shapeless'); await mkdir(shapeless); // all seven files, none shaped as the comparator reads them
  for (const file of SURFACE_FILES) await writeFile(join(shapeless, file), file.endsWith('.json') ? '{}' : 'text\n');
  const badUnion = join(f.dir, 'bad-union'); await usableSurface(badUnion); // readable, but ThreadItem is no union of typed variants
  await writeFile(join(badUnion, 'codex_app_server_protocol.v2.schemas.json'), JSON.stringify({ definitions: { ThreadItem: { oneOf: [{}] } } }));
  for (const [name, options] of [
    ['no verdict', { code: 0, output: 'RESULT: relied-upon surface unchanged\nSURFACE /somewhere\n' }],
    ['no surface', { code: 0, verdict: {} }],
    ['incomplete surface', { code: 0, verdict: { surface: partial } }],
    ['surface the comparator cannot read', { code: 0, verdict: { surface: shapeless } }],
    ['surface with a union the rules cannot read', { code: 0, verdict: { surface: badUnion } }],
  ]) {
    const { status, admitted } = await onlyCompare(f, await fakeComparator(f, options));
    assert.equal(status.state, 'retrying', name); assert.deepEqual(admitted, [], name);
    assert.match(status.reason, name === 'no verdict' ? /^compare: comparison gave no readable verdict/ : /^compare: comparison verdict has no complete surface/, `${name}: ${status.reason}`);
  }
  assert.deepEqual(f.notes, ['Codex 0.965.0 checks keep failing'], 'only the third retry notifies');
});

test('watcher: a malformed verdict, one for another comparison, one the exit code contradicts, or a timeout retries', async t => {
  const f = await fixture(t);
  const cases = [
    ['malformed', { code: 0, raw: '{ "format": 1, "verdict": "compat' }],
    ['other candidate', { code: 0, verdict: { candidate: '0.966.0', surface: '$SURFACE' } }],
    ['other baseline', { code: 0, verdict: { baseline: '0.150.0', surface: '$SURFACE' } }],
    ['other format', { code: 0, verdict: { format: 2, surface: '$SURFACE' } }],
    ['different but exit 0', { code: 0, verdict: { verdict: 'different', failures: ['Thread changed'] } }],
    ['compatible but exit 1', { code: 1, verdict: { surface: '$SURFACE' } }],
    ['different without failures', { code: 1, verdict: { verdict: 'different', failures: [] } }],
    ['incomplete', { code: 2, verdict: { verdict: 'incomplete', failures: ['no binary'] } }],
    ['compatible listing a failure', { code: 0, verdict: { failures: ['Thread changed'], surface: '$SURFACE' } }],
  ];
  for (const [name, options] of cases) {
    // Otherwise valid: a complete surface, so only the named defect stands between it and admission.
    if (options.verdict?.surface === '$SURFACE') options.verdict.surface = join(f.dir, 'surface');
    const { status, admitted } = await onlyCompare(f, await fakeComparator(f, options));
    assert.equal(status.state, 'retrying', name); assert.deepEqual(admitted, [], name);
    if (name !== 'malformed') assert.doesNotMatch(status.reason, /no readable verdict/, `${name} was read: ${status.reason}`);
  }
  const slow = await fakeComparator(f, { code: 0, verdict: { surface: join(f.dir, 'surface') }, sleep: 5000 });
  const { status } = await onlyCompare(f, slow, { timeouts: { compare: 500 } });
  assert.equal(status.state, 'retrying'); assert.match(status.reason, /timed out/);
  // The same comparator with a valid verdict, in time, admits: each case above failed for its defect alone.
  assert.equal((await onlyCompare(f, await fakeComparator(f, { code: 0, verdict: { surface: join(f.dir, 'surface') } }))).status.state, 'admitted');
});

test('watcher: the old stdout contract (FAIL lines and RESULT: differs, exit 1) without a verdict retries, not needs-owner', async t => {
  const f = await fixture(t);
  const { status } = await onlyCompare(f, await fakeComparator(f, { code: 1, output: 'FAIL Thread changed\nRESULT: differs\n' }));
  assert.equal(status.state, 'retrying'); assert.deepEqual(f.notes, []);
});

test('watcher: more than 64 KB of comparator output still admits with the verdict surface saved', async t => {
  const f = await fixture(t);
  const source = join(f.dir, 'surface'); // the fixture's complete surface
  const root = await fakeComparator(f, { code: 0, output: 'x'.repeat(100 * 1024) + '\n', verdict: { surface: source } });
  const { status, admitted } = await onlyCompare(f, root);
  assert.equal(status.state, 'admitted', status.reason); assert.deepEqual(admitted, ['0.965.0']);
  for (const file of SURFACE_FILES) assert.ok(existsSync(join(f.state, 'codex-surface', '0.965.0', file)), `${file} saved`);
  assert.ok(existsSync(join(status.evidence, 'surface', 'version.txt')), 'the run kept its own copy');
});

test('watcher: steps that all pass but yield no surface end as retrying and admit nothing', async t => {
  const f = await fixture(t);
  await f.once({ steps: [{ name: 'compare', run: async () => ({ ok: true, detail: 'unchanged' }) }] });
  const s = readStatus(f.state)['0.965.0'];
  assert.equal(s.state, 'retrying'); assert.match(s.reason, /^surface: no complete surface/);
  assert.deepEqual(readAdmitted(join(f.state, 'codex-admitted.json')), []);
});

// The real scripts/compare-codex.mjs as the watcher's supervised child, on synthetic surfaces: the baseline saved,
// the candidate served by a stub `codex` binary. Only the `compare` step runs (see above).
const relied = ['Thread', 'ThreadStatus', 'ThreadSource', 'ThreadStartResponse', 'ThreadResumeResponse', 'ThreadForkResponse',
  'ThreadReadParams', 'TurnStartParams', 'TurnStartResponse', 'Turn', 'TurnStatus', 'TurnStartedNotification',
  'TurnCompletedNotification', 'ThreadStatusChangedNotification', 'ItemCompletedNotification', 'MessagePhase',
  'ThreadUnsubscribeParams', 'TurnSteerParams', 'TurnSteerResponse', 'TurnInterruptParams'];
async function syntheticSurface(dir, version, drop = []) {
  await mkdir(dir, { recursive: true });
  const variant = (type, props) => ({ type: 'object', properties: { type: { type: 'string', enum: [type] }, ...props } });
  const v2 = { UserInput: { oneOf: [variant('text', { text: { type: 'string' } })] }, ThreadItem: { oneOf: [variant('agentMessage', { text: { type: 'string' } })] },
    ThreadReadResponse: { properties: { thread: { $ref: '#/definitions/Thread' } }, required: ['thread'] } };
  for (const k of relied) v2[k] = { type: 'object', properties: { id: { type: 'string' } } };
  for (const k of drop) delete v2[k];
  const methods = ms => JSON.stringify({ oneOf: ms.map(m => ({ properties: { method: { enum: [m] } } })) });
  await writeFile(join(dir, 'codex_app_server_protocol.v2.schemas.json'), JSON.stringify({ definitions: v2 }));
  await writeFile(join(dir, 'codex_app_server_protocol.schemas.json'), JSON.stringify({ definitions: { InitializeParams: {}, InitializeResponse: {} } }));
  await writeFile(join(dir, 'ClientRequest.json'), methods(['initialize', 'thread/start', 'thread/resume', 'thread/fork', 'thread/read', 'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt']));
  await writeFile(join(dir, 'ServerNotification.json'), methods(['turn/started', 'turn/completed', 'thread/status/changed', 'item/completed']));
  await writeFile(join(dir, 'ServerRequest.json'), methods(['item/tool/requestUserInput']));
  await writeFile(join(dir, 'help.txt'), 'Usage: codex\n\nCommands:\n  resume  resume\n  fork  fork\n\nOptions:\n');
  await writeFile(join(dir, 'version.txt'), `codex-cli ${version}`);
}
async function realComparator(t, drop) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/cwr-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const state = join(dir, 'state'), packages = join(dir, 'packages'), source = join(dir, 'source-9.9.0');
  await syntheticSurface(join(state, 'codex-surface', '9.8.0'), '9.8.0');
  await syntheticSurface(source, '9.9.0', drop);
  const release = join(packages, 'app-server-daemon', 'releases', `9.9.0-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`);
  await mkdir(join(release, 'bin'), { recursive: true });
  await writeFile(join(release, 'bin', 'codex'), `#!${process.execPath}
const { cpSync, readFileSync } = process.getBuiltinModule('node:fs'); const { join } = process.getBuiltinModule('node:path');
const a = process.argv.slice(2), src = ${JSON.stringify(source)};
if (a[0] === 'app-server') cpSync(src, a[a.indexOf('--out') + 1], { recursive: true });
else if (a[0] === '--version') console.log('codex-cli 9.9.0');
else process.stdout.write(readFileSync(join(src, 'help.txt'), 'utf8'));
`);
  await chmod(join(release, 'bin', 'codex'), 0o755);
  await symlink(release, join(packages, 'app-server-daemon', 'current'));
  const notes = [];
  await watchOnce({ state, packages, root: process.cwd(), steps: [compareStep], baseline: '9.8.0', settleMs: 0, notify: title => { notes.push(title); } });
  return { state, notes, status: readStatus(state)['9.9.0'], admitted: readAdmitted(join(state, 'codex-admitted.json')).map(a => a.version) };
}

test('watcher: the real comparator as a supervised child admits an unchanged release and saves its surface', async t => {
  const r = await realComparator(t, []);
  assert.equal(r.status.state, 'admitted', r.status.reason); assert.deepEqual(r.admitted, ['9.9.0']);
  for (const file of SURFACE_FILES) assert.ok(existsSync(join(r.state, 'codex-surface', '9.9.0', file)), `${file} saved`);
  const verdict = JSON.parse(await readFile(join(r.status.evidence, 'compare-verdict.json'), 'utf8'));
  assert.equal(verdict.verdict, 'compatible'); assert.equal(verdict.candidate, '9.9.0');
});

test('watcher: the real comparator reports a release without Thread as a difference naming it; the watcher records needs-owner', async t => {
  const r = await realComparator(t, ['Thread']);
  assert.equal(r.status.state, 'needs-owner', r.status.reason); assert.match(r.status.reason, /Thread absent in 9\.9\.0/);
  assert.deepEqual(r.admitted, []); assert.deepEqual(r.notes, ['Codex 9.9.0 needs your review']);
});

test('watcher: a surface that cannot be saved ends as retrying with its status written', async t => {
  const f = await fixture(t); f.live = 'pass';
  await mkdir(f.state, { recursive: true }); await writeFile(join(f.state, 'codex-surface'), 'not a directory');
  await f.once();
  const s = readStatus(f.state)['0.965.0'];
  assert.equal(s.state, 'retrying'); assert.match(s.reason, /^surface: surface could not be saved/);
  assert.deepEqual(readAdmitted(join(f.state, 'codex-admitted.json')), []);
});

test('watcher: surface copies hold the files, not links: changing the comparator\'s source later changes neither copy', async t => {
  const f = await fixture(t);
  const source = join(f.dir, 'linked'); await usableSurface(source);
  const real = join(f.dir, 'help-real.txt');
  await writeFile(real, 'Usage: codex\n\nCommands:\n  resume  resume\n\n'); await rm(join(source, 'help.txt')); await symlink(real, join(source, 'help.txt'));
  const { status, admitted } = await onlyCompare(f, await fakeComparator(f, { code: 0, verdict: { surface: source } }));
  assert.equal(status.state, 'admitted', status.reason); assert.deepEqual(admitted, ['0.965.0']);
  await rm(real);
  for (const copy of [join(f.state, 'codex-surface', '0.965.0'), join(status.evidence, 'surface')]) {
    assert.equal(lstatSync(join(copy, 'help.txt')).isSymbolicLink(), false, copy);
    assert.match(readFileSync(join(copy, 'help.txt'), 'utf8'), /Commands:/, copy);
  }
});

// The repair itself is test/codex-repair.test.mjs; here: when it starts, how often, and what each outcome leads to.
function withRepairs(f, ...outcomes) {
  f.repairs = []; f.deploys = [];
  const next = () => outcomes.shift() ?? { result: 'failed', detail: 'unexpected call' };
  return { repairer: { repair: async q => { f.repairs.push(q); f.during = readStatus(f.state)[q.version]; return next(); }, deploy: async (d, pin) => { f.deploys.push([d, pin]); return next(); } } };
}
const admittedNow = f => readAdmitted(join(f.state, 'codex-admitted.json')).map(a => a.version);

test('watcher repair: a protocol difference is repaired at once; a deployed repair admits the release', async t => {
  const f = await fixture(t); f.compare = 'differs';
  const o = withRepairs(f, { result: 'deployed', detail: 'deployed; 3 sessions came back', pr: 'https://x/pull/9' });
  await f.once(o);
  assert.equal(f.repairs.length, 1); assert.equal(f.repairs[0].kind, 'differs'); assert.match(f.repairs[0].reason, /FAIL Thread changed/); assert.ok(existsSync(f.repairs[0].evidence));
  assert.equal(f.during.repairs, 1, 'counted before it starts, so a crash cannot repeat it for ever');
  assert.deepEqual(admittedNow(f), ['0.965.0']); const s = readStatus(f.state)['0.965.0'];
  assert.equal(s.state, 'admitted'); assert.equal(s.repair.pr, 'https://x/pull/9'); assert.deepEqual(f.notes, ['Codex 0.965.0 repaired']);
  await f.once(o); assert.equal(f.repairs.length, 1);
});

test('watcher repair: a live check failing three times is repaired, not before; a failed repair is not repeated until reset', async t => {
  const f = await fixture(t), o = withRepairs(f, { result: 'failed', detail: 'the reviewer blocked it', worktree: '.build/r1650' });
  await f.once(o); await f.once(o); assert.equal(f.repairs.length, 0);
  await f.once(o); assert.equal(f.repairs.length, 1); assert.equal(f.repairs[0].kind, 'failing'); assert.match(f.repairs[0].reason, /^lifecycle: superset unavailable/);
  assert.deepEqual(admittedNow(f), []); assert.deepEqual(f.notes, ['Codex 0.965.0 needs you']);
  await f.once(o); await f.once(o); assert.equal(f.repairs.length, 1, 'no second repair'); assert.equal(f.notes.length, 1);
  // A live check that recovers by itself still admits.
  f.live = 'pass'; await f.once(o); assert.deepEqual(admittedNow(f), ['0.965.0']);
});

test('watcher repair: a failed or undone repair of a difference waits for the owner', async t => {
  for (const [result, note] of [['failed', /could not be repaired/], ['rolled-back', /merged but undone/]]) {
    const f = await fixture(t); f.compare = 'differs'; const bodies = [];
    const o = { ...withRepairs(f, { result, detail: 'why' }), notify: (title, body) => { bodies.push(body); } };
    await f.once(o); await f.once(o);
    assert.equal(readStatus(f.state)['0.965.0'].state, 'needs-owner'); assert.equal(f.repairs.length, 1); assert.deepEqual(admittedNow(f), []);
    assert.equal(bodies.length, 1); assert.match(bodies[0], note);
  }
});

test('watcher repair: a repair that could not run is tried again, a bounded number of times', async t => {
  const f = await fixture(t); f.compare = 'differs';
  const o = withRepairs(f, ...Array.from({ length: 9 }, () => ({ result: 'environment', detail: 'usage limit' })));
  for (let i = 0; i < MAX_REPAIRS + 2; i++) await f.once(o);
  assert.equal(f.repairs.length, MAX_REPAIRS); assert.equal(readStatus(f.state)['0.965.0'].state, 'needs-owner'); assert.deepEqual(f.notes, ['Codex 0.965.0 needs you']);
});

// The program itself, as launchd runs it, in a scratch checkout whose comparison always finds a difference.
test('watcher repair: the program starts one only when the owner turned repairs on', async t => {
  const f = await fixture(t), root = join(f.dir, 'root'), surface = join(f.dir, 'surface');
  await mkdir(join(root, 'scripts'), { recursive: true }); await mkdir(join(root, '.git')); await cp('dist', join(root, 'dist'), { recursive: true }); await cp('package.json', join(root, 'package.json')); await symlink(resolve('node_modules'), join(root, 'node_modules'));
  await writeFile(join(root, 'scripts/compare-codex.mjs'), `import { writeFileSync } from 'node:fs'; const a = process.argv; writeFileSync(a[a.indexOf('--verdict') + 1], JSON.stringify({ format: 1, baseline: a[2], candidate: a[3], verdict: 'different', failures: ['Thread changed'], surface: ${JSON.stringify(surface)} })); process.exit(1);`);
  const run = async (name, config) => {
    const state = join(f.dir, name), notes = join(f.dir, `${name}.notes`); await mkdir(state, { mode: 0o700 }); if (config !== undefined) await writeFile(join(state, 'config.json'), config);
    const child = spawn(process.execPath, [join(root, 'dist/codex-watch.js')], { cwd: root, stdio: 'ignore', env: { ...process.env, AGENT_LINK_STATE: state, CODEX_PACKAGES: f.packages, AGENT_LINK_NOTIFY: notes, AGENT_LINK_SETTLE_MS: '0', GIT_CEILING_DIRECTORIES: f.dir } });
    await new Promise(r => child.on('close', r)); const s = readStatus(state)['0.965.0'];
    return [s.state, s.repairs ?? 0, existsSync(notes) && /needs your review/.test(readFileSync(notes, 'utf8'))];
  };
  const [none, no, broken, nothing, text, yes] = await Promise.all([run('none'), run('no', '{"codexRepair":false}'), run('broken', '{'), run('null', 'null'), run('text', '{"codexRepair":"true"}'), run('yes', '{"codexRepair":true}')]);
  for (const r of [none, no, broken, nothing, text]) assert.deepEqual(r, ['needs-owner', 0, true]);
  assert.deepEqual(yes, ['retrying', 1, false], 'started, and stopped at once: the scratch folder is no git checkout');
});

test('watcher repair: a merged repair only deploys on later runs', async t => {
  const f = await fixture(t); f.compare = 'differs';
  const o = withRepairs(f, { result: 'merged', detail: 'not deployed yet: 1 Codex session(s) still working', pr: 'https://x/pull/9', commit: 'abc' }, { result: 'merged', detail: 'still working', commit: 'abc' }, { result: 'deployed', detail: 'ok' });
  await f.once(o); assert.equal(readStatus(f.state)['0.965.0'].state, 'merged'); assert.deepEqual(admittedNow(f), [], 'the old build cannot serve it');
  await usableSurface(join(readStatus(f.state)['0.965.0'].evidence, 'surface')); // where the real comparison keeps it
  await f.once(o); await f.once(o);
  assert.equal(f.repairs.length, 1); assert.deepEqual(f.deploys.map(d => d[1].commit), ['abc', 'abc'], 'only the commit that was proven'); assert.equal(f.ran.length, 1, 'not qualified again');
  assert.deepEqual(admittedNow(f), ['0.965.0']); assert.equal(readStatus(f.state)['0.965.0'].repair.pr, 'https://x/pull/9');
  assert.deepEqual(f.notes, ['Codex 0.965.0 fix is merged', 'Codex 0.965.0 repaired']);
});

test('watcher repair: failed live checks are retried soon until they pass or are repaired, then it stops', async t => {
  const f = await fixture(t); const o = withRepairs(f, { result: 'failed', detail: 'no fix' });
  const all = extra => watch({ state: f.state, packages: f.packages, root: process.cwd(), settleMs: 0, notify: title => { f.notes.push(title); }, ...extra }, 5);
  const surface = join(f.dir, 'surface'), steps = [{ name: 'lifecycle', run: async () => { f.ran.push('run'); return { ok: false, detail: 'down', surface }; } }];
  await all({ steps, ...o }); assert.equal(f.ran.length, NOTIFY_AFTER); assert.equal(f.repairs.length, 1);
  await all({ steps, ...o }); assert.equal(f.ran.length, NOTIFY_AFTER + 1, 'one attempt per scheduled run afterwards'); assert.equal(f.repairs.length, 1);
});

test('watcher repair: without a complete surface nothing is repaired or admitted', async t => {
  const f = await fixture(t), o = withRepairs(f, { result: 'deployed', detail: 'ok' });
  const steps = [{ name: 'compare', run: async () => ({ ok: false, detail: 'comparison gave no readable verdict' }) }];
  for (let i = 0; i < NOTIFY_AFTER + 1; i++) await f.once({ ...o, steps });
  assert.equal(f.repairs.length, 0); assert.deepEqual(admittedNow(f), []); assert.equal(readStatus(f.state)['0.965.0'].state, 'retrying');
  assert.deepEqual(f.notes, ['Codex 0.965.0 checks keep failing']);
  const g = await fixture(t); g.compare = 'differs'; g.noSurface = true; const p = withRepairs(g);
  await g.once(p); assert.equal(g.repairs.length, 0); assert.equal(readStatus(g.state)['0.965.0'].state, 'needs-owner');
});

test('watcher repair: a merged repair that a person deployed is admitted with its surface', async t => {
  // The deployed build admits the release itself: 0.173.0 is built in.
  const f = await fixture(t, { daemon: '0.173.0', standalone: '0.173.0' }), evidence = join(f.state, 'run'); await usableSurface(join(evidence, 'surface'));
  await writeFile(join(f.state, 'codex-watch.json'), JSON.stringify({ versions: { '0.173.0': { ...PENDING, evidence } } }));
  await f.once(withRepairs(f)); assert.equal(f.repairs.length, 0); assert.equal(f.deploys.length, 0);
  assert.equal(readStatus(f.state)['0.173.0'].state, 'admitted'); assert.ok(existsSync(join(f.state, 'codex-surface', '0.173.0', 'version.txt')));
});
const PENDING = { state: 'merged', failures: 0, attempts: 1, last_run: 'x', reason: 'by hand', repairs: 1, repair: { result: 'merged', detail: 'x', commit: 'abc', hold: 'by hand' } };

test('watcher repair: neither a run for another release nor the allowlist passes a merged repair off as deployed', async t => {
  const f = await fixture(t), evidence = join(f.state, 'run'); await usableSurface(join(evidence, 'surface'));
  await writeFile(join(f.state, 'codex-watch.json'), JSON.stringify({ versions: { '0.965.0': { ...PENDING, evidence } } }));
  const o = withRepairs(f, { result: 'merged', detail: 'still working', commit: 'abc' });
  await f.once({ ...o, force: '0.164.0' });
  assert.equal(readStatus(f.state)['0.965.0'].state, 'merged'); assert.equal(admittedNow(f).includes('0.965.0'), false); assert.equal(f.notes.includes('Codex 0.965.0 repaired'), false); assert.equal(f.deploys.length, 0);
  // Checked by hand, it still only waits for its deploy: nothing is qualified, repaired again or forgotten.
  const ran = f.ran.length; await f.once({ force: '0.965.0' }); assert.equal(f.ran.length, ran); assert.equal(readStatus(f.state)['0.965.0'].state, 'merged'); assert.equal(readStatus(f.state)['0.965.0'].repair.commit, 'abc');
  await writeFile(join(f.state, 'codex-admitted.json'), JSON.stringify({ versions: [{ version: '0.965.0', admitted_at: 'x', evidence: 'by hand' }] }));
  await f.once(o); assert.equal(readStatus(f.state)['0.965.0'].state, 'merged'); assert.equal(f.deploys.length, 1, 'its deploy is still tried');
});

test('watcher repair: a deployed repair is recorded as admitted only with its surface, on a later run if need be', async t => {
  const f = await fixture(t); f.compare = 'differs'; const o = withRepairs(f, { result: 'deployed', detail: 'ok', commit: 'abc' });
  await mkdir(f.state, { recursive: true }); await writeFile(join(f.state, 'codex-surface'), 'in the way');
  await watch({ state: f.state, packages: f.packages, root: process.cwd(), settleMs: 0, notify: title => { f.notes.push(title); }, steps: f.steps, ...o }, 5);
  assert.equal(readStatus(f.state)['0.965.0'].state, 'merged'); assert.match(readStatus(f.state)['0.965.0'].reason, /not recorded as admitted: surface could not be saved/);
  assert.deepEqual(admittedNow(f), []); assert.deepEqual(f.notes, ['Codex 0.965.0 repaired']); assert.equal(f.ran.length, 1, 'not judged again by the process that still runs the old build');
  // The build that runs next does not admit the release: someone put an older one back. It is not admitted, nor deployed again.
  await f.once(o); assert.equal(readStatus(f.state)['0.965.0'].state, 'needs-owner'); assert.deepEqual(admittedNow(f), []); assert.equal(f.deploys.length, 0); assert.equal(f.repairs.length, 1);
  // The deployed build does admit it (0.173.0 is built in): recorded as soon as the surface can be saved, without another word.
  const g = await fixture(t, { daemon: '0.173.0', standalone: '0.173.0' }), evidence = join(g.state, 'run'), p = withRepairs(g); await usableSurface(join(evidence, 'surface'));
  await writeFile(join(g.state, 'codex-watch.json'), JSON.stringify({ versions: { '0.173.0': { ...PENDING, repair: { result: 'deployed', detail: 'ok', commit: 'abc' }, evidence } } })); await writeFile(join(g.state, 'codex-surface'), 'in the way');
  await g.once(p); assert.equal(readStatus(g.state)['0.173.0'].state, 'merged'); assert.deepEqual(admittedNow(g), []);
  await rm(join(g.state, 'codex-surface')); await g.once(p); assert.equal(readStatus(g.state)['0.173.0'].state, 'admitted'); assert.deepEqual(admittedNow(g), ['0.173.0']);
  assert.equal(g.deploys.length, 0); assert.deepEqual(g.notes, []);
});

test('watcher repair: a release that is deployed but not recorded does not hold up the retries of another one', async t => {
  const f = await fixture(t, { daemon: '0.966.0', standalone: '0.965.0' }), o = withRepairs(f, { result: 'deployed', detail: 'ok', commit: 'abc' }, { result: 'failed', detail: 'no fix' });
  await mkdir(f.state, { recursive: true }); await writeFile(join(f.state, 'codex-surface'), 'in the way'); const surface = join(f.dir, 'surface'), ran = [];
  const steps = [{ name: 'lifecycle', run: async c => { ran.push(c.version); return c.version === '0.965.0' ? { ok: false, differs: true, detail: 'differs', surface } : { ok: false, detail: 'down', surface }; } }];
  await watch({ state: f.state, packages: f.packages, root: process.cwd(), settleMs: 0, notify: title => { f.notes.push(title); }, steps, ...o }, 5);
  assert.deepEqual(f.repairs.map(r => r.version).sort(), ['0.965.0', '0.966.0']); assert.equal(ran.filter(v => v === '0.966.0').length, NOTIFY_AFTER); assert.equal(ran.filter(v => v === '0.965.0').length, 1);
  assert.equal(readStatus(f.state)['0.965.0'].state, 'merged');
});

test('watcher repair: neither a failed notification nor an interrupted run starts the same repair again', async t => {
  for (const kind of ['differs', 'failing']) for (const broken of ['notify', 'crash']) {
    const f = await fixture(t); if (kind === 'differs') f.compare = 'differs'; const o = withRepairs(f, { result: 'failed', detail: 'no fix' }); const real = o.repairer.repair;
    if (broken === 'crash') o.repairer.repair = async q => { await real(q); throw new Error('the machine went down'); };
    const notify = title => { f.notes.push(title); if (broken === 'notify') throw new Error('no notification service'); };
    for (let i = 0; i < NOTIFY_AFTER + 3; i++) await f.once({ ...o, notify }).catch(e => assert.match(e.message, /went down/));
    assert.equal(f.repairs.length, 1, `${kind}, ${broken}`); assert.equal(readStatus(f.state)['0.965.0'].state, kind === 'differs' ? 'needs-owner' : 'retrying'); assert.deepEqual(f.notes, ['Codex 0.965.0 needs you'], `${kind}, ${broken}`);
  }
});

test('watcher repair: only live checks failing three times in a row start one, not a surface that cannot be saved', async t => {
  const f = await fixture(t), o = withRepairs(f, { result: 'failed', detail: 'no fix' }); await mkdir(f.state, { recursive: true }); await writeFile(join(f.state, 'codex-surface'), 'in the way');
  f.live = 'pass'; for (let i = 0; i < NOTIFY_AFTER + 1; i++) await f.once(o);
  assert.equal(f.repairs.length, 0); assert.match(readStatus(f.state)['0.965.0'].reason, /^surface: /); assert.deepEqual(admittedNow(f), []);
  f.live = undefined; for (let i = 1; i < NOTIFY_AFTER; i++) await f.once(o); assert.equal(f.repairs.length, 0, 'the other failures do not count');
  await f.once(o); assert.equal(f.repairs.length, 1);
});
