// Boundary owner: Peers.deliver(), the step from a queued message to a frame on a Claude or Pi session's own socket.
// Credible failures: a delivery that lists the registry or probes other sessions; the entry taken from the endpoint's pid
// field instead of its binding; an entry that fails a validation still written to; a sender that joined in this step
// refused although its stub is being made; a failed projection that throws out of a delivery; a missing sender that hides
// a recipient that is gone; a daemon that does not tell Peers about its projection.
// Real private sockets, registry files and child processes, all in a temporary registry; the work is counted through
// mocks of the built-in modules that call through. An entry owned by another user is not covered (it needs a second user).
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import child from 'node:child_process';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { setImmediate as macrotask, setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { startDaemon } from '../dist/daemon.js';
import { Peers, processStart } from '../dist/peers.js';
import { linux } from './platform.mjs';

const NO_STUB = { state: 'refused', reason: 'sender has no live peer stub' };
const GONE = { state: 'gone', reason: 'native peer binding is no longer live' };
const message = { id: 'msg_1', from_id: 'agt_sender' };

/** A temporary registry and socket directory. Short names: a unix socket path is capped at 104 bytes. */
async function setup(t) {
  await fs.mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const root = await fs.mkdtemp(resolve('.build/runtime/pd-'));
  // Last opened, first closed; the directory goes when nothing uses it any more.
  const closers = [];
  t.after(async () => { for (const close of closers.reverse()) await close(); await fs.rm(root, { recursive: true, force: true }); });
  const registry = join(root, 'r'), sockets = join(root, 's');
  await fs.mkdir(registry, { mode: 0o700 }); await fs.mkdir(sockets, { mode: 0o700 });
  /** A live session: its own process, a private socket that keeps the frames it receives, and a valid registry entry. */
  const peer = async name => {
    const process = child.spawn('cat', { stdio: ['pipe', 'ignore', 'ignore'] });
    await once(process, 'spawn');
    const stop = async () => { if (process.exitCode === null && process.signalCode === null) { const exit = once(process, 'exit'); process.kill('SIGKILL'); await exit; } };
    const sock = join(sockets, `${name}.sock`), frames = [];
    const server = net.createServer(c => { let text = ''; c.on('error', () => {}); c.on('data', d => { text += d; }); c.on('end', () => { if (text) frames.push(JSON.parse(text)); }); });
    const close = () => new Promise(done => server.close(done));
    closers.push(async () => { await stop(); await close(); });
    await new Promise(listening => server.listen(sock, listening)); await fs.chmod(sock, 0o600);
    const { pid } = process, start = processStart(pid), file = join(registry, `${pid}.json`);
    const entry = { pid, sessionId: `native-${name}`, name, cwd: root, procStart: start, peerProtocol: 1, entrypoint: 'claude', status: 'idle', messagingSocketPath: sock };
    const save = changes => fs.writeFile(file, JSON.stringify({ ...entry, ...changes }), { mode: 0o600 });
    await save({});
    return { pid, start, sock, file, frames, save, stop, close, endpoint: { native: entry.sessionId, pid, binding: `${pid}:${start}:${sock}` } };
  };
  return { root, registry, sockets, peer, closing: close => closers.push(close) };
}

/** Every directory listing, file read or stat, `ps` and socket connection from here on, in order. */
function record(t) {
  const work = [];
  const spy = (module, method, note) => {
    const original = module[method];
    return t.mock.method(module, method, function (...args) { work.push(note(...args)); return original.apply(this, args); });
  };
  const spies = [spy(fs, 'readdir', path => `list ${basename(path)}`), spy(fs, 'readFile', path => `read ${basename(path)}`),
    spy(fs, 'lstat', path => `stat ${basename(path)}`), spy(child, 'execFileSync', (_, args) => `ps ${args.at(-1)}`),
    spy(net, 'connect', path => `connect ${basename(path)}`)];
  syncBuiltinESMExports();
  t.after(() => { for (const s of spies) s.mock.restore(); syncBuiltinESMExports(); });
  return work;
}

/** Peers whose sender has the stub socket `socket()` returns; `lookups` counts how often it was asked for. */
function peersFor(f, { socket = () => '/stub.sock', projection, dirs = [f.sockets] } = {}) {
  const lookups = [];
  const store = { endpoint: id => ({ id, name: 'the sender' }) };
  return { lookups, peers: new Peers(store, f.registry, dirs, id => { lookups.push(id); return socket(); }, projection) };
}

test('recipient check: only the entry named by the binding is read, whatever the pid field says', async t => {
  const f = await setup(t);
  const target = await f.peer('b'), others = [await f.peer('a'), await f.peer('c')];
  const { peers } = peersFor(f); const work = record(t);
  for (const pid of [target.pid, null, undefined, others[0].pid]) {
    work.length = 0; target.frames.length = 0;
    assert.deepEqual(await peers.deliver({ ...target.endpoint, pid }, message, 'hello'), { state: 'delivered' });
    assert.deepEqual(work, [`stat ${target.pid}.json`, `read ${target.pid}.json`, 'stat b.sock', ...(linux ? [] : [`ps ${target.pid}`]),
      'connect b.sock', 'connect b.sock'], `pid field ${pid}: one entry, one probe, one frame`);
    assert.equal(target.frames.length, 1);
    const [frame] = target.frames;
    assert.equal(frame.msg_id, message.id); assert.equal(frame.from, 'uds:/stub.sock');
    assert.match(frame.message.content, /from-name="the sender">\nhello\n/);
  }
  for (const other of others) assert.deepEqual(other.frames, []);
});

test('recipient check: an entry that no longer matches the binding is gone, or busy while the known process lives', async t => {
  const f = await setup(t);
  const target = await f.peer('b'); await f.peer('a');
  const store = new Store(join(f.root, 'mail.sqlite')); f.closing(() => store.close());
  const peers = new Peers(store, f.registry, [f.sockets], () => assert.fail('the sender is not looked at'));
  const one = [`stat ${target.pid}.json`, `read ${target.pid}.json`];
  const entries = work => work.filter(w => w.startsWith('list') || w.endsWith('.json'));
  await target.save({ sessionId: 'replacement' });
  const work = record(t);
  assert.deepEqual(await peers.deliver(target.endpoint, message, 'x'), GONE, 'a row that was never known');
  assert.deepEqual(entries(work), one);

  await target.save({}); await peers.refresh();
  const e = store.endpointFor('claude', target.endpoint.native);
  assert.equal(e.binding, target.endpoint.binding, 'discovery writes the binding with its pid first');
  await target.save({ sessionId: 'replacement' });
  work.length = 0;
  assert.deepEqual(await peers.deliver(e, message, 'x'), { state: 'busy', reason: 'native peer temporarily unreachable; retrying discovery' });
  assert.deepEqual(entries(work), one);
  await target.stop();
  work.length = 0;
  assert.deepEqual(await peers.deliver(e, message, 'x'), GONE, 'the known process has ended');
  assert.deepEqual(entries(work), one);
  assert.deepEqual(target.frames, []);
});

test('recipient check: a binding that does not begin with a pid and a colon reads every entry', async t => {
  const f = await setup(t);
  const all = [await f.peer('a'), await f.peer('b'), await f.peer('c')];
  const { peers } = peersFor(f); const work = record(t);
  for (const binding of ['legacy', `${all[1].pid}`, `x${all[1].endpoint.binding}`, `:${all[1].endpoint.binding}`]) {
    work.length = 0;
    assert.deepEqual(await peers.deliver({ ...all[1].endpoint, binding }, message, 'x'), GONE, binding);
    assert.deepEqual(work.filter(w => w.startsWith('list')), ['list r'], binding);
    assert.deepEqual(work.filter(w => w.startsWith('read')).sort(), all.map(p => `read ${p.pid}.json`).sort(), binding);
  }
});

// Each case starts from a recipient that was just delivered to and breaks one thing. The endpoint keeps its binding.
const INVALID = {
  // Only where someone else can reach it: Claude leaves its entry group-writable on a system whose umask is 002.
  'entry writable by the group, in a folder it can enter': async (p, f) => { await fs.chmod(p.file, 0o620); await fs.chmod(f.registry, 0o710); },
  'entry writable by others, in a folder they can enter': async (p, f) => { await fs.chmod(p.file, 0o602); await fs.chmod(f.registry, 0o701); },
  'entry is a symbolic link': async p => { await fs.rename(p.file, `${p.file}.real`); await fs.symlink(`${p.file}.real`, p.file); },
  'entry is missing': p => fs.rm(p.file),
  'entry is not JSON': p => fs.writeFile(p.file, '{'),
  'pid differs from the file name': p => p.save({ pid: process.pid }),
  'no session id': p => p.save({ sessionId: undefined }),
  'another session id': p => p.save({ sessionId: 'someone-else' }),
  'another protocol': p => p.save({ peerProtocol: 2 }),
  'one of our own stubs': p => p.save({ entrypoint: 'agent-link' }),
  'socket outside the allowed directories': (p, f, dirs) => { dirs[0] = f.root; },
  'socket open to others': p => fs.chmod(p.sock, 0o666),
  'socket path is a plain file': async p => { await fs.rm(p.sock); await fs.writeFile(p.sock, '', { mode: 0o600 }); },
  // Closing a server removes the path it listens on, so the socket is moved aside while it closes.
  'socket not accepting connections': async p => { await fs.rename(p.sock, `${p.sock}.x`); await p.close(); await fs.rename(`${p.sock}.x`, p.sock); },
  'process has ended': p => p.stop(),
  'start time differs from the process': p => p.save({ procStart: 'Thu Jan  1 00:00:00 1970' }),
};
test('recipient check: an entry that fails any validation is not delivered to', async t => {
  for (const [name, invalidate] of Object.entries(INVALID)) await t.test(name, async t => {
    const f = await setup(t); const target = await f.peer('b'); const dirs = [f.sockets];
    const { peers, lookups } = peersFor(f, { dirs });
    assert.deepEqual(await peers.deliver(target.endpoint, message, 'before'), { state: 'delivered' });
    assert.equal(target.frames.length, 1);
    lookups.length = 0;
    await invalidate(target, f, dirs);
    assert.deepEqual(await peers.deliver(target.endpoint, message, 'after'), GONE);
    assert.equal(target.frames.length, 1, 'no second frame');
    assert.deepEqual(lookups, [], 'settled before the sender was looked at');
  });
});

test('sender projection: a delivery waits for the projection in progress, then validates and delivers', async t => {
  const f = await setup(t); const target = await f.peer('b');
  const projection = Promise.withResolvers(); let socket;
  const { peers } = peersFor(f, { socket: () => socket, projection: () => projection.promise });
  const work = record(t);
  const delivery = peers.deliver(target.endpoint, message, 'hello');
  await macrotask(); await macrotask();
  assert.deepEqual(work, [], 'the recipient is not validated until the wait is over');
  socket = '/new-stub.sock'; projection.resolve();
  assert.deepEqual(await delivery, { state: 'delivered' });
  assert.equal(target.frames[0].from, 'uds:/new-stub.sock');
});

test('sender projection: a sender that has its socket does not wait', async t => {
  const f = await setup(t); const target = await f.peer('b');
  const { peers } = peersFor(f, { projection: () => new Promise(() => {}) });
  assert.deepEqual(await peers.deliver(target.endpoint, message, 'hello'), { state: 'delivered' });
});

// The sender never gets a socket: a valid recipient refuses it, and an unmatched recipient is reported first.
const NO_SOCKET = { 'no projection in progress': () => undefined, 'projection rejects': () => Promise.reject(new Error('projection failed')),
  'projection ends without a socket': () => Promise.resolve(), 'no projection given': undefined };
test('sender projection: without a socket a valid recipient is refused and an unmatched one is gone', async t => {
  const f = await setup(t); const target = await f.peer('b');
  for (const [name, projection] of Object.entries(NO_SOCKET)) {
    const { peers } = peersFor(f, { socket: () => undefined, projection });
    assert.deepEqual(await peers.deliver(target.endpoint, message, 'x'), NO_STUB, name);
    const unmatched = { ...target.endpoint, binding: `${target.pid}:another start:${target.sock}` };
    assert.deepEqual(await peers.deliver(unmatched, message, 'x'), GONE, name);
  }
  assert.deepEqual(target.frames, []);
});

test('daemon: a sender that joined just before a step is delivered in that step, once its stub exists', async t => {
  const f = await setup(t); const target = await f.peer('b');
  await fs.writeFile(join(f.root, 'config.json'), JSON.stringify({ codex: false, grok: false, peers: { registry: f.registry, socketDir: f.sockets } }));
  const d = await startDaemon({ state: f.root, tickMs: false }); f.closing(() => d.close());
  const peers = d.router.adapters.get('claude'), service = d.store.endpointFor('service', 'agent-link-status');
  // The start-up step finds the recipient and makes the service's stub, the only one there is to make.
  for (let i = 0; !(d.store.endpointFor('claude', target.endpoint.native)?.joined && peers.senderSocket(service.id)); i++) {
    assert.ok(i < 1000, 'the start-up step did not finish'); await sleep(10);
  }
  await macrotask();
  const from = d.store.join({ native: 'new-sender', harness: 'codex', name: 'new-sender', cwd: f.root, binding: 'b', seen: Date.now() });
  const to = d.store.endpointFor('claude', target.endpoint.native);
  const { id } = d.router.send(from.id, 'call-1', { to: to.id, body: 'hello', kind: 'notification' });
  assert.equal(peers.senderSocket(from.id), undefined);
  d.step(); await d.router.settle();
  const { state, reason } = d.store.message(id);
  assert.equal(state, 'delivered', reason);
  assert.equal(target.frames.length, 1); assert.equal(target.frames[0].from, `uds:${peers.senderSocket(from.id)}`);
});
