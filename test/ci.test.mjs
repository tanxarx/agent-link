import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { cases } from '../.github/partition.mjs';
import { jobs, plan } from '../.github/plan.mjs';

test('CI: partitions cover new and repeated cases exactly once, and ordinary imports run them all', () => {
  // Exercise the actual matrix, including a missing machine, a new file and more cases than fit evenly.
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const parts = [...workflow.matchAll(/^ +part: \[([^\]]+)\]/gm)].flatMap(m => m[1].split(/,\s*/));
  assert.deepEqual(parts.sort(), [...jobs].sort());
  const files = [...readdirSync('test'), 'a new file.test.mjs'];
  const inputs = parts.flatMap(part => plan(part, files));
  const register = lane => {
    const seen = [];
    const url = 'file:///test/example.test.mjs' + (lane ? '?part=' + lane : '');
    const run = cases(url, (name, i) => seen.push([name, i]));
    for (let i = 0; i < 57; i++) run(`table row ${i % 5}`, i);
    return seen;
  };
  const all = register();
  assert.equal(all.length, 57);
  for (const file of files.filter(f => f.endsWith('.test.mjs'))) {
    const entries = inputs.filter(input => input.file === file);
    const combined = entries.flatMap(input => register(input.lane));
    assert.deepEqual(combined.sort((a, b) => a[1] - b[1]), all, file);
  }
  assert.throws(() => plan('unknown', files));
  for (const bad of ['1/1', '-1/2', '0/0', 'wrong']) assert.throws(() => register(bad));
});

test('CI: a test that hangs is named in the log while it hangs, and what came before it is there', { skip: process.platform === 'win32' }, async t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/ci-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync('.github', join(dir, '.github'), { recursive: true }); mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'test/a.test.mjs'), "import { test } from 'node:test'; test('quick', () => {});");
  // Two hanging files: node --test prints nothing of the later one, and of neither which test has started.
  for (const [file, name] of [['b', 'first hang'], ['c', 'second hang']])
    writeFileSync(join(dir, `test/${file}.test.mjs`), `import { test } from 'node:test'; test('done before', () => {}); test('${name}', () => new Promise(() => setInterval(() => {}, 1000)));`);
  // The workflow's own step, with its filter.
  const step = /- name: Test\n +shell: bash\n +run: \|\n((?: {10}.*\n|\n)+)/.exec(readFileSync('.github/workflows/ci.yml', 'utf8'))[1].replaceAll('${{ matrix.part }}', 'other');
  const { NODE_TEST_CONTEXT, ...env } = process.env; // this process's own runner
  const run = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step], { cwd: dir, detached: true, env: { ...env, AGENT_LINK_CI_QUIET: '500' }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { try { process.kill(-run.pid, 'SIGKILL'); } catch {} });
  let log = ''; run.stdout.on('data', d => { log += d; });
  const named = name => new RegExp(`^# Still running after \\d+ s: ${name}$`, 'm').test(log);
  for (const end = Date.now() + 30_000; Date.now() < end && !(named('b.test.mjs: first hang') && named('c.test.mjs: second hang')); ) await new Promise(r => setTimeout(r, 50));
  // Read while everything still runs, so nothing here was flushed by an exit.
  assert.equal(run.exitCode, null); assert.ok(named('b.test.mjs: first hang') && named('c.test.mjs: second hang'), log);
  assert.match(log, /^ok 1 - quick$/m); assert.doesNotMatch(log, /running after \d+ s: a\.test/);
});
