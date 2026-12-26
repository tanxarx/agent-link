// Rehearses the compatibility-only release of WORKFLOW.md, section 9, on a copy of the tracked files: `node test/rehearse-release.mjs`.
// Not part of `npm test`, which it runs: it takes in admissions for releases that nothing lists yet, gives the copy the next patch
// version, and then the suite has to pass without any other edit. It works in a folder of .build that it
// makes itself, and removes only that one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// A one-letter name keeps the copy's socket paths under the system's limit. mkdir without `recursive` fails on one that exists: a
// worktree or another run is never touched.
mkdirSync('.build', { recursive: true });
// Two files need more room than a copy inside a checkout leaves: they put Claude's socket folder below their own. They read neither
// the list nor the version, and the real release runs them.
const tooDeep = ['linux.test.mjs', 'messaging.test.mjs'];
const root = [...'rstuvwxyz'].map(name => resolve('.build', name)).find(dir => {
  try { mkdirSync(dir); return true; } catch (error) { if (error.code === 'EEXIST') return false; throw error; } });
assert.ok(root, 'a free one-letter folder (r to z) in .build');
const state = join(root, '.build/state');
const run = (command, ...args) => execFileSync(command, args, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] });
try {
  for (const file of execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)) cpSync(file, join(root, file), { verbatimSymlinks: true });
  symlinkSync(realpathSync('node_modules'), join(root, 'node_modules'));
  const { VERIFIED_CODEX } = await import('../dist/admitted.js'), next = Number(VERIFIED_CODEX.at(-1).version.split('.')[1]) + 1;
  // The next release, a patch of it, one after that, and the gaps in today's list.
  const versions = ['0.165.0', '0.166.0', '0.167.2', '0.170.0', '0.174.0', '0.175.0', '0.177.4', '0.179.0', `0.${next}.0`, `0.${next}.1`, `0.${next + 1}.0`].map(version => {
    const run = `${version}-2027-01-05T10-00-00-000Z`, dir = join(state, 'codex-watch/runs', run); mkdirSync(dir, { recursive: true });
    for (const log of ['compare', 'lifecycle', 'resume-fork']) writeFileSync(join(dir, `${log}.log`), 'PASS\n');
    return { version, admitted_at: '2027-01-05T10:00:00.000Z', evidence: dir };
  });
  writeFileSync(join(state, 'codex-admitted.json'), JSON.stringify({ versions }));
  run(process.execPath, 'scripts/compat.mjs', 'fold', state, '--write');
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')), patched = version.replace(/\d+$/, n => Number(n) + 1);
  for (const [file, from, times] of [['package.json', `"version": "${version}"`, 1], ['package-lock.json', `"version": "${version}"`, 2], ['README.md', `agent-link-${version}.tgz`, 1], ['CHANGELOG.md', `## ${version}\n`, 1]]) {
    let text = readFileSync(join(root, file), 'utf8');
    for (let i = 0; i < times; i++) { assert.ok(text.includes(from), `${file}: ${from}`); text = text.replace(from, file === 'CHANGELOG.md' ? `## ${patched}\n\n- Codex 0.${next}.0.\n\n${from}` : from.replace(version, patched)); }
    writeFileSync(join(root, file), text);
  }
  run('git', 'init', '-q'); run('git', 'add', '.');
  run('npm', 'run', 'build'); run(process.execPath, '--test', ...readdirSync('test').filter(f => f.endsWith('.test.mjs') && !tooDeep.includes(f)).map(f => `test/${f}`));
  console.log(`Rehearsed ${patched} and ${versions.length} admissions: the suite passes (not run: ${tooDeep.join(', ')}).`);
} finally { rmSync(root, { recursive: true, force: true }); }
