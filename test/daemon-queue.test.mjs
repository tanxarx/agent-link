// Canonical daemon scheduling owner: a withheld native probe must not lock later ticks.
// Router-only coverage cannot enqueue new work behind the daemon's interval lock.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import WebSocket, { WebSocketServer } from 'ws';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startDaemon } from '../dist/daemon.js';
import { call } from '../dist/ipc.js';
import { write } from './sqlite.mjs';

async function until(predicate, description, deadline) {
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await sleep(10);
  }
  assert.fail(description);
}

test('daemon scheduling: a withheld native probe does not block newly accepted delivery, expiry or controls', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/dq-'));
  const priorEnv = { state: process.env.AGENT_LINK_STATE, socket: process.env.AGENT_LINK_SOCKET };
  const upstream = createServer();
  const wss = new WebSocketServer({ server: upstream });
  const clients = [];
  const turns = [];
  let daemon, heldRead, readReleased = false, connections = 0;
  const nativeIds = ['queue-sender', 'queue-blocked', 'queue-later'];
  const respond = (ws, request, result) => ws.send(JSON.stringify({ id: request.id, result }));
  const releaseRead = () => {
    if (!heldRead || readReleased) return;
    readReleased = true;
    respond(heldRead.ws, heldRead.request, { thread: { id: 'queue-blocked', status: { type: 'idle' } } });
  };
  t.after(async () => {
    releaseRead();
    try {
      await daemon?.close();
    } finally {
      for (const client of clients) client.terminate();
      for (const ws of wss.clients) ws.terminate();
      await new Promise(r => wss.close(r));
      await new Promise(r => upstream.close(r));
      for (const [key, value] of [['AGENT_LINK_STATE', priorEnv.state], ['AGENT_LINK_SOCKET', priorEnv.socket]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
  wss.on('connection', ws => {
    const native = nativeIds[connections++];
    ws.on('message', data => {
      const request = JSON.parse(data.toString());
      if (request.id === undefined || !request.method) return;
      if (request.method === 'thread/read' && native === 'queue-blocked' && !readReleased) {
        heldRead = { ws, request, at: Date.now() };
        return; // Withhold only native readiness, never a submission response.
      }
      let result = {};
      if (['thread/start', 'thread/resume'].includes(request.method)) {
        result = { thread: { id: native, cwd: dir, cliVersion: '0.162.1', ephemeral: false } };
      } else if (request.method === 'thread/read') {
        result = { thread: { id: native, status: { type: 'idle' } } };
      } else if (request.method === 'turn/start') {
        turns.push(request);
        result = { turn: { id: `queue-turn-${turns.length}` } };
      }
      respond(ws, request, result);
    });
  });
  await new Promise((r, j) => { upstream.once('error', j); upstream.listen(join(dir, 'native.sock'), r); });
  await writeFile(join(dir, 'config.json'), JSON.stringify({
    codex: { backend: join(dir, 'native.sock') }, peers: false, grok: false,
  }));
  process.env.AGENT_LINK_STATE = dir;
  process.env.AGENT_LINK_SOCKET = join(dir, 'tools.sock');
  daemon = await startDaemon();
  const control = request => call(join(dir, 'tools.sock'), request, 500);
  async function attach(native, method) {
    const client = new WebSocket(`ws+unix://${join(dir, 'codex.sock')}:/`);
    clients.push(client);
    const responses = [];
    client.on('message', data => responses.push(JSON.parse(data.toString())));
    await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
    client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: 'daemon-queue-fixture' } } }));
    await until(() => responses.find(m => m.id === 1), 'native initialize must complete', Date.now() + 2000);
    client.send(JSON.stringify({ id: 2, method, params: method === 'thread/resume' ? { threadId: native } : {} }));
    await until(() => responses.find(m => m.id === 2), 'native attachment must complete', Date.now() + 2000);
    return (await control({ method: 'list' })).find(e => e.native === native);
  }
  const sender = await attach('queue-sender', 'thread/start');
  const blocked = await attach('queue-blocked', 'thread/resume');
  const later = await attach('queue-later', 'thread/start');
  assert.ok(sender && blocked && later, 'membership comes from exact native proxy attachment');
  const send = (callId, to, body, kind = 'notification') => control({
    method: 'tool', tool: 'send',
    meta: { 'x-codex-turn-metadata': { thread_id: sender.native }, callId },
    args: { to, body, kind },
  });
  const stalled = await send('stalled', blocked.id, 'withheld readiness');
  await until(() => heldRead, 'daemon must reach the blocked native probe', Date.now() + 2000);
  // Finish before Codex's real 3-second probe timeout can unblock a regressed daemon.
  const deadline = heldRead.at + 2200;
  const stalledTrace = await control({ method: 'trace', id: stalled.id });
  assert.equal(stalledTrace.message.state, 'queued');
  assert.deepEqual(stalledTrace.attempts, [], 'readiness alone must not record durable submission intent');
  assert.deepEqual(await control({ method: 'pause' }), { paused: true });
  assert.equal((await control({ method: 'status' })).paused, true);

  // Both messages are NEW work: neither existed when the blocked tick started.
  const fresh = await send('fresh', later.id, 'deliver while another endpoint is probing');
  const expiring = await send('expiring', blocked.id, 'expire behind withheld readiness', 'request');
  // Shorten only this fixture's durable TTL instead of waiting the production ten minutes.
  write(join(dir, 'mail.sqlite'), 'UPDATE messages SET expires_at=? WHERE id=?', Date.now() + 400, expiring.id);
  assert.deepEqual(await control({ method: 'resume' }), { paused: false });
  assert.equal((await control({ method: 'status' })).paused, false);

  const submitted = await until(() => turns.find(m => m.params.threadId === later.native),
    'newly accepted recipient must reach native turn/start while the first thread/read is withheld', deadline);
  assert.ok(submitted.params.input.some(item => item.text?.includes('deliver while another endpoint is probing')));
  await until(async () => (await control({ method: 'trace', id: fresh.id })).message.state === 'delivered',
    'native acknowledgement must become durable delivery without releasing the first probe', deadline);
  const expired = await until(async () => {
    const trace = await control({ method: 'trace', id: expiring.id });
    return trace.message.state === 'failed' && trace.message.request_state === 'unanswered' && trace;
  }, 'queued request expiry must progress while the first thread/read is withheld', deadline);
  assert.equal(expired.message.reason, 'expired');
  assert.deepEqual(expired.attempts, []);
  assert.ok(expired.notices.some(n => n.reason === 'request expired unanswered' && n.sent === 1),
    'daemon must also drain expiry notices, not just update request state');
  const stillProbing = await control({ method: 'trace', id: stalled.id });
  assert.equal(stillProbing.message.state, 'queued');
  assert.deepEqual(stillProbing.attempts, []);
  assert.equal(turns.some(m => m.params.threadId === blocked.native), false);
  assert.equal(readReleased, false);
  assert.ok(Date.now() < deadline, 'all progress must precede the native probe timeout');

  releaseRead();
  await until(async () => (await control({ method: 'trace', id: stalled.id })).message.state === 'delivered',
    'releasing the original native probe must allow its own delivery', Date.now() + 2000);
});
