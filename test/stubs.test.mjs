// Boundary owner: real private Unix sockets, registry files and anchor child lifetimes.
// Catches forged sender admission, missing request markers, foreign-path cleanup and PID collisions.
// Router tests don't reach native framing/registry/process ownership.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, lstat, rm, rename } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { Stubs } from '../dist/stubs.js';
import { Peers, processStart, writeFrame, envelope } from '../dist/peers.js';

test('native stubs: two real anchors, sender validation, markers and ownership-safe cleanup', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const root = await mkdtemp(resolve('.build/runtime/st-'));
  const registry = join(root, 'registry'), sockets = join(root, 's');
  await mkdir(registry, { mode: 0o700 }); await mkdir(sockets, { mode: 0o700 });
  const store = new Store(join(root, 'mail.sqlite')); const router = new Router(store);
  const peerSocket = join(sockets, 'peer.sock');
  const native = createServer(c => { c.resume(); c.on('error', () => {}); });
  await new Promise(resolve => native.listen(peerSocket, resolve));
  const { chmod } = await import('node:fs/promises'); await chmod(peerSocket, 0o600);
  const entry = { pid: process.pid, sessionId: 'native-pi-test', name: 'pi-test', cwd: root,
    // Claude's registry records UTC even when this harness runs in a local timezone.
    procStart: execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim(),
    peerProtocol: 1, entrypoint: 'pi', status: 'idle', messagingSocketPath: peerSocket };
  await writeFile(join(registry, `${process.pid}.json`), JSON.stringify(entry), { mode: 0o600 });
  let stubs;
  const peers = new Peers(store, registry, [sockets], id => stubs.socket(id));
  stubs = new Stubs(router, peers, registry, sockets);
  t.after(async () => { await stubs.close(); await new Promise(r => native.close(r)); store.close(); await rm(root, { recursive: true }); });
  const joinPeer = native => store.join({ native, name: native, harness: 'codex', cwd: root, binding: native, seen: Date.now() });
  const a = joinPeer('codex-one'), b = joinPeer('codex-two');
  await peers.refresh();
  assert.ok(peers.rows.some(p => p.sessionId === 'native-pi-test'), 'a live peer with a verified UTC process-start record must be discovered');
  const sender = store.endpoints().find(e => e.native === 'native-pi-test');
  const registryFile = join(registry, `${process.pid}.json`), hidden = `${registryFile}.hidden`;
  await rename(registryFile, hidden); await peers.refresh();
  assert.equal(store.endpoint(sender.id).joined, true, 'a transient scan miss must not revoke a still-live native process');
  await rename(hidden, registryFile); await peers.refresh();
  assert.equal(store.endpoint(sender.id).generation, sender.generation, 'transient discovery must not break pending reply correlation');
  await stubs.refresh();
  const files = (await readdir(registry)).filter(f => /^\d+\.json$/.test(f));
  assert.equal(files.length, 3);
  const entries = await Promise.all(files.map(f => readFile(join(registry, f), 'utf8').then(JSON.parse)));
  const anchors = entries.filter(e => e.entrypoint === 'agent-link');
  assert.equal(new Set(anchors.map(e => e.pid)).size, 2);
  for (const e of anchors) { assert.equal(processStart(e.pid), e.procStart); assert.equal((await lstat(e.messagingSocketPath)).mode & 0o077, 0); }
  const frame = (from, msg_id, body) => ({ msgV: 1, type: 'user', msg_id, from,
    message: { role: 'user', content: envelope(body, from, 'claimed name') } });
  await writeFrame(stubs.socket(a.id), frame(`uds:${peerSocket}`, 'native-call', '[agent-link request]\nPlease review'));
  await sleep(30);
  const request = store.messages()[0];
  assert.equal(request.from_id, store.endpoints().find(e => e.native === 'native-pi-test').id);
  assert.equal(request.to_id, a.id); assert.equal(request.kind, 'request'); assert.equal(request.body, 'Please review');
  await writeFrame(stubs.socket(a.id), frame(`uds:${peerSocket}`, 'native-call', '[agent-link request]\nPlease review'));
  await writeFrame(stubs.socket(b.id), frame('uds:/tmp/not-a-registered-peer.sock', 'forged', 'bad'));
  await sleep(30); assert.equal(store.messages().length, 1);
  const other = anchors.find(e => e.sessionId === b.id);
  store.leave(a.id); await stubs.refresh();
  assert.equal(stubs.socket(a.id), undefined);
  assert.ok(processStart(other.pid));
  assert.equal(JSON.parse(await readFile(join(registry, `${other.pid}.json`), 'utf8')).sessionId, b.id);
  // Another owner replacing the registry entry must not be deleted when our stub leaves.
  const foreign = { ...other, agentLinkOwner: 'other-owner' };
  await writeFile(join(registry, `${other.pid}.json`), JSON.stringify(foreign));
  store.leave(b.id); await stubs.refresh();
  assert.equal(JSON.parse(await readFile(join(registry, `${other.pid}.json`), 'utf8')).agentLinkOwner, 'other-owner');
});

test('native stubs: pinned name — a renamed endpoint re-registers under its new name', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const root = await mkdtemp(resolve('.build/runtime/st-'));
  const registry = join(root, 'registry'), sockets = join(root, 's');
  await mkdir(registry, { mode: 0o700 }); await mkdir(sockets, { mode: 0o700 });
  const store = new Store(join(root, 'mail.sqlite')); const router = new Router(store);
  let stubs; const peers = new Peers(store, registry, [sockets], id => stubs.socket(id));
  stubs = new Stubs(router, peers, registry, sockets);
  t.after(async () => { await stubs.close(); store.close(); await rm(root, { recursive: true }); });
  const e = store.join({ native: '0199-thread-ce132886', name: 'codex-ce132886', harness: 'codex', cwd: root, binding: 'b1', seen: Date.now() });
  await stubs.refresh();
  const names = async () => (await Promise.all((await readdir(registry)).filter(f => /^\d+\.json$/.test(f))
    .map(f => readFile(join(registry, f), 'utf8').then(JSON.parse)))).filter(x => x.sessionId === e.id).map(x => x.name);
  assert.deepEqual(await names(), ['codex-ce132886']);
  store.rename(e.id, 'w1'); await stubs.refresh();
  assert.deepEqual(await names(), ['w1'], 'Claude sees the pinned name, and only one stub for the endpoint');
  // A rejoin with a new generation keeps the name (the proxy keeps it) and the stub follows.
  store.leave(e.id); store.join({ native: '0199-thread-ce132886', name: 'w1', harness: 'codex', cwd: root, binding: 'b1', seen: Date.now() });
  await stubs.refresh();
  assert.deepEqual(await names(), ['w1']);
});

test('discovery: peer refresh, stub refresh and native frames never read the whole endpoint table', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const root = await mkdtemp(resolve('.build/runtime/st-'));
  const registry = join(root, 'registry'), sockets = join(root, 's');
  await mkdir(registry, { mode: 0o700 }); await mkdir(sockets, { mode: 0o700 });
  const store = new Store(join(root, 'mail.sqlite')); const router = new Router(store);
  // History: many sessions that have left. Discovery must not grow with them.
  store.transaction(() => { for (let i = 0; i < 500; i++) store.leave(store.join({ native: `old-${i}`, harness: 'claude', name: `old-${i}`, cwd: root, binding: `b${i}`, seen: 1 }).id); });
  const peerSocket = join(sockets, 'peer.sock');
  const native = createServer(c => { c.resume(); c.on('error', () => {}); });
  await new Promise(resolve => native.listen(peerSocket, resolve));
  const { chmod } = await import('node:fs/promises'); await chmod(peerSocket, 0o600);
  await writeFile(join(registry, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'native-claude-scan', name: 'claude-scan', cwd: root,
    procStart: execFileSync('ps', ['-o', 'lstart=', '-p', String(process.pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim(),
    peerProtocol: 1, entrypoint: 'claude', status: 'idle', messagingSocketPath: peerSocket }), { mode: 0o600 });
  let stubs;
  const peers = new Peers(store, registry, [sockets], id => stubs.socket(id));
  stubs = new Stubs(router, peers, registry, sockets);
  t.after(async () => { await stubs.close(); await new Promise(r => native.close(r)); store.close(); await rm(root, { recursive: true }); });
  const target = store.join({ native: 'codex-scan', name: 'codex-scan', harness: 'codex', cwd: root, binding: 'codex-scan', seen: Date.now() });
  const whole = store.endpoints.bind(store);
  store.endpoints = () => { throw new Error('whole endpoint table read on a hot path'); };
  await peers.refresh(); await peers.refresh();
  await stubs.refresh();
  const sender = store.endpointFor('claude', 'native-claude-scan');
  assert.equal(sender?.joined, true, 'the live peer joined');
  const from = `uds:${peerSocket}`;
  await writeFrame(stubs.socket(target.id), { msgV: 1, type: 'user', msg_id: 'scan-1', from, message: { role: 'user', content: envelope('hello', from, 'x') } });
  await sleep(30);
  assert.deepEqual(store.messages().map(m => [m.from_id, m.to_id, m.body]), [[sender.id, target.id, 'hello']]);
  await router.tick();
  await rm(join(registry, `${process.pid}.json`)); for (let i = 0; i < 3; i++) await peers.refresh();
  store.endpoints = whole;
  assert.equal(store.endpoint(sender.id).joined, false, 'a peer missing from three scans leaves');
  assert.equal(store.endpoints().filter(e => e.joined).length, 1, 'only the Codex target is still joined; left history untouched');
  assert.equal(store.endpoints().length, 502);
});
