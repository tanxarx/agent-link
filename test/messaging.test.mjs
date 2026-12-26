// Boundary owner: the messaging core as one piece, on whatever system runs it: the real daemon and MCP server as processes, on
// default paths, between stand-ins that register and connect the way Claude Code and Codex do. No agent, no model.
// Catches: a session refused for how its system writes a start time, places a socket or sets file modes; a Codex stub Claude
// would take for dead; an answer matched to the wrong request; and a restart of the computer that leaves the daemon unable to
// start, or two of them running. The router, proxy and stub tests cover each part's rules; they pass each other's formats by hand.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { createServer as createHTTP } from 'node:http';
import { connect, createServer } from 'node:net';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { call } from '../dist/ipc.js';
import { claudeStart, otherStart } from './platform.mjs';

const node = process.execPath;
async function until(what, get, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await get(); if (v) return v; }
  assert.fail(`timed out: ${what}`);
}

/** A home of its own, a runtime folder as a Linux login sets it, and a daemon that finds everything through them. */
function computer(t, config = {}) {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const root = mkdtempSync(resolve('.build/runtime/m-')), at = (...p) => join(root, ...p);
  for (const d of ['r', 's', 't', '.claude/sessions']) mkdirSync(at(d), { recursive: true, mode: 0o700 });
  writeFileSync(at('s/config.json'), JSON.stringify({ grok: false, codex: { backend: at('up.sock') }, ...config }));
  const env = { PATH: process.env.PATH, HOME: root, XDG_RUNTIME_DIR: at('r') + '/', TMPDIR: at('t'), AGENT_LINK_STATE: at('s') };
  const record = () => { try { return JSON.parse(readFileSync(at('s/daemon.json'), 'utf8')); } catch { return undefined; } };
  const closers = [];
  t.after(async () => {
    for (const close of closers.reverse()) await close();
    const pid = record()?.pid;
    if (pid && pid !== process.pid) { try { process.kill(pid, 'SIGTERM'); } catch {} for (let i = 0; i < 200 && record(); i++) await sleep(25); }
    rmSync(root, { recursive: true, force: true });
  });
  return { root, at, env, record, closing: f => closers.push(f), owner: (method, args) => call(at('s/tools.sock'), { method, ...args }),
    ensure: () => new Promise(done => execFile(node, ['dist/cli.js', 'ensure'], { env }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }))) };
}

/** A Claude Code session: its socket under the runtime folder, and its registry entry with the modes a umask of 002 leaves. */
async function claude(c, name) {
  const dir = c.at('r/cc-socks'), sock = join(dir, `${process.pid}.sock`), frames = [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = createServer(s => { let text = ''; s.on('error', () => {}); s.on('data', d => { text += d; }); s.on('end', () => { s.end(); if (text) frames.push(JSON.parse(text)); }); });
  await new Promise(r => server.listen(sock, r)); chmodSync(sock, 0o600);
  const file = c.at('.claude/sessions', `${process.pid}.json`);
  writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: 'claude-session', cwd: c.root, startedAt: Date.now(), procStart: claudeStart(process.pid),
    version: '2.1.224', peerProtocol: 1, kind: 'interactive', entrypoint: 'cli', messagingSocketPath: sock, name, status: 'idle' }));
  chmodSync(file, 0o664);
  c.closing(() => new Promise(r => server.close(r)));
  return { frames, sock,
    /** The other sessions Claude would list: a live process that is still the one the entry names. */
    peers: () => readdirSync(dirname(file)).filter(f => /^\d+\.json$/.test(f) && f !== `${process.pid}.json`).map(f => JSON.parse(readFileSync(join(dirname(file), f), 'utf8')))
      .filter(e => { try { return claudeStart(e.pid) === e.procStart; } catch { return false; } }),
    send: (to, text) => new Promise((done, failed) => { const s = connect(to); s.on('error', failed); s.on('close', () => done()); s.on('connect', () => s.end(JSON.stringify({ msgV: 1,
      msg_id: `native-${Math.random()}`, type: 'user', priority: 'next', from: `uds:${sock}`, message: { role: 'user', content: text } }) + '\n')); }) };
}

/** Codex: an app-server on its own socket, a TUI attached through agent-link's proxy, and the MCP server it runs. */
async function codex(c, thread) {
  const turns = [], http = createHTTP(), wss = new WebSocketServer({ server: http });
  let answer = () => undefined;
  wss.on('connection', ws => ws.on('message', data => {
    const m = JSON.parse(data.toString()); if (!m.method || m.id === undefined) return;
    const status = { type: 'idle' }; let result = {};
    if (m.method === 'thread/start') result = { thread: { id: thread, cwd: c.root, cliVersion: '0.180.0', status } };
    if (m.method === 'thread/read') result = { thread: { id: thread, status } };
    if (m.method === 'turn/start') result = { turn: { id: `turn-${turns.push(m.params.input[0].text)}` } };
    ws.send(JSON.stringify({ id: m.id, result }));
    const text = m.method === 'turn/start' && answer(turns.at(-1));
    // As Codex does: the turn is announced before anything in it, so its answer never precedes it.
    if (text) for (const event of [{ method: 'turn/started', params: { threadId: thread, turn: { id: result.turn.id } } }, { method: 'item/completed', params: { threadId: thread, turnId: result.turn.id, item: { type: 'agentMessage', phase: 'final_answer', text } } },
      { method: 'turn/completed', params: { threadId: thread, turn: { id: result.turn.id, status: 'completed' } } }]) ws.send(JSON.stringify(event));
  }));
  await new Promise(r => http.listen(c.at('up.sock'), r));
  c.closing(async () => { for (const ws of wss.clients) ws.terminate(); wss.close(); await new Promise(r => http.close(r)); });
  return { turns, answers: f => { answer = f; },
    async attach(proxy) {
      const tui = new WebSocket(`ws+unix://${proxy}:/`); await new Promise((r, j) => { tui.once('open', r); tui.once('error', j); });
      const reply = id => new Promise(r => tui.on('message', function on(d) { if (JSON.parse(d.toString()).id === id) { tui.off('message', on); r(); } }));
      for (const [id, method] of [[1, 'initialize'], [2, 'thread/start']]) { const done = reply(id); tui.send(JSON.stringify({ id, method, params: {} })); await done; }
      const mcp = new Client({ name: 'codex', version: '1' });
      await mcp.connect(new StdioClientTransport({ command: node, args: ['dist/mcp.js'], env: c.env, stderr: 'ignore' }));
      c.closing(async () => { await mcp.close(); tui.terminate(); });
      return { tool: async (name, args, callId) => JSON.parse((await mcp.callTool({ name, arguments: args,
        _meta: { threadId: thread, callId, 'x-codex-turn-metadata': { thread_id: thread } } })).content[0].text) };
    } };
}

test('messaging: Claude and Codex each send a request and get the one answer that belongs to it', async t => {
  const c = computer(t), reviewer = await claude(c, 'reviewer'), backend = await codex(c, '0199-thread-12345678');
  const started = await c.ensure(); assert.equal(started.code, 0, started.stderr); assert.equal(started.stdout, c.at('s/codex.sock') + '\n');
  const session = await backend.attach(c.at('s/codex.sock'));
  const joined = await until('both sessions join', async () => { const all = await c.owner('endpoints'), find = h => all.find(e => e.harness === h);
    return find('claude') && find('codex') && { claude: find('claude'), codex: find('codex') }; }).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await c.owner('candidates'))}`); });
  assert.deepEqual([joined.claude.name, joined.codex.name], ['reviewer', 'codex-12345678']);
  assert.deepEqual(await c.owner('candidates'), [], 'nothing was refused');

  // Codex asks. Two requests are open at once and answered in the other order, so an answer cannot match by luck.
  const ask = async (body, id) => (await session.tool('send', { to: 'reviewer', kind: 'request', body }, id)).id;
  const first = await ask('Say PONG-1', 'call-1'), second = await ask('Say PONG-2', 'call-2');
  await until('both requests reach Claude', () => reviewer.frames.length === 2);
  assert.deepEqual(reviewer.frames.map(f => [f.msg_id, /Say PONG-\d/.exec(f.message.content)[0]]), [[first, 'Say PONG-1'], [second, 'Say PONG-2']]);
  // The reply address is a session Claude lists as alive, beside its own socket.
  const stub = reviewer.peers().find(p => p.name === 'codex-12345678');
  assert.ok(stub, 'Claude sees the Codex session'); assert.equal(reviewer.frames[0].from, `uds:${stub.messagingSocketPath}`);
  assert.equal(dirname(stub.messagingSocketPath), dirname(reviewer.sock));
  await reviewer.send(stub.messagingSocketPath, `[agent-link reply_to=${second}] PONG-2`);
  await reviewer.send(stub.messagingSocketPath, `[agent-link reply_to=${first}] PONG-1`);
  await until('both answers reach Codex', () => backend.turns.length === 2);
  for (const [id, text] of [[first, 'PONG-1'], [second, 'PONG-2']]) {
    const got = backend.turns.filter(turn => turn.includes(`reply_to ${id}.`)); assert.equal(got.length, 1, text); assert.ok(got[0].endsWith(`\n\n${text}`));
    assert.equal((await session.tool('message_status', { message_id: id }, `status-${id}`)).request_state, 'answered');
  }

  // Claude asks. Codex's final answer comes back by itself, as the answer to that request.
  reviewer.frames.length = 0; backend.answers(text => text.endsWith('Say PONG-3') && 'PONG-3');
  await reviewer.send(stub.messagingSocketPath, '[agent-link request] Say PONG-3');
  await until('the answer reaches Claude', () => reviewer.frames.length);
  const request = (await c.owner('messages', { after_seq: 0 })).messages.find(m => m.body === 'Say PONG-3');
  assert.equal(request.request_state, 'answered'); assert.match(reviewer.frames[0].message.content, new RegExp(`reply_to ${request.id}\\.[^]*\\n\\nPONG-3\\n`));
  await sleep(700); assert.equal(reviewer.frames.length, 1, 'once'); assert.equal(backend.turns.length, 3);
});

test('messaging: after the computer stopped without warning, two launches at once start one daemon with the same mail', async t => {
  const c = computer(t, { codex: undefined, peers: false }); // the backend is not running: only the daemon matters here
  assert.equal((await c.ensure()).code, 0);
  const before = c.record(); process.kill(before.pid, 'SIGKILL');
  await until('it is gone', () => { try { process.kill(before.pid, 0); return false; } catch { return true; } });
  // Left behind, as a power cut or `wsl --shutdown` leaves them: the record, the sockets and the mailbox. After the restart the
  // recorded pid belongs to something else, here this test.
  for (const s of ['tools.sock', 'codex.sock']) assert.ok(lstatSync(c.at('s', s)).isSocket());
  writeFileSync(c.at('s/daemon.json'), JSON.stringify({ ...before, pid: process.pid, start: otherStart }), { mode: 0o600 });
  const mail = lstatSync(c.at('s/mail.sqlite')).ino;
  const launches = await Promise.all([c.ensure(), c.ensure()]);
  assert.deepEqual(launches.map(l => [l.code, l.stdout]), Array(2).fill([0, c.at('s/codex.sock') + '\n']), launches.map(l => l.stderr).join('\n'));
  const now = c.record(); assert.notEqual(now.owner, before.owner);
  assert.equal(now.sockets.length, 2); for (const s of now.sockets) assert.equal(lstatSync(s.path).ino, s.inode, 'the record names the live sockets');
  assert.equal((await c.owner('status')).paused, false); assert.equal(lstatSync(c.at('s/mail.sqlite')).ino, mail);
  assert.ok(existsSync(c.at('s/daemon.log')));
});
