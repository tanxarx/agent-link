import './sockets.cjs';
import { ownCodexHome } from './codex-home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { cases } from '../.github/partition.mjs';
import { jobs, notOnLinux, plan } from '../.github/plan.mjs';

test('CI: partitions cover new and repeated cases exactly once, and ordinary imports run them all', () => {
  // Exercise the actual matrix, including a missing machine, a new file and more cases than fit evenly.
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const parts = [...workflow.matchAll(/^ +part: \[([^\]]+)\]/gm)].flatMap(m => m[1].split(/,\s*/));
  assert.deepEqual(parts.sort(), [...jobs, 'linux'].sort());
  const files = [...readdirSync('test'), 'a new file.test.mjs'];
  const inputs = jobs.flatMap(part => plan(part, files));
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

/** The workflow's own test step for this job (`packed`: the package jobs) in a folder with these test files. `log()` is what has come out so far. */
function step(t, part, files, env = {}) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/ci-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync('.github', join(dir, '.github'), { recursive: true }); mkdirSync(join(dir, 'test'));
  for (const [file, body] of Object.entries(files)) writeFileSync(join(dir, `test/${part === 'packed' ? file : file + '.test'}.mjs`), `import { test } from 'node:test'; ${body}`);
  writeFileSync(join(dir, 'tanxarx-agent-link-0.0.0.tgz'), '');
  const named = part === 'packed' ? 'Install and exercise the package' : 'Test', workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const script = new RegExp(`- name: ${named}\\n(?: +env:\\n(?: {10}.*\\n)+)? +shell: bash\\n +run: \\|\\n((?: {10}.*\\n|\\n)+)`).exec(workflow)[1].replaceAll('${{ matrix.part }}', part);
  const { NODE_TEST_CONTEXT, ...rest } = process.env; // this process's own runner
  const run = spawn('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], { cwd: dir, detached: true, env: { ...rest, RUNNER_TEMP: dir, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { try { process.kill(-run.pid, 'SIGKILL'); } catch {} });
  let log = ''; run.stdout.on('data', d => { log += d; });
  return { run, log: () => log, exit: new Promise(done => run.once('close', done)) };
}

for (const part of ['other', 'linux']) test(`CI: a test that hangs is named in the log of ${part} while it hangs, and what came before it is there`, async t => {
  // Two hanging files: node --test prints nothing of the later one, and of neither which test has started.
  const hang = name => `test('done before', () => {}); test('${name}', () => new Promise(() => setInterval(() => {}, 1000)));`;
  const { run, log } = step(t, part, { a: "test('quick', () => {});", b: hang('first hang'), c: hang('second hang') }, { AGENT_LINK_CI_QUIET: '500' });
  const named = name => new RegExp(`^# Still running after \\d+ s: ${name}$`, 'm').test(log());
  for (const end = Date.now() + 30_000; Date.now() < end && !(named('b.test.mjs: first hang') && named('c.test.mjs: second hang')); ) await new Promise(r => setTimeout(r, 50));
  // Read while everything still runs, so nothing here was flushed by an exit.
  assert.equal(run.exitCode, null); assert.ok(named('b.test.mjs: first hang') && named('c.test.mjs: second hang'), log());
  assert.match(log(), /^ok 1 - quick$/m); assert.doesNotMatch(log(), /running after \d+ s: a\.test/);
});

test('CI: a package job names the test that hangs too, and fails when one fails', async t => {
  const { run, log } = step(t, 'packed', { packed: "test('installs', () => {}); test('daemon hangs', () => new Promise(() => setInterval(() => {}, 1000)));" }, { AGENT_LINK_CI_QUIET: '500' });
  const named = () => /^# Still running after \d+ s: packed\.mjs: daemon hangs$/m.test(log());
  for (const end = Date.now() + 30_000; Date.now() < end && !named(); ) await new Promise(r => setTimeout(r, 50));
  assert.equal(run.exitCode, null); assert.ok(named(), log()); assert.match(log(), /^ok 1 - installs$/m);
  assert.equal(await step(t, 'packed', { packed: "test('good', () => {});" }).exit, 0);
  assert.equal(await step(t, 'packed', { packed: "test('good', () => {}); test('bad', () => { throw new Error('no'); });" }).exit, 1);
  // Nothing else in the workflow runs tests past the two files that do this.
  assert.doesNotMatch(readFileSync('.github/workflows/ci.yml', 'utf8'), /node --test|npm (run )?test/);
});

test('CI: a job passes only when every test passed; the Linux job may also skip one, with a printed reason', async t => {
  const good = "test('good', () => {});", cases = [['other', good, 0], ['other', `${good} test('bad', () => { throw new Error('no'); });`, 1],
    ['other', `${good} test('left out', { skip: 'a reason' }, () => {});`, 1], ['linux', `${good} test('left out', { skip: 'a reason' }, () => {});`, 0],
    ['linux', `${good} test('left out', { skip: true }, () => {});`, 1], ['linux', `${good} test('bad', () => { throw new Error('no'); });`, 1]];
  for (const [part, body, code] of cases) {
    const s = step(t, part, { a: body });
    assert.equal(await s.exit, code, `${part}: ${body}\n${s.log()}`);
  }
});

test('CI: the Linux job runs every test file, a new one too, except those left out by name for a reason', () => {
  const files = [...readdirSync('test').filter(f => f.endsWith('.test.mjs')), 'a new file.test.mjs'], run = plan('linux', files).map(i => i.file);
  assert.deepEqual([...run, ...notOnLinux.keys()].sort(), files.sort(), 'each file once, and no reason for a file that is gone');
  for (const [file, reason] of notOnLinux) assert.ok(reason.length > 20, file);
  for (const core of ['messaging', 'linux', 'router', 'codex-proxy', 'stubs', 'peer-deliver', 'cli', 'lock-daemon', 'mcp']) assert.ok(run.includes(`${core}.test.mjs`), core);
  assert.doesNotMatch(readFileSync('.github/workflows/ci.yml', 'utf8'), /secrets\./);
});

test('every test file refuses Claude\'s shared socket folder and the real home, in the programs it starts too', async () => {
  for (const file of readdirSync('test').filter(f => f.endsWith('.test.mjs') || f === 'packed.mjs')) assert.match(readFileSync(join('test', file), 'utf8'), /^(\/\/.*\n)*import '\.\/sockets\.cjs';\n/, `${file} loads test/sockets.cjs first`);
  mkdirSync('.build', { recursive: true }); const dir = mkdtempSync(resolve('.build/so-')), file = join(dir, 'x.test.mjs');
  try {
    const run = (body, more = {}) => new Promise(done => {
      writeFileSync(file, `import ${JSON.stringify(resolve('test/sockets.cjs'))};\nimport fs from 'node:fs'; import net from 'node:net'; import { spawnSync } from 'node:child_process';\n${body}`);
      const env = { ...process.env, ...more }; for (const k of ['NODE_TEST_CONTEXT', 'NODE_OPTIONS', 'AGENT_LINK_TEST_REFUSED']) delete env[k];
      const p = spawn('/bin/sh', ['-c', 'unset NODE_OPTIONS AGENT_LINK_TEST_REFUSED; exec "$0" "$@"', process.execPath, file], { cwd: dir, env }); mkdirSync(join(dir, '.build'), { recursive: true });
      let err = ''; p.stderr.on('data', d => { err += d; }); p.on('exit', status => done({ status, err }));
    });
    assert.deepEqual(await run("fs.writeFileSync('in', 'x')"), { status: 0, err: '' });
    assert.deepEqual(await run("if (process.env.CODEX_HOME || process.env.CLAUDE_CONFIG_DIR) process.exit(3)", { CODEX_HOME: '/x', CLAUDE_CONFIG_DIR: '/y' }), { status: 0, err: '' }, 'folders named in the shell are not used');
    // The second look, apart from the first: a file that starts Codex refuses a Codex home that is not a test's, also without test/sockets.cjs.
    const bare = `await import(${JSON.stringify(resolve('test/codex-home.mjs'))});`, alone = env => new Promise(done => { const p = spawn(process.execPath, ['--input-type=module', '-e', bare], { env: { ...process.env, ...env } }); let err = ''; p.stderr.on('data', d => { err += d; }); p.on('exit', status => done({ status, err })); });
    const no = await alone({ CODEX_HOME: join(userInfo().homedir, '.codex') }); assert.equal(no.status, 1); assert.match(no.err, /CODEX_HOME makes .*\.codex the Codex home, which is not this test's/); assert.equal((await alone({ CODEX_HOME: '' })).status, 0);
    assert.throws(() => ownCodexHome({ HOME: userInfo().homedir }), /HOME makes .* the Codex home/); assert.ok(ownCodexHome({ HOME: resolve('.build/x') }));
    const starts = /startDaemon\(|dist\/cli\.js|dist\/daemon\.js|'dist', 'cli\.js'|agent-link (codex|ensure|spawn)|new Codex\(|agent-linkd|'ensure'|setup-home/;
    for (const file of readdirSync('test').filter(f => /\.test\.mjs$|^packed\.mjs$/.test(f))) { const text = readFileSync(join('test', file), 'utf8'); if (starts.test(text)) assert.match(text, /from '\.\/codex-home\.mjs'|import '\.\/codex-home\.mjs'/, `${file} loads test/codex-home.mjs`); }
    // Through links: a folder on the way, and a link at the end.
    symlinkSync('/tmp/cc-socks-none', join(dir, 'way')); symlinkSync('way/x.sock', join(dir, 'end'));
    // Nothing is made: each is refused before it happens, and the file fails although the program went on.
    for (const [what, body] of [['mkdirSync /tmp/cc-socks-none', "try { fs.mkdirSync('/tmp/cc-socks-none'); } catch {}"], ['listen /tmp/cc-socks-none/x.sock', "try { net.createServer().listen('/tmp/cc-socks-none/x.sock'); } catch {}"], ['connect /tmp/cc-socks-none/x.sock', "try { net.connect('/tmp/cc-socks-none/x.sock').on('error', () => {}); } catch {}"],
      [`connect ${join(userInfo().homedir, '.codex/none.sock')}`, `try { net.connect(${JSON.stringify(join(userInfo().homedir, '.codex/none.sock'))}).on('error', () => {}); } catch {}`],
      ['connect way/x.sock', "try { net.connect('way/x.sock').on('error', () => {}); } catch {}"], ['connect end', "try { net.connect('end').on('error', () => {}); } catch {}"], ['writeFileSync end', "try { fs.writeFileSync('end', 'x'); } catch {}"],
      ['mkdirSync /tmp/cc-socks-none', "spawnSync(process.execPath, ['-e', \"fs.mkdirSync('/tmp/cc-socks-none')\"], { env: {} });"], ['mkdirSync /tmp/cc-socks-none', "spawnSync('/bin/sh', ['-c', `'${process.execPath}' -e \"fs.mkdirSync('/tmp/cc-socks-none')\"`]);"]]) {
      const r = await run(body); assert.equal(r.status, 1, body); assert.ok(r.err.includes(`A test left its own folder:\n${what}\n`), r.err);
    }
  } finally { rmSync(dir, { recursive: true }); }
});
