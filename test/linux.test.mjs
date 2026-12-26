// Boundary owner: what differs on Linux, checked on every system.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { workerSupport } from '../dist/peer-pid.js';
import { linux } from './platform.mjs';

const scratch = t => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); const dir = mkdtempSync(resolve('.build/runtime/lx-')); t.after(() => rmSync(dir, { recursive: true, force: true })); return dir; };

test('spawn: refused at once where a worker\'s process cannot be proven, before anything is started, reserved or created', async t => {
  assert.deepEqual(workerSupport('darwin'), { supported: true }); assert.equal(workerSupport('linux').supported, false); assert.equal(workerSupport('win32').supported, false);
  const root = scratch(t), state = join(root, 's'), bin = join(root, 'bin'), calls = join(root, 'calls'), repo = join(root, 'repo');
  mkdirSync(bin); mkdirSync(repo); execFileSync('git', ['init', '-q', repo]);
  // Working stand-ins for everything a spawn needs, so nothing but the refusal can stop it. Each records that it was run.
  for (const name of ['tmux', 'codex', 'git', 'ps', 'lsof']) { writeFileSync(join(bin, name), `#!/bin/sh\necho ${name} >> '${calls}'\n`); chmodSync(join(bin, name), 0o755); }
  // On a Mac, the same program told that it runs on Linux.
  const pretend = linux ? [] : ['--import', 'data:text/javascript,Object.defineProperty(process,"platform",{value:"linux"})'];
  const run = (...args) => new Promise(done => { const from = Date.now(); execFile(process.execPath, [...pretend, 'dist/cli.js', ...args], { timeout: 20_000,
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: root, AGENT_LINK_STATE: state } }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr, ms: Date.now() - from })); });
  const r = await run('spawn', 'codex', '--name', 'w1', '--cwd', repo, '--worktree', join(root, 'tree'), '--json');
  assert.equal(r.code, 1, r.stderr); assert.ok(r.ms < 5000, `${r.ms} ms`);
  const { reason, ...rest } = JSON.parse(r.stdout); assert.deepEqual(rest, { state: 'unsupported', name: 'w1', code: 'WORKERS_UNSUPPORTED' });
  assert.match(reason, /worker spawning is macOS-only for now/); assert.match(reason, /Messaging between sessions is unaffected/);
  assert.equal(existsSync(calls), false, 'no tmux, git or codex was run'); assert.deepEqual(readdirSync(root).sort(), ['bin', 'repo'], 'no state directory, daemon or worktree');
  // Where the CLI describes itself, it says the same.
  assert.ok((await run('help')).stdout.includes(`On this machine: messaging; ${reason}.`));
});
