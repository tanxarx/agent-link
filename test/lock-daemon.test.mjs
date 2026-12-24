// Boundary owner: the real daemon process's lock against a failing `ps` (a failing `ps` first on PATH; no test switch).
// Catches: a second daemon reading "ps failed" as "the first daemon is gone" and removing its lock and sockets.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, lstatSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const node = process.execPath;
// Inside the checkout, with a short name: Unix socket paths are limited to 104 bytes.
const runtime = prefix => { mkdirSync('.build/runtime', { recursive: true, mode: 0o700 }); return mkdtempSync(resolve(`.build/runtime/${prefix}`)); };

test('lock: with ps failing, a second daemon start exits with a retryable error and the first keeps its lock and sockets', async t => {
  const state = runtime('id-');
  writeFileSync(join(state, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  const bin = join(state, 'bin'); mkdirSync(bin);
  writeFileSync(join(bin, 'ps'), '#!/bin/sh\necho "ps: simulated failure" >&2\nexit 1\n'); chmodSync(join(bin, 'ps'), 0o755);
  // Both paths pinned: an inherited AGENT_LINK_SOCKET must never point this test at another daemon.
  const env = { ...process.env, AGENT_LINK_STATE: state, AGENT_LINK_SOCKET: join(state, 'tools.sock') };
  const first = spawn(node, ['dist/daemon.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  first.stdout.resume(); let firstErr = ''; first.stderr.on('data', d => { firstErr += d; });
  t.after(async () => { if (first.exitCode === null && first.signalCode === null) { first.kill('SIGTERM'); await new Promise(r => first.once('exit', r)); } rmSync(state, { recursive: true, force: true }); });
  const cli = (...args) => JSON.parse(execFileSync(node, ['dist/cli.js', ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  for (let n = 0; ; n++) { try { cli('status'); break; } catch { if (n > 100) throw new Error(`daemon did not start: ${firstErr}`); await sleep(30); } }
  const lock = readFileSync(join(state, 'daemon.json'), 'utf8');
  assert.equal(JSON.parse(lock).sockets.length >= 1, true);
  // A second daemon that takes over instead of refusing keeps running. The child owns the deadline so it
  // disappears as soon as the child exits, and 'close' means we have read all of stderr.
  const second = spawn(node, ['dist/daemon.js'], { env: { ...env, PATH: `${bin}:${process.env.PATH}` },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000, killSignal: 'SIGKILL' });
  let err = ''; second.stdout.resume(); second.stderr.on('data', d => { err += d; });
  const code = await new Promise(r => second.once('close', r));
  assert.equal(code, 1); assert.match(err, /try again/, err);
  assert.equal(readFileSync(join(state, 'daemon.json'), 'utf8'), lock, 'the first daemon\'s lock file is unchanged');
  for (const { path } of JSON.parse(lock).sockets) assert.ok(lstatSync(path).isSocket(), `${path} is still there`);
  assert.equal(cli('status').paused, false, 'the first daemon still answers');
});
