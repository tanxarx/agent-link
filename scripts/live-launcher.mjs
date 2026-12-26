// `agent-link codex` with the real Codex, from plain bash and zsh in plain pseudo-terminals: no Superset, tmux or launchd.
//   node scripts/live-launcher.mjs             a throwaway Codex home and a local stand-in for the model: no sign-in, no usage
//   node scripts/live-launcher.mjs --sign-in   the owner's Codex home and account: one request and its answer (3 short turns)
// Everything agent-link writes goes under .build/l; the live daemon, mailbox and Codex's background server are not touched.
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { observe, readStart } from '../dist/identity.js';
import { call } from '../dist/ipc.js';
import { signalOwn } from '../test/own.mjs';

const signIn = process.argv.includes('--sign-in');
const real = realpathSync(process.env.CODEX_BIN ?? join(homedir(), '.local/bin/codex'));
const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
mkdirSync('.build', { recursive: true });
const root = join(realpathSync('.build'), 'l');
assert.ok(!existsSync(root), `${root} is left from an earlier run; look at it, then remove it`);
const home = signIn ? homedir() : join(root, 'h'), state = join(root, 's é'), bin = join(root, 'b'), codexHome = join(home, '.codex');
for (const d of [state, bin, join(root, 't/cc-socks')]) mkdirSync(d, { recursive: true, mode: 0o700 });
symlinkSync(resolve('dist/cli.js'), join(bin, 'agent-link')); chmodSync('dist/cli.js', 0o755);
symlinkSync(process.execPath, join(bin, 'node')); symlinkSync(real, join(bin, 'codex'));
const version = execFileSync(real, ['--version'], { encoding: 'utf8' }).trim().split(' ')[1];
// Peers off: this daemon must not list itself among the owner's Claude sessions.
writeFileSync(join(state, 'config.json'), JSON.stringify({ peers: false, grok: false, ...(signIn ? { codex: { server: 'own' } } : {}) }));
// A clean environment, as a new Terminal window has. No variable of this shell reaches the TUI.
const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TERM: 'xterm-256color', LANG: 'en_US.UTF-8', SHELL: '/bin/zsh', TMPDIR: join(root, 't'), AGENT_LINK_STATE: state };

const results = [], pass = (name, detail = '') => { results.push(name); console.log(`ok   ${name}${detail ? `  (${detail})` : ''}`); };
async function until(what, f, ms = 30_000) {
  let last; for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) try { const v = await f(); if (v) return v; } catch (e) { last = e; }
  throw new Error(`timed out: ${what}${last ? ` (${last})` : ''}`);
}
const owner = (method, args = {}) => call(join(state, 'tools.sock'), { ...args, method });
const joined = async () => (await owner('list')).filter(e => e.harness === 'codex');
const servers = async () => (await owner('status')).codex_servers;
const read = f => { try { return JSON.parse(readFileSync(join(state, f), 'utf8')); } catch { return {}; } };
/** This run's processes: their command line has this run's own folder in it. `ours`: without the terminals, and without the git with
 * which Codex itself fetches its plugin list into a new home, which goes on by itself after its server ended. */
const all = () => execFileSync('ps', ['-axwwo', 'pid,command'], { encoding: 'utf8' }).split('\n').filter(l => l.includes(root + '/'));
const ours = () => all().filter(l => !l.includes('terminal.py') && !l.includes('/.codex/.tmp/plugins-clone-'));
/** Ends the daemon that this run's record names, or one of its processes by pid. */
const crash = pid => {
  if (pid === undefined) return signalOwn(read('daemon.json'), 'SIGKILL');
  const start = readStart(pid); assert.ok(start && ours().some(l => Number.parseInt(l, 10) === pid), `process ${pid} is not one of this run's`);
  signalOwn({ pid, start }, 'SIGKILL');
};

const running = pid => ours().some(l => Number.parseInt(l, 10) === pid);

const windows = [];
/** One terminal window: `shell` runs `line` in `folder`. */
function open(name, shell, folder, line, extra = {}) {
  const screen = join(root, `${name}.screen`), flags = shell === 'zsh' ? ['-f', '-c'] : ['--norc', '--noprofile', '-c'];
  const p = spawn(python, [resolve('scripts/terminal.py'), screen, `/bin/${shell}`, ...flags, `cd '${folder}' && ${line}`], { env: { ...env, ...extra }, stdio: ['pipe', 'inherit', 'inherit'] });
  const w = { name, p, gone: new Promise(r => p.once('exit', r)), type: s => p.stdin.write(s),
    enter: async s => { p.stdin.write(s); await sleep(400); p.stdin.write('\r'); },
    text: () => existsSync(screen) ? readFileSync(screen, 'utf8').replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -\/]*[@-~]|\x1b[=>()][0-9AB]?/g, ' ').replace(/[\u2800-\u28ff]+/g, '').replace(/ {2,}/g, ' ') : '',
    close: async () => { if (p.exitCode === null) p.kill('SIGTERM'); await Promise.race([w.gone, sleep(5000)]); if (p.exitCode === null) p.kill('SIGKILL'); } };
  windows.push(w); return w;
}

/** The stand-in model: answers each request with what `decide` returns or resolves to, { text } or { call }. */
const seen = []; let decide = () => ({ text: 'OK' });
const model = createServer((req, res) => {
  let b = ''; req.on('data', d => { b += d; }); req.on('end', async () => {
    if (!req.url.endsWith('/responses')) { res.writeHead(404); res.end('{}'); return; }
    const body = JSON.parse(b); seen.push(body);
    const id = `r${seen.length}`, does = await decide(body, said(body));
    const item = does.call ? { type: 'function_call', id: `f${id}`, call_id: `c${id}`, namespace: 'mcp__agent_link', name: does.call, arguments: JSON.stringify(does.args) }
      : { type: 'message', role: 'assistant', id: `m${id}`, content: [{ type: 'output_text', text: does.text }] };
    const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    event('response.created', { response: { id } }); event('response.output_item.done', { output_index: 0, item });
    event('response.completed', { response: { id, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }); res.end();
  });
});
const said = body => { const last = body.input.at(-1); return last?.type === 'message' ? (last.content ?? []).map(c => c.text ?? '').join('\n') : `<${last?.type}>`; };
const asked = re => seen.find(b => re.test(said(b)));

const project = n => join(home, 'Projects', n);
function throwawayHome(port) {
  for (const [p, m] of [['pa', 'model-a'], ['pb', 'model-b'], ['pc', 'model-c']]) {
    mkdirSync(join(project(p), '.codex'), { recursive: true }); execFileSync('git', ['init', '-q', project(p)]);
    writeFileSync(join(project(p), '.codex/config.toml'), `model = "${m}"\n`);
  }
  mkdirSync(codexHome, { mode: 0o700 });
  writeFileSync(join(codexHome, 'config.toml'), `model = "user-model"\nmodel_provider = "stand-in"\napproval_policy = "on-request"\ncheck_for_update_on_startup = false
[model_providers.stand-in]\nname = "stand-in"\nbase_url = "http://127.0.0.1:${port}/v1"\nwire_api = "responses"
${['pa', 'pb'].map(p => `[projects."${project(p)}"]\ntrust_level = "trusted"\n`).join('')}`);
  writeFileSync(join(codexHome, 'hooks.json'), JSON.stringify({ hooks: Object.fromEntries(['SessionStart', 'Stop'].map(k => [k, [{ hooks: [{ type: 'command', command: `echo ${k} >> '${root}/hooks.log'` }] }]])) }));
}

async function offline() {
  await new Promise(r => model.listen(0, '127.0.0.1', r)); throwawayHome(model.address().port);
  // Hooks are reviewed once, by a person, in Codex's own prompt; in this throwaway home this script is that person.
  const first = open('hooks', 'zsh', project('pa'), 'agent-link codex "warm up"');
  await until('the hook review prompt', () => /Hooks need review/.test(first.text())); await sleep(1000); await first.enter('2');
  await until('the first turn', () => asked(/warm up/)); await until('hooks', () => /Stop/.test(readFileSync(join(root, 'hooks.log'), 'utf8')));
  pass('hooks: Codex asks to review them, then SessionStart and Stop run', readFileSync(join(root, 'hooks.log'), 'utf8').trim().split('\n').join(', '));
  await first.enter('/quit'); await first.gone; assert.equal(first.p.exitCode, 0);
  await owner('status'); execFileSync(join(bin, 'agent-link'), ['stop'], { env, stdio: 'pipe' }); await until('all stopped', () => { const left = ours(); if (left.length) throw new Error(left.join('; ')); return true; });
  pass('/quit ends with status 0; agent-link stop leaves nothing running');

  // Two windows at the same moment: bash and zsh, two projects, nothing running yet.
  const a = open('a', 'bash', project('pa'), 'agent-link codex "session a"'), b = open('b', 'zsh', project('pb'), 'agent-link codex "session b"');
  await until('both joined', async () => (await joined()).length === 2);
  await until('both turns', () => asked(/session a/) && asked(/session b/));
  const [one] = await servers(); assert.deepEqual((await servers()).map(s => [s.version, s.linked]), [[version, 2]]);
  assert.deepEqual([asked(/session a/).model, asked(/session b/).model], ['model-a', 'model-b']);
  const at = async p => (await joined()).find(e => e.cwd === project(p)), A = await at('pa'), B = await at('pb');
  pass('bash and zsh at once share one server; each keeps its folder and its project\'s configuration', `${version}, pid ${one.pid}`);

  // A asks B. Codex asks the user before it uses agent-link's tool, because nothing was pre-approved.
  decide = (body, text) => /ask the other session/.test(text) ? { call: 'send', args: { to: B.id, body: 'What is the code?', kind: 'request' } }
    : /What is the code\?/.test(text) ? { text: 'PONG-42' } : { text: 'OK' };
  await a.enter('ask the other session');
  await until('Codex\'s own approval prompt', () => /Allow the agent-link MCP server to run tool "send"/.test(a.text())); await a.enter('1');
  const answer = await until('the matched answer', async () => (await owner('trace')).find(m => m.in_reply_to && m.body === 'PONG-42' && m.state === 'delivered'));
  const request = (await owner('trace')).find(m => m.id === answer.in_reply_to);
  assert.deepEqual([request.from_id, request.to_id, request.request_state], [A.id, B.id, 'answered']);
  await until('the answer in the asking session', () => asked(/PONG-42/));
  pass('a request and its matched answer, with Codex\'s own approval prompt for the tool');
  assert.doesNotMatch(readFileSync(join(codexHome, 'config.toml'), 'utf8'), /mcp_servers/); assert.ok(!existsSync(join(codexHome, 'packages')) && !existsSync(join(codexHome, 'app-server-control/app-server-control.sock')));
  pass('config.toml has no agent-link entry, and Codex\'s own background server was not started');

  // Options, trust, resume and fork.
  decide = () => ({ text: 'OK' });
  const flags = open('flags', 'bash', root, `agent-link codex -m flag-model -s read-only -C '${project('pb')}' "with options"`);
  await until('the turn', () => asked(/with options/)); assert.equal(asked(/with options/).model, 'flag-model'); await until('its folder', async () => (await joined()).filter(e => e.cwd === project('pb')).length === 2);
  await flags.close(); pass('-m, -s and the caller\'s -C are kept');
  const trust = open('trust', 'zsh', project('pc'), 'agent-link codex "never sent"');
  await until('the trust prompt', () => /Trust this folder\?/.test(trust.text())); assert.equal((await joined()).some(e => e.cwd === project('pc')), false); await trust.close();
  assert.equal(asked(/never sent/), undefined); pass('a new folder shows Codex\'s own trust prompt, and nothing joins before it is answered');
  // Another Codex release on this computer stands in for an update: refused while it is not admitted, then on its own server.
  const releases = join(homedir(), '.codex/packages/standalone/releases');
  const other = (existsSync(releases) ? readdirSync(releases) : []).map(d => ({ v: /^\d+\.\d+\.\d+/.exec(d)?.[0], bin: join(releases, d, 'bin/codex') })).find(o => o.v && o.v !== version && existsSync(o.bin));
  if (other) {
    rmSync(join(bin, 'codex')); symlinkSync(other.bin, join(bin, 'codex'));
    if (!['0.178.0', '0.180.0'].includes(other.v)) {
      const refused = open('refused', 'bash', project('pa'), 'agent-link codex "not opened"'); await refused.gone;
      assert.equal(refused.p.exitCode, 1); assert.match(refused.text(), new RegExp(`Codex ${other.v} is not one this agent-link was tested with[^]*Codex was not opened`)); assert.equal(asked(/not opened/), undefined);
      writeFileSync(join(state, 'codex-admitted.json'), JSON.stringify({ versions: [{ version: other.v, admitted_at: new Date().toISOString(), evidence: 'live-launcher, this throwaway state only' }] })); await sleep(2500);
    }
    const updated = open('updated', 'zsh', project('pa'), 'agent-link codex "other version"'); await until('its turn', () => asked(/other version/));
    assert.deepEqual((await servers()).map(s => [s.version, s.linked]).sort(), [[version, 2], [other.v, 1]].sort()); assert.equal((await servers())[0].pid, one.pid);
    await updated.close(); rmSync(join(bin, 'codex')); symlinkSync(real, join(bin, 'codex'));
    pass('another Codex version is refused with a reason until admitted, then gets its own server beside the running one', `${version} and ${other.v}`);
  } else console.log('--   another Codex version: not checked, only one is on this computer');
  await a.close(); await until('A left', async () => !(await joined()).some(e => e.id === A.id));
  const again = open('resume', 'zsh', project('pa'), `agent-link codex resume ${A.native} "back again"`);
  await until('the resumed turn', () => asked(/back again/)); assert.ok(JSON.stringify(asked(/back again/).input).includes('session a'));
  const back = await until('A is back', async () => (await joined()).find(e => e.native === A.native)); assert.equal(back.id, A.id); assert.ok(back.generation > A.generation);
  const fork = open('fork', 'bash', project('pa'), `agent-link codex fork ${A.native} "a branch"`);
  await until('the forked turn', () => asked(/a branch/)); assert.ok(JSON.stringify(asked(/a branch/).input).includes('session a')); await until('fork joined', async () => (await joined()).length === 3); await fork.close();
  pass('resume brings back the same session with its history; fork makes a new one');

  // The server dies under two TUIs, then the daemon does.
  await crash(one.pid);
  const two = await until('a new server with both TUIs', async () => { const s = (await servers()).find(s => s.version === version); return s?.pid && s.pid !== one.pid && s.linked === 2 && s; }, 60_000);
  await until('both rejoined', async () => (await joined()).length === 2, 60_000);
  await b.enter('after the crash'); await until('a turn after the crash', () => asked(/after the crash/));
  pass('a killed server is started again, and both TUIs reconnect to their sessions', `pid ${one.pid} -> ${two.pid}`);
  // The daemon is killed. What has to end is the server, by its keeper; the next launch starts a daemon and everybody meets there.
  let at0 = Date.now(); crash(); await until('the keeper ended its server', () => !running(two.pid), 10_000);
  const c = open('c', 'bash', project('pa'), 'agent-link codex "session c"');
  const three = await until('a new server with three TUIs', async () => { const s = (await servers()).find(s => s.version === version); return s?.pid && s.linked === 3 && s; }, 60_000); assert.notEqual(three.pid, two.pid);
  await until('three joined', async () => (await joined()).length === 3, 60_000); await until('its turn', () => asked(/session c/));
  pass('after a killed daemon its server ends; the next launch starts both again, and open TUIs rejoin', `${Math.round((Date.now() - at0) / 1000)} s`);
  // Restarted for an upgrade while a turn runs: the turn ends first, then every window comes back by itself.
  let finish; const working = new Promise(r => { finish = r; }); decide = (_, text) => /long work/.test(text) ? working.then(() => ({ text: 'LONG-DONE' })) : { text: 'OK' };
  await b.enter('long work'); await until('the turn runs', () => asked(/long work/)); await sleep(1000);
  at0 = Date.now(); const old = read('daemon.json'); signalOwn(old, 'SIGTERM'); await until('the daemon ended', () => ['absent', 'different'].includes(observe(old))); execFileSync(join(bin, 'agent-link'), ['ensure'], { env, stdio: 'pipe' });
  await sleep(15_000); assert.ok(running(three.pid), 'the turn goes on'); assert.deepEqual((await servers()).map(s => [s.pid, s.linked]), [[null, 0]], 'and no window is let onto a server that would be refused its session');
  assert.match(b.text().slice(-3000), /Reconnecting to server|◦ \d/); finish(); const done = Date.now();
  await until('all three back', async () => (await joined()).length === 3, 60_000); assert.ok(!running(three.pid));
  await b.enter('and now'); await until('the next turn', () => asked(/and now/)); assert.ok(JSON.stringify(asked(/and now/).input).includes('LONG-DONE'), 'the finished turn is in the session');
  pass('a daemon restarted during a turn: the turn finishes, then all windows resume by themselves', `${Math.round((Date.now() - done) / 1000)} s after the turn, ${Math.round((Date.now() - at0) / 1000)} s in all`);

  assert.throws(() => execFileSync(join(bin, 'agent-link'), ['stop'], { env, stdio: 'pipe' }), e => /nothing was stopped, because this is in use/.test(String(e.stderr)));
  pass('agent-link stop refuses while linked sessions are open');
  const closed = Date.now(); for (const w of [again, b, c]) await w.close();
  await until('the unused server stopped', async () => !(await servers()).length, 150_000);
  assert.deepEqual(readdirSync(state).filter(f => /^(cx-|u)[0-9a-f]{6}/.test(f)), []); assert.equal(ours().filter(l => /app-server|dist\/mcp\.js/.test(l)).length, 0);
  pass('the server stops by itself after its last window closed', `${Math.round((Date.now() - closed) / 1000)} s`);
  const d = open('d', 'zsh', project('pa'), 'agent-link codex "session d"'); await until('its turn', () => asked(/session d/)); await sleep(1500);
  crash(); const alone = Date.now(); await until('nothing but the window is left', () => !ours().some(l => /app-server|codex-keeper|dist\//.test(l)), 20_000);
  pass('a killed daemon that nobody replaces: its server ends although a window is still open', `${Math.round((Date.now() - alone) / 1000)} s`); await d.close();
}

async function account() {
  const before = readFileSync(join(codexHome, 'config.toml'), 'utf8'), folder = join(home, 'Projects'); // trusted by the owner's Codex already
  const tag = `PONG-${Date.now() % 100000}`;
  const b = open('b', 'zsh', folder, 'agent-link codex -c check_for_update_on_startup=false "Test session. Reply READY and use no tools. Then answer each agent-link request exactly as it asks."');
  const B = await until('the first session', async () => (await joined())[0], 60_000); await until('its first turn is over', async () => (await joined())[0].activity === 'idle' && /READY/.test(b.text()), 120_000);
  const a = open('a', 'bash', folder, `agent-link codex -c check_for_update_on_startup=false "Call the agent-link MCP tool send once, with to=${B.id}, kind=request, body='Reply with exactly ${tag}. Use no tools.' Then end your turn."`);
  let asks = false;
  const answer = await until('the matched answer', async () => {
    // Only the owner answers Codex's questions in the owner's own Codex.
    if (/Allow the agent-link MCP server to run tool/.test(a.text())) asks = true;
    if (asks) return true;
    return (await owner('trace')).find(m => m.in_reply_to && m.body.includes(tag) && m.state === 'delivered');
  }, 240_000);
  if (asks) throw new Error('your Codex asks before it uses agent-link\'s tools, and this check does not answer for you: run agent-link codex yourself, allow the tool, and compare');
  assert.equal((await owner('trace')).find(m => m.id === answer.in_reply_to).request_state, 'answered');
  assert.equal(readFileSync(join(codexHome, 'config.toml'), 'utf8'), before);
  pass('the owner\'s sign-in works on the owned server: a request got its matched answer', `${version}; config.toml unchanged`);
}

try {
  console.log(`Codex ${version}, ${signIn ? 'the owner\'s Codex home' : 'a throwaway home and a stand-in model'}`);
  await (signIn ? account() : offline());
} catch (error) {
  console.log(`FAIL after ${results.length} checks: ${error.stack}`); process.exitCode = 1;
  for (const w of windows) console.log(`--- ${w.name} (exit ${w.p.exitCode})\n${w.text().slice(-900)}`);
  for (const f of ['daemon.log', 'codex-server.log']) if (existsSync(join(state, f))) console.log(`--- ${f}\n${readFileSync(join(state, f), 'utf8').slice(-1500)}`);
} finally {
  for (const w of windows) await w.close();
  // It refuses while a window closes; if it still does after a while, that is a failure, and what this run started is ended here.
  let stopped; for (let i = 0; i < 20 && !stopped; i++) try { stopped = execFileSync(join(bin, 'agent-link'), ['stop'], { env, encoding: 'utf8', stdio: 'pipe' }).trim(); } catch (e) { stopped = undefined; if (i === 19) console.log(String(e.stderr ?? e)); await sleep(500); }
  if (stopped) console.log(stopped);
  else { // only what this run's own records name
    process.exitCode = 1;
    const d = read('daemon.json'); if (d.pid && observe(d) === 'same') signalOwn(d, 'SIGTERM');
    // A keeper ends its server when the daemon is gone; what is left after that is reported below.
  }
  model.close(); model.closeAllConnections?.();
  for (let i = 0; i < 480 && all().length; i++) await sleep(250);
  const left = all(); if (left.length) { console.log(`left running:\n${left.join('\n')}`); process.exitCode = 1; }
  if (!process.exitCode) rmSync(root, { recursive: true, force: true });
  process.exit();
}
