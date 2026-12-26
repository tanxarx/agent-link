// Boundary owner: what a person is told when messages do not get through: `agent-link doctor`, `status`, `restart`, `logs`, `test`.
// Catches: readiness that only means "enabled", a symptom without an action or a check, a doctor that changes something, a report that
// names the user's sessions, folders or messages, a restart that loses mail, and a live test that passes without a matched answer.
// The daemon and the CLI are real processes; the sessions are stand-ins (test/stand-ins.mjs), and so is Codex.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { codexWindow, doctorCommand, examine, human, inbound, known, mailState, NOT_VISIBLE, report } from '../dist/doctor.js';
import { choose, judge, prompt } from '../dist/exchange.js';
import * as look from '../dist/look.js';
import { ERRORS, logLine } from '../dist/log.js';
import { redact, redactLog, render } from '../dist/redact.js';
import { buildOf, version } from '../dist/version.js';
import { VERIFIED_CODEX } from '../dist/admitted.js';
import { Router } from '../dist/router.js';
import { Store } from '../dist/store.js';
import { section } from './docs.mjs';
import { endOwn, signalOwn } from './own.mjs';
import { readStart } from '../dist/identity.js';
import { makeHome, tree as treeOf } from './setup-home.mjs';
import { claude, codex, computer, node, until } from './stand-ins.mjs';

const THREAD = '0199-thread-12345678';
/** The CLI in the home of `c`, with the stand-in Codex on PATH and Codex's own server configured, as `computer` does. */
function cli(c, extra = {}) {
  mkdirSync(c.at('bin'), { recursive: true });
  try { symlinkSync(resolve('test/fixtures/codex/codex'), c.at('bin/codex')); symlinkSync(node, c.at('bin/node')); } catch { /* there already */ }
  const env = { ...c.env, PATH: `${c.at('bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, FAKE_LOG: c.at('t/fake.log'), ...extra };
  return (...args) => new Promise(done => execFile(node, ['dist/cli.js', ...args], { env }, (error, out, err) => done({ code: error ? error.code : 0, out, err })));
}
const codes = found => found.map(x => x.code);
/** An open Codex window in a terminal of its own. It says which process it is, and `end` ends exactly that one. */
async function terminal(c, ...args) {
  mkdirSync(c.at('fake'), { recursive: true }); const file = c.at('fake/pid'); rmSync(file, { force: true });
  writeFileSync(c.at('fake/codex'), `#!/usr/bin/env node\nimport('node:fs').then(fs => fs.writeFileSync(${JSON.stringify(file)}, String(process.pid))); setTimeout(() => {}, 60_000);\n`); chmodSync(c.at('fake/codex'), 0o755);
  const pty = spawn('python3', ['scripts/terminal.py', c.at('t/screen'), c.at('fake/codex'), ...args], { stdio: ['pipe', 'ignore', 'inherit'] }), gone = new Promise(r => pty.once('exit', r)); let window;
  const end = async () => { endOwn([window]); pty.kill('SIGKILL'); await gone; }; c.closing(end);
  const pid = await until('the window opens', () => existsSync(file) && Number(readFileSync(file, 'utf8'))); window = { pid, start: readStart(pid) }; return end;
}

// ---- 1. Nobody there -------------------------------------------------------------------------------------------------------------
test('nobody joined: status counts 0 agents beside its old fields, and doctor says what to open', async t => {
  const c = computer(t), run = cli(c); assert.equal((await c.ensure()).code, 0);
  const status = JSON.parse((await run('status')).out);
  assert.deepEqual([status.endpoints, status.readiness], [1, { codex: true, peers: true, grok: false }], 'the reviewer\'s fixture: the old fields are what they were');
  assert.deepEqual(status.agents, { joined: 0, claude: 0, codex: 0, pi: 0, grok: 0 }); assert.deepEqual(status.adapters, { claude: 'enabled', codex: 'enabled', grok: 'off' });
  const said = await run('doctor'); assert.equal(said.code, 1); assert.equal(said.err, '');
  assert.match(said.out, /^! 0 agents joined: only agent-link's own service is there\n {4}do: {4}open Claude Code in one terminal \(claude\), and Codex through the bridge in another \(agent-link codex\)\n {4}check: \S/m);
  const shared = JSON.parse((await run('doctor', '--json')).out);
  assert.equal(shared.agents.joined, 0); assert.ok(codes(shared.checks).includes('NO_AGENTS')); assert.equal(shared.daemon.version, version); assert.equal(shared.matched_reply, false);
  assert.equal((await run('doctor', '--fix')).code, 1);
});

// ---- 2. The symptoms -------------------------------------------------------------------------------------------------------------
const NOW = Date.UTC(2026, 11, 26), ep = (n, harness, name, more = {}) => ({ id: `ep_00000000-0000-4000-8000-00000000000${n}`, native: `n${n}`, harness, generation: 1, name, cwd: '/home/u/app', joined: true, seen: NOW, binding: 'b', activity: 'idle', pid: 100 + n, ...more });
const CL = ep(1, 'claude', 'reviewer'), CX = ep(2, 'codex', 'codex-1'), SERVICE = ep(9, 'service', 'agent-link');
const mail = (n, from, to, more = {}) => ({ id: `msg_00000000-0000-4000-8000-00000000000${n}`, conversation_id: 'c', in_reply_to: null, kind: 'request', from_id: from.id, from_gen: 1, to_id: to.id, to_gen: 1, hop: 0, created: NOW - 60_000, expires_at: NOW + 60_000, state: 'delivered', reason: null, turn_id: null, request_state: 'open', ...more });
const SHA = 'a'.repeat(40), OTHER = 'b'.repeat(40), good = VERIFIED_CODEX.at(-1).version;
/** A setup with nothing wrong, as `gather` describes it. */
const healthy = () => ({
  now: NOW, system: { platform: 'linux', release: '6.6.1', arch: 'x64', node: 'v24.1.0', home: '/home/u', user: 'u', uid: 1000, tmp: '/tmp', env: {} }, state: '/home/u/s', socket: '/home/u/s/tools.sock',
  stateFolder: { directory: true, mine: true, private: true }, config: {}, admitted: [], build: { version, commit: SHA, release: false, install: resolve('.') + '/' },
  hello: { version, build: { commit: SHA, modified: false, install: resolve('.') + '/', process: 7, service: null } }, using: [], mailCut: false,
  status: { queued: 0, unknown: 0, paused: false, codex_linked: 1, codex_waiting: [], adapters: { claude: 'enabled', codex: 'enabled' }, claude: { registry: '/home/u/.claude/sessions', socket_dirs: ['/run/user/1000/cc-socks'] } },
  endpoints: [SERVICE, CL, CX], candidates: [], mail: [mail(1, CX, CL, { request_state: 'answered' }), mail(2, CL, CX, { kind: 'notification', in_reply_to: 'msg_00000000-0000-4000-8000-000000000001', request_state: null })],
  programs: { node: '/usr/bin/node', claude: '/usr/bin/claude', codex: '/usr/bin/codex' },
  claude: { config: '/home/u/.claude', registry: '/home/u/.claude/sessions', other: [], unread: [], settings: [], entries: [{ pid: 101, harness: 'claude', session: 'n1', live: true, cwd: '/home/u/app', version: '2.1.358', socket: '/run/user/1000/cc-socks/101.sock' }] },
  codex: { bin: '/usr/bin/codex', version: good, choice: { server: 'own', because: 'no entry' }, windows: [{ pid: 102, to: 'here' }] }, pi: [], setup: { made: [] },
});
const user = '/home/u/.claude/settings.json', managed = { choice: { server: 'managed', because: 'entry' }, server: { version: good } };
const entry = (over = {}) => ({ enabled: true, transport: { type: 'stdio', command: '/usr/bin/node', args: [resolve('dist/mcp.js')], env: { AGENT_LINK_STATE: '/home/u/s' } }, ...over });
/** Each row of the release plan's table, and what else can be seen: the state, its code, and what its action has to name. */
const DOWN = f => Object.assign(f, { hello: undefined, status: undefined, endpoints: [], failed: { code: 'ENOENT', message: 'x' } });
const SYMPTOMS = [
  ['only the service', f => { f.endpoints = [SERVICE]; }, 'NO_AGENTS', /agent-link codex/],
  ['no daemon', f => { Object.assign(f, { hello: undefined, status: undefined, endpoints: [], failed: { code: 'ENOENT', message: 'x' } }); }, 'DAEMON_NOT_RUNNING', /agent-link ensure/],
  ['a daemon that hangs', f => { Object.assign(f, { hello: undefined, status: undefined, endpoints: [], failed: { message: 'timed out' }, record: { pid: 7, socket: f.socket, seen: 'same' } }); }, 'DAEMON_SILENT', /agent-link logs/],
  ['a daemon at another socket', f => { Object.assign(f, { hello: undefined, status: undefined, endpoints: [], failed: { code: 'ENOENT', message: 'x' }, record: { pid: 7, socket: '/home/u/x.sock', seen: 'same' } }); }, 'DAEMON_OTHER_SOCKET', /AGENT_LINK_SOCKET/],
  ['paused', f => { f.status.paused = true; }, 'PAUSED', /agent-link resume/],
  // Claude absent or not answering.
  ['no Claude', f => { f.endpoints = [SERVICE, CX]; }, 'CLAUDE_ABSENT', /Peer address/],
  ['Claude does not answer', f => { f.mail = [mail(1, CX, CL, { request_state: 'unanswered', created: NOW - 7_200_000, expires_at: NOW - 6_600_000 })]; }, 'CLAUDE_NO_ANSWER', /\/list-agents.*Peer address.*SendMessage.*crossSessionInbound/],
  ['Claude refuses', f => { f.claude.settings = [{ file: user, managed: false, project: false, inbound: 'refuse', denied: [] }]; }, 'CLAUDE_REFUSES', /change that setting yourself/],
  ['Claude holds', f => { f.claude.settings = [{ file: '/home/u/app/.claude/settings.local.json', managed: false, project: true, inbound: 'hold', denied: [] }]; }, 'CLAUDE_HOLDS', /agent-link does not change it/],
  ['the organisation refuses', f => { f.claude.settings = [{ file: '/etc/claude-code/managed-settings.json', managed: true, project: false, inbound: 'refuse', denied: [] }]; }, 'CLAUDE_REFUSES', /organisation/],
  ['Claude may not send', f => { f.claude.settings = [{ file: user, managed: false, project: false, denied: ['SendMessage'] }]; }, 'CLAUDE_TOOLS_DENIED', /permissions\.deny/, /\/permissions lists no deny rule for SendMessage\. Then agent-link test/],
  ['Claude refuses, and no daemon', f => { DOWN(f); f.claude.settings = [{ file: '/home/u/app/.claude/settings.json', managed: false, project: true, inbound: 'refuse', denied: [] }]; }, 'CLAUDE_REFUSES', /yourself/],
  ['Claude may not send, and no daemon', f => { DOWN(f); f.claude.settings = [{ file: user, managed: false, project: false, denied: ['SendMessage'] }]; }, 'CLAUDE_TOOLS_DENIED', /permissions\.deny/],
  ['another config directory', f => { f.claude.config = '/home/u/work'; f.claude.other = [{ pid: 5, live: true }]; }, 'CLAUDE_OTHER_CONFIG', /CLAUDE_CONFIG_DIR/],
  ['another config directory that refuses', f => { DOWN(f); f.claude.config = '/home/u/work'; f.claude.other = [{ pid: 5, live: true, cwd: '/home/u/app' }]; f.claude.settings = [{ file: '/home/u/work/settings.json', managed: false, project: false, inbound: 'refuse', denied: [] }]; }, 'CLAUDE_REFUSES', /yourself/],
  // One session id in two config directories is two sessions.
  ['the same session in another config directory that refuses', f => { f.claude.config = '/home/u/work'; f.claude.other = [{ pid: 5, harness: 'claude', session: CL.native, live: true, cwd: '/home/u/app' }]; f.claude.settings = [{ file: '/home/u/work/settings.json', managed: false, project: false, inbound: 'refuse', denied: ['SendMessage'] }]; }, ['CLAUDE_REFUSES', 'CLAUDE_TOOLS_DENIED'], /./],
  // Claude Code's entry may name no folder: the user's settings are known all the same.
  ['another config directory that refuses, and no folder on record', f => { DOWN(f); f.claude.config = '/home/u/work'; f.claude.other = [{ pid: 5, harness: 'claude', live: true }]; f.claude.settings = [{ file: '/home/u/work/settings.json', managed: false, project: false, inbound: 'refuse', denied: ['SendMessage'] }]; }, ['CLAUDE_REFUSES', 'CLAUDE_TOOLS_DENIED', 'CLAUDE_OTHER_CONFIG', 'CLAUDE_FOLDER_UNKNOWN'], /./],
  ['another socket folder', f => { f.claude.entries[0].socket = '/tmp/cc-socks/101.sock'; }, 'CLAUDE_SOCKET_FOLDER', /XDG_RUNTIME_DIR/],
  ['an old Claude', f => { f.claude.entries[0].version = '2.1.100'; }, 'CLAUDE_TOO_OLD', /claude update/],
  ['a session of Claude that was not taken', f => { f.candidates = [{ harness: 'claude', pid: 101, cwd: '/x', code: 'SOCKET_UNREACHABLE', reason: 'r' }]; }, 'CLAUDE_REFUSED', /reopen/],
  ['Claude from Windows', f => { f.programs.claude = '/mnt/c/npm/claude'; }, 'PROGRAM_ON_WINDOWS', /Linux build of claude/],
  ['a project on the Windows side', f => { f.endpoints = [SERVICE, { ...CL, cwd: '/mnt/c/app' }, CX]; }, 'SESSION_ON_WINDOWS', /Linux home/],
  ['a project on the Windows side, and no daemon', f => { DOWN(f); f.claude.entries[0].cwd = '/mnt/c/app'; }, 'SESSION_ON_WINDOWS', /Linux home/],
  ['a Pi project on the Windows side, and no daemon', f => { DOWN(f); f.pi = [{ pid: 6, harness: 'pi', live: true, cwd: '/mnt/c/abc' }]; }, 'SESSION_ON_WINDOWS', /Linux home/],
  ['a relative socket setting', f => { f.socketSetting = 'x.sock'; }, 'SOCKET_SETTING_RELATIVE', /full path/],
  // Codex opens but stays unlinked.
  ['a Codex around the proxy', f => { f.codex.windows = [{ pid: 55, to: 'nowhere' }]; }, 'CODEX_BYPASS', /agent-link codex resume/],
  ['no tools', f => { Object.assign(f.codex, managed, { choice: { server: 'managed', because: 'codex.server' } }); }, 'MCP_MISSING', /codex-mcp\.toml/],
  ['tools turned off', f => { Object.assign(f.codex, managed, { entry: entry({ enabled: false }) }); }, 'MCP_DISABLED', /mcp_servers\.agent-link/],
  ['tools of another install', f => { Object.assign(f.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, args: ['/opt/other/dist/mcp.js'] } }) }); }, 'MCP_OTHER_INSTALL', /agent-link templates/],
  ['the command of another install', f => { Object.assign(f.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, command: '/opt/older/bin/agent-link-mcp', args: [] } }) }); }, 'MCP_OTHER_INSTALL', /agent-link templates/],
  ['that command with a script it ignores', f => { Object.assign(f.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, command: '/opt/older/bin/agent-link-mcp' } }) }); }, 'MCP_OTHER_INSTALL', /agent-link templates/],
  ['tools of another install behind an option of Node', f => { Object.assign(f.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, args: ['-r', 'node:fs', '/opt/older/dist/mcp.js'] } }) }); }, 'MCP_OTHER_INSTALL', /agent-link templates/],
  ['tools of another install behind a switch of Node', f => { Object.assign(f.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, args: ['--no-warnings', '--debug-port', '9331', '/opt/older/dist/mcp.js'] } }) }); }, 'MCP_OTHER_INSTALL', /agent-link templates/],
  ['tools that go to another socket', f => { Object.assign(f.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, env: { AGENT_LINK_STATE: '/home/u/s', AGENT_LINK_SOCKET: '/home/u/other.sock' } } }) }); }, 'MCP_OTHER_SOCKET', /remove AGENT_LINK_SOCKET/],
  ['tools that are gone', f => { Object.assign(f.codex, managed, { entryScript: false, entry: entry() }); }, 'MCP_GONE', /agent-link templates/],
  ['tools with another mailbox', f => { Object.assign(f.codex, managed, { entry: entry({ transport: { ...entry().transport, env: null } }) }); }, 'MCP_OTHER_STATE', /agent-link templates/],
  ['an unverified Codex', f => { f.codex.version = '0.177.4'; }, 'CODEX_UNTESTED', new RegExp(`@openai/codex@${good.replaceAll('.', '\\.')}`)],
  ['an unverified server', f => { Object.assign(f.codex, managed, { entry: entry(), server: { version: '0.177.4' } }); }, 'CODEX_SERVER_UNTESTED', /Supported here: 0\.162\.x/],
  ['an unverified window', f => { f.candidates = [{ harness: 'codex', pid: 55, cwd: '?', code: 'UNTESTED_VERSION', reason: 'r', observed: '0.177.4' }]; }, 'CODEX_WINDOW_UNTESTED', /npm install -g/],
  ['a window without a session', f => { f.status.codex_linked = 2; }, 'CODEX_NO_SESSION', /trust the folder/],
  ['no Codex session', f => { f.endpoints = [SERVICE, CL]; f.status.codex_linked = 0; f.codex.windows = [{ pid: 9, to: 'elsewhere' }]; }, 'CODEX_ABSENT', /agent-link codex/],
  ['no Codex program', f => { f.codex = { error: 'x', windows: [] }; }, 'CODEX_NOT_FOUND', /install Codex/],
  // The wrong agent after a rename or a restart.
  ['two of one name', f => { f.endpoints = [SERVICE, CL, CX, { ...CX, id: ep(3).id, cwd: '/home/u/other' }]; }, 'NAME_SHARED', /choose one.*does not pick/],
  ['mail for the one before', f => { f.mail.push(mail(3, CL, CX, { state: 'failed', reason: 'endpoint gone or generation changed', request_state: 'unanswered' })); }, 'MAIL_NOT_REDIRECTED', /choose the session that is open now/],
  // An update left an old daemon active.
  ['a daemon of another version', f => { f.hello.version = '0.3.0'; delete f.hello.build; }, 'OLD_DAEMON', /agent-link restart/],
  ['a daemon of another commit', f => { f.hello.build.commit = OTHER; }, 'OLD_DAEMON', /agent-link restart/],
  ['launchd runs another install', f => { f.service = { file: '/home/u/Library/LaunchAgents/x.plist', program: '/opt/old/dist/daemon.js', state: '/home/u/s' }; }, 'SERVICE_OTHER_INSTALL', /launchctl bootout/],
  // Accepted, and no answer.
  ['awaiting approval', f => { f.mail.push(mail(3, CL, CX)); f.status.codex_waiting = [CX.id]; }, 'MAIL_AWAITING_APPROVAL', /answer the question in that window/],
  ['uncertain', f => { f.mail.push(mail(3, CL, CX, { state: 'unknown', created: NOW - 9e8 })); }, 'MAIL_UNCERTAIN', /resolve <message id> done/],
  ['expired', f => { f.mail.push(mail(3, CL, CX, { request_state: 'unanswered' })); }, 'MAIL_EXPIRED', /ask again/],
  // What setup made.
  ['a link of setup is gone', f => { f.setup = { made: [{ path: '/home/u/other/skills/agent-link', kind: 'link', now: 'gone' }] }; }, 'SETUP_GONE', /run agent-link setup\. /],
  ['the Codex entry of setup is gone', f => { f.setup = { made: [{ path: '/home/u/other/config.toml', kind: 'block', now: 'gone' }] }; }, 'SETUP_GONE', /agent-link setup --codex-config/],
];
test('symptoms: each is reported by its code, with an action and a way to check it, and a healthy setup by none', async () => {
  const well = await examine(healthy()); assert.deepEqual(well.filter(x => x.level === 'warn').map(x => x.code), []);
  assert.ok(codes(well).includes('MATCHED')); assert.match(human(healthy(), well), /Nothing needs attention, and a matched request and reply is on record\.$/);
  for (const [what, change, code, action, verify] of SYMPTOMS) {
    const f = healthy(); change(f); const found = await examine(f), [first] = [code].flat(), x = found.find(x => x.code === first);
    for (const c of [code].flat()) assert.ok(codes(found).includes(c), `${what}: ${c}: ${codes(found)}`); assert.equal(x.level, 'warn', what); assert.match(render(x.action), action, what); if (verify) assert.match(render(x.verify), verify, what);
    for (const w of found.filter(x => x.level === 'warn')) assert.ok(render(w.action).length > 5 && render(w.verify).length > 5, `${what}: ${w.code}`);
    assert.ok(!codes(found).includes('CHECK_FAILED'), what);
  }
  // What is long over is still named, and calls for nothing.
  const past = healthy(); for (const [n, more] of [[3, { request_state: 'unanswered' }], [4, { state: 'failed', reason: 'endpoint gone or generation changed' }], [5, { state: 'failed', reason: 'refused' }]]) past.mail.push(mail(n, CL, CX, { created: NOW - 7_200_000, expires_at: NOW - 6_600_000, ...more }));
  const old = await examine(past); assert.deepEqual(['MAIL_EXPIRED', 'MAIL_NOT_REDIRECTED', 'MAIL_FAILED'].map(code => old.find(x => x.code === code)?.level), ['info', 'info', 'info']); assert.equal(report(past, old).messages.all.expired, 1);
  // Codex was updated on disk and its own server still runs the verified release, which is what sessions get.
  const updated = healthy(); Object.assign(updated.codex, managed, { version: '0.177.4', entry: entry() }); const fine = await examine(updated); assert.deepEqual(fine.filter(x => x.level === 'warn'), []); assert.match(human(updated, fine), new RegExp(`Codex ${good.replaceAll('.', '\\.')} is verified`));
  // The same socket in the entry is fine. And the last request is the one made last, not the one that changed last.
  const same = healthy(); Object.assign(same.codex, managed, { entryScript: true, entry: entry({ transport: { ...entry().transport, env: { AGENT_LINK_STATE: '/home/u/s', AGENT_LINK_SOCKET: same.socket } } }) }); assert.deepEqual((await examine(same)).filter(x => x.level === 'warn'), []);
  const late = healthy(); late.mail.push(mail(3, CX, CL, { request_state: 'unanswered', created: NOW - 660_000, expires_at: NOW - 1000 })); assert.ok(!codes(await examine(late)).includes('CLAUDE_NO_ANSWER'));
  // A Codex that was not asked is neither verified nor refused.
  const windows = healthy(); windows.programs.codex = '/mnt/c/codex'; windows.codex = { windows: [] }; const unasked = codes(await examine(windows)); assert.ok(unasked.includes('PROGRAM_ON_WINDOWS') && !unasked.includes('CODEX_READY'), unasked);
  // What could not be looked at is said, and never counts as fine.
  for (const [what, change, code] of [
    ['no daemon', DOWN, 'NOT_CHECKED'], ['no process list', f => { delete f.codex.windows; }, 'CODEX_WINDOWS_UNKNOWN'], ['an address, and no daemon', f => { DOWN(f); f.codex.windows = [{ pid: 9, to: 'unknown' }]; }, 'CODEX_WINDOWS_UNKNOWN'],
    ['a program that is not known', f => { Object.assign(f.codex, managed, { entry: entry({ transport: { ...entry().transport, command: 'npx' } }) }); }, 'MCP_NOT_KNOWN'], ['a wrapper that gets the MCP server as an argument', f => { Object.assign(f.codex, managed, { entry: entry({ transport: { ...entry().transport, args: ['--no-warnings', '/opt/wrapper.js', '/opt/older/dist/mcp.js'] } }) }); }, 'MCP_NOT_KNOWN'], ['settings', f => { f.claude.settings = [{ file: user, managed: false, project: false, denied: [], error: true }]; }, 'CLAUDE_SETTINGS_UNREADABLE'],
    ['the list of sessions', f => { f.claude.unread = ['/home/u/.claude/sessions']; }, 'CLAUDE_UNREADABLE'], ['a joined session without a folder', f => { f.endpoints = [SERVICE, { ...CL, cwd: '?' }, CX]; }, 'CLAUDE_FOLDER_UNKNOWN'],
  ]) { const f = healthy(); change(f); const found = await examine(f), text = human(f, found); assert.equal(found.find(x => x.code === code)?.level, 'unknown', what); assert.match(text, /could not be made \(marked \?\)/, what); assert.ok(!codes(found).includes(/CLAUDE|settings|list/.test(what + code) && !/CODEX|MCP|NOT/.test(code) ? 'CLAUDE_JOINED' : 'CODEX_READY') , `${what}: ${codes(found)}`); assert.ok(report(f, found).not_checked > 0); }
  // Only informed about: nothing to do, or nothing wrong.
  const f = healthy(); f.mail = [mail(3, CX, CL, { state: 'queued' }), mail(4, CL, CX)]; f.codex.windows.push({ pid: 9, to: 'elsewhere' });
  const found = await examine(f); assert.deepEqual(found.filter(x => x.level === 'warn'), []);
  for (const code of ['MAIL_QUEUED', 'MAIL_SUBMITTED', 'NO_MATCH_YET', 'CODEX_ELSEWHERE']) assert.ok(codes(found).includes(code), code);
  assert.match(human(f, found), /Not proven yet: a matched request and reply/);
  // A mailbox that was not read, or not to its end, has no count of uncertain messages: 0 would be an answer.
  const uncertain = async change => { const f = healthy(); f.mail.push(mail(3, CL, CX, { state: 'unknown' })); change(f); return report(f, await examine(f)).messages.uncertain; };
  assert.deepEqual([await uncertain(() => {}), await uncertain(f => { DOWN(f); f.mail = []; }), await uncertain(f => { f.mail = []; f.mailCut = true; })], [1, null, null]);
  // A check that breaks says so, and the others still speak.
  const broken = await examine(healthy(), [{ name: 'x', run: () => { throw new Error('boom'); } }, { name: 'y', run: () => [{ code: 'Y', level: 'ok', title: ['y'] }] }]);
  assert.deepEqual(codes(broken), ['CHECK_FAILED', 'Y']);
  const limits = NOT_VISIBLE.map(l => render(l)).join('\n'); for (const part of [/let a message in/, /--settings/, /waits for your approval/, /\/mcp/]) assert.match(limits, part);
});

test('symptoms: the exact sessions, the states of a message, the inbound policy and a Codex command line are told apart', () => {
  const f = healthy(), text = human(f, []); for (const e of [CL, CX]) assert.ok(text.includes(`${e.name}  idle  /home/u/app  ${e.id}@1`), text);
  const none = new Set(), state = (more, w = none) => mailState(mail(1, CX, CL, more), w);
  assert.deepEqual([state({ state: 'queued' }), state({}, new Set([CL.id])), state({}), state({ request_state: 'answered' }), state({ request_state: 'unanswered' }), state({ state: 'failed', reason: 'expired' }), state({ state: 'unknown' })],
    ['queued', 'awaiting human approval', 'submitted', 'answered', 'expired', 'expired', 'uncertain']);
  // Claude's rule: managed before user, and only a stricter value of the project counts.
  const s = (file, inbound, more = {}) => ({ file, inbound, denied: [], managed: false, project: false, ...more }), project = v => s('/p/.claude/settings.json', v, { project: true });
  const policy = (...all) => inbound(all, '/home/u/.claude', '/p')?.inbound;
  assert.equal(policy(s(user, 'accept'), project('refuse')), 'refuse'); assert.equal(policy(s(user, 'refuse'), project('accept')), 'refuse');
  assert.equal(policy(s('/m', 'accept', { managed: true }), s(user, 'refuse')), 'accept'); assert.equal(policy(), undefined);
  assert.equal(inbound([project('refuse')], '/home/u/.claude', '/other'), undefined, 'another project');
  const PROXY = '/s/cx-0123456789ab', at = (line, proxies = ['/s/codex.sock', PROXY], backend = '/s/upstream.sock') => codexWindow(line.split(' '), proxies, backend);
  // Its name says nothing about a socket: the daemon's record does, and without a daemon only the server behind it is known.
  assert.deepEqual([at(`codex --remote unix://${PROXY}`, ['/s/codex.sock']), at(`codex --remote unix://${PROXY}`, undefined, PROXY), codexWindow(['codex', '--remote', `unix://${PROXY}`], undefined, '/other'), codexWindow(['codex', '--remote', `unix://${PROXY}`]), codexWindow(['codex', 'hello'])], ['elsewhere', 'nowhere', 'unknown', 'unknown', 'nowhere']);
  assert.deepEqual(['codex --remote unix:///s/cx-0123456789ab -C /a hi', 'codex --remote unix:///s/upstream.sock -C /a', 'codex --remote=unix:///s/other.sock', '/opt/bin/codex resume --remote unix:///s/codex.sock', 'node /x/bin/codex', 'codex -m o3 fix it', 'codex --remote ws://h', 'codex --no-daemon', 'codex app-server --listen x', 'codex exec hi', 'codex --version', 'vim codex', 'node server.js'].map(line => at(line)),
    ['here', 'nowhere', 'elsewhere', 'here', 'nowhere', 'nowhere', 'elsewhere', 'nowhere', undefined, undefined, undefined, undefined, undefined]);
});

test('symptoms: what is on disk and in the process list reaches doctor', async t => {
  const c = computer(t); mkdirSync(c.at('work/.claude'), { recursive: true }); mkdirSync(c.at('cc/sessions'), { recursive: true });
  await claude(c, 'reviewer', { cwd: c.at('work') }); const run = cli(c, { CLAUDE_CONFIG_DIR: c.at('cc') }), checks = async () => JSON.parse((await run('doctor', '--json')).out);
  writeFileSync(c.at('work/.claude/settings.local.json'), JSON.stringify({ crossSessionInbound: 'refuse', permissions: { deny: ['ListAgents', 'Bash(rm *)'] } }));
  writeFileSync(c.at('cc/sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'x', entrypoint: 'cli' })); // no folder
  writeFileSync(c.at('cc/settings.json'), JSON.stringify({ crossSessionInbound: 'refuse', permissions: { deny: ['SendMessage'] } }));
  const down = codes((await checks()).checks); for (const code of ['CLAUDE_OTHER_CONFIG', 'CLAUDE_REFUSES', 'CLAUDE_TOOLS_DENIED', 'CLAUDE_FOLDER_UNKNOWN', 'NOT_CHECKED']) assert.ok(down.includes(code), `without a daemon, ${code}: ${down}`);
  assert.equal((await c.ensure()).code, 0);
  await terminal(c, 'hello there'); // a Codex opened without agent-link
  await until('Claude joins', async () => (await c.owner('status')).agents.claude === 1);
  const found = await until('the window is seen', async () => { const r = await checks(); return codes(r.checks).includes('CODEX_BYPASS') && r; });
  for (const code of ['CLAUDE_REFUSES', 'CLAUDE_TOOLS_DENIED', 'CLAUDE_OTHER_CONFIG']) assert.ok(codes(found.checks).includes(code), `${code}: ${codes(found.checks)}`);
  assert.equal(found.codex.server, 'managed'); assert.ok(codes(found.checks).includes('MCP_MISSING'), 'codex.backend is set, and that Codex has no entry');
});

test('symptoms: a window on the server behind the proxy is named without a daemon too, whatever that server is called', async t => {
  const c = computer(t), sock = c.at('s/cx-0123456789ab'); writeFileSync(c.at('s/config.json'), JSON.stringify({ grok: false, codex: { backend: sock } }));
  const seen = async (address, code) => { const end = await terminal(c, '--remote', `unix://${address}`, '-C', c.root);
    await until(code, async () => { const r = JSON.parse((await cli(c)('doctor', '--json')).out), x = r.checks.find(x => x.code === code); return x && /process \d/.test(x.title); }); await end(); };
  await seen(sock, 'CODEX_BYPASS'); await seen(c.at('s/cx-ba9876543210'), 'CODEX_WINDOWS_UNKNOWN');
});

test('symptoms: Claude Code\'s settings are not held against a Pi session', async t => {
  const c = computer(t); mkdirSync(c.at('work/.claude'), { recursive: true }); writeFileSync(c.at('work/.claude/settings.json'), JSON.stringify({ crossSessionInbound: 'refuse', permissions: { deny: ['SendMessage'] } }));
  await claude(c, 'pi', { cwd: c.at('work'), entry: { entrypoint: 'pi' } }); assert.equal((await c.ensure()).code, 0); await until('Pi joins', async () => (await c.owner('status')).agents.pi === 1);
  assert.deepEqual(codes(JSON.parse((await cli(c)('doctor', '--json')).out).checks).filter(x => x.startsWith('CLAUDE')), ['CLAUDE_ABSENT']);
});

test('symptoms: a daemon that answers only in part is not taken for one that nobody joined', async t => {
  const c = computer(t), run = cli(c), server = createServer(s => s.on('data', d => s.end(JSON.stringify(/hello/.test(d) ? { result: { version, methods: [] } } : { error: { code: 'INTERNAL', message: 'x' } }) + '\n')));
  await new Promise(r => server.listen(c.at('s/tools.sock'), r)); c.closing(() => new Promise(r => server.close(r)));
  const found = codes(JSON.parse((await run('doctor', '--json')).out).checks); assert.ok(found.includes('DAEMON_SILENT')); assert.ok(!found.includes('NO_AGENTS'));
});

test('symptoms: a Codex turn that waits for a person is told from one that runs', async t => {
  const c = computer(t); await claude(c, 'reviewer'); const backend = await codex(c, THREAD); assert.equal((await c.ensure()).code, 0);
  const session = await backend.attach(c.at('s/codex.sock')); await until('both join', async () => (await c.owner('status')).agents.joined === 2);
  await session.tool('list_agents', {}, 'x'); const waiting = async () => (await c.owner('status')).codex_waiting.length;
  backend.says('thread/status/changed', { status: { type: 'active', activeFlags: [] } }); await sleep(100); assert.equal(await waiting(), 0);
  backend.says('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } }); await until('it waits', async () => await waiting() === 1);
  backend.says('thread/status/changed', { status: { type: 'idle' } }); await until('it goes on', async () => await waiting() === 0);
  // The request itself is enough, whether or not Codex also says it in its status.
  backend.says('item/commandExecution/requestApproval', { turnId: 't' }, 'approval-1'); await until('the request is seen', async () => await waiting() === 1);
  backend.says('serverRequest/resolved', { requestId: 'approval-1' }); await until('it is answered', async () => await waiting() === 0);
});

// ---- 3. Read-only ----------------------------------------------------------------------------------------------------------------
/** Every file and folder: kind, mode, size, times of change, content. */
function tree(dir, skip = []) {
  const out = {};
  for (const f of readdirSync(dir, { recursive: true }).sort()) {
    if (skip.some(s => f === s || f.startsWith(s + '/'))) continue;
    const file = join(dir, f), s = lstatSync(file); out[f] = [s.mode, s.ino, s.mtimeMs, s.isFile() ? readFileSync(file, 'base64') : s.isSymbolicLink() ? readlinkSync(file) : ''];
  }
  return out;
}
test('read-only: doctor leaves every file as it was, starts nothing and sends nothing, with a daemon and without', async t => {
  const c = computer(t, { codex: undefined }), run = cli(c); // no setting: doctor also asks Codex for its entry
  mkdirSync(c.at('.codex')); writeFileSync(c.at('.codex/config.toml'), 'model = "x"\n'); writeFileSync(c.at('.claude/settings.json'), '{}');
  const skip = ['t'], before = tree(c.root, skip); // the stand-in Codex keeps its own log there
  for (const args of [['doctor'], ['doctor', '--json']]) { const r = await run(...args); assert.equal(r.code, 1); assert.match(r.out, /DAEMON_NOT_RUNNING|the agent-link daemon is not running/); }
  assert.deepEqual(tree(c.root, skip), before); assert.equal(c.record(), undefined, 'no daemon was started');
  const calls = () => readFileSync(c.at('t/fake.log'), 'utf8').trim().split('\n').map(l => JSON.parse(l).kind);
  assert.ok(!calls().some(k => ['codex', 'server', 'daemon', 'background'].includes(k)), `Codex was only asked: ${calls()}`);

  const reviewer = await claude(c, 'reviewer'); assert.equal((await c.ensure()).code, 0); await until('Claude joins', async () => (await c.owner('status')).agents.claude === 1);
  const pid = c.record().pid, seq = async () => (await c.owner('hello')).seq, calm = await seq();
  // The daemon itself writes to its mailbox all the time (pruning), so its files are compared by what they hold.
  const own = [...skip, 's/mail.sqlite', 's/mail.sqlite-wal', 's/mail.sqlite-shm'], now = tree(c.root, own);
  await run('doctor'); await run('doctor', '--json');
  assert.deepEqual(tree(c.root, own), now); assert.equal(await seq(), calm, 'no message, no change in the mailbox'); assert.equal(c.record().pid, pid);
  assert.deepEqual(reviewer.frames, []);
  // In a checkout it also asks git, which would refresh its index on the way.
  const repo = c.at('t/repo'), git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', repo, ...a], { stdio: 'pipe' }); mkdirSync(repo); writeFileSync(join(repo, 'f'), 'x'); git('init', '-q'); git('add', '.'); git('commit', '-qm', 'x');
  utimesSync(join(repo, 'f'), 1, 1); const index = () => { const s = lstatSync(join(repo, '.git/index')); return [s.ino, s.mtimeMs]; }, kept = index(); assert.equal(buildOf(repo).modified, false); assert.deepEqual(index(), kept); git('status'); assert.notDeepEqual(index(), kept, 'control');
  // By construction: the module that opens things imports nothing that writes, and doctor opens nothing past it.
  const imports = f => readFileSync(f, 'utf8').split('\n').filter(l => l.startsWith('import')).join('\n');
  assert.doesNotMatch(imports('src/look.ts'), /write|append|mkdir|unlink|\brm\b|rename|chmod|createFile|ensure|stop\.js/i); assert.doesNotMatch(imports('src/doctor.ts'), /node:(fs|net|child_process)|ensure|stop\.js|\bcall\b|readAdmitted|ownBuild|buildOf/);
});

// ---- 4. Restart and logs ---------------------------------------------------------------------------------------------------------
test('restart: only when nothing uses the daemon and nothing is queued; an uncertain message stays uncertain', async t => {
  const c = computer(t), run = cli(c); await claude(c, 'reviewer'); const backend = await codex(c, THREAD); assert.equal((await c.ensure()).code, 0);
  const session = await backend.attach(c.at('s/codex.sock')); await until('both join', async () => (await c.owner('status')).agents.joined === 2);
  const first = c.record().pid, linked = await run('restart');
  assert.equal(linked.code, 1); assert.match(linked.err, /nothing was stopped, because this is in use:\n {2}codex-12345678 in /); assert.equal(c.record().pid, first);
  await c.owner('pause'); const { id } = await session.tool('send', { to: 'reviewer', kind: 'request', body: 'wait' }, 'q'), message = async () => (await c.owner('messages', { after_seq: 0 })).messages.find(m => m.id === id);
  await session.close(); await until('the window is gone', async () => (await c.owner('status')).codex_linked === 0);
  const queued = await run('restart'); assert.equal(queued.code, 1); assert.match(queued.err, /nothing was restarted: 1 message is queued/); assert.equal(c.record().pid, first); assert.equal((await message()).state, 'queued');
  // The daemon says the same itself, whatever the command knew before.
  assert.deepEqual((await c.owner('daemon.stop', { force: false, mail: true })).using, ['1 message waiting to be delivered']); assert.equal((await c.owner('hello')).build.process, first);
  assert.equal((await run('restart', '--force')).code, 1);
  // A daemon that dies in the middle of a submission leaves the message uncertain.
  signalOwn(c.record(), 'SIGKILL'); await sleep(200);
  const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(c.at('s/mail.sqlite')); db.prepare("UPDATE messages SET state='unknown' WHERE id=?").run(id); db.close();
  assert.equal((await c.ensure()).code, 0); await c.owner('resume'); assert.equal((await message()).state, 'unknown');
  const second = c.record().pid, done = await run('restart'); assert.equal(done.code, 0, done.err); assert.match(done.out, new RegExp(`process ${second} ended.*\\n.*1 uncertain, not sent again`));
  assert.notEqual(c.record().pid, second); await until('Claude is back', async () => (await c.owner('status')).agents.claude === 1); await sleep(700);
  assert.deepEqual([(await message()).state, (await c.owner('status')).unknown, (await c.owner('messages', { after_seq: 0 })).messages.filter(m => m.body === 'wait').length], ['unknown', 1, 1]);
});

test('restart: without a running daemon it starts none, and a queued message stays as it is', async t => {
  const c = computer(t), run = cli(c); await claude(c, 'reviewer'); const backend = await codex(c, THREAD); assert.equal((await c.ensure()).code, 0);
  const session = await backend.attach(c.at('s/codex.sock')); await until('both join', async () => (await c.owner('status')).agents.joined === 2);
  await c.owner('pause'); const { id } = await session.tool('send', { to: 'reviewer', kind: 'request', body: 'wait' }, 'q'); await c.owner('daemon.stop', { force: true }); await until('it is gone', () => !c.record());
  const { DatabaseSync } = await import('node:sqlite'), state = () => { const db = new DatabaseSync(c.at('s/mail.sqlite')); try { return db.prepare('SELECT state FROM messages WHERE id=?').get(id).state; } finally { db.close(); } };
  const r = await run('restart'); assert.equal(r.code, 1); assert.match(r.err, /nothing was restarted: no agent-link daemon is running.*agent-link ensure/); assert.equal(c.record(), undefined); assert.equal(state(), 'queued');
});

test('restart: a socket setting that belongs to another daemon stops neither', async t => {
  const a = computer(t), b = computer(t); for (const c of [a, b]) assert.equal((await c.ensure()).code, 0); const pids = () => [a.record()?.pid, b.record()?.pid], before = pids();
  const mixed = await cli(a, { AGENT_LINK_SOCKET: b.at('s/tools.sock') })('restart'); assert.equal(mixed.code, 1); assert.match(mixed.err, /nothing was restarted: AGENT_LINK_SOCKET .* two different daemons/); assert.deepEqual(pids(), before);
  // `ln/..` is the folder that the link leads to, for the system; written down it looks like a's own.
  mkdirSync(b.at('s/x')); symlinkSync(b.at('s/x'), a.at('s/ln')); assert.equal((await cli(a, { AGENT_LINK_SOCKET: `${a.at('s')}/ln/../tools.sock` })('restart')).code, 1); assert.deepEqual(pids(), before);
  await a.owner('daemon.stop', { force: true }); await until('a is gone', () => !a.record()); // now only the other one answers
  assert.equal((await cli(a, { AGENT_LINK_SOCKET: b.at('s/tools.sock') })('restart')).code, 1); assert.deepEqual(pids(), [undefined, before[1]]);
});

test('logs: the latest errors of this version, redacted; what an earlier one wrote is counted and named, never shown', async t => {
  const c = computer(t), run = cli(c), bad = text => { try { JSON.parse(text); } catch (error) { return String(error); } };
  const OLD = /\$AGENT_LINK_STATE\/daemon\.log also has what was written before this version first ran/, CRASH = /A crash of Node itself is not in \$AGENT_LINK_STATE\/errors\.log\. What the process writes then goes to \$AGENT_LINK_STATE\/daemon\.log/;
  const old = 'Error: ENOENT: no such file or directory, open \'/srv/a\n2026-12-26T10:00:00.000Z zebra\'\nError: database is locked\n'; writeFileSync(c.at('s/daemon.log'), old);
  const never = (await run('logs')).out; assert.match(never, /has not run here yet/); assert.match(never, OLD); assert.doesNotMatch(never, /zebra|locked|No errors/);
  await claude(c, 'zebra-review'); assert.equal((await c.ensure()).code, 0); assert.ok(readFileSync(c.at('s/daemon.log'), 'utf8').startsWith(old), 'left as it is');
  const calm = (await run('logs')).out; assert.match(calm, /has written nothing to \$AGENT_LINK_STATE\/errors\.log since/); assert.match(calm, OLD); assert.match(calm, CRASH); await until('Claude joins', async () => (await c.owner('status')).agents.claude === 1);
  const errors = ['Error: first', 'Error: ENOENT, open /srv/zebra project/a file', bad('bad\nzebra'), bad('bad"\nError: zebra'), bad('bad"name'), 'spawn zebra: Codex zebra-review left', `Error at ${c.at('s/tools.sock')} again`];
  appendFileSync(c.at('s', ERRORS), errors.map(e => logLine(e) + '\n').join(''));
  const { out, err } = await run('logs', '--lines', '6'); assert.equal(err, '');
  assert.doesNotMatch(out, /zebra|Error: first|locked/); assert.match(out, OLD); assert.ok(!out.includes(c.root)); assert.equal(out.match(/Unexpected token/g).length, 3); assert.match(out, /^ {2}\d{4}-\d\d-\d\dT\S+Z SyntaxError: /m);
  for (const part of ['Error: ENOENT, open /… <rest left out>', 'spawn <worker>: Codex claude-1 left', 'Error at $AGENT_LINK_STATE/tools.sock again']) assert.ok(out.includes(part), `${part}: ${out}`);
  assert.equal((await run('logs', '--lines', 'x')).code, 1);
  // What the daemon itself says is there, also when it cannot start, and standard error has it as before.
  await c.owner('daemon.stop', { force: true }); await until('it is gone', () => !c.record()); writeFileSync(c.at('s/config.json'), '{\nzebra');
  const failed = await c.ensure(); assert.equal(failed.code, 1); assert.match(failed.stderr, /did not start: SyntaxError: /, 'the cause, not the last line of it'); const last = await run('logs', '--lines', '1'); assert.match(last.out, /Z SyntaxError: /); assert.doesNotMatch(last.out, /zebra/); assert.match(last.out, OLD);
  assert.equal(lstatSync(c.at('s', ERRORS)).mode & 0o777, 0o600);
  // An empty file is as good as none: the first error is not lost in it. One without its first line does not hide its errors either.
  writeFileSync(c.at('s', ERRORS), ''); assert.equal((await c.ensure()).code, 1); assert.match((await run('logs')).out, /Z SyntaxError: /); assert.match(readFileSync(c.at('s', ERRORS), 'utf8'), /^\{"log":1/);
  writeFileSync(c.at('s', ERRORS), logLine('Error: database is locked') + '\n'); const bare = await run('logs'); assert.match(bare.out, /Z Error: database is locked/); assert.match(bare.out, CRASH);
});

test('logs: a new install has no earlier file, and a daemon that crashed is not said to be without errors', async t => {
  const c = computer(t), run = cli(c), nothing = (await run('logs')).out; assert.match(nothing, /has not run here yet/); assert.doesNotMatch(nothing, /before this version|earlier/);
  assert.equal((await c.ensure()).code, 0); const fresh = (await run('logs')).out; assert.match(fresh, /has written nothing/); assert.doesNotMatch(fresh, /before this version|earlier|ended without closing/);
  // Node's own last words go past the daemon's file.
  const { pid } = c.record(); signalOwn(c.record(), 'SIGKILL'); appendFileSync(c.at('s/daemon.log'), 'FATAL ERROR: Reached heap limit zebra\n'); await sleep(200);
  const dead = (await run('logs')).out; assert.match(dead, new RegExp(`The daemon \\(process ${pid}\\) ended without closing: it was killed, or it crashed`)); assert.match(dead, /A crash of Node itself is not in .*errors\.log\. What the process writes then goes to \$AGENT_LINK_STATE\/daemon\.log/);
  assert.doesNotMatch(dead, /No errors|zebra/i);
});

// ---- 5. The live test ------------------------------------------------------------------------------------------------------------
test('live test: two chosen sessions, a request typed in each, and the answer to exactly that request', async t => {
  const c = computer(t), reviewer = await claude(c, 'reviewer'), backend = await codex(c, THREAD); cli(c); assert.equal((await c.ensure()).code, 0);
  const session = await backend.attach(c.at('s/codex.sock')); await until('both join', async () => (await c.owner('status')).agents.joined === 2);
  const p = spawn(node, ['dist/cli.js', 'test', 'codex-12345678', 'reviewer', '--timeout', '1m'], { env: c.env }); let out = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; }); const code = new Promise(r => p.once('exit', r));
  const typed = n => until(`prompt ${n}: ${out}`, () => new RegExp(`${n} of 2: type this in the window of (.*):\\n\\n {2}(.*)\\n`).exec(out));
  const one = await typed(1); assert.equal(one[1], 'Codex codex-12345678'); assert.ok(out.indexOf('This uses your models') < out.indexOf('1 of 2'), 'the warning comes first');
  await sleep(600); assert.deepEqual([(await c.owner('messages', { after_seq: 0 })).messages, reviewer.frames, backend.turns], [[], [], []], 'the command sends nothing');
  // The user types it, and the session does what it says.
  const [, to, kind, body] = /with to "(.*?)", kind "(.*?)" and body "(.*?)"/.exec(one[2]); await session.tool('send', { to, kind, body }, 'call-1');
  await until('it reaches Claude', () => reviewer.frames.length); const { msg_id, from } = reviewer.frames[0], stub = from.slice('uds:'.length);
  await reviewer.send(stub, `[agent-link reply_to=${msg_id}] ${/exactly: (pong \w+)/.exec(body)[1]}`);
  const two = await typed(2); assert.equal(two[1], 'Claude Code reviewer'); backend.answers(turn => /Reply with exactly: (pong \w+)/.exec(turn)?.[1]);
  await reviewer.send(stub, /exactly this message: (.*)$/.exec(two[2])[1]);
  assert.equal(await code, 0, out); assert.match(out, /Two-way messaging verified/); assert.equal(out.match(/matched: msg_\S+ answers msg_/g).length, 2);
  const run = cli(c); assert.equal(JSON.parse((await run('doctor', '--json')).out).matched_reply, true);
  for (const [args, says] of [[['codex-12345678', 'nobody'], /no open session is called nobody.*\n.*reviewer/], [['reviewer', 'reviewer'], /two different/], [['reviewer'], /usage/]]) { const r = await run('test', ...args); assert.equal(r.code, 1); assert.match(r.err, says); }
});

test('live test: a message on its way is neither failed nor uncertain', async () => {
  // The states are the store's own, read while the submission runs.
  const store = new Store(':memory:'), router = new Router(store), join = (harness, name) => store.join({ native: name, harness, name, cwd: '/a', binding: name, seen: Date.now() }), a = join('codex', 'codex-1'), b = join('claude', 'reviewer');
  const says = () => { const v = judge(store.messages(), a, b, 'c0de', new Set()); return [v.done, v.ok]; }, sends = async f => { const { id } = f(), attempt = store.beginSubmission(id); assert.deepEqual(says(), [false, false]);
    const f2 = { ...healthy(), endpoints: [SERVICE, a, b], mail: store.messages().map(({ body, ...m }) => m), now: Date.now() }; assert.ok(!codes(await examine(f2)).includes('MAIL_UNCERTAIN')); store.finishSubmission(attempt, id, { outcome: 'delivered', message: { state: 'delivered', reason: null } }); return id; };
  try { const id = await sends(() => router.send(a.id, 'k1', { to: b.id, kind: 'request', body: 'agent-link test c0de' })); assert.deepEqual(says(), [false, false]); await sends(() => router.reply(b.id, 'k2', id, 'pong c0de')); assert.deepEqual(says(), [true, true]); } finally { store.close(); }
});

test('live test: two sessions that reach each other without agent-link get the warning and the texts, and are not called verified', async t => {
  const c = computer(t, { codex: false }), run = cli(c); await claude(c, 'one'); assert.equal((await run('ensure', '--daemon-only')).code, 1, 'no Codex here; the daemon runs');
  const other = spawn('/bin/sleep', ['60']); t.after(() => other.kill('SIGKILL')); const sock = c.at('r/cc-socks/two.sock'), server = createServer(s => s.resume()); await new Promise(r => server.listen(sock, r)); chmodSync(sock, 0o600); c.closing(() => new Promise(r => server.close(r)));
  writeFileSync(c.at('.claude/sessions', `${other.pid}.json`), JSON.stringify({ pid: other.pid, sessionId: 'two', name: 'two', cwd: c.root, peerProtocol: 1, entrypoint: 'cli', messagingSocketPath: sock, status: 'idle' }), { mode: 0o600 });
  await until('both join', async () => (await c.owner('status')).agents.claude === 2);
  const { code, out } = await run('test', 'one', 'two'); assert.equal(code, 1); assert.ok(out.indexOf('This uses your models') < out.indexOf('1 of 2')); assert.match(out, /window of Claude Code one:\n\n {2}Use SendMessage once, to "two"/); assert.match(out, /window of Claude Code two:\n\n {2}Use SendMessage once, to "one"/); assert.match(out, /Not verified: 0 of 2 requests seen/);
});

test('live test: anything but the matched answer fails, and says how far it got', () => {
  const none = new Set(), body = 'agent-link test c0de. Reply with exactly: pong c0de', ask = more => mail(1, CX, CL, { body, ...more }), pong = more => mail(2, CL, CX, { kind: 'notification', request_state: null, in_reply_to: ask().id, body: 'pong c0de', ...more });
  const says = (all, w = none) => { const v = judge(all, CX, CL, 'c0de', w); return [v.done, v.ok, v.says]; }, other = ep(4, 'claude', 'other');
  assert.deepEqual(says([ask({ request_state: 'answered' }), pong()]).slice(0, 2), [true, true]);
  for (const [all, part, w] of [[[], /waiting for the request/], [[ask({ state: 'queued' })], /queued/], [[ask()], /submitted/], [[ask()], /awaiting human approval/, new Set([CL.id])], [[ask({ request_state: 'answered' }), pong({ state: 'queued' })], /the answer waits/]])
    { const [done, ok, text] = says(all, w); assert.deepEqual([done, ok], [false, false]); assert.match(text, part); }
  for (const [all, part] of [
    [[ask({ to_id: other.id })], /another session than Claude Code reviewer/], [[ask({ from_id: other.id })], /came from another session/], [[ask({ kind: 'notification' })], /notification/], [[ask({ to_gen: 2 })], /restarted/],
    [[ask({ state: 'unknown' })], /uncertain.*not sent again/], [[ask({ request_state: 'unanswered' })], /expired/], [[ask({ request_state: 'answered' }), pong({ body: 'ok' })], /does not have the text/], [[ask({ request_state: 'answered' }), pong({ state: 'unknown' })], /uncertain/],
  ]) { const [done, ok, text] = says(all); assert.deepEqual([done, ok], [true, false], text); assert.match(text, part); }
  // An answer to another request, or from another session, is not taken for it.
  for (const wrong of [pong({ in_reply_to: 'msg_other' }), pong({ from_id: other.id })]) assert.equal(says([ask({ request_state: 'answered' }), wrong])[1], false);
  const twins = [CL, CX, { ...CX, id: ep(3).id, cwd: '/home/u/other' }]; assert.throws(() => choose('codex-1', twins), /2 open sessions are called codex-1\. Choose one by its id:\n.*ep_.*2 .*\/home\/u\/app\n.*ep_.*3 .*\/home\/u\/other/);
  assert.match(prompt({ ...CL, harness: 'pi' }, CX, 'x'), /^Use claude-link send .*\[agent-link request\]/);
  assert.equal(choose(CX.id, twins), CX); assert.match(prompt(CL, CX, 'x'), /SendMessage.*\[agent-link request\]/);
});

// ---- 5b. What setup made ---------------------------------------------------------------------------------------------------------
test('setup: doctor says when it has not run, what of it is gone or changed, and when its record cannot be read, and touches nothing', async t => {
  const h = makeHome(t), record = join(h.state, 'setup.json'), skill = join(h.home, '.claude/skills/agent-link'), config = join(h.state, 'config.json');
  const of = async () => {
    const before = treeOf(h.home), said = await h.run(['doctor']), shared = await h.run(['doctor', '--json']);
    assert.deepEqual(treeOf(h.home), before, 'doctor changed something'); assert.equal(said.err + shared.err, '');
    assert.ok(!shared.out.includes(h.home), 'a folder of the user is in the report');
    return { out: said.out, checks: JSON.parse(shared.out).checks.filter(x => x.check === 'setup') };
  };
  let now = await of(); assert.deepEqual(now.checks.map(x => [x.code, x.level]), [['SETUP_NOT_RUN', 'info']]);
  assert.match(now.out, /^· agent-link setup has not run for this state directory\. .*link the instructions.*turn Grok off/m);
  assert.equal((await h.run(['setup', '--yes'])).status, 0);
  now = await of(); assert.deepEqual(now.checks.map(x => [x.code, x.level]), [['SETUP_AS_MADE', 'ok']]);
  // Gone, and changed: each is named, with what to do and how to see it. The action works.
  rmSync(skill); writeFileSync(config, '{ "grok": false, "codex": { "steer": true } }');
  now = await of(); assert.deepEqual(now.checks.map(x => [x.code, x.level]).sort(), [['SETUP_CHANGED', 'info'], ['SETUP_GONE', 'warn']]);
  assert.ok(now.out.includes(`! the link to the instructions ${skill}, which agent-link setup made, is gone\n    do:    run agent-link setup.`), now.out);
  assert.ok(now.out.includes(`· the file ${config} is not as agent-link setup made it`)); for (const x of now.checks) assert.ok(x.action && x.verify, x.code);
  assert.equal((await h.run(['setup', '--yes'])).status, 0);
  now = await of(); assert.deepEqual(now.checks.map(x => x.code), ['SETUP_CHANGED'], 'setup made the link again and left the settings alone');
  // The copy of the user's configuration that setup made before it added the entry.
  mkdirSync(join(h.home, '.codex'), { recursive: true }); writeFileSync(join(h.home, '.codex/config.toml'), 'model = "mine"\n'); writeFileSync(config, '{ "grok": false, "codex": { "server": "own" } }');
  assert.equal((await h.run(['setup', '--yes', '--codex-config'])).status, 0); now = await of(); assert.deepEqual(now.checks.map(x => x.code), ['SETUP_CHANGED']);
  const copy = JSON.parse(readFileSync(record, 'utf8')).entries.find(e => e.kind === 'block').backups[0].path;
  appendFileSync(copy, '# mine\n'); now = await of(); assert.deepEqual(now.checks.map(x => [x.code, x.level]).sort(), [['SETUP_CHANGED', 'info'], ['SETUP_COPY', 'info']]); assert.match(now.out, /was changed since/);
  rmSync(copy); now = await of(); assert.ok(now.out.includes(`${copy}, which agent-link setup made before it changed that file, is gone`), now.out);
  // One thing that cannot be looked at (here a name longer than a system allows) hides none of the others.
  const m = JSON.parse(readFileSync(record, 'utf8')), long = join(h.state, 'x'.repeat(300)); m.entries.find(e => e.kind === 'block').backups[0].path = long; writeFileSync(record, JSON.stringify(m)); rmSync(skill);
  now = await of(); assert.deepEqual(now.checks.map(x => [x.code, x.level]).sort(), [['SETUP_CHANGED', 'info'], ['SETUP_GONE', 'warn'], ['SETUP_NOT_COMPARED', 'unknown']]);
  // A record that cannot be used is a check that could not be made, with the reason, on screen and in the report.
  for (const [text, why] of [['{', /is not the record that agent-link setup writes/], ['{"format":2}', /was written by a newer agent-link/]]) {
    writeFileSync(record, text); now = await of();
    assert.deepEqual(now.checks.map(x => [x.code, x.level]), [['SETUP_UNREADABLE', 'unknown']]); assert.match(now.checks[0].title, why);
    assert.match(now.out, /^\? what agent-link setup made cannot be told: /m); assert.match(now.out, why); assert.match(now.out, /could not be made \(marked \?\)/);
  }
});

// ---- 6. The report ---------------------------------------------------------------------------------------------------------------
test('report: versions, platform, states and codes, and no name, folder, user or message', async t => {
  const c = computer(t), run = cli(c), secret = ['zebra', c.root, 'walrus'], work = c.at('zebra folder'); mkdirSync(join(work, '.claude'), { recursive: true });
  writeFileSync(join(work, '.claude/settings.json'), '{"crossSessionInbound":"refuse","zebra":"zebra"}'); writeFileSync(c.at('.claude/settings.json'), 'zebra'); mkdirSync(c.at('.codex'));
  const reviewer = await claude(c, 'zebra-reviewer', { cwd: work }), backend = await codex(c, THREAD); assert.equal((await c.ensure()).code, 0);
  const session = await backend.attach(c.at('s/codex.sock')); await until('both join', async () => (await c.owner('status')).agents.joined === 2);
  const { id } = await session.tool('send', { to: 'zebra-reviewer', kind: 'request', body: 'walrus secret' }, 'q'); await until('delivered', () => reviewer.frames.length);
  const { out } = await run('doctor', '--json'), r = JSON.parse(out);
  for (const s of secret) assert.ok(!out.includes(s), `${s} is in the report`); assert.ok(!out.includes(id) || /^msg_/.test(id));
  assert.equal(r.agent_link.version, version); assert.equal(r.platform.system, process.platform); assert.equal(r.messages.recent.submitted, 1); assert.ok(codes(r.checks).includes('CLAUDE_REFUSES')); assert.equal(r.sessions.length, 2); assert.ok(r.sessions.some(s => s.session === 'claude-1'));
  assert.match((await run('doctor')).out, /zebra-reviewer/, 'control: on the user\'s own screen the name is there');
  // Every symptom, with every value of the user's replaced by a name that can be found again.
  const mark = (v, key) => typeof v === 'string' ? /^(\/|r$|x$|timed)/.test(v) && !['registry'].includes(key) ? v.replace(/app|other|work/g, 'zebra') : v : v;
  for (const [what, change] of SYMPTOMS) {
    const f = healthy(); change(f); f.system.home = '/home/walrus'; f.system.user = 'walrus';
    const g = JSON.parse(JSON.stringify(f, (key, v) => mark(v, key)).replaceAll('/home/u', '/home/walrus').replaceAll('"reviewer"', '"zebra"').replaceAll('"codex-1"', '"zebra-2"')); if (g.failed) g.failed.message = 'zebra said'; for (const x of g.candidates) x.reason = 'zebra';
    const text = JSON.stringify(report(g, await examine(g))); assert.doesNotMatch(text, /zebra|walrus/, what);
  }
  // A file that cannot be read is no reason to name it: the MCP server of Codex's entry, here.
  mkdirSync(c.at('walrus/dist'), { recursive: true }); writeFileSync(c.at('walrus/dist/mcp.js'), '', { mode: 0o000 }); assert.deepEqual([look.readable(c.at('walrus/dist/mcp.js')), look.readable(c.at('nowhere'))], [false, false]);
  const gone = healthy(); Object.assign(gone.codex, managed, { entry: entry(), entryScript: false }); assert.ok(codes(await examine(gone)).includes('MCP_GONE'));
  // An error that nobody foresaw is a code in the report, not a text.
  const said = [], log = console.log; console.log = x => said.push(x);
  try { assert.equal(await doctorCommand(['--json'], async () => { throw Object.assign(new Error('open /home/walrus/x'), { code: 'EACCES' }); }), 1); } finally { console.log = log; }
  assert.equal(JSON.parse(said.join('')).failed, 'EACCES'); assert.doesNotMatch(said.join(''), /walrus/);
  assert.match(readFileSync('.github/ISSUE_TEMPLATE/problem.yml', 'utf8'), /agent-link doctor --json/);
});

test('report: one function decides what is shown of a name, a folder, foreign text and a line of a log', () => {
  const f = healthy(), k = known(f), s = (kind, value) => redact(kind, value, k);
  assert.deepEqual([s('name', 'reviewer'), s('name', 'nobody'), s('foreign', 'hello'), s('own', 'as it is')], ['claude-1', '<session>', '<text left out>', 'as it is']);
  assert.deepEqual(['/home/u/s/tools.sock', '/home/u/s/notes.txt', '/home/u/.claude/settings.json', '/home/u/secret/x', '/home/other/x', '/mnt/c/Users/me', '/usr/bin/codex', '/opt/secret/codex', '/tmp/cc-socks-501', 'secret'].map(p => s('path', p)),
    ['~/.local/state/agent-link/tools.sock', '~/.local/state/agent-link/…', '<claude config>/settings.json', '~/…', '/…', '/mnt/…', '/usr/bin/codex', '/…', '/tmp/cc-socks-501', '…']);
  assert.equal(s('log', 'Error: open ~/a b/c d'), 'Error: open ~/… <rest left out>'); assert.equal(s('log', 'the user u and reviewer'), 'the user <user> and claude-1');
  assert.equal(s('log', 'mail me@example.org or see https://x.example/y'), 'mail <address> or see <link>'); assert.equal(s('log', 'half a "quote'), 'half a "…');
  const at = new Date(NOW), z = at.toISOString(); assert.deepEqual(redactLog([logLine('Error: a "b\nError: secret', at), logLine('Error: c\r\nsecret', at), logLine('Error: d', at), ''], k), [`${z} Error: a "…`, `${z} Error: c <rest left out>`, `${z} Error: d`]);
  assert.equal(render(['a', { kind: 'name', value: 'x\u001b[2Jy' }]), 'ax [2Jy', 'nothing drives the terminal');
});

test('docs: the troubleshooting page has every warning, and the help names the commands', async t => {
  const page = readFileSync('docs/troubleshooting.md', 'utf8'), source = readFileSync('src/doctor.ts', 'utf8');
  for (const code of new Set([...source.matchAll(/'([A-Z]+(?:_[A-Z]+)+)'/g)].map(m => m[1]))) if (new RegExp(`code: .*'${code}'.*level: 'warn'|, '${code}'\\)`).test(source)) assert.ok(page.includes(`\`${code}\``), `${code} is not explained`);
  assert.ok(section('README.md', '## First exchange').includes('agent-link doctor'));
  const help = (await cli(computer(t))('help')).out; for (const command of ['doctor [--json]', 'restart | logs', 'test <session> <session>']) assert.ok(help.includes(command), command);
});
