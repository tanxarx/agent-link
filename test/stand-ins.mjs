// Stand-ins for a Claude Code session and a Codex window, and a home of their own with a real daemon in it. They register and connect the
// way the real ones do. No agent, no model.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createServer as createHTTP } from 'node:http';
import { connect, createServer } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { call } from '../dist/ipc.js';
import { claudeStart } from './platform.mjs';

export const node = process.execPath;
export async function until(what, get, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) { const v = await get(); if (v) return v; }
  assert.fail(`timed out: ${what}`);
}

/** A home of its own, a runtime folder as a Linux login sets it, and a daemon that finds everything through them. */
export function computer(t, config = {}) {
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
    // Nothing that a test started in this home may outlive it: it would name the home in its command line, or be the daemon.
    const left = () => execFileSync('ps', ['-axwwo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter(l => l.includes(root) || (pid && pid !== process.pid && Number.parseInt(l, 10) === pid));
    for (let i = 0; i < 40 && left().length; i++) await sleep(50);
    assert.deepEqual(left(), [], 'a process was left behind');
  });
  return { root, at, env, record, closing: f => closers.push(f), owner: (method, args) => call(at('s/tools.sock'), { method, ...args }),
    ensure: () => new Promise(done => execFile(node, ['dist/cli.js', 'ensure'], { env }, (error, stdout, stderr) => done({ code: error ? error.code : 0, stdout, stderr }))) };
}

/** A Claude Code session: its socket under the runtime folder, and its registry entry with the modes a umask of 002 leaves. */
export async function claude(c, name, { cwd = c.root, entry = {} } = {}) {
  const dir = c.at('r/cc-socks'), sock = join(dir, `${process.pid}.sock`), frames = [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = createServer(s => { let text = ''; s.on('error', () => {}); s.on('data', d => { text += d; }); s.on('end', () => { s.end(); if (text) frames.push(JSON.parse(text)); }); });
  await new Promise(r => server.listen(sock, r)); chmodSync(sock, 0o600);
  const file = c.at('.claude/sessions', `${process.pid}.json`);
  writeFileSync(file, JSON.stringify({ pid: process.pid, sessionId: 'claude-session', cwd, startedAt: Date.now(), procStart: claudeStart(process.pid),
    version: '2.1.224', peerProtocol: 1, kind: 'interactive', entrypoint: 'cli', messagingSocketPath: sock, name, status: 'idle', ...entry }));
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
export async function codex(c, thread) {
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
    /** Something Codex says about its thread, to the window. */
    says: (method, params, id) => { for (const ws of wss.clients) ws.send(JSON.stringify({ ...(id ? { id } : {}), method, params: { threadId: thread, ...params } })); },
    async attach(proxy) {
      const tui = new WebSocket(`ws+unix://${proxy}:/`); await new Promise((r, j) => { tui.once('open', r); tui.once('error', j); });
      const reply = id => new Promise(r => tui.on('message', function on(d) { if (JSON.parse(d.toString()).id === id) { tui.off('message', on); r(); } }));
      for (const [id, method] of [[1, 'initialize'], [2, 'thread/start']]) { const done = reply(id); tui.send(JSON.stringify({ id, method, params: {} })); await done; }
      const mcp = new Client({ name: 'codex', version: '1' });
      await mcp.connect(new StdioClientTransport({ command: node, args: ['dist/mcp.js'], env: c.env, stderr: 'ignore' }));
      c.closing(async () => { await mcp.close(); tui.terminate(); });
      return { close: async () => { await mcp.close(); tui.terminate(); }, tool: async (name, args, callId) => JSON.parse((await mcp.callTool({ name, arguments: args,
        _meta: { threadId: thread, callId, 'x-codex-turn-metadata': { thread_id: thread } } })).content[0].text) };
    } };
}
