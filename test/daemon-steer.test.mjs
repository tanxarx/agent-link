// Owner: the daemon's config.json opt-in reaches the Codex adapter; without it a busy thread is never steered.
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

async function run(t, codexConfig, goal = null) {
  await mkdir('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(resolve('.build/runtime/ds-'));
  const prior = { state: process.env.AGENT_LINK_STATE, socket: process.env.AGENT_LINK_SOCKET };
  const upstream = createServer(); const wss = new WebSocketServer({ server: upstream });
  const natives = ['steer-sender', 'steer-target'], sockets = {}, calls = [], clients = [];
  let connections = 0, daemon;
  wss.on('connection', ws => {
    const native = natives[connections++]; sockets[native] = ws;
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (m.id === undefined || !m.method) return;
      calls.push({ native, ...m });
      let result = {};
      if (m.method === 'thread/start') result = { thread: { id: native, cwd: dir, cliVersion: '0.164.0', ephemeral: false } };
      if (m.method === 'thread/read') result = { thread: { id: native, status: { type: native === 'steer-target' ? 'active' : 'idle' } } };
      if (m.method === 'thread/goal/get') result = { goal: native === 'steer-target' && goal ? { threadId: native, objective: 'long migration', status: goal } : null };
      if (m.method === 'turn/start') result = { turn: { id: 'started-turn' } };
      if (m.method === 'turn/steer') result = { turnId: m.params.expectedTurnId };
      ws.send(JSON.stringify({ id: m.id, result }));
    });
  });
  await new Promise(r => upstream.listen(join(dir, 'native.sock'), r));
  await writeFile(join(dir, 'config.json'), JSON.stringify({ codex: { backend: join(dir, 'native.sock'), ...codexConfig }, peers: false, grok: false }));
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
  for (const native of natives) {
    const client = new WebSocket(`ws+unix://${join(dir, 'codex.sock')}:/`); clients.push(client);
    const responses = []; client.on('message', data => responses.push(JSON.parse(data.toString())));
    await new Promise((r, j) => { client.once('open', r); client.once('error', j); });
    client.send(JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { name: native } } }));
    await until(() => responses.find(m => m.id === 1), 'initialize');
    client.send(JSON.stringify({ id: 2, method: 'thread/start', params: {} }));
    await until(async () => (await control({ method: 'list' })).find(e => e.native === native), `${native} joins`);
  }
  // The target's human-started turn is running.
  sockets['steer-target'].send(JSON.stringify({ method: 'turn/started', params: { threadId: 'steer-target', turn: { id: 'human-turn', status: 'inProgress' } } }));
  const target = await until(async () => (await control({ method: 'list' })).find(e => e.native === 'steer-target' && e.activity === 'busy'), 'target busy');
  const sent = await control({ method: 'tool', tool: 'send', meta: { 'x-codex-turn-metadata': { thread_id: 'steer-sender' }, callId: 'call-1' },
    args: { to: target.id, body: 'mid-turn hello', kind: 'notification' } });
  return { control, calls, sent };
}

test('daemon steering: config.json codex.steer=true delivers into a busy turn', async t => {
  const { control, calls, sent } = await run(t, { steer: true });
  const trace = await until(async () => { const tr = await control({ method: 'trace', id: sent.id }); return tr.message.state === 'delivered' && tr; }, 'steered delivery');
  assert.equal(trace.message.turn_id, 'human-turn');
  const steer = calls.find(m => m.method === 'turn/steer');
  assert.equal(steer.native, 'steer-target'); assert.equal(steer.params.expectedTurnId, 'human-turn');
  assert.match(steer.params.input[0].text, /mid-turn hello$/);
  assert.equal(calls.some(m => m.method === 'turn/start'), false);
});

test('daemon steering: without codex.steer a busy turn is not steered', async t => {
  const { control, calls, sent } = await run(t, {});
  await until(() => calls.filter(m => m.native === 'steer-target' && m.method === 'thread/read').length >= 3, 'daemon probes the busy target');
  const trace = await control({ method: 'trace', id: sent.id });
  assert.equal(trace.message.state, 'queued'); assert.equal(trace.message.reason, 'native busy; waiting for idle');
  assert.deepEqual(trace.attempts, []);
  assert.equal(calls.some(m => m.method === 'turn/steer' || m.method === 'turn/start'), false);
});

test('daemon steering: without codex.steer, a busy thread running an active goal is steered', async t => {
  const { control, calls, sent } = await run(t, {}, 'active');
  const trace = await until(async () => { const tr = await control({ method: 'trace', id: sent.id }); return tr.message.state === 'delivered' && tr; }, 'goal-steered delivery');
  assert.equal(trace.message.turn_id, 'human-turn');
  assert.ok(calls.some(m => m.native === 'steer-target' && m.method === 'thread/goal/get'), 'the goal was read from Codex');
  const steer = calls.find(m => m.method === 'turn/steer');
  assert.equal(steer.native, 'steer-target'); assert.equal(steer.params.expectedTurnId, 'human-turn');
  assert.deepEqual(Object.keys(steer.params).sort(), ['expectedTurnId', 'input', 'threadId']);
  assert.equal(calls.some(m => m.method === 'turn/start'), false);
});

test('daemon steering: without codex.steer, a busy thread whose goal is paused is not steered', async t => {
  const { control, calls, sent } = await run(t, {}, 'paused');
  await until(() => calls.filter(m => m.native === 'steer-target' && m.method === 'thread/read').length >= 3, 'daemon probes the busy target');
  const trace = await control({ method: 'trace', id: sent.id });
  assert.equal(trace.message.state, 'queued'); assert.deepEqual(trace.attempts, []);
  assert.equal(calls.some(m => m.method === 'turn/steer' || m.method === 'turn/start'), false);
});
