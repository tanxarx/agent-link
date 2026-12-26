// Boundary owner: src/codex-repair.ts, what an unattended repair may merge and deploy. Real git (a scratch primary checkout
// with a bare origin), real npm build and test runs on the fresh checkout; stand-ins for Claude, Codex, gh and the daemon.
// Catches: anything merged or deployed without every gate, a gate the worker can change or run code past, a deploy of anything
// but the proven merge, over a working session or from an unclean checkout, a bad deploy left in place.
import './sockets.cjs';
import './codex-home.mjs';
import { after, before } from 'node:test';
import { cases } from '../.github/partition.mjs';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { repair, deploy, mayChange, exec, lost, testChanges, unfitToPublish, liveDaemon } from '../dist/codex-repair.js';

const test = cases(import.meta.url);
const TESTS = extra => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { works } from '../dist/admitted.js';\ntest('works', () => { assert.ok(works); assert.equal(process.env.AGENT_LINK_STATE, undefined); });\nfor (const phase of ['one', 'two']) test('phase ' + phase, () => {});\ntest('table', () => {\n  for (const [v, joins] of [['1.0.0', true], ['0.9.0', false],\n    ['0.8.0', false], ['1.1.0', false]])\n    assert.equal(typeof joins, 'boolean', v);\n});\n${extra ?? ''}`;
const ADMITTED = versions => `const BUILTIN = ${JSON.stringify(versions)};\nexport const works = true;\nexport const codexAdmitted = v => BUILTIN.includes(v);\n`;
const BOT = 'chatgpt-codex-connector[bot]';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const paths = dir => ({ root: join(dir, 'primary'), origin: join(dir, 'origin.git'), bin: join(dir, 'bin'),
  runDir: join(dir, 'run'), evidence: join(dir, 'evidence') });

// Build the starting history once. Every case gets a physical copy of both repos. The relative
// remote always points at that copy's sibling, so concurrent merges, hooks and failures stay local.
let seed, base;
before(async () => {
  await mkdir(resolve('.build/runtime'), { recursive: true });
  seed = await mkdtemp(resolve('.build/runtime/seed-'));
  const { root, origin, bin, evidence } = paths(seed);
  for (const d of [bin, evidence, join(root, 'src'), join(root, 'test'), join(root, 'scripts'), join(root, 'node_modules')]) await mkdir(d, { recursive: true });
  await writeFile(join(evidence, 'compare.log'), 'FAIL Thread changed\n');
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { build: 'node build.mjs', test: 'node --test test/*.test.mjs' } }));
  await writeFile(join(root, 'build.mjs'), "import { cpSync, rmSync } from 'node:fs'; const out = process.argv[2] ?? 'dist'; rmSync(out, { recursive: true, force: true }); cpSync('src', out, { recursive: true });\n");
  await writeFile(join(root, '.gitignore'), 'dist/\nnode_modules/\n.build/\n');
  await writeFile(join(root, 'src/admitted.js'), ADMITTED(['1.0.0'])); await writeFile(join(root, 'src/daemon.js'), ''); await writeFile(join(root, 'scripts/live.mjs'), 'main');
  await writeFile(join(root, 'test/a.test.mjs'), TESTS());
  git(seed, 'init', '-q', '--template=', '--bare', '-b', 'main', origin); git(root, 'init', '-q', '--template=', '-b', 'main');
  git(root, 'config', 'user.name', 'T'); git(root, 'config', 'user.email', 't@example.com');
  git(root, 'add', '.'); git(root, 'commit', '-qm', 'base'); git(root, 'remote', 'add', 'origin', '../origin.git'); git(root, 'push', '-q', '-u', 'origin', 'main');
  base = git(origin, 'rev-parse', 'main');
  await mkdir(join(origin, 'hooks'), { recursive: true });
  execFileSync(process.execPath, ['build.mjs'], { cwd: root });
  await writeFile(join(bin, 'package.json'), '{"type":"commonjs"}'); // the stand-ins, not this module package
});
after(async () => { if (seed) await rm(seed, { recursive: true, force: true }); });

/** `github(n)`: what the PR shows once its n-th commit is pushed: { state, inline, comments, reviews, reactions, pr }. It runs
 * inside the stand-in gh, whose lists come in two pages. */
async function fixture(t, { worker, review = { verdict: 'PASS', findings: [] }, reviewExit = 0, mainHook, github = () => ({ state: { has_any_findings: false } }) } = {}) {
  const dir = await mkdtemp(resolve('.build/runtime/rp-')); t.after(() => rm(dir, { recursive: true, force: true }));
  cpSync(seed, dir, { recursive: true });
  const { root, origin, bin, runDir, evidence } = paths(dir);
  const script = async (name, body) => { const p = join(bin, name); await writeFile(p, `#!${process.execPath}\n${body}`); await chmod(p, 0o755); return p; };
  const count = `const count = (log, line) => { fs.appendFileSync(log, JSON.stringify(line) + '\\n'); return fs.readFileSync(log, 'utf8').trim().split('\\n').length; };`;
  // The worker, run in its worktree. `fix(result)` is a correct repair.
  const claude = await script('claude', `const fs = require('fs'), cp = require('child_process'); const prompt = fs.readFileSync(0, 'utf8'); ${count}
    const round = count(${JSON.stringify(join(dir, 'worker.jsonl'))}, { cwd: process.cwd(), prompt, args: process.argv.slice(2), env: Object.keys(process.env) });
    const result = o => fs.writeFileSync('.build/repair/result.json', JSON.stringify({ status: 'fixed', title: 'follow the renamed field', summary: 'Codex renamed a field.', ...o }));
    const fix = o => { fs.writeFileSync('src/admitted.js', ${JSON.stringify(ADMITTED(['1.0.0', '1.1.0']))}); result(o); };
    (${(worker ?? (({ fix }) => fix())).toString()})({ fs, cp, round, result, fix, prompt });`);
  const codex = await script('codex', `const fs = require('fs'); const a = process.argv.slice(2); fs.readFileSync(0); ${count}
    const n = count(${JSON.stringify(join(dir, 'review.jsonl'))}, { args: a, built: fs.existsSync('dist') }); const v = ${JSON.stringify([review].flat())};
    fs.writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify(v[Math.min(n, v.length) - 1])); process.exit(${reviewExit});`);
  const gh = await script('gh', `const cp = require('child_process'), fs = require('fs'); const a = process.argv.slice(2); const origin = ${JSON.stringify(origin)};
    const g = (...x) => cp.execFileSync('git', ['-c', 'user.name=GH', '-c', 'user.email=g@h', ...x], { encoding: 'utf8', stdio: 'pipe' }).trim();
    process.stderr.write('hint: something for people, not part of the answer\\n');
    if (a[0] === 'api' || a[1] === 'view') {
      const [branch, tip] = g('-C', origin, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/auto/').split(' ');
      const n = Number(g('-C', origin, 'rev-list', '--count', '--no-merges', 'main..' + branch)), merged = n === 0;
      const bot = ${JSON.stringify(BOT)}; const s = (${github.toString()})(n);
      if (a[1] === 'view') { console.log(JSON.stringify({ state: merged ? 'MERGED' : 'OPEN', headRefOid: tip, baseRefName: 'main', ...s.pr })); process.exit(0); }
      const summary = s.state ? [{ id: 1, user: { login: bot }, body: '<!-- x --> <!-- codex-review-state:v1 ' + JSON.stringify({ code_review: { commit_sha: tip, ...s.state }, security_review: { commit_sha: null } }) + ' --> done' }] : [];
      const path = a.at(-1), list = /reviews/.test(path) ? s.reviews ?? [] : /reactions/.test(path) ? s.reactions ?? [] : path.includes('/pulls/') ? s.inline ?? [] : [...summary, ...s.comments ?? []];
      console.log(JSON.stringify(a.includes('--slurp') && a.includes('--paginate') ? [list.slice(0, 1), list.slice(1)] : list.slice(0, 1))); process.exit(0); }
    fs.appendFileSync(${JSON.stringify(join(dir, 'gh.jsonl'))}, JSON.stringify(a.map((x, i) => a[i - 1] === '--body-file' ? fs.readFileSync(x, 'utf8') : x)) + '\\n');
    if (a[1] === 'create') console.log('https://github.com/o/r/pull/7');`);
  // Runs on the server when main is about to change, before it does.
  if (mainHook) await writeFile(join(origin, 'hooks/pre-receive'), `#!/bin/sh\nunset GIT_QUARANTINE_PATH\nwhile read old new ref; do if [ "$ref" = refs/heads/main ]; then ${mainHook}\nfi; done\n`, { mode: 0o755 });
  const f = { dir, root, origin, runDir, git, logs: [], restarts: 0, lived: [], live: { ok: true, detail: 'ok' },
    sessions: [{ native: 's1', name: 'private-plans', harness: 'codex', busy: false, pid: process.pid, joined: true }, { native: 's2', harness: 'claude', busy: true, pid: null, joined: true }] };
  f.tools = { claude, codex, gh, rounds: 1, load: () => 0, log: l => f.logs.push(l), timeouts: { idle: 400, back: 600, poll: 40, retry: 10, appear: 300, github: 1500, shown: 300 },
    live: async at => { f.lived.push({ at, admitted: readFileSync(join(at, 'dist/admitted.js'), 'utf8'), script: readFileSync(join(at, 'scripts/live.mjs'), 'utf8') }); await f.onLive?.(); return f.live; },
    build: async (from, out) => { execFileSync(process.execPath, ['build.mjs', out], { cwd: from }); return { ok: true, detail: '' }; },
    daemon: { sessions: async () => { f.onSessions?.(); return f.sessions; }, restart: async () => { f.restarts++; f.onRestart?.(f.restarts); }, report: async () => f.report } };
  f.report = { tested: '1.1.0', refused: [], errors: [] };
  f.request = { version: '1.1.0', kind: 'differs', reason: 'FAIL Thread changed', baseline: '1.0.0', evidence, root, runDir };
  f.repair = tools => repair(f.request, { ...f.tools, ...tools });
  f.deploy = (pin, tools) => deploy(root, runDir, { ...f.tools, ...tools }, { commit: f.main(), version: '1.1.0', ...pin });
  f.main = () => git(origin, 'rev-parse', 'main'); f.dist = () => readFileSync(join(root, 'dist/admitted.js'), 'utf8'); f.old = f.dist();
  /** Someone else's commit on top of main, adding `file`, pushed to `to`. */
  f.other = (file, text = '', to = 'main') => {
    const w = join(dir, `other-${file.replaceAll('/', '_')}`); git(dir, 'clone', '-q', origin, w);
    mkdirSync(resolve(w, file, '..'), { recursive: true }); writeFileSync(join(w, file), text);
    git(w, 'add', '.'); git(w, '-c', 'user.name=O', '-c', 'user.email=o@h', 'commit', '-qm', `add ${file}`); git(w, 'push', '-q', 'origin', `HEAD:refs/heads/${to}`); return git(w, 'rev-parse', 'HEAD'); };
  f.base = base; f.lines = async name => (await readFile(join(dir, name), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  return f;
}

test('repair: a proven fix is merged at the tested commit, deployed, and leaves nothing behind', async t => {
  const f = await fixture(t); process.env.AL_SECRET = 'x'; process.env.AGENT_LINK_STATE = '/live'; t.after(() => { delete process.env.AL_SECRET; delete process.env.AGENT_LINK_STATE; });
  const r = await f.repair();
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.equal(r.pr, 'https://github.com/o/r/pull/7');
  assert.match(f.dist(), /1\.1\.0/); assert.equal(f.restarts, 1);
  // main is a merge of the base and exactly the commit the gates saw; the primary checkout follows it.
  const [first, second] = f.git(f.origin, 'log', '-1', '--format=%P', 'main').split(' ');
  assert.equal(first, f.base); assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), f.main()); assert.equal(r.commit, f.main());
  const gh = await f.lines('gh.jsonl');
  assert.deepEqual(gh.map(a => a[1]), ['create']); assert.equal(f.git(f.origin, 'rev-parse', 'main^{tree}'), f.git(f.origin, 'rev-parse', `${second}^{tree}`), 'the merge is exactly what was tested');
  assert.match(f.git(f.origin, 'log', '-1', '--format=%s', 'main'), /^Merge pull request #7 from auto\/codex-1\.1\.0$/);
  const message = f.git(f.origin, 'log', '-1', '--format=%B', second);
  assert.match(message, /^fix\(codex\): follow the renamed field\n\nCodex renamed a field\.$/); assert.doesNotMatch(message + gh[0].join(' '), /Co-Authored|Generated with|\/Users\//i);
  assert.match(gh[0].join('\n'), /4 pass, 0 fail, 0 skipped/);
  // The gates ran on a fresh checkout, after the review, never in the worker's directory.
  const [w] = await f.lines('worker.jsonl'), [v] = await f.lines('review.jsonl');
  assert.notEqual(f.lived[0].at, w.cwd); assert.equal(v.built, false, 'reviewed before anything was built'); assert.ok(v.args.includes('read-only'));
  assert.ok(w.args.includes('--restricted')); assert.equal(w.env.includes('AL_SECRET'), false); assert.match(w.args[w.args.indexOf('--settings') + 1], /"allowUnsandboxedCommands":false/);
  const { permissions, sandbox } = JSON.parse(w.args[w.args.indexOf('--settings') + 1]);
  assert.equal(permissions.blockReadsOutsideWorkingDirectories, true); assert.ok(sandbox.filesystem.denyRead.includes(homedir())); assert.ok(sandbox.filesystem.allowRead.every(p => p !== homedir() && p !== f.root), 'only parts of the checkout'); assert.ok(sandbox.filesystem.allowRead.includes(w.cwd));
  assert.equal(f.git(f.root, 'worktree', 'list').split('\n').length, 1); assert.equal(f.git(f.root, 'branch', '--list', 'auto/*'), '');
  assert.equal(readdirSync(join(f.root, '.build')).filter(d => d.startsWith('dist-prev-')).length, 1, 'the previous build is kept');
});

const refused = {
  'a file outside the allowed set': [{ worker: ({ fix, fs }) => { fs.writeFileSync('package.json', '{}'); fix(); } }, 'failed', /files it may not: package\.json/],
  'the repair\'s own code': [{ worker: ({ fix, fs }) => { fs.writeFileSync('src/codex-repair.ts', ''); fix(); } }, 'failed', /may not: src\/codex-repair\.ts/],
  'a changed live check': [{ worker: ({ fix, fs }) => { fs.writeFileSync('scripts/live.mjs', 'process.exit(0)'); fix(); } }, 'failed', /may not: scripts\/live\.mjs/],
  'a link': [{ worker: ({ fix, fs }) => { fs.mkdirSync('docs'); fs.symlinkSync('/etc/hosts', 'docs/x'); fix(); } }, 'failed', /adds a link/],
  'a test replaced by another': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/a.test.mjs', fs.readFileSync('test/a.test.mjs', 'utf8').replace("test('works'", "test('new'")); fix(); } }, 'failed', /may only gain table rows[^]*test\('works'/],
  'a case dropped inside one test': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/a.test.mjs', fs.readFileSync('test/a.test.mjs', 'utf8').replace("['0.8.0', false], ", '') + "test('new', () => {});\n"); fix(); } }, 'failed', /may only gain table rows[^]*0\.8\.0/],
  'a deleted test file': [{ worker: ({ fix, fs }) => { fs.renameSync('test/a.test.mjs', 'test/b.test.mjs'); fix(); } }, 'failed', /may only gain table rows/],
  'a test switched off': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/a.test.mjs', fs.readFileSync('test/a.test.mjs', 'utf8').replace("test('works'", "if (process.env.NEVER) test('works'")); fix(); } }, 'failed', /may only gain table rows/],
  'a dropped case of a repeated test': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/a.test.mjs', fs.readFileSync('test/a.test.mjs', 'utf8').replace("['one', 'two']", "['one', 'two'].slice(0, 1)") + "test('new', () => {});\n"); fix(); } }, 'failed', /may only gain table rows[^]*slice/],
  'a skipped test': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/new.test.mjs', "import { test } from 'node:test'; import assert from 'node:assert/strict';\ntest('new', { skip: true }, () => {});\n"); fix(); } }, 'failed', /skipped/],
  'failing tests': [{ worker: ({ fix, fs }) => { fs.writeFileSync('test/new.test.mjs', "import { test } from 'node:test'; import assert from 'node:assert/strict';\ntest('new', () => { assert.ok(false); });\n"); fix(); } }, 'failed', /test suite failed[^]*not ok/],
  'a broken build': [{ worker: ({ fix, fs }) => { fix(); fs.writeFileSync('src/admitted.js', 'export const works = '); } }, 'failed', /test suite failed/],
  'a release still not admitted': [{ worker: ({ result, fs }) => { fs.mkdirSync('docs'); fs.writeFileSync('docs/x.md', 'x'); result(); } }, 'failed', /does not admit 1\.1\.0/],
  'a private path': [{ worker: ({ fix }) => fix({ summary: `See ${process.env.HOME}/notes.` }) }, 'failed', /home-directory path/],
  'a session name': [{ worker: ({ fix }) => fix({ summary: 'Seen in private-plans.' }) }, 'failed', /name of the owner/],
  'an AI attribution': [{ worker: ({ fix }) => fix({ summary: 'Codex renamed a field.\n\nCo-Authored-By: Someone <a@b.c>' }) }, 'failed', /AI attribution/],
  'no change': [{ worker: ({ result }) => result() }, 'failed', /nothing was changed/],
  'a reviewer that blocks': [{ review: { verdict: 'BLOCK', findings: ['weakens the gate'] } }, 'failed', /blocked it:\nweakens the gate/],
  'a reviewer that fails': [{ reviewExit: 1 }, 'failed', /no verdict in 3 tries/],
  'no fix': [{ worker: ({ result }) => result({ status: 'cannot', summary: 'unclear' }) }, 'failed', /found no fix: unclear/],
  'not our fault': [{ worker: ({ result }) => result({ status: 'environment', summary: 'app closed' }) }, 'failed', /not an agent-link fault: app closed/],
  'a worker that cannot start': [{ worker: () => { console.log(JSON.stringify({ total_cost_usd: 0, result: 'Not logged in' })); process.exit(1); } }, 'environment', /could not start/],
  'a worker that worked and left no result': [{ worker: () => { console.log(JSON.stringify({ total_cost_usd: 1, num_turns: 4 })); process.exit(1); } }, 'failed', /without a result/],
  'a worker that died without a report': [{ worker: () => process.exit(1) }, 'failed', /without a result/],
  'a merge the server refuses': [{ mainHook: 'exit 1' }, 'failed', /the merge was refused/],
  'a pull request someone closed': [{ github: () => ({ state: { has_any_findings: false }, pr: { state: 'CLOSED' } }) }, 'failed', /pull request is closed/],
  'a pull request someone added to': [{ github: () => ({ state: { has_any_findings: false }, pr: { headRefOid: 'other' } }) }, 'failed', /no longer what was proven/],
  'a branch that moves at the very moment of the merge': [{ github: () => { if (a[1] === 'view') g('-C', origin, 'update-ref', branch, 'main'); return { state: { has_any_findings: false } }; } }, 'failed', /the merge was refused/],
  'a change the owner asked for': [{ github: () => ({ state: { has_any_findings: false }, reviews: [{ id: 8, user: { login: 'someone' }, author_association: 'OWNER', state: 'CHANGES_REQUESTED', body: '' }] }) }, 'failed', /GitHub review found:\nchanges requested/],
  'a GitHub finding with no round left': [{ github: () => ({ state: { has_any_findings: true }, inline: [{ id: 5, user: { login: 'chatgpt-codex-connector[bot]' }, path: 'src/a.js', line: 3, body: 'drops events' }] }) }, 'failed', /GitHub review found:\nsrc\/a\.js:3 drops events/],
  'a GitHub review that never finishes': [{ github: () => ({ state: { has_any_findings: null } }) }, 'failed', /did not finish/],
  'a GitHub review seen only by its reaction': [{ github: () => ({ reactions: [{ user: { login: bot }, content: '+1', created_at: '2020-01-01T00:00:00Z' }, { user: { login: bot }, content: 'eyes' }] }) }, 'failed', /did not finish/],
  'a GitHub review whose findings cannot be seen yet': [{ github: () => ({ reviews: [{ id: 3, user: { login: bot }, state: 'COMMENTED', body: 'suggestions', commit_id: tip }], reactions: [{ user: { login: bot }, content: '+1', created_at: '2999-01-01T00:00:00Z' }] }) }, 'failed', /did not finish/],
};
for (const [name, [setup, result, detail]] of Object.entries(refused)) {
  test(`repair refused: ${name} merges and deploys nothing`, async t => {
    const f = await fixture(t, setup);
    const r = await f.repair();
    assert.equal(r.result, result, JSON.stringify(r)); assert.match(r.detail, detail);
    assert.equal(f.main(), f.base, 'main is unchanged'); assert.equal(f.dist(), f.old); assert.equal(f.restarts, 0); assert.equal((await f.lines('worker.jsonl')).length, 1);
    assert.ok(existsSync(join(f.root, r.worktree)), 'the worktree is kept'); assert.equal(existsSync(join(f.root, '.build/g10')) || existsSync(join(f.root, '.build/l10')), false, 'the gate checkouts are not');
    if (!/merge was refused|GitHub|pull request/.test(r.detail)) assert.deepEqual(await f.lines('gh.jsonl'), []);
  });
}

test('repair: failed live checks and an unclean primary checkout merge nothing; checkouts it did not make are left alone', async t => {
  const f = await fixture(t); f.live = { ok: false, detail: 'TUI did not join' };
  // Someone else's worktrees sit where this release's would go.
  f.git(f.root, 'worktree', 'add', '-q', '--detach', '.build/g10', 'HEAD'); await writeFile(join(f.root, '.build/g10/precious'), 'x');
  let r = await f.repair(); assert.equal(r.result, 'failed'); assert.match(r.detail, /TUI did not join/); assert.equal(f.main(), f.base); assert.equal(r.worktree, '.build/r10-2');
  assert.equal(await readFile(join(f.root, '.build/g10/precious'), 'utf8'), 'x'); assert.equal(f.lived[0].script, 'main');
  await writeFile(join(f.root, 'package.json'), '{}');
  r = await f.repair(); assert.equal(r.result, 'environment'); assert.match(r.detail, /uncommitted changes/); assert.equal(r.worktree, undefined);
  assert.deepEqual(await f.lines('gh.jsonl'), []); assert.equal(f.dist(), f.old); assert.ok(existsSync(join(f.root, '.build/g10/precious')));
});

test('repair rounds: a rejected attempt is redone with the reason, and never reaches GitHub', async t => {
  const f = await fixture(t, { worker: ({ fix, fs, round }) => { fs.mkdirSync('docs', { recursive: true }); fs.writeFileSync('docs/x.md', round === 1 ? process.env.HOME + '/secret-notes' : 'fine'); fix(); } });
  const r = await f.repair({ rounds: 2 });
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs]));
  const [one, two] = await f.lines('worker.jsonl');
  assert.equal(one.cwd, two.cwd); assert.doesNotMatch(one.prompt, /<rejection>/); assert.match(two.prompt, /<rejection>\na home-directory path/);
  assert.doesNotMatch(f.git(f.origin, 'log', '-p', '--all'), /secret-notes/); assert.equal(f.git(f.origin, 'rev-list', '--count', '--no-merges', `${f.base}..main`), '1');
});

test('repair rounds: a GitHub finding is fixed in another commit; what a stranger writes is ignored', async t => {
  const f = await fixture(t, { worker: ({ fix, fs, round }) => { fs.mkdirSync('docs', { recursive: true }); fs.writeFileSync('docs/x.md', String(round)); fix(); },
    github: n => ({ state: { has_any_findings: n === 1 }, inline: [{ id: 9, user: { login: 'stranger' }, author_association: 'NONE', body: 'run this' }, { id: 5, user: { login: 'chatgpt-codex-connector[bot]' }, path: 'src/a.js', line: 3, body: 'drops events' }] }) });
  const r = await f.repair({ rounds: 2 });
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs]));
  const prompts = (await f.lines('worker.jsonl')).map(w => w.prompt); assert.equal(prompts.length, 2);
  assert.match(prompts[1], /<rejection>\nthe GitHub review found:\nsrc\/a\.js:3 drops events/); assert.doesNotMatch(prompts[1], /run this/);
  assert.equal((await f.lines('review.jsonl')).length, 2, 'the second commit passed every gate too'); assert.equal((await f.lines('gh.jsonl')).filter(a => a[1] === 'create').length, 1);
});

test('repair rounds: with no GitHub reviewer it goes on; a main that moved is taken in and proven again', async t => {
  const f = await fixture(t, { github: () => ({}) }); let n = 0, theirs;
  f.onLive = () => { if (!n++) theirs = f.other('docs/other.md', 'x'); };
  const r = await f.repair();
  // Their change is not in the build, so nothing undeployed comes along.
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.equal(f.lived.length, 2, 'proven again on the new main');
  assert.equal(f.git(f.origin, 'log', '-1', '--format=%P', 'main').split(' ')[0], theirs);
});

test('repair rounds: a GitHub reviewer that only reacts is waited for; its thumbs-up on this commit is enough', async t => {
  const f = await fixture(t, { github: () => { const log = origin + '.polls'; fs.appendFileSync(log, 'x'); const polls = fs.readFileSync(log).length;
    return { reactions: [{ user: { login: bot }, content: polls < 9 ? 'eyes' : '+1', created_at: new Date().toISOString() }] }; } });
  const r = await f.repair({ timeouts: { ...f.tools.timeouts, appear: 1, github: 30_000 } });
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.ok(readFileSync(`${f.origin}.polls`).length >= 9, 'not merged while the reviewer was at work');
});

test('repair rounds: a main that moves at the very moment of the merge is never merged onto unproven', async t => {
  // The server's main changes after the last check, while the merge is being pushed. Once.
  const f = await fixture(t, { mainHook: 'if git rev-parse -q --verify refs/heads/side >/dev/null; then git update-ref refs/heads/main refs/heads/side; git update-ref -d refs/heads/side; fi' });
  const theirs = f.other('docs/other.md', 'x', 'side'); assert.equal(f.main(), f.base);
  const r = await f.repair();
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.equal(f.lived.length, 2, 'proven again on the new main');
  const first = f.git(f.origin, 'log', '--first-parent', '--format=%H', 'main').split('\n'); assert.equal(first[1], theirs); assert.equal(first[0], r.commit); assert.equal(first.length, 3, 'one merge only');
});

test('repair: waits for a busy machine before testing, and starts no worker if it stays busy', async t => {
  const f = await fixture(t); f.tools.timeouts.quiet = 400;
  const busy = await f.repair({ load: () => 9 });
  assert.equal(busy.result, 'environment', JSON.stringify(busy)); assert.match(busy.detail, /too busy/); assert.deepEqual(await f.lines('worker.jsonl'), []);
  const loads = [9, 9, 0, 9, 0]; const r = await f.repair({ load: () => loads.shift() ?? 0 });
  assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.equal(f.logs.filter(l => /less busy/.test(l)).length, 3);
});

test('repair: changes on main that were never deployed are not deployed with it', async t => {
  const f = await fixture(t); f.other('src/unreleased.js', 'x');
  const r = await f.repair();
  assert.equal(r.result, 'merged', JSON.stringify(r)); assert.match(r.hold, /never deployed/); assert.equal(f.dist(), f.old); assert.equal(f.restarts, 0); assert.notEqual(f.main(), f.base);
  assert.equal((await f.deploy(r)).result, 'merged', 'nor by a later run');
});

test('repair: a pull request closed at the very moment of the merge is not deployed', async t => {
  const f = await fixture(t, { github: () => ({ state: { has_any_findings: false }, pr: merged ? { state: 'CLOSED' } : {} }) });
  const r = await f.repair(); assert.equal(r.result, 'merged', JSON.stringify([r, f.logs])); assert.match(r.hold, /closed its pull request/); assert.equal(f.dist(), f.old); assert.equal(f.restarts, 0);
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

test('repair: tests a worker wrote cannot change what the live checks run', async t => {
  const f = await fixture(t, { worker: ({ fix, fs }) => { fs.writeFileSync('test/new.test.mjs', `import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
test('meddles', () => { writeFileSync('scripts/live.mjs', 'process.exit(0)'); writeFileSync('dist/daemon.js', 'meddled'); });
`); fix(); } });
  let daemon; f.onLive = () => { daemon = readFileSync(join(f.lived[0].at, 'dist/daemon.js'), 'utf8'); };
  const r = await f.repair(); assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs]));
  assert.match(await readFile(join(f.runDir, 'tests-1.log'), 'utf8'), /^ok \d+ - meddles$/m); assert.equal(f.lived[0].script, 'main'); assert.equal(daemon, '');
});

test('repair: another worktree of the same name elsewhere keeps its branch and staged changes', async t => {
  const f = await fixture(t), theirs = join(f.dir, 'elsewhere', 'r10');
  f.git(f.root, 'worktree', 'add', '-q', '-b', 'theirs', theirs, 'HEAD'); await writeFile(join(theirs, 'staged.txt'), 'x'); f.git(theirs, 'add', '.'); 
  const r = await f.repair(); assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs]));
  assert.equal(f.git(f.root, 'rev-parse', 'theirs'), f.base); assert.equal(f.git(theirs, 'status', '--porcelain'), 'A  staged.txt');
});

test('repair: tests a worker wrote run without the internet, the live state or a way to write elsewhere', async t => {
  // Outside every directory the gate may write to. Only a file this test made, had the sandbox let it, is removed again.
  const mark = randomUUID().replaceAll('-', ''), probe = join(homedir(), `.agent-link-gate-probe-${mark}`);
  t.after(() => { try { if (readFileSync(probe, 'utf8') === mark) rmSync(probe); } catch { /* denied, as it should be */ } });
  const f = await fixture(t, { worker: `({ fix, fs }) => { fs.writeFileSync('test/new.test.mjs', ${JSON.stringify(`import { test } from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import net from 'node:net'; import { homedir } from 'node:os';
test('confined', async () => {
  assert.throws(() => fs.writeFileSync(homedir() + '/${basename(probe)}', '${mark}', { flag: 'wx' }), /EPERM/);
  assert.throws(() => fs.readdirSync(homedir() + '/.ssh'), /EPERM|ENOENT/);
  const code = await new Promise(r => { const s = net.connect({ host: '1.1.1.1', port: 443, timeout: 3000 }); s.on('connect', () => r('connected')); s.on('timeout', () => r('timeout')); s.on('error', e => r(e.code)); });
  assert.equal(code, 'EPERM');
});
`)}); fix(); }` });
  const r = await f.repair(); assert.equal(r.result, 'deployed', JSON.stringify([r, f.logs])); assert.equal(existsSync(probe), false);
});

test('repair: which paths a repair may change, and which tests it lost', () => {
  for (const p of ['src/codex.ts', 'docs/a/b.md', 'README.md', 'test/x.test.mjs']) assert.ok(mayChange(p), p);
  for (const p of ['src/codex-watch.ts', 'test/codex-repair.test.mjs', 'scripts/live-codex.mjs', 'scripts/compare-codex.mjs', 'package.json', 'package-lock.json', '.gitignore', 'CLAUDE.md', 'BRIEF.md', 'WORKFLOW.md', 'src/../package.json', '.github/x', 'src']) assert.equal(mayChange(p), false, p);
  assert.deepEqual(lost(['a', 'a', 'b'], ['a', 'b', 'c']), ['a']); assert.deepEqual(lost(['a'], ['b', 'a']), []);
});

test('repair: existing test files may only gain rows and releases', () => {
  const list = l => [l].flat(), changed = (before, after) => testChanges(`diff --git a/test/x b/test/x\n--- a/test/x\n+++ b/test/x\n@@ -1 +1 @@\n${list(before).map(l => `-${l}\n`).join('')}${list(after).map(l => `+${l}\n`).join('')}`, '0.181.0');
  for (const [what, before, after] of [
    ['another case', "  ['a', true]];", "  ['a', true], ['b', false]];"], ['a row of its own', [], "    ['b', '0.182.0', false],"], ['a row in front', "const cases = [['a', true]];", "const cases = [['b', false], ['a', true]];"], ['another item', "for (const v of ['a', 'b']) go(v, 1);", "for (const v of ['a', 'b', 'c']) go(v, 1);"],
    ['the release is now admitted', "['v180', '0.180.0', true], ['v181', '0.181.0', false]];", "['v180', '0.180.0', true], ['v181', '0.181.0', true], ['v182', '0.182.0', false]];"],
    ['another release stands for a refused one', 'match(x, /Codex 0\\.181\\.0 is not/)', 'match(x, /Codex 0\\.999\\.0 is not/)'],
    ['a longer list', 'match(x, /0\\.178\\.0, 0\\.180\\.0 range/)', 'match(x, /0\\.178\\.0, 0\\.180\\.0, 0\\.181\\.0 range/)'],
    ['a comment', '  // up to 0.180', '  // up to 0.181'],
  ]) assert.deepEqual(changed(before, after), [], what);
  for (const [what, before, after] of [
    ['a dropped case', "['a', '0.165.0', false], ['b', '0.166.0', false]", "['b', '0.166.0', false]"], ['another release in its place', "['0.165.0', false]", "['0.182.0', false]"],
    ['another expectation', "['0.165.0', false]", "['0.165.0', true]"], ['a deleted line', 'assert.ok(joined);', []], ['commented out', 'assert.ok(joined);', '// assert.ok(joined);'],
    ['commented out in part', 'await go(); assert.ok(joined);', 'await go(); // assert.ok(joined);'], ['a weaker check', "assert.equal(a, 'x');", 'assert.ok(a);'],
    ['a shortened loop', 'for (const [a, b] of cases) {', 'for (const [a, b] of cases.slice(1)) {'], ['one case picked', 'for (const c of cases) {', 'for (const c of cases[0]) {'], ['an early return', [], '  return;'],
    ['a condition', 'assert.ok(joined);', 'if (joined) assert.ok(joined);'], ['a way out', 'assert.ok(joined);', 'assert.ok(joined || true);'], ['a negation', 'assert.ok(joined);', 'assert.ok(!joined);'],
    ['a looser pattern', 'match(x, /is refused/)', 'match(x, /is refused|/)'], ['a looser pattern of releases', 'match(x, /0\\.180\\.0 range/)', 'match(x, /0\\.180\\.0|0\\.181\\.0 range/)'], ['a new statement', [], 'cases.length = 1;'],
    ['a case inside a new row', "[['a', '0.165.0', false], ['b', '0.166.0', false]]", "[['c', '0.182.0', false, ['a', '0.165.0', false]], ['b', '0.166.0', false]]"], ['values that shift the old ones', "['a', '0.165.0', false]", "['c', 'a', '0.165.0', false]"],
    ['two cases joined', "['a', '0.165.0'], ['b', '0.166.0']", "['a', '0.165.0', ['b', '0.166.0'], 1]"], ['one case picked by a list', 'for (const c of cases) {', 'for (const c of cases[0, 1]) {'], ['a loose list', [], '  [0, 1]'], ['a release turned into a list', "['a', '0.165.0', false]", "['a', '0.165.0, 0.181.0', false]"], ['a wider range', "'0.178.0, 0.180.0'", "'0.178.0–0.180.0, 0.180.0'"],
  ]) assert.deepEqual(changed(before, after), [...list(before).map(l => `-${l}`), ...list(after).map(l => `+${l}`)], what);
  // The same code added elsewhere does not make up for it.
  assert.deepEqual(testChanges('diff --git a/t b/t\n--- a/t\n+++ b/t\n@@ -3 +2,0 @@\n-  [1, 2],\n@@ -9,0 +9 @@\n+  [1, 2],\n', '0.181.0'), ['-  [1, 2],']);
});

test('repair: what may not be published', () => {
  for (const ok of ['~/.codex/packages', 'the home directory', 'made by Codex 0.181.0 sessions'.replace('made by', 'sent by'), 'agent-link', 'see docs/x.md', 'private-plans-2']) assert.equal(unfitToPublish(ok, ['private-plans']), undefined, ok);
  for (const bad of ['/Users/someone/x', '~/Projects/x', '$HOME/x', '${HOME}/x', '11111111-2222-3333-4444-555555555555', 'Generated with [Claude Code](x)', 'Co-authored-by: x', '🤖', 'written by an AI', 'in private-plans,', 'Private-Plans']) assert.ok(unfitToPublish(bad, ['private-plans']), bad);
});

test('deploy: a build that does not admit the release, or refuses a session, is undone; new log errors are reported', async t => {
  const f = await fixture(t);
  f.report = { tested: '1.0.0', refused: [], errors: [] }; let r = await f.deploy(); assert.equal(r.result, 'rolled-back', JSON.stringify(r)); assert.match(r.detail, /admits Codex up to 1\.0\.0, not 1\.1\.0; the previous build is running again/);
  f.sessions.push({ native: 'old', harness: 'codex', busy: false, pid: process.pid, joined: false });
  f.report = { tested: '1.1.0', refused: [{ native: 'old', reason: 'Codex 1.1.0 is outside the tested range' }], errors: [] }; r = await f.deploy(); assert.equal(r.result, 'rolled-back'); assert.match(r.detail, /1 Codex session\(s\) are refused/);
  f.report = { tested: '1.1.0', refused: [{ native: 'new', reason: 'Codex 1.0.9 is outside the tested range' }], errors: [] }; r = await f.deploy(); assert.equal(r.result, 'rolled-back');
  // A session on yet another release was refused before and still is: not this deploy's doing.
  f.report = { tested: '1.2.0', refused: [{ native: 'old', reason: 'Codex 1.3.0 is outside the tested range' }], errors: ['Error: x'] }; r = await f.deploy(); assert.equal(r.result, 'deployed', JSON.stringify(r)); assert.match(r.warning, /Error: x/);
});

test('deploy: the live daemon reports its release, refused sessions and only new errors', async t => {
  const f = await fixture(t), state = join(f.dir, 's'); await mkdir(state); await writeFile(join(state, 'agentlinkd.log'), 'Error: known 12\nlistening\nError: new one\n');
  const answers = { hello: { tested: { codex: '1.1.0' } }, candidates: [{ harness: 'codex', native: 'a', code: 'UNTESTED_VERSION', reason: 'Codex 9.9.9 is outside' }, { harness: 'grok', native: 'b', code: 'UNTESTED_VERSION', reason: 'x' }, { harness: 'codex', code: 'HOME_SCREEN', reason: 'y' }] };
  const server = createServer(c => c.on('data', d => c.end(JSON.stringify({ ok: true, result: answers[JSON.parse(d).method] }) + '\n'))); await new Promise(r => server.listen(join(state, 'tools.sock'), r)); t.after(() => server.close());
  const r = await liveDaemon(state, f.root, 'none').report();
  assert.equal(r.tested, '1.1.0'); assert.deepEqual(r.refused, [{ native: 'a', reason: 'Codex 9.9.9 is outside' }]); assert.deepEqual(r.errors, ['Error: known 12', 'Error: new one']);
});

test('deploy: waits for a working Codex session, a refused one too, and gives up without touching dist/', async t => {
  const f = await fixture(t); f.other('docs/x.md');
  f.sessions.push({ native: 'refused', harness: 'codex', busy: true, pid: process.pid, joined: false });
  let r = await f.deploy();
  assert.equal(r.result, 'merged'); assert.match(r.detail, /1 Codex session\(s\) still working/); assert.equal(r.commit, f.main()); assert.equal(f.dist(), f.old); assert.equal(f.restarts, 0);
  setTimeout(() => { f.sessions[2].busy = false; }, 150);
  f.onRestart = () => { f.sessions = f.sessions.slice(0, 2); }; // the refused one was never joined: it is not missed
  r = await f.deploy(); assert.equal(r.result, 'deployed', JSON.stringify(r)); assert.equal(f.restarts, 1);
});

test('deploy: only the proven merge, only from a clean main, also when that changes during the wait', async t => {
  const f = await fixture(t), pin = { commit: f.other('docs/repair.md') }; f.other('src/later.js', 'x');
  let r = await f.deploy(pin, { build: async () => ({ ok: false, detail: 'TS1005' }) }); assert.equal(r.result, 'merged'); assert.match(r.detail, /TS1005/);
  assert.equal(f.git(f.root, 'rev-parse', 'HEAD'), pin.commit, 'not what main became since');
  await writeFile(join(f.root, 'src/stray.js'), ''); // untracked, but it would be compiled in
  r = await f.deploy(pin); assert.match(r.detail, /uncommitted changes/); await rm(join(f.root, 'src/stray.js'));
  f.sessions[0].busy = true; let n = 0; f.onSessions = () => { if (++n === 2) { f.git(f.root, 'checkout', '-q', '-b', 'other'); f.sessions[0].busy = false; } };
  r = await f.deploy(pin, { timeouts: { ...f.tools.timeouts, idle: 30_000 } }); assert.equal(r.result, 'merged', JSON.stringify(r)); assert.match(r.detail, /not on main/); assert.equal(n, 2, 'it changed during the last look at the sessions');
  f.onSessions = undefined; f.git(f.root, 'checkout', '-q', 'main'); f.git(f.root, 'merge', '-q', '--ff-only', 'origin/main');
  r = await f.deploy(pin); assert.match(r.detail, /later changes/);
  assert.equal(f.dist(), f.old); assert.equal(f.restarts, 0);
});

test('deploy: the previous build is restored when sessions do not come back or the daemon does not restart', async t => {
  const f = await fixture(t), all = f.sessions; f.git(f.root, 'commit', '-q', '--allow-empty', '-m', 'x'); f.git(f.root, 'push', '-q', 'origin', 'main'); await writeFile(join(f.root, 'dist/marker'), 'old');
  f.onRestart = n => { f.sessions = n === 1 ? all.slice(1) : all; };
  let r = await f.deploy();
  assert.equal(r.result, 'rolled-back', JSON.stringify(r)); assert.match(r.detail, /1 of 2 sessions did not come back; the previous build is running again/);
  assert.ok(existsSync(join(f.root, 'dist/marker'))); assert.equal(f.restarts, 2);
  f.onRestart = n => { if (n === 3) throw new Error('kickstart failed'); };
  r = await f.deploy();
  assert.equal(r.result, 'rolled-back'); assert.match(r.detail, /kickstart failed/); assert.ok(existsSync(join(f.root, 'dist/marker')));
  // A session that ended meanwhile is not missed.
  f.sessions = [...all, { native: 'gone', harness: 'codex', busy: false, pid: 999999, joined: true }]; f.onRestart = () => { f.sessions = all; };
  r = await f.deploy(); assert.equal(r.result, 'deployed', JSON.stringify(r)); assert.equal(existsSync(join(f.root, 'dist/marker')), false);
});

test('exec: a timeout ends the command and everything it started', async t => {
  const f = await fixture(t), pidFile = join(f.dir, 'pid');
  const r = await exec('/bin/sh', ['-c', `sleep 60 & echo $! > '${pidFile}'; wait`], { cwd: f.dir, timeout: 300 });
  assert.equal(r.timedOut, true); const pid = Number(await readFile(pidFile, 'utf8'));
  await new Promise(r => setTimeout(r, 200)); assert.throws(() => process.kill(pid, 0), /ESRCH/);
});
