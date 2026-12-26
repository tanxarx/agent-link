// Boundary owner: the real packaged daemon/CLI process and SQLite persistence.
// Catches broken executable paths, IPC framing, concurrent-daemon recovery and persistent pause.
// Router tests cannot catch these process/transport failures. No test-only production switches.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readStart } from '../dist/identity.js';
import { stopDaemon } from '../dist/stop.js';
import { otherStart } from './platform.mjs';
const node = process.execPath;

test('CLI: daemon status, list, pause/resume and clean restart use owner-controlled state', async t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const state = mkdtempSync(resolve('.build/runtime/cli-'));
  writeFileSync(join(state, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  const env = { ...process.env, AGENT_LINK_STATE: state };
  const start = () => spawn(node, ['dist/daemon.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let daemon = start(); let stderr = '';
  const attach = child => { child.stdout.resume(); child.stderr.on('data', data => { stderr += data; }); };
  attach(daemon);
  const cli = (...args) => JSON.parse(execFileSync(node, ['dist/cli.js', ...args], { env, encoding: 'utf8' }));
  const wait = async () => {
    for (let n = 0; n < 100; n++) {
      try { return cli('status'); } catch { await sleep(30); }
    }
    throw new Error(`daemon did not start: ${stderr}`);
  };
  const stop = async (signal = 'SIGTERM') => {
    daemon.kill(signal);
    await new Promise(resolve => daemon.once('exit', resolve));
  };
  t.after(async () => {
    if (daemon.exitCode === null && daemon.signalCode === null) await stop();
    rmSync(state, { recursive: true });
  });
  assert.equal((await wait()).paused, false);
  assert.deepEqual(cli('list').filter(p => p.harness !== 'service'), []);
  assert.deepEqual(cli('trace'), []);
  assert.equal(cli('hello').api, 1);
  assert.equal(cli('endpoints', '--include-left')[0].harness, 'service');
  assert.deepEqual(cli('messages', '{"after_seq":0,"limit":1}').messages, []);
  assert.deepEqual(cli('candidates'), []);
  assert.equal(cli('pause').paused, true);
  const watcher = spawn(node, ['dist/cli.js', 'subscribe', String(cli('hello').seq)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let events = ''; watcher.stdout.on('data', chunk => { events += chunk; }); watcher.stderr.resume();
  t.after(() => watcher.kill('SIGKILL'));
  cli('pause');
  for (let n = 0; n < 100 && !events.includes('"type":"paused"'); n++) await sleep(20);
  assert.ok(events.includes('"type":"paused"'), 'CLI streams event lines');
  watcher.kill('SIGINT'); await new Promise(resolve => watcher.once('exit', resolve));
  const rejected = spawn(node, ['dist/cli.js', 'resolve', 'msg_missing', 'done'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let error = ''; rejected.stderr.on('data', chunk => { error += chunk; });
  assert.equal(await new Promise(resolve => rejected.once('exit', resolve)), 1); assert.match(error, /unknown message/);
  const second = start(); attach(second);
  assert.equal(await new Promise(resolve => second.once('exit', resolve)), 1);
  assert.equal(cli('status').paused, true);
  await stop(); daemon = start(); attach(daemon);
  assert.equal((await wait()).paused, true);
  assert.equal(cli('resume').paused, false);
  // Real daemon SIGKILL leaves its recorded socket behind; startup may remove only that inode.
  await stop('SIGKILL'); daemon = start(); attach(daemon);
  assert.equal((await wait()).paused, false);
  assert.equal(cli('status').unknown, 0);
});

test('CLI: stop ends only the process that wrote this state directory\'s record', async t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const state = mkdtempSync(resolve('.build/runtime/st-')), record = join(state, 'daemon.json');
  // A live process that is not a daemon: the pid a stale record may name after a reboot.
  const bystander = spawn('/bin/sleep', ['60'], { stdio: 'ignore' }); const gone = new Promise(r => bystander.once('exit', r));
  t.after(async () => { bystander.kill('SIGKILL'); await gone; rmSync(state, { recursive: true }); });
  // Never spawnSync: this process has to stay free to reap the bystander, or it lingers as a zombie.
  const stop = () => new Promise(done => execFile(node, ['dist/cli.js', 'stop'], { env: { ...process.env, AGENT_LINK_STATE: state } },
    (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })));
  const write = start => writeFileSync(record, JSON.stringify({ pid: bystander.pid, start, owner: 'x', sockets: [] }));
  const none = await stop(); assert.equal(none.status, 0); assert.match(none.stdout, /^No agent-link daemon is running/);
  write(otherStart);
  const reused = await stop(); assert.equal(reused.status, 0); assert.match(reused.stdout, /^No agent-link daemon is running/);
  write(undefined);
  const unsure = await stop(); assert.equal(unsure.status, 1); assert.match(unsure.stderr, /nothing was stopped/);
  assert.equal(bystander.exitCode ?? bystander.signalCode, null, 'the other process was never signalled');
  // A process that is the recorded one but does not answer as a daemon: the command cannot tell what it is doing.
  write(readStart(bystander.pid));
  const silent = await stop(); assert.equal(silent.status, 1); assert.match(silent.stderr, /does not say what it is doing/);
  assert.equal(bystander.exitCode ?? bystander.signalCode, null);
});

test('CLI: a daemon from before the daemon.stop method is stopped only with --force', async t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const state = mkdtempSync(resolve('.build/runtime/so-')), socket = join(state, 'tools.sock');
  const old = spawn(node, ['-e', `require('node:net').createServer(c => c.on('data', d => { c.end(JSON.stringify({ error: { code: 'UNKNOWN_METHOD', message: 'unknown' } }) + '\\n'); })).listen(process.argv[1]);`, socket], { stdio: 'ignore' });
  const gone = new Promise(r => old.once('exit', (code, signal) => r(signal)));
  t.after(async () => { old.kill('SIGKILL'); await gone; rmSync(state, { recursive: true }); });
  for (let i = 0; i < 200 && !existsSync(socket); i++) await sleep(25);
  writeFileSync(join(state, 'daemon.json'), JSON.stringify({ pid: old.pid, start: readStart(old.pid), owner: 'x', sockets: [{ path: socket, inode: lstatSync(socket).ino }] }));
  // It cannot say which windows are open, so that counts as in use, and the way through is named.
  await assert.rejects(stopDaemon(state), e => /in use:\n  the daemon \(process \d+\) is from an older agent-link and cannot say which Codex windows are open\nClose it and try again, or cut it off with agent-link stop --force/.test(e.message) && /launchctl kickstart -k/.test(e.message));
  assert.equal(old.signalCode, null);
  const { pid, cut } = await stopDaemon(state, true); assert.equal(pid, old.pid); assert.equal(cut.length, 1); assert.equal(await gone, 'SIGTERM');
});
