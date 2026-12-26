// A stand-in for Codex's app-server, and TUIs that open sessions of any release through agent-link's proxy. The tests that use it
// run the daemon as its own program on an empty home. `ws` is given, so that the packed test can take the installed one.
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { readFileSync } from 'node:fs';
import { section } from './docs.mjs';

/** `release`: what its `initialize` reply claims. A session has the release that the TUI's `thread/start` names. */
export async function appServer({ WebSocketServer }, socket, release) {
  const http = createServer(), wss = new WebSocketServer({ server: http }), self = { release, close: async () => {
    for (const c of wss.clients) c.terminate(); wss.close(); await new Promise(done => http.close(done)); } };
  wss.on('connection', ws => ws.on('message', data => {
    const { id, method, params } = JSON.parse(data.toString()); if (id === undefined) return;
    const result = method === 'initialize' ? { userAgent: `codex-tui/${self.release} (Mac OS 27.3.0; arm64) test (codex-tui; 9.9.9)` }
      : method === 'thread/start' ? { thread: { id: `session-${params.release}`, cwd: '/', cliVersion: params.release, ephemeral: false } } : {};
    ws.send(JSON.stringify({ id, result }));
  }));
  await new Promise(done => http.listen(socket, done));
  return self;
}
/** One TUI. `open(release)` resolves once the proxy has decided on that session. */
export async function tui({ WebSocket }, proxy) {
  const ws = new WebSocket('ws://localhost/', { createConnection: () => connect(proxy) }), waiting = new Map(); let n = 0;
  ws.on('message', data => { const m = JSON.parse(data.toString()); waiting.get(m.id)?.(m); });
  await new Promise((done, fail) => { ws.once('open', done); ws.once('error', fail); });
  const rpc = (method, params) => new Promise(done => { waiting.set(++n, done); ws.send(JSON.stringify({ id: n, method, params })); });
  await rpc('initialize', { clientInfo: { name: 'test' } });
  return { open: release => rpc('thread/start', { release }), close: () => ws.terminate() };
}
/** What the published table accepts, read from the page and not from the code: a test for one release. */
export function published(page) {
  const rows = [...section(page, '## Codex').matchAll(/^\| `(\d+\.\d+\.(?:\d+|x))` \|/gm)].map(m => m[1]);
  return { rows, accepts: release => rows.some(r => r.endsWith('.x') ? new RegExp(`^${r.slice(0, -1).replaceAll('.', '\\.')}\\d+$`).test(release) : r === release) };
}
