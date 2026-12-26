// Owner: pull delivery through the daemon's tool socket. A busy Codex thread (no steering, no goal) reads its
// waiting messages with `inbox`; what it read is never pushed into its conversation afterwards, and a request
// read this way is answered with `reply`.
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

async function until(predicate, description, timeout = 10_000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(20)) { const value = await predicate(); if (value) return value; }
  assert.fail(description);
}

test('daemon inbox: a busy thread reads its own waiting messages; they are never pushed later; a read request is answerable', async t => {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/di-'));
  const prior = { state: process.env.AGENT_LINK_STATE, socket: process.env.AGENT_LINK_SOCKET };
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  const natives = ['inbox-sender', 'inbox-target', 'inbox-other'], sockets = {}, calls = [], clients = [];
  const status = { 'inbox-sender': 'idle', 'inbox-target': 'active', 'inbox-other': 'active' };
  let connections = 0, daemon;
  wss.on('connection', ws => {
    const native = natives[connections++]; sockets[native] = ws;
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (m.id === undefined || !m.method) return;
      calls.push({ native, ...m });
      let result = {};
      if (m.method === 'thread/start') result = { thread: { id: native, cwd: dir, cliVersion: '0.164.0', ephemeral: false } };
      if (m.method === 'thread/read') result = { thread: { id: native, status: { type: status[native] } } };
      if (m.method === 'thread/goal/get') result = { goal: null };
      if (m.method === 'turn/start') result = { turn: { id: `pushed-${calls.length}` } };
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await new Promise(r => upstream.listen(join(dir, 'native.sock'), r));
  await writeFile(join(dir, 'config.json'), JSON.stringify({ codex: { backend: join(dir, 'native.sock') }, peers: false, grok: false }));
  process.env.AGENT_LINK_STATE = dir; process.env.AGENT_LINK_SOCKET = join(dir, 'tools.sock');
  t.after(async () => {
    try { await daemon?.close(); } finally {
      for (const c of clients) c.terminate(); for (const ws of wss.clients) ws.terminate();
      await new Promise(r => wss.close(r)); await new Promise(r => upstream.close(r));
      for (const [key, value] of [['AGENT_LINK_STATE', prior.state], ['AGENT_LINK_SOCKET', prior.socket]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
  daemon = await startDaemon();
  const control = request => call(join(dir, 'tools.sock'), request, 1000);
  const tool = (native, name, args, callId) => control({ method: 'tool', tool: name, meta: { 'x-codex-turn-metadata': { thread_id: native }, callId }, args });
  for (const native of natives) {
    const client = new WebSocket(`ws+unix://${join(dir, 'codex.sock')}:/`); clients.push(client);
    const responses = []; client.on('message', data => responses.push(JSON.parse(data.toString())));
    await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
    client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: native } } }));
    await until(() => responses.find(m => m.id === 1), 'initialize');
    client.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
    await until(async () => (await control({ method: 'list' })).find(e => e.native === native), `${native} joins`);
  }
  for (const native of ['inbox-target', 'inbox-other'])
    sockets[native].send(JSON.stringify({ method: 'turn/started', params: { threadId: native, turn: { id: `${native}-turn`, status: 'inProgress' } } }));
  const list = await until(async () => { const l = await control({ method: 'list' });
    return l.filter(e => e.activity === 'busy').length === 2 && l; }, 'target and other busy');
  const [sender, target, other] = natives.map(n => list.find(e => e.native === n));

  const note = await tool('inbox-sender', 'send', { to: target.id, body: 'status: packet frozen', kind: 'notification' }, 's1');
  const request = await tool('inbox-sender', 'send', { to: target.id, body: 'which commit?', kind: 'request' }, 's2');
  const elsewhere = await tool('inbox-sender', 'send', { to: other.id, body: 'not for target', kind: 'notification' }, 's3');
  await until(async () => (await control({ method: 'trace', id: note.id })).message.reason === 'native busy; waiting for idle', 'daemon probed the busy target');

  const before = Date.now();
  const read = await tool('inbox-target', 'inbox', {}, 'r1');
  assert.deepEqual(read.messages.map(m => [m.id, m.kind, m.from, m.from_id, m.body]),
    [[note.id, 'notification', sender.name, sender.id, 'status: packet frozen'], [request.id, 'request', sender.name, sender.id, 'which commit?']]);
  assert.match(read.messages[1].answer, new RegExp(`reply\\(message_id="${request.id}"`));
  assert.equal(read.messages[0].answer, 'no answer owed');
  assert.equal(read.remaining, 0);
  for (const id of [note.id, request.id]) {
    const tr = await control({ method: 'trace', id });
    assert.equal(tr.message.state, 'delivered'); assert.equal(tr.message.reason, 'read via inbox');
    assert.deepEqual(tr.attempts.map(a => a.outcome), ['inbox']);
  }
  const open = (await control({ method: 'trace', id: request.id })).message;
  assert.equal(open.request_state, 'open');
  assert.ok(open.expires_at >= before + 600_000 - 1000 && open.expires_at <= Date.now() + 600_000, 'answer deadline ~10 min from the read');
  assert.deepEqual((await tool('inbox-target', 'inbox', {}, 'r2')).messages, [], 'nothing left to read');
  assert.equal((await control({ method: 'trace', id: elsewhere.id })).message.state, 'queued', 'other endpoint\'s mail untouched');

  // The target's turn ends: it is idle now, yet nothing it already read is pushed.
  status['inbox-target'] = 'idle';
  sockets['inbox-target'].send(JSON.stringify({ method: 'turn/completed', params: { threadId: 'inbox-target', turn: { id: 'inbox-target-turn', status: 'completed' } } }));
  await until(async () => (await control({ method: 'list' })).find(e => e.id === target.id && e.activity === 'idle'), 'target idle');
  await sleep(1000); // three or more router ticks
  assert.equal(calls.some(m => m.native === 'inbox-target' && m.method === 'turn/start'), false, 'a read message is never pushed');

  const answer = await tool('inbox-target', 'reply', { message_id: request.id, body: 'commit 144d' }, 'a1');
  assert.equal(answer.status, 'accepted');
  assert.equal((await control({ method: 'trace', id: request.id })).message.request_state, 'answered');
  assert.equal((await control({ method: 'trace', id: answer.id })).message.in_reply_to, request.id);
});
