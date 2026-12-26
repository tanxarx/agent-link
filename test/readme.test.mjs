// Boundary owner: the first page's commands and messages, and those of docs/checkout.md, run as a new Mac user would paste them: an interactive zsh, an empty
// home, a checkout in a folder with a space, and no Superset, tmux, launchd job, Grok or Pi.
// Catches: a step that needs the maintainer's machine, a state path the daemon does not default to, settings that turn
// Claude off, an install that touches what is already there, and a Claude-first example that nobody has to answer.
// The daemon, CLI, templates and launcher are real, and what the text asks the reader to do by hand is done by the test; `codex` only records how it was called (no TUI, no model).
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { blocks, section } from './docs.mjs';
import { endOwn, signalOwn } from './own.mjs';
import { linux, macOnly } from './platform.mjs';
import { claude as claudeSession, codex as codexSession, computer, until } from './stand-ins.mjs';

const readme = readFileSync('README.md', 'utf8');
const steps = [...blocks(section('README.md', '## Install')), ...blocks(section('README.md', '## First exchange'))], [build, prepared, claude, open] = steps;
assert.equal(prepared, 'agent-link setup\n'); const settings = 'agent-link setup --yes\n'; // a pasted shell has nobody to ask; test/setup.test.mjs has the question
// The setup from a checkout: templates, Codex's own configuration, the zsh launcher.
const [prepare, check, launch, linkSkill] = blocks(readFileSync('docs/checkout.md', 'utf8')), connect = prepare.replace('npm ci\nnpm run build\n', '');

const zsh = macOnly('the setup it follows uses zsh, the macOS default shell, and its launcher');
const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(); // one with tomllib, not /usr/bin's

/** An empty home with a built checkout somewhere in it. The default state path has to fit macOS's 104-byte socket limit. */
function stranger(t) {
  mkdirSync('.build', { recursive: true });
  // A one-letter folder: this is the longest socket path of the suite, and it has to stay inside the checkout.
  const base = realpathSync('.build');
  assert.ok(Buffer.byteLength(join(base, 'a/.local/state/agent-link/codex.sock')) < 104, `the checkout path is too long for macOS sockets (WORKFLOW.md, section 1): ${base}`);
  const home = [...'abcdefghijklmnopqrstuvwxyz'].map(name => join(base, name)).find(dir => {
    try { mkdirSync(dir, { mode: 0o700 }); return true; } catch (error) { if (error.code === 'EEXIST') return false; throw error; } });
  assert.ok(home, 'a free one-letter folder in .build (remove leftovers of killed runs)');
  // Characters that a pattern or an unquoted path would trip over.
  const checkout = join(home, "my code (1)", "agent's link"), bin = join(home, 'bin'), calls = join(home, 'calls.jsonl');
  for (const dir of [checkout, bin, join(home, 'Projects', 'my-app')]) mkdirSync(dir, { recursive: true });
  // Claude's sockets live under TMPDIR; without a private one the daemon would use the real /tmp/cc-socks.
  mkdirSync(join(home, 't', 'cc-socks'), { recursive: true, mode: 0o700 });
  for (const item of ['dist', 'skills', 'package.json']) cpSync(item, join(checkout, item), { recursive: true });
  symlinkSync(realpathSync('node_modules'), join(checkout, 'node_modules'));
  symlinkSync(process.execPath, join(bin, 'node'));
  symlinkSync(join(checkout, 'dist', 'cli.js'), join(bin, 'agent-link')); chmodSync(join(checkout, 'dist', 'cli.js'), 0o755);
  // `codex mcp list` reads the configuration as TOML, as the real one does; the shared stand-in does the rest.
  for (const name of ['codex', 'claude']) {
    writeFileSync(join(bin, name), `#!/bin/sh
if [ "${name} $*" = "claude --version" ]; then echo "2.1.358 (Claude Code)"; exit; fi
if [ "$*" = "mcp list" ]; then exec "$PYTHON" -c 'import os,tomllib; print(*tomllib.load(open(os.environ["HOME"]+"/.codex/config.toml","rb"))["mcp_servers"])'; fi
FAKE_NAME=${name} exec node '${resolve('test/fixtures/codex/codex')}' "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  const env = { FAKE_LOG: calls, PYTHON: python, HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: join(home, 't'), TERM: 'dumb', PS1: '' };
  const state = join(home, '.local', 'state', 'agent-link');
  const daemon = () => { try { return JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')).pid; } catch { return undefined; } };
  t.after(async () => {
    for (const c of existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []) if (c.kind === 'background') endOwn([c]);
    const pid = daemon();
    if (pid) { try { signalOwn(JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')), 'SIGTERM'); } catch {} for (let i = 0; i < 100 && daemon(); i++) await sleep(50); }
    rmSync(home, { recursive: true, force: true });
  });
  return { home, checkout, state, env, daemon,
    /** Pastes text into a new Terminal shell in the checkout; -i keeps zsh's interactive rules (no trailing comments). */
    paste(text, shell = ['/bin/zsh', '-f', '-i', '-s'], extra = {}) {
      const r = spawnSync(shell[0], shell.slice(1), { cwd: checkout, env: { ...env, ...extra }, input: text, encoding: 'utf8', timeout: 60_000 });
      return { status: r.status, out: r.stdout, err: r.stderr };
    },
    /** Step 3 by hand: what the commands printed goes at the end of Codex's configuration. They change nothing themselves. */
    addEntry() {
      const config = join(home, '.codex', 'config.toml'), before = existsSync(config) ? readFileSync(config, 'utf8') : undefined;
      const { out } = this.paste(connect), entry = out.slice(out.indexOf('# agent-link: add to'));
      assert.equal(existsSync(config) ? readFileSync(config, 'utf8') : undefined, before);
      mkdirSync(join(home, '.codex'), { recursive: true }); writeFileSync(config, (before ?? '') + entry);
    },
    calls: kind => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : []).filter(c => !kind || c.kind === kind) };
}
const toml = file => JSON.parse(spawnSync(python, ['-c', 'import json,sys,tomllib; print(json.dumps(tomllib.load(open(sys.argv[1],"rb"))))', file], { encoding: 'utf8' }).stdout);

test('README first setup: the pasted steps open a linked Codex on the default state, with nothing else installed', zsh, async t => {
  const s = stranger(t);
  assert.equal(steps.length, 4, 'install, setup, Claude, Codex'); assert.equal(open, 'cd ~/Projects/my-app\nagent-link codex\n');
  // Installing from npm's registry is test/packed.mjs's job; here the command is the checkout's.
  assert.match(build, /^npm ci\nnpm pack\nnpm install -g \.\/tanxarx-agent-link-[\d.]+\.tgz\nagent-link --version$/m);
  const project = join(s.home, 'Projects', 'my-app'), kept = join(s.home, 'kept'); mkdirSync(kept);
  // Variables the shell may already hold, read-only: no step may depend on or act on one.
  const run = s.paste(`readonly trial='${kept}' skills='${kept}' state='${kept}'\n` + settings + 'print "setup ended with $?"\n' + open);
  assert.match(run.out, /^setup ended with 0$/m);
  assert.ok(existsSync(kept));
  const [server, tui, ...more] = s.calls().filter(c => c.kind !== 'mcp'), proxy = tui?.argv[1].slice('unix://'.length);
  assert.deepEqual([server?.kind, tui?.kind, more], ['server', 'codex', []], run.err);
  assert.deepEqual([tui.cwd, tui.argv], [project, ['--remote', `unix://${proxy}`, '-C', project]]);
  assert.match(proxy.slice(s.state.length), /^\/cx-[0-9a-f]{12}$/);
  assert.ok(s.daemon(), 'the command started the daemon by itself');
  assert.ok(!existsSync(join(s.home, '.codex', 'config.toml')) && !existsSync(join(s.home, '.zshrc')), 'no configuration or startup file was written');
  const [list, candidates] = ['list', 'candidates'].map(command => JSON.parse(s.paste(`agent-link ${command}\n`).out));
  assert.deepEqual(list.map(e => [e.harness, e.name]), [['service', 'agent-link']]);
  assert.deepEqual(candidates, []);
  const status = JSON.parse(s.paste('agent-link status\n').out);
  assert.deepEqual(status.readiness, { codex: true, peers: true, grok: false }, 'Claude and Codex on, Grok off');
  assert.equal(s.paste(claude).status, 7, 'the stand-in\'s own exit status'); assert.deepEqual(s.calls('claude').at(-1).argv, ['--name', 'reviewer']);
  assert.match(s.paste('agent-link doctor\n').out, /^! 0 agents joined/m, 'the command for a session that is missing');
  // The documented way to stop it ends it cleanly, and only it: another state directory leaves this one running.
  const [stop] = blocks(section('docs/setup.md', '## Updating')), running = s.daemon();
  assert.match(s.paste(stop, undefined, { AGENT_LINK_STATE: join(s.home, 'other') }).out, /^No agent-link daemon is running/);
  assert.equal(s.daemon(), running); process.kill(running, 0);
  // The same directory written another way, and a socket override that looks like an option, still mean this daemon.
  const stopped = s.paste(stop, undefined, { AGENT_LINK_STATE: `${s.home}/missing/../.local/state/agent-link`, AGENT_LINK_SOCKET: '-U' });
  assert.match(stopped.out, new RegExp(`^Stopped the agent-link daemon \\(process ${running}\\)`), stopped.err);
  assert.equal(s.daemon(), undefined);
  assert.throws(() => process.kill(server.pid, 0), 'its Codex server is gone too');
  assert.ok(existsSync(join(s.state, 'mail.sqlite')), 'stopping keeps the messages');
  const [undo] = blocks(section('README.md', '## Later sessions, updates and uninstall')); assert.equal(undo, 'agent-link uninstall\nnpm uninstall -g @tanxarx/agent-link\n');
  s.paste('agent-link uninstall --yes\n'); assert.deepEqual([existsSync(join(s.home, '.agents')), existsSync(join(s.state, 'config.json')), existsSync(join(s.state, 'mail.sqlite'))], [false, false, true]);
});

test('checkout page: the zsh launcher still opens Codex on its own background server', zsh, t => {
  const s = stranger(t), project = join(s.home, 'Projects', 'my-app');
  s.paste(settings); s.addEntry();
  assert.match(s.paste(check).out, /^agent-link$/m);
  const run = s.paste(launch), proxy = join(s.state, 'codex.sock');
  assert.deepEqual(s.calls().filter(c => !['mcp', 'background'].includes(c.kind)).map(({ kind, cwd, argv }) => ({ kind, cwd, argv })), [
    { kind: 'daemon', cwd: project, argv: ['app-server', 'daemon', 'start'] },
    { kind: 'codex', cwd: project, argv: ['--remote', `unix://${proxy}`, '-C', project] },
  ], run.err);
  assert.ok(lstatSync(proxy).isSocket());
  // What Codex was told to run is this checkout, on the same state, with only this server's own tools pre-approved.
  assert.deepEqual(toml(join(s.home, '.codex', 'config.toml')), { mcp_servers: { 'agent-link': {
    command: process.execPath, args: [join(s.checkout, 'dist', 'mcp.js')], default_tools_approval_mode: 'approve', env: { AGENT_LINK_STATE: s.state } } } });
});

test('README first setup: existing settings and Codex configuration are kept', zsh, t => {
  const s = stranger(t), config = join(s.home, '.codex', 'config.toml'), own = join(s.state, 'config.json');
  mkdirSync(join(s.home, '.codex')); writeFileSync(config, 'model = "mine"\n[mcp_servers.other]\ncommand = "other"\n');
  mkdirSync(s.state, { recursive: true, mode: 0o700 }); writeFileSync(own, '{"grok":{"binary":"grok"}}');
  s.paste(settings); s.addEntry();
  assert.equal(toml(config).model, 'mine');
  assert.deepEqual(Object.keys(toml(config).mcp_servers), ['other', 'agent-link']);
  assert.equal(readFileSync(own, 'utf8'), '{"grok":{"binary":"grok"}}');
  assert.equal(readlinkSync(join(s.home, '.claude', 'skills', 'agent-link')), join(s.checkout, 'skills', 'agent-link'));
});

test('checkout page: codex is redefined in the shell that loaded the file, and only there', zsh, t => {
  const s = stranger(t);
  s.paste(connect);
  const load = launch.split('\n')[0] + '\n';
  assert.match(load, /^source .*agent-link-codex\.zsh$/m);
  const lines = r => r.out.trim().split('\n');
  assert.deepEqual(lines(s.paste(load + 'whence -w codex\nunfunction codex\nwhence -w codex agent_link_codex\n')),
    ['codex: function', 'codex: command', 'agent_link_codex: function']);
  assert.deepEqual(lines(s.paste('whence -w codex\n')), ['codex: command'], 'another terminal keeps the ordinary codex');
  s.paste(load + 'command codex plain\n');
  assert.deepEqual(s.calls().map(c => c.argv), [['plain']], 'the ordinary codex stays reachable and starts nothing');
  assert.equal(s.daemon(), undefined);
});

test('configuration page: every example keeps Claude and Codex on, and the state override is only an advanced option', () => {
  const examples = blocks(readFileSync('docs/configuration.md', 'utf8'), ['json']).map(text => JSON.parse(text));
  assert.ok(examples.length);
  for (const example of examples) {
    assert.notEqual(example.peers, false, 'peers carries Claude as well as Pi'); assert.notEqual(example.codex, false);
    assert.equal(example.grok, false); assert.doesNotMatch(JSON.stringify(example), /absolute|path\/to|\.sock/);
  }
  for (const text of blocks(readme)) assert.doesNotMatch(text, /AGENT_LINK_(STATE|SOCKET)=|Projects\/agent-link/);
  assert.ok(section('docs/configuration.md', '## Another state directory (advanced)').includes('AGENT_LINK_STATE'));
});

test('README requests: each printed text gets its own answer in the session that asked, and the page shows what really arrives', async t => {
  const first = section('README.md', '## First exchange'), daily = section('README.md', '## In daily work'), [ask, arrived, seen] = blocks(first, ['text']), [opinion, reverse] = blocks(daily, ['text']);
  // What the prompts tell Codex to pass on, in their own words, and the message that Claude is told to send exactly.
  const trial = /Ask it to (reply once with exactly PONG-42, without reading files or running commands)\./.exec(ask)[1], question = /^Use agent-link to send reviewer this request, .*: "([^"]+)"\n$/.exec(opinion)[1];
  const [told, sent] = reverse.trim().split('\n'); assert.equal(told, 'Use SendMessage to send codex-1a2b3c4d exactly the next line, then finish your turn.');
  const c = computer(t), reviewer = await claudeSession(c, 'reviewer'), backend = await codexSession(c, '0199-thread-1a2b3c4d'); assert.equal((await c.ensure()).code, 0);
  const session = await backend.attach(c.at('s/codex.sock')), stub = await until('both join', async () => (await c.owner('status')).agents.joined === 2 && reviewer.peers().find(p => p.name === 'codex-1a2b3c4d'));
  const withoutIds = text => text.replace(/msg_[0-9a-f-]{36}/g, 'msg_…');
  const asks = async (body, answer, n) => {
    const { id } = await session.tool('send', { to: 'reviewer', kind: 'request', body }, `call-${n}`); await until('Claude gets the request', () => reviewer.frames.length === n);
    assert.ok(reviewer.frames.at(-1).message.content.includes(`\n\n${body}`));
    await reviewer.send(stub.messagingSocketPath, `[agent-link reply_to=${id}] ${answer}`); await until('Codex gets the answer', () => backend.turns.length === n);
    assert.equal((await session.tool('message_status', { message_id: id }, `status-${n}`)).request_state, 'answered'); return backend.turns.at(-1);
  };
  assert.equal(withoutIds(await asks(trial, 'PONG-42', 1)) + '\n', arrived);
  // The line of doctor. Its Codex is the stand-in: the PATH has no other.
  mkdirSync(c.at('bin')); symlinkSync(resolve('test/fixtures/codex/codex'), c.at('bin/codex')); symlinkSync(process.execPath, c.at('bin/node'));
  const doctor = await new Promise(done => execFile(process.execPath, ['dist/cli.js', 'doctor'], { env: { ...c.env, PATH: `${c.at('bin')}:/usr/bin:/bin:/usr/sbin:/sbin`, FAKE_LOG: c.at('t/fake.log') } }, (_, out) => done(out)));
  assert.ok(doctor.split('\n').includes(seen.trim()), doctor);
  await asks(question, 'It holds.', 2);
  // The other direction. The mark at the start makes it a request; the same words without it owe no answer.
  const body = sent.replace('[agent-link request] ', ''), before = reviewer.frames.length; backend.answers(text => text.endsWith(`\n\n${body}`) && 'PONG-43');
  await reviewer.send(stub.messagingSocketPath, sent); await until('Claude gets the answer', () => reviewer.frames.length > before);
  const stored = async () => (await c.owner('messages', { after_seq: 0 })).messages.filter(m => m.body === body).map(m => [m.kind, m.request_state]);
  assert.deepEqual(await stored(), [['request', 'answered']]); assert.match(reviewer.frames.at(-1).message.content, /\n\nPONG-43\n?/);
  await reviewer.send(stub.messagingSocketPath, body); await until('it is stored', async () => (await stored()).length === 2);
  assert.deepEqual((await stored()).at(-1), ['notification', null]);
});

test('checkout page: the skill install links the skill for both agents, and leaves a skill that is already there alone', t => {
  const install = linkSkill; // from a checkout; packed.mjs runs the one of docs/setup.md
  if (linux) t.diagnostic('checked with bash only: zsh is the default shell on macOS, not here');
  for (const shell of [...(linux ? [] : [undefined]), ['/bin/bash', '--norc', '-s']]) { // zsh, where it is the default
    const s = stranger(t), at = agent => join(s.home, agent, 'skills', 'agent-link');
    for (let i = 0; i < 2; i++) { // neither folder exists; then again over its own links
      assert.equal(s.paste(install, shell).status, 0);
      for (const agent of ['.claude', '.agents']) {
        assert.equal(readlinkSync(at(agent)), join(s.checkout, 'skills', 'agent-link'));
        assert.match(readFileSync(join(at(agent), 'SKILL.md'), 'utf8'), /^name: agent-link$/m);
      }
      assert.ok(!existsSync(join(s.checkout, 'skills', 'agent-link', 'agent-link')), 'no link nested inside the skill');
    }
    const own = stranger(t), mine = agent => join(own.home, agent, 'skills', 'agent-link');
    mkdirSync(mine('.claude'), { recursive: true }); writeFileSync(join(mine('.claude'), 'SKILL.md'), 'my own skill\n');
    mkdirSync(join(own.home, '.agents', 'skills'), { recursive: true }); symlinkSync('/nowhere', mine('.agents')); // even a broken link is theirs
    const kept = own.paste(install, shell);
    assert.equal(kept.status, 0, kept.err); assert.doesNotMatch(kept.err, /File exists/);
    assert.equal(readFileSync(join(mine('.claude'), 'SKILL.md'), 'utf8'), 'my own skill\n');
    assert.ok(!existsSync(join(mine('.claude'), 'agent-link')));
    assert.equal(readlinkSync(mine('.agents')), '/nowhere');
  }
});

test('README: it is short, says what it is for and for whom, and has no recording that does not exist', () => {
  assert.ok(readme.split('\n').length <= 201, 'at most 200 lines');
  assert.match(readme, /^# agent-link\n\n\*\*Let Claude Code and Codex talk to each other in the terminals you already use\.\*\*/);
  for (const text of ['macOS preview', 'WSL2 verification pending', 'one person on one computer', 'npm install -g @tanxarx/agent-link']) assert.ok(readme.includes(text), text);
  assert.doesNotMatch(readme, /\bMVP\b|badge\.svg|!\[|recording|screenshot/i);
  assert.match(readme, /not on the npm registry yet/); // until it is: WORKFLOW.md, section 10
});

const PAGES = ['README.md', 'WORKFLOW.md', 'CONTRIBUTING.md', 'SECURITY.md', ...readdirSync('docs').filter(f => f.endsWith('.md') && !/^(findings|plan)-|^design-/.test(f)).map(f => `docs/${f}`)];
const slug = h => h.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
const OURS = 'https://github.com/tanxarx/agent-link/blob/main/';
/** The files of this repository that a page links to: relative, or by their address on GitHub. */
const links = page => [...readFileSync(page, 'utf8').replace(/^```[\s\S]*?^```$/gm, '').matchAll(/\]\(([^)\s]+)\)/g)].map(([, to]) => to)
  .filter(to => to.startsWith(OURS) || !/^[a-z]+:/.test(to)).map(to => { const own = !to.startsWith(OURS), [path, anchor] = (own ? to : to.slice(OURS.length)).split('#');
    return { to, own, file: !path ? page : own ? join(dirname(page), path) : path, anchor }; });

test('guides: every link to a file or a heading of this repository resolves, and the index has every page', () => {
  const broken = PAGES.flatMap(page => links(page).filter(({ file, anchor }) => !existsSync(file) ||
    anchor && !readFileSync(file, 'utf8').replace(/^```[\s\S]*?^```$/gm, '').split('\n').some(l => /^#+ /.test(l) && slug(l) === anchor)).map(({ to }) => `${page}: ${to}`));
  assert.deepEqual(broken, []); assert.ok(links('README.md').length > 15);
  const listed = new Set(links('docs/README.md').map(l => l.file));
  for (const file of [...readdirSync('docs').filter(f => f.endsWith('.md') && f !== 'README.md'), ...readdirSync('docs/diagrams').map(f => `diagrams/${f}`)]) assert.ok(listed.has(join('docs', file)), `docs/README.md does not list ${file}`);
  // In an installed copy, a page can follow a relative link only to what is installed with it. The README is read on GitHub and npm, which know the repository.
  const shipped = JSON.parse(readFileSync('package.json', 'utf8')).files;
  for (const page of shipped.filter(f => f.startsWith('docs/'))) for (const { to, own, file } of links(page)) assert.ok(!own || file === 'README.md' || shipped.includes(file), `${page}: ${to} is not in the package`);
});

test('guides: shell blocks can be pasted into zsh, and every agent-link command and npm script is one that exists', () => {
  const help = execFileSync(process.execPath, ['dist/cli.js', 'help'], { encoding: 'utf8' }), { scripts } = JSON.parse(readFileSync('package.json', 'utf8')); let seen = 0;
  for (const page of PAGES) for (const text of blocks(readFileSync(page, 'utf8'))) {
    // An interactive zsh does not treat a trailing `# note` as a comment: the words become arguments. The maintainer's pages have some.
    if (!['WORKFLOW.md', 'docs/codex-watch.md'].includes(page)) assert.doesNotMatch(text, /(^|\s)#\s/m, `${page}: ${text}`);
    for (const [, command] of text.matchAll(/(?:^|\$\(|time )(?:agent-link|node dist\/cli\.js) ([\w-]+)/gm)) { seen++; if (command !== 'help') assert.match(help, new RegExp(`(^|[ |])${command}\\b`, 'm'), `${page}: ${command}`); }
    for (const [, script] of text.matchAll(/\bnpm run ([\w:]+)/g)) assert.ok(scripts[script], `${page}: npm run ${script}`);
    for (const [file] of text.matchAll(/(?<=node (?:--test )?|\.mjs )(?:scripts|test|\.github)\/[\w./-]+\.mjs/g)) assert.ok(existsSync(file), `${page}: ${file}`);
  }
  assert.ok(seen > 40, `${seen}`);
});

test('project pages: a report is private and names no address, and the problem form asks for the redacted one', () => {
  const security = readFileSync('SECURITY.md', 'utf8'), form = readFileSync('.github/ISSUE_TEMPLATE/problem.yml', 'utf8');
  assert.ok(security.includes('https://github.com/tanxarx/agent-link/security/advisories/new'));
  for (const page of PAGES.slice(0, 4)) assert.doesNotMatch(readFileSync(page, 'utf8'), /[\w.+-]+@[\w-]+\.[a-z]{2,}/i, page);
  assert.ok(form.indexOf('docs/troubleshooting.md') < form.indexOf('agent-link doctor --json`') && form.includes('Output of `agent-link doctor --json`'));
  assert.match(section('WORKFLOW.md', '## 10. Before calling it stable'), /npm[^]*WSL2 check[^]*five unfamiliar users[^]*onboarding defect[^]*two terminals[^]*open issues/);
});

test('platform pages: WSL2 stays pending until a run is recorded', () => {
  const pages = ['README.md', 'docs/platforms.md', 'docs/compatibility.md', 'docs/wsl2-check.md'], text = Object.fromEntries(pages.map(p => [p, readFileSync(p, 'utf8')]));
  if (text['docs/wsl2-check.md'].includes('**Runs so far:** none.'))
    { assert.match(text['docs/platforms.md'], /^\| Ubuntu on WSL2 \| \*\*WSL2 verification pending\*\* \| [^|]*macOS only for now \|$/m); for (const page of ['README.md', 'docs/compatibility.md']) assert.ok(text[page].includes('WSL2 verification pending'), page); }
});
