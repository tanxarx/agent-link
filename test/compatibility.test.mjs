// Boundary owner: which releases agent-link says it supports, and whether that is what it does on a computer that has nothing else.
// Catches: a published table that differs from the gate, an admission that reached the maintainer's Mac only, a refusal that does not
// say what to do, and a release step that publishes an unchecked release or the maintainer's paths, or writes to the live state.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import WebSocket, { WebSocketServer } from 'ws';
import { call } from '../dist/ipc.js';
import { appServer, published, tui } from './app-server.mjs';

const ws = { WebSocket, WebSocketServer }, own = JSON.parse(readFileSync('package.json', 'utf8')).version;
const scratch = t => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); const dir = realpathSync(mkdtempSync(resolve('.build/runtime/cm-'))); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

/** The daemon program on an empty home, with a stand-in app-server that says it is `release`. */
async function emptyMachine(t, release) {
  const dir = scratch(t), home = join(dir, 'h'), state = join(dir, 's'), up = join(dir, 'up.sock');
  mkdirSync(home); mkdirSync(state, { mode: 0o700 });
  writeFileSync(join(state, 'config.json'), JSON.stringify({ grok: false, peers: false, codex: { backend: up } }));
  const server = await appServer(ws, up, release);
  const env = { PATH: process.env.PATH, HOME: home, AGENT_LINK_STATE: state };
  const daemon = spawn(process.execPath, ['dist/daemon.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; daemon.stderr.on('data', d => { log += d; }); // a line for every refused session
  t.after(async () => { daemon.kill('SIGTERM'); if (daemon.exitCode === null) await new Promise(done => daemon.once('exit', done)); await server.close(); });
  await new Promise((done, fail) => { daemon.stdout.once('data', done); daemon.once('exit', code => fail(new Error(`the daemon ended: ${code}\n${log}`))); });
  return { state, server, proxy: join(state, 'codex.sock'), ask: method => call(join(state, 'tools.sock'), { method }),
    cli: (...args) => new Promise(done => execFile(process.execPath, ['dist/cli.js', ...args], { env, timeout: 60_000 }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }))) };
}

test('compatibility: an empty machine accepts exactly the releases that the published table lists', async t => {
  const m = await emptyMachine(t, '0.180.0'), codex = await tui(ws, m.proxy); t.after(() => codex.close());
  const { rows, accepts } = published('docs/compatibility.md');
  const newest = Math.max(...rows.map(r => Number(r.split('.')[1])));
  assert.ok(rows.length >= 6 && newest >= 180);
  const joined = [], refused = [], expected = [];
  for (let minor = 160; minor <= newest + 2; minor++) for (let patch = 0; patch <= 5; patch++) {
    const release = `0.${minor}.${patch}`, id = `session-${release}`; if (accepts(release)) expected.push(release);
    await codex.open(release);
    const [here, not] = [await m.ask('endpoints'), await m.ask('candidates')];
    if (here.some(e => e.native === id && e.joined)) { joined.push(release); assert.deepEqual(not, []); }
    else { refused.push(release); assert.deepEqual(not.map(c => [c.native, c.code]), [[id, 'UNTESTED_VERSION']]); }
  }
  assert.deepEqual(joined, expected);
  // The two releases of the hand admissions, the second of which every new session was refused for on 23 December 2026.
  for (const release of ['0.178.0', '0.180.0']) assert.ok(joined.includes(release), release);
  // Nothing is inferred from a higher or a nearby number.
  for (const release of [`0.${newest + 1}.0`, `0.${newest + 2}.0`]) assert.ok(refused.includes(release), release);
  assert.ok(!existsSync(join(m.state, 'codex-admitted.json')));
});

test('compatibility: when Codex updates itself to an unverified release, every place says the same, and the suggested release joins', async t => {
  const m = await emptyMachine(t, '0.180.0'), { rows, accepts } = published('docs/compatibility.md');
  const newest = Math.max(...rows.map(r => Number(r.split('.')[1]))), next = `0.${newest + 1}.0`;
  const before = await m.cli('ensure');
  assert.deepEqual(before, { code: 0, stdout: m.proxy + '\n', stderr: '' }, 'a verified server: nothing to say');
  // The 0.180.0 incident: the background server is replaced overnight, and the next session has its release.
  m.server.release = next;
  const codex = await tui(ws, m.proxy); t.after(() => codex.close());
  await codex.open(next);
  const [row] = JSON.parse((await m.cli('candidates')).stdout);
  assert.equal(row.code, 'UNTESTED_VERSION'); assert.equal(row.observed, next);
  assert.deepEqual(row.supported.toSorted(), rows.toSorted());
  assert.ok(accepts(row.suggested), 'a release from the table'); assert.equal(row.suggested, rows[0].replace(/x$/, '0'), 'the newest one');
  for (const part of [`Codex ${next} is outside the tested `, `agent-link ${own}`, 'Codex itself keeps working', 'update agent-link',
    'https://github.com/tanxarx/agent-link/blob/main/docs/compatibility.md', `npm install -g @openai/codex@${row.suggested}`]) assert.ok(row.reason.includes(part), part);
  for (const exact of rows.filter(r => !r.endsWith('.x'))) assert.ok(row.reason.includes(exact), exact);
  // The launcher runs `ensure` and opens Codex whatever stderr says, so the user reads it first and still gets a Codex.
  assert.deepEqual(await m.cli('ensure'), { code: 0, stdout: m.proxy + '\n', stderr: `agent-link: ${row.reason}\n` });
  await codex.open(row.suggested);
  assert.deepEqual(await m.ask('candidates'), []);
  assert.ok((await m.ask('endpoints')).some(e => e.native === `session-${row.suggested}`));
  // A server that is not there is the launcher's to report, not a version problem.
  await m.server.close(); assert.deepEqual(await m.cli('ensure'), { code: 0, stdout: m.proxy + '\n', stderr: '' });
  m.server.close = async () => {};
});

test('compatibility: a Codex server that never answers holds the launcher up for its short limit only', async t => {
  const m = await emptyMachine(t, '0.180.0'), up = join(dirname(m.state), 'up.sock'); await m.server.close(); m.server.close = async () => {};
  // One that accepts and says nothing, not even to the WebSocket handshake; then one that opens it and leaves `initialize` unanswered.
  for (const upgrade of [false, true]) {
    const http = createServer(), open = new Set(); http.on('connection', c => open.add(c));
    if (upgrade) new WebSocketServer({ server: http }); else http.on('upgrade', () => {});
    await new Promise(done => http.listen(up, done));
    const started = Date.now(); let after;
    try { assert.deepEqual(await m.cli('ensure'), { code: 0, stdout: m.proxy + '\n', stderr: '' }); after = Date.now() - started; }
    finally { for (const c of open) c.destroy(); await new Promise(done => http.close(done)); }
    assert.ok(after < 4900, `${after} ms`); // the limit is 3 s; ws gives a handshake 5 s
  }
});

test('compatibility: the published tables match the source, and their evidence exists', () => {
  const r = spawnSync(process.execPath, ['scripts/compat.mjs', 'check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const page = readFileSync('docs/compatibility.md', 'utf8'), links = [...page.matchAll(/agent-link\/blob\/main\/([^)#\s]+)/g)].map(m => m[1]);
  assert.ok(links.length > 6); for (const link of links) assert.ok(existsSync(link), link);
  assert.match(page, /macOS preview\. WSL2 verification pending\./);
});

/** A copy of what the release step reads and writes. */
function repository(t) {
  const root = join(scratch(t), 'repo');
  for (const file of ['scripts/compat.mjs', 'src/admitted.ts', 'docs/compatibility.md', 'README.md']) cpSync(file, join(root, file));
  const run = (...args) => { const r = spawnSync(process.execPath, ['scripts/compat.mjs', ...args], { cwd: root, encoding: 'utf8' }); return { status: r.status, out: r.stdout, err: r.stderr }; };
  return { root, run, text: file => readFileSync(join(root, file), 'utf8'),
    all: () => ['src/admitted.ts', 'docs/compatibility.md', 'README.md'].map(f => readFileSync(join(root, f), 'utf8')),
    // The gate itself, from the source as the step left it.
    gate: () => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(readFileSync(join(root, 'src/admitted.ts'), 'utf8')))) };
}
/** A state directory as the watcher leaves it. */
function watched(t, admissions) {
  const state = join(scratch(t), 'state');
  for (const { version, run = `${version}-2027-01-05T10-00-00-000Z`, evidence = `/Users/someone/.local/state/agent-link/codex-watch/runs/${run}`, logs = ['compare', 'steady', 'lifecycle', 'resume-fork'], verdict = 'compatible' } of admissions) {
    const dir = join(state, 'codex-watch', 'runs', run); mkdirSync(dir, { recursive: true });
    for (const log of logs) writeFileSync(join(dir, `${log}.log`), 'PASS\n');
    if (verdict) writeFileSync(join(dir, 'compare-verdict.json'), JSON.stringify({ format: 1, candidate: version, verdict }));
    Object.assign(admissions.find(a => a.version === version), { evidence });
  }
  writeFileSync(join(state, 'codex-admitted.json'), JSON.stringify({ versions: admissions.map(({ version, evidence }) => ({ version, admitted_at: '2027-01-05T10:03:00.000Z', evidence })) }));
  const files = dir => readdirSync(dir, { recursive: true }).sort().map(f => { const s = statSync(join(dir, f)); return [f, s.mtimeMs, s.isFile() ? readFileSync(join(dir, f), 'utf8') : '']; });
  return { state, files: () => files(state) };
}

test('compatibility: check fails when a published table says something else than the source', t => {
  const r = repository(t); assert.equal(r.run('check').status, 0);
  for (const [file, from] of [['docs/compatibility.md', '| `0.180.0` |'], ['docs/compatibility.md', '| 2.1.358 |'], ['README.md', '**0.180.0**']]) {
    const text = r.text(file); assert.ok(text.includes(from), from);
    writeFileSync(join(r.root, file), text.replace(from, from.replace(/\d+(?=\D*$)/, '99')));
    const failed = r.run('check'); assert.equal(failed.status, 1); assert.ok(failed.err.startsWith(`${file} differ`), failed.err);
    assert.equal(r.run('write').status, 0); assert.equal(r.text(file), text, 'write puts it back');
  }
});

test('compatibility: the release step adds what the watcher admitted, exactly, and leaves the state directory alone', async t => {
  const r = repository(t), before = r.all(), { BUILTIN_CODEX } = await r.gate();
  // Two that follow each other and one below the newest listed release; beside them what must not be published.
  const w = watched(t, [{ version: '0.170.2' }, { version: '0.300.0' }, { version: '0.301.0', verdict: null }, { version: BUILTIN_CODEX.at(-1) },
    { version: '0.302.0', evidence: 'hand admission: docs/findings.md' }, { version: '0.303.0', logs: ['compare'] }, { version: '0.304.0', verdict: 'different' }, { version: '0.305.0' }]);
  writeFileSync(join(w.state, 'codex-watch/runs/0.305.0-2027-01-05T10-00-00-000Z/compare-verdict.json'), '{ cut off');
  const state = w.files(), shown = r.run('fold', w.state);
  assert.equal(shown.status, 0, shown.err); assert.deepEqual(r.all(), before, 'a proposal changes nothing');
  assert.deepEqual([...shown.out.matchAll(/^Proposed .*?version: '([^']+)'/gm)].map(m => m[1]), ['0.170.2', '0.300.0', '0.301.0']);
  assert.deepEqual([...shown.out.matchAll(/^Left out (\S+): (.*)$/gm)].map(m => m[1]), ['0.302.0', '0.303.0', '0.304.0', '0.305.0'], 'one bad entry does not stop the others');
  assert.match(shown.out, /0\.302\.0: it names no watcher run/); assert.match(shown.out, /0\.303\.0: .*lifecycle\.log, resume-fork\.log/); assert.match(shown.out, /0\.304\.0: its comparison says different/);
  assert.equal(r.run('fold', w.state, '0.300.0', '--write').status, 0);
  assert.equal((await r.gate()).codexAdmitted('0.300.0', []), true); assert.equal((await r.gate()).codexAdmitted('0.301.0', []), false, 'only the one that was named');
  assert.equal(r.run('fold', w.state, '--write').status, 0);

  const { codexAdmitted, admittedRange, BUILTIN_CODEX: list, compareVersions } = await r.gate();
  assert.deepEqual(list, [...BUILTIN_CODEX, '0.170.2', '0.300.0', '0.301.0'].sort(compareVersions));
  for (const [release, yes] of [['0.170.2', true], ['0.170.3', false], ['0.300.0', true], ['0.300.1', false], ['0.301.0', true], ['0.302.0', false], ['0.303.0', false], ['0.304.0', false], ['0.305.0', false]])
    assert.equal(codexAdmitted(release, []), yes, release);
  assert.match(admittedRange([]), /, 0\.300\.0, 0\.301\.0$/, 'neighbours that are exact are not shown as a range');
  // The published page and the README follow, and a fresh install that has them would accept the same.
  const { rows } = published(join(r.root, 'docs/compatibility.md')); assert.deepEqual(rows.toReversed(), list);
  assert.match(r.text('docs/compatibility.md'), /\| `0\.300\.0` \| 0\.300\.0 \| 2027-01-05 \| \[automated checks\]\(\S+\/docs\/codex-watch\.md\), run `0\.300\.0-2027-01-05T10-00-00-000Z` \|/);
  assert.match(r.text('docs/compatibility.md'), /npm install -g @openai\/codex@0\.301\.0/); assert.ok(r.text('README.md').includes('**0.300.0**, **0.301.0**.'));
  assert.equal(r.run('check').status, 0);
  for (const text of r.all()) assert.doesNotMatch(text, /\/Users\/|someone/);
  const again = r.all(); assert.match(r.run('fold', w.state, '--write').out, /Nothing to add\.$/m); assert.deepEqual(r.all(), again);
  assert.deepEqual(w.files(), state, 'the state directory is only read');
});

test('compatibility: the release step refuses a state it cannot read or a release it does not have, and changes nothing', t => {
  const r = repository(t), before = r.all(), w = watched(t, [{ version: '0.300.0' }]);
  for (const args of [[], [join(w.state, 'none')], [w.state, '0.299.0'], [w.state, 'latest'], [dirname(w.state)]]) assert.equal(r.run('fold', ...args, '--write').status, 1, args.join(' '));
  for (const text of ['{ not json', '{"versions":"all"}', '{"versions":[{"version":"0.300.x"}]}']) {
    writeFileSync(join(w.state, 'codex-admitted.json'), text); assert.equal(r.run('fold', w.state, '--write').status, 1, text);
  }
  assert.deepEqual(r.all(), before);
});
