// Boundary owner: what a live script's isolated daemon admits (scripts/live-admit.mjs), and that a live script
// refuses a Codex outside it before starting anything. The live Codex runs themselves are check:ex5 / check:ex6.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile, chmod } from 'node:fs/promises';
import { existsSync, readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve, join } from 'node:path';
import { isolatedAdmissions, admitInto, requireAdmitted, prepareAdmission } from '../scripts/live-admit.mjs';
import { readAdmitted } from '../dist/admitted.js';

const LIVE = { versions: [
  { version: '0.167.0', admitted_at: '2026-11-06T07:01:01.671Z', evidence: '/live/runs/0.167.0' },
  { version: '0.175.0', admitted_at: '2026-12-09T09:06:00.010Z', evidence: '/live/runs/0.175.0' }] };

async function fixture(t, { live = LIVE, codexVersion = '0.175.0' } = {}) {
  await mkdir(resolve('.build/runtime'), { recursive: true });
  const root = await mkdtemp(resolve('.build/runtime/la-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const liveState = join(root, 'live'), state = join(root, 'iso'), bin = join(root, 'bin'), calls = join(root, 'codex-calls');
  await mkdir(liveState); await mkdir(state); await mkdir(bin);
  if (live) await writeFile(join(liveState, 'codex-admitted.json'), JSON.stringify(live));
  // A fake codex that records every invocation: only --version may run before the refusal.
  const codex = join(bin, 'codex');
  await writeFile(codex, `#!/bin/sh\necho "$*" >> ${JSON.stringify(calls)}\n[ "$1" = --version ] && echo "codex-cli ${codexVersion}"\nexit 0\n`);
  await chmod(codex, 0o755);
  return { root, liveState, state, bin, codex, calls };
}

test('live-admit: with no qualifying release, the isolated state admits exactly the live install\'s admissions', async t => {
  const f = await fixture(t);
  const before = await readFile(join(f.liveState, 'codex-admitted.json'));
  const r = prepareAdmission(f.state, { env: { AGENT_LINK_STATE: f.liveState }, codex: f.codex });
  assert.equal(r.version, '0.175.0');
  assert.equal(r.file, join(f.state, 'codex-admitted.json'));
  assert.deepEqual(readAdmitted(r.file), LIVE.versions);
  assert.deepEqual(await readFile(join(f.liveState, 'codex-admitted.json')), before, 'the live state is only read');
});

test('live-admit: AGENT_LINK_QUALIFY admits only the qualifying release, nothing from the live install', async t => {
  const f = await fixture(t, { codexVersion: '0.176.0' });
  const before = await readFile(join(f.liveState, 'codex-admitted.json'));
  const r = prepareAdmission(f.state, { env: { AGENT_LINK_STATE: f.liveState, AGENT_LINK_QUALIFY: '0.176.0' }, codex: f.codex });
  assert.equal(r.version, '0.176.0');
  const admitted = readAdmitted(r.file);
  assert.deepEqual(admitted.map(a => a.version), ['0.176.0']);
  assert.equal(admitted[0].evidence, 'qualifying');
  assert.deepEqual(await readFile(join(f.liveState, 'codex-admitted.json')), before);
});

test('live-admit: a qualifying run is not checked against the standalone CLI, which may be another release', async t => {
  // The watcher's steady step qualifies the managed daemon's release while ~/.local/bin/codex is older.
  const f = await fixture(t, { live: null, codexVersion: '0.174.0' });
  const r = prepareAdmission(f.state, { env: { AGENT_LINK_STATE: f.liveState, AGENT_LINK_QUALIFY: '0.175.0' }, codex: f.codex });
  assert.equal(r.version, '0.175.0');
  assert.deepEqual(readAdmitted(r.file).map(a => a.version), ['0.175.0']);
  assert.equal(existsSync(f.calls), false, 'codex was never asked for its version');
});

test('live-admit: no live admissions leaves only the built-in range, and writes no file', async t => {
  const f = await fixture(t, { live: null, codexVersion: '0.173.2' });
  assert.deepEqual(isolatedAdmissions({ AGENT_LINK_STATE: f.liveState }), []);
  assert.equal(admitInto(f.state, []), undefined);
  assert.equal(existsSync(join(f.state, 'codex-admitted.json')), false);
  // An explicit env: the shell running the suite may itself set AGENT_LINK_QUALIFY.
  assert.equal(requireAdmitted([], f.codex, {}), '0.173.2', 'a built-in release needs no admission file');
});

test('live-admit: a Codex admitted nowhere is refused, naming the version and how to qualify it', async t => {
  const f = await fixture(t, { codexVersion: '0.180.0' });
  assert.throws(() => prepareAdmission(f.state, { env: { AGENT_LINK_STATE: f.liveState }, codex: f.codex }),
    /Codex 0\.180\.0 is not admitted \(admitted: .*0\.175\.0\).*AGENT_LINK_QUALIFY=0\.180\.0/);
  assert.equal(existsSync(join(f.state, 'codex-admitted.json')), false, 'nothing is written for a refused run');
});

const run = (args, env, cwd) => new Promise(done => {
  const started = Date.now();
  const p = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d);
  const kill = setTimeout(() => p.kill('SIGKILL'), 30_000);
  p.on('exit', code => { clearTimeout(kill); done({ code, out, ms: Date.now() - started }); });
});

// tui-steady prefers ~/.local/bin/codex over PATH, so its refusal is covered by the helper tests above, not here.
for (const script of ['live-codex.mjs --lifecycle', 'live-codex.mjs --resume-fork', 'live-peers.mjs', 'live-steer.mjs', 'live-spawn.mjs']) {
  test(`live-admit: ${script} stops at once on a Codex admitted nowhere, before any app-server or pane`, async t => {
    const f = await fixture(t, { codexVersion: '0.180.0' });
    const [file, ...args] = script.split(' ');
    const env = { ...process.env, PATH: `${f.bin}:${process.env.PATH}`, AGENT_LINK_STATE: f.liveState };
    delete env.AGENT_LINK_QUALIFY;
    const r = await run([resolve('scripts', file), ...args], env, f.root);
    assert.notEqual(r.code, 0, r.out);
    assert.match(r.out, /Codex 0\.180\.0 is not admitted .*AGENT_LINK_QUALIFY=0\.180\.0/);
    assert.ok(r.ms < 15_000, `refused after ${r.ms} ms`);
    assert.deepEqual((await readFile(f.calls, 'utf8')).trim().split('\n'), ['--version'], 'codex ran only for its version');
    const isolated = readdirSync(join(f.root, '.build', 'live'));
    assert.equal(isolated.length, 1);
    assert.deepEqual(readdirSync(join(f.root, '.build', 'live', isolated[0])).filter(n => n.endsWith('.sock') || n === 'runtime.log'), [],
      'no daemon, app-server or log was started');
  });
}
