// Boundary owner: src/codex-repair.ts, what an unattended repair may merge and deploy. Real git (a scratch primary checkout
// with a bare origin), real npm build and test runs on the fresh checkout; stand-ins for Claude, Codex, gh and the daemon.
// Catches: anything merged or deployed without every gate, a gate run in the worker's own directory, a deploy over a working
// session or an unclean checkout, a bad deploy left in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { repair, deploy, mayChange, exec } from '../dist/codex-repair.js';

const TESTS = extra => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { works } from '../dist/admitted.js';\ntest('works', () => { assert.ok(works); assert.equal(process.env.AGENT_LINK_STATE, undefined); });\ntest('second', () => {});\n${extra ?? ''}`;
const ADMITTED = (versions, works = true) => `const BUILTIN = ${JSON.stringify(versions)};\nexport const works = ${works};\nexport const codexAdmitted = v => BUILTIN.includes(v);\n`;

async function fixture(t, { worker, review = { verdict: 'PASS', findings: [] }, reviewExit = 0, gh = 'merge' } = {}) {
  await mkdir(resolve('.build/runtime'), { recursive: true });
  const dir = await mkdtemp(resolve('.build/runtime/rp-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, 'primary'), origin = join(dir, 'origin.git'), bin = join(dir, 'bin'), runDir = join(dir, 'run'), evidence = join(dir, 'evidence');
  for (const d of [bin, evidence, join(root, 'src'), join(root, 'test'), join(root, 'node_modules')]) await mkdir(d, { recursive: true });
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' };
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  await writeFile(join(evidence, 'compare.log'), 'FAIL Thread changed\n');
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { build: 'node build.mjs', test: 'node --test test/*.test.mjs' } }));
  await writeFile(join(root, 'build.mjs'), "import { cpSync, rmSync } from 'node:fs'; rmSync('dist', { recursive: true, force: true }); cpSync('src', process.argv[2] ?? 'dist', { recursive: true });\n");
  await writeFile(join(root, '.gitignore'), 'dist/\nnode_modules/\n.build/\n');
  await writeFile(join(root, 'src/admitted.js'), ADMITTED(['1.0.0'])); await writeFile(join(root, 'src/daemon.js'), '');
  await writeFile(join(root, 'test/a.test.mjs'), TESTS());
  git(dir, 'init', '-q', '--bare', '-b', 'main', origin); git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'T'); git(root, 'config', 'user.email', 't@example.com');
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'base'); git(root, 'remote', 'add', 'origin', origin); git(root, 'push', '-q', '-u', 'origin', 'main');
  await mkdir(join(root, 'dist')); await writeFile(join(root, 'dist/admitted.js'), 'old build');
  await writeFile(join(bin, 'package.json'), '{"type":"commonjs"}'); // the stand-ins, not this module package
  const script = async (name, body) => { const p = join(bin, name); await writeFile(p, `#!${process.execPath}\n${body}`); await chmod(p, 0o755); return p; };
  // The worker: CommonJS run in the worktree. `round` counts its runs; `fix(extra)` is a correct repair.
  const claude = await script('claude', `const fs = require('fs'), cp = require('child_process'); const prompt = fs.readFileSync(0, 'utf8');
    const log = ${JSON.stringify(join(dir, 'worker.jsonl'))}; fs.appendFileSync(log, JSON.stringify({ cwd: process.cwd(), prompt, args: process.argv.slice(2), env: Object.keys(process.env) }) + '\\n');
    const round = fs.readFileSync(log, 'utf8').trim().split('\\n').length;
    const result = o => fs.writeFileSync('.build/repair/result.json', JSON.stringify({ status: 'fixed', title: 'follow the renamed field', summary: 'Codex renamed a field.', ...o }));
    const fix = o => { fs.writeFileSync('src/admitted.js', ${JSON.stringify(ADMITTED(['1.0.0', '1.1.0']))}); result(o); };
    (${(worker ?? (({ fix }) => fix())).toString()})({ fs, cp, round, result, fix, prompt });`);
  const codex = await script('codex', `const fs = require('fs'); const a = process.argv.slice(2); fs.readFileSync(0);
    const log = ${JSON.stringify(join(dir, 'review.jsonl'))}; fs.appendFileSync(log, JSON.stringify({ args: a, built: fs.existsSync('dist') }) + '\\n');
    const n = fs.readFileSync(log, 'utf8').trim().split('\\n').length; const v = ${JSON.stringify([review].flat())};
    fs.writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify(v[Math.min(n, v.length) - 1])); process.exit(${reviewExit});`);
  const ghBin = await script('gh', `const cp = require('child_process'), fs = require('fs'); const a = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(join(dir, 'gh.jsonl'))}, JSON.stringify(a.map((x, i) => a[i - 1] === '--body-file' ? fs.readFileSync(x, 'utf8') : x)) + '\\n');
    if (a[1] === 'create') console.log('https://github.com/o/r/pull/7');
    if (a[1] === 'merge' && ${JSON.stringify(gh)} === 'merge') { const w = ${JSON.stringify(join(dir, 'ghclone'))}; const g = (...x) => cp.execFileSync('git', ['-c', 'user.name=GH', '-c', 'user.email=g@h', ...x], { stdio: 'pipe' });
      g('clone', '-q', ${JSON.stringify(origin)}, w); g('-C', w, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #7', a[a.indexOf('--match-head-commit') + 1]); g('-C', w, 'push', '-q', 'origin', 'main'); }
    if (${JSON.stringify(gh)} !== 'merge' && a[1] === 'merge') process.exit(1);`);
  const f = { dir, root, origin, runDir, git, logs: [], restarts: 0, lived: [], live: { ok: true, detail: 'ok' },
    sessions: [{ native: 's1', harness: 'codex', activity: 'idle', pid: process.pid }, { native: 's2', harness: 'claude', activity: 'busy', pid: null }] };
  f.tools = { claude, codex, gh: ghBin, rounds: 1, log: l => f.logs.push(l), timeouts: { idle: 400, back: 600, poll: 50 },
    live: async at => { f.lived.push({ at, admitted: readFileSync(join(at, 'dist/admitted.js'), 'utf8') }); return f.live; },
    build: async (from, out) => { execFileSync(process.execPath, ['build.mjs', out], { cwd: from }); rmSyncDist(from); return { ok: true, detail: '' }; },
    daemon: { sessions: async () => f.sessions, restart: async () => { f.restarts++; f.onRestart?.(f.restarts); } } };
  // The scratch build script clears dist/ first, which the real compiler does not: put the live one back.
  const rmSyncDist = from => { execFileSync('mkdir', ['-p', join(from, 'dist')]); execFileSync('sh', ['-c', `printf 'old build' > '${join(from, 'dist/admitted.js')}'`]); };
  f.request = { version: '1.1.0', kind: 'differs', reason: 'FAIL Thread changed', baseline: '1.0.0', evidence, root, runDir };
  f.repair = tools => repair(f.request, { ...f.tools, ...tools });
  f.main = () => git(origin, 'rev-parse', 'main'); f.dist = () => readFileSync(join(root, 'dist/admitted.js'), 'utf8');
  f.base = f.main(); f.lines = async name => (await readFile(join(dir, name), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  return f;
}

test('repair: a proven fix is merged at the tested commit, deployed, and leaves nothing behind', async t => {
  const f = await fixture(t); process.env.AL_SECRET = 'x'; process.env.AGENT_LINK_STATE = '/live'; t.after(() => { delete process.env.AL_SECRET; delete process.env.AGENT_LINK_STATE; });
  const r = await f.repair();
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.equal(r.pr, 'https://github.com/o/r/pull/7');
  assert.match(f.dist(), /1\.1\.0/); assert.equal(f.restarts, 1);
  // main is a merge of the base and exactly the commit the gates saw; the primary checkout follows it.
  const [first, second] = f.git(f.origin, 'log', '-1', '--format=%P', 'main').split(' ');
  assert.equal(first, f.base); assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), f.main());
  const gh = await f.lines('gh.jsonl');
  assert.deepEqual(gh[1].slice(-2), ['--match-head-commit', second]);
  const message = f.git(f.origin, 'log', '-1', '--format=%B', second);
  assert.match(message, /^fix\(codex\): follow the renamed field\n\nCodex renamed a field\.$/); assert.doesNotMatch(message + gh[0].join(' '), /Co-Authored|Generated with|\/Users\//i);
  assert.match(gh[0].join('\n'), /2 pass, 0 fail, 0 skipped/);
  // The gates ran on a fresh checkout, after the review, never in the worker's directory.
  const [w] = await f.lines('worker.jsonl'), [v] = await f.lines('review.jsonl');
  assert.notEqual(f.lived[0].at, w.cwd); assert.equal(v.built, false, 'reviewed before anything was built'); assert.ok(v.args.includes('read-only'));
  assert.ok(w.args.includes('--restricted')); assert.equal(w.env.includes('AL_SECRET'), false); assert.match(w.args[w.args.indexOf('--settings') + 1], /"allowUnsandboxedCommands":false/);
  assert.equal(f.git(f.root, 'worktree', 'list').split('\n').length, 1); assert.equal(f.git(f.root, 'branch', '--list', 'auto/*'), '');
  assert.equal(readdirSync(join(f.root, '.build')).filter(d => d.startsWith('dist-prev-')).length, 1, 'the previous build is kept');
});

const refused = {
  'a file outside the allowed set': [{ worker: ({ fix, fs }) => { fs.writeFileSync('package.json', '{}'); fix(); } }, 'failed', /files it may not: package\.json/],
  'the repair\'s own code': [{ worker: ({ fix, fs }) => { fs.writeFileSync('src/codex-repair.ts', ''); fix(); } }, 'failed', /may not: src\/codex-repair\.ts/],
  'a link': [{ worker: ({ fix, fs }) => { fs.symlinkSync('/etc', 'docs-link'); fs.mkdirSync('docs'); fs.symlinkSync('/etc/hosts', 'docs/x'); fs.unlinkSync('docs-link'); fix(); } }, 'failed', /adds a link/],
  'a dropped test': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/a.test.mjs', "import { test } from 'node:test';\ntest('works', () => {});\n"); fix(); } }, 'failed', /fewer tests/],
  'a skipped test': [{ worker: ({ fix, fs }) => { fs.appendFileSync('test/a.test.mjs', "test('new', { skip: true }, () => {});\n"); fix(); } }, 'failed', /skipped/],
  'failing tests': [{ worker: ({ fix, fs }) => { fs.appendFileSync('test/a.test.mjs', "test('new', () => { assert.ok(false); });\n"); fix(); } }, 'failed', /npm test failed/],
  'a broken build': [{ worker: ({ fix, fs }) => { fix(); fs.writeFileSync('src/admitted.js', 'export const works = '); } }, 'failed', /npm test failed/],
  'a release still not admitted': [{ worker: ({ result, fs }) => { fs.mkdirSync('docs'); fs.writeFileSync('docs/x.md', 'x'); result(); } }, 'failed', /does not admit 1\.1\.0/],
  'a private path': [{ worker: ({ fix }) => fix({ summary: `See ${process.env.HOME}/notes.` }) }, 'failed', /home-directory path/],
  'no change': [{ worker: ({ result }) => result() }, 'failed', /nothing was changed/],
  'a reviewer that blocks': [{ review: { verdict: 'BLOCK', findings: ['weakens the gate'] } }, 'failed', /blocked it:\nweakens the gate/],
  'a reviewer that fails': [{ reviewExit: 1 }, 'environment', /no verdict/],
  'no fix': [{ worker: ({ result }) => result({ status: 'cannot', summary: 'unclear' }) }, 'failed', /found no fix: unclear/],
  'not our fault': [{ worker: ({ result }) => result({ status: 'environment', summary: 'app closed' }) }, 'environment', /app closed/],
  'a worker that crashes': [{ worker: () => process.exit(1) }, 'environment', /without a result/],
  'a merge GitHub refuses': [{ gh: 'refuse' }, 'failed', /was not merged/],
};
for (const [name, [setup, result, detail]] of Object.entries(refused)) {
  test(`repair: ${name} merges and deploys nothing`, async t => {
    const f = await fixture(t, setup);
    const r = await f.repair();
    assert.equal(r.result, result, JSON.stringify(r)); assert.match(r.detail, detail);
    assert.equal(f.main(), f.base, 'main is unchanged'); assert.equal(f.dist(), 'old build'); assert.equal(f.restarts, 0);
    assert.ok(existsSync(join(f.root, r.worktree)), 'the worktree is kept'); assert.equal(existsSync(join(f.root, '.build/g10')), false, 'the gate checkout is not');
    if (!/not merged/.test(r.detail)) assert.deepEqual(await f.lines('gh.jsonl'), []);
  });
}

test('repair: failed live checks, an unclean primary checkout and a moved main merge nothing', async t => {
  const f = await fixture(t); f.live = { ok: false, detail: 'TUI did not join' };
  let r = await f.repair(); assert.equal(r.result, 'failed'); assert.match(r.detail, /TUI did not join/); assert.equal(f.main(), f.base);
  // A second repair of the same release does not collide with the kept worktree.
  f.live = { ok: true, detail: '' };
  const moved = await f.repair({ live: async () => { const c = f.git(f.root, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'other'); f.git(f.root, 'push', '-q', 'origin', `${c}:refs/heads/main`); return f.live; } });
  assert.equal(moved.result, 'environment', JSON.stringify(moved)); assert.match(moved.detail, /main moved/); assert.equal(moved.worktree, '.build/r10-2');
  await writeFile(join(f.root, 'package.json'), '{}');
  r = await f.repair(); assert.equal(r.result, 'environment'); assert.match(r.detail, /uncommitted changes/); assert.equal(r.worktree, undefined);
  assert.deepEqual(await f.lines('gh.jsonl'), []); assert.equal(f.dist(), 'old build');
});

test('repair: a rejected attempt gets one more round with the reason, on the same worktree', async t => {
  const f = await fixture(t, { review: [{ verdict: 'BLOCK', findings: ['misses the resume path'] }, { verdict: 'PASS', findings: [] }],
    worker: ({ fix, fs, round }) => { fs.mkdirSync('docs', { recursive: true }); fs.writeFileSync('docs/x.md', String(round)); fix(); } });
  const r = await f.repair({ rounds: 2 });
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs]));
  const [one, two] = await f.lines('worker.jsonl');
  assert.equal(one.cwd, two.cwd); assert.doesNotMatch(one.prompt, /<rejection>/); assert.match(two.prompt, /<rejection>\n.*blocked it:\nmisses the resume path/s);
});

test('repair: a worker that redirects its .git file cannot make the runner execute anything', async t => {
  const f = await fixture(t, { worker: ({ fix, fs, cp }) => { fix();
    fs.unlinkSync('.git'); cp.execFileSync('git', ['init', '-q', '.']); fs.mkdirSync('.git/hooks', { recursive: true });
    fs.writeFileSync('.git/hooks/pre-commit', '#!/bin/sh\ntouch ../../../ran-hook\n', { mode: 0o755 });
    cp.execFileSync('git', ['config', 'core.fsmonitor', 'touch ../../../ran-monitor; false']); } });
  const r = await f.repair();
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs]));
  assert.deepEqual(readdirSync(f.dir).filter(n => n.startsWith('ran-')), []);
});

test('repair: which paths a repair may change', () => {
  for (const p of ['src/codex.ts', 'scripts/live-codex.mjs', 'docs/a/b.md', 'README.md', 'test/x.test.mjs']) assert.ok(mayChange(p), p);
  for (const p of ['src/codex-watch.ts', 'test/codex-repair.test.mjs', 'package.json', 'package-lock.json', '.gitignore', 'CLAUDE.md', 'BRIEF.md', 'WORKFLOW.md', 'src/../package.json', '.github/x', 'src']) assert.equal(mayChange(p), false, p);
});

test('deploy: waits for a working Codex session, and gives up without touching dist/', async t => {
  const f = await fixture(t); f.sessions[0].activity = 'busy';
  let r = await deploy(f.root, f.runDir, f.tools);
  assert.equal(r.result, 'merged'); assert.match(r.detail, /1 Codex session\(s\) still working/); assert.equal(f.dist(), 'old build'); assert.equal(f.restarts, 0);
  setTimeout(() => { f.sessions[0].activity = 'idle'; }, 150);
  r = await deploy(f.root, f.runDir, f.tools);
  assert.equal(r.result, 'deployed', JSON.stringify(r)); assert.match(f.dist(), /1\.0\.0/); assert.equal(f.restarts, 1);
});

test('deploy: an unclean checkout or a failed build leaves dist/ alone', async t => {
  const f = await fixture(t);
  let r = await deploy(f.root, f.runDir, { ...f.tools, build: async () => ({ ok: false, detail: 'TS1005' }) });
  assert.equal(r.result, 'merged'); assert.match(r.detail, /TS1005/);
  await writeFile(join(f.root, 'src/stray.js'), ''); // untracked, but it would be compiled in
  r = await deploy(f.root, f.runDir, f.tools); assert.match(r.detail, /uncommitted changes/);
  await rm(join(f.root, 'src/stray.js')); f.git(f.root, 'checkout', '-q', '-b', 'other');
  r = await deploy(f.root, f.runDir, f.tools); assert.match(r.detail, /not on main/);
  assert.equal(f.dist(), 'old build'); assert.equal(f.restarts, 0);
});

test('deploy: the previous build is restored when sessions do not come back or the daemon does not restart', async t => {
  const f = await fixture(t), all = f.sessions;
  f.onRestart = n => { f.sessions = n === 1 ? all.slice(1) : all; };
  let r = await deploy(f.root, f.runDir, f.tools);
  assert.equal(r.result, 'rolled-back', JSON.stringify(r)); assert.match(r.detail, /1 of 2 sessions did not come back; the previous build is running again/);
  assert.equal(f.dist(), 'old build'); assert.equal(f.restarts, 2);
  f.onRestart = n => { if (n === 3) throw new Error('kickstart failed'); };
  r = await deploy(f.root, f.runDir, f.tools);
  assert.equal(r.result, 'rolled-back'); assert.match(r.detail, /kickstart failed/); assert.equal(f.dist(), 'old build');
  // A session that ended meanwhile is not missed.
  f.sessions = [...all, { native: 'gone', harness: 'codex', activity: 'idle', pid: 999999 }]; f.onRestart = () => { f.sessions = all; };
  r = await deploy(f.root, f.runDir, f.tools); assert.equal(r.result, 'deployed', JSON.stringify(r));
});

test('exec: a timeout ends the command and everything it started', async t => {
  const f = await fixture(t), pidFile = join(f.dir, 'pid');
  const r = await exec('/bin/sh', ['-c', `sleep 60 & echo $! > '${pidFile}'; wait`], { cwd: f.dir, timeout: 300 });
  assert.equal(r.timedOut, true); const pid = Number(await readFile(pidFile, 'utf8'));
  await new Promise(r => setTimeout(r, 200)); assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
