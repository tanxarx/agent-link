// Boundary owner: the README's source instructions, run as a new Mac user would paste them: an interactive zsh, an empty
// home, a checkout in a folder with a space, and no Superset, tmux, launchd job, Grok or Pi.
// Catches: a step that needs the maintainer's machine, a state path the daemon does not default to, settings that turn
// Claude off, an install that touches what is already there, and a Claude-first example that nobody has to answer.
// The daemon, CLI, templates and launcher are real, and what the text asks the reader to do by hand is done by the test; `codex` only records how it was called (no TUI, no model).
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { blocks, section } from './docs.mjs';
import { endOwn, signalOwn } from './own.mjs';
import { linux, macOnly } from './platform.mjs';

const readme = readFileSync('README.md', 'utf8');
const setup = section('README.md', '## First setup on macOS');
const steps = blocks(setup.slice(0, setup.indexOf('### First messages')));
const [build, prepared, open, claude] = steps;
assert.equal(prepared, 'agent-link setup\n'); const settings = 'agent-link setup --yes\n'; // a pasted shell has nobody to ask; test/setup.test.mjs has the question
// The optional setup from the checkout: templates, Codex's own configuration, the zsh launcher.
const optional = section('README.md', '## Run from the checkout, with the zsh launcher (optional)'), [prepare, check, launch] = blocks(optional), connect = prepare.replace('npm ci\nnpm run build\n', '');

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
  assert.equal(steps.length, 4, 'install, settings, Codex, Claude');
  // Installing from npm's registry is test/packed.mjs's job; here the command is the checkout's.
  assert.match(build, /^npm ci\nnpm pack\nnpm install -g \.\/tanxarx-agent-link-[\d.]+\.tgz\nagent-link --version$/m);
  const project = join(s.home, 'Projects', 'my-app'), kept = join(s.home, 'kept'); mkdirSync(kept);
  // Variables the shell may already hold, read-only: no step may depend on or act on one.
  const run = s.paste(`readonly trial='${kept}' skills='${kept}' state='${kept}'\n` + settings + open);
  assert.ok(existsSync(kept));
  const [server, tui, ...more] = s.calls().filter(c => c.kind !== 'mcp'), proxy = tui?.argv[1].slice('unix://'.length);
  assert.deepEqual([server?.kind, tui?.kind, more], ['server', 'codex', []], run.err);
  assert.deepEqual([tui.cwd, tui.argv], [project, ['--remote', `unix://${proxy}`, '-C', project]]);
  assert.match(proxy.slice(s.state.length), /^\/cx-[0-9a-f]{12}$/);
  assert.ok(s.daemon(), 'the command started the daemon by itself');
  assert.ok(!existsSync(join(s.home, '.codex', 'config.toml')) && !existsSync(join(s.home, '.zshrc')), 'no configuration or startup file was written');
  // The diagnostics the README names, run as written.
  const [list, candidates] = blocks(section('README.md', '### When a session is missing'))[0].trim().split('\n').map(line => JSON.parse(s.paste(line + '\n').out));
  assert.deepEqual(list.map(e => [e.harness, e.name]), [['service', 'agent-link']]);
  assert.deepEqual(candidates, []);
  const status = JSON.parse(s.paste('agent-link status\n').out);
  assert.deepEqual(status.readiness, { codex: true, peers: true, grok: false }, 'Claude and Codex on, Grok off');
  s.paste(claude);
  assert.deepEqual(s.calls('claude').at(-1).argv, ['--name', 'reviewer']);
  // The documented way to stop it ends it cleanly, and only it: another state directory leaves this one running.
  const [stop] = blocks(section('README.md', '### Later sessions, updates and undoing it')), running = s.daemon();
  assert.match(s.paste(stop, undefined, { AGENT_LINK_STATE: join(s.home, 'other') }).out, /^No agent-link daemon is running/);
  assert.equal(s.daemon(), running); process.kill(running, 0);
  // The same directory written another way, and a socket override that looks like an option, still mean this daemon.
  const stopped = s.paste(stop, undefined, { AGENT_LINK_STATE: `${s.home}/missing/../.local/state/agent-link`, AGENT_LINK_SOCKET: '-U' });
  assert.match(stopped.out, new RegExp(`^Stopped the agent-link daemon \\(process ${running}\\)`), stopped.err);
  assert.equal(s.daemon(), undefined);
  assert.throws(() => process.kill(server.pid, 0), 'its Codex server is gone too');
  assert.ok(existsSync(join(s.state, 'mail.sqlite')), 'stopping keeps the messages');
  const [, undo] = blocks(section('README.md', '### Later sessions, updates and undoing it')); assert.match(undo, /^agent-link uninstall\n/);
  s.paste('agent-link uninstall --yes\n'); assert.deepEqual([existsSync(join(s.home, '.agents')), existsSync(join(s.state, 'config.json')), existsSync(join(s.state, 'mail.sqlite'))], [false, false, true]);
});

test('README zsh launcher: the optional setup from the checkout still opens Codex on its own background server', zsh, t => {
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

test('README launcher: codex is redefined in the shell that loaded the file, and only there', zsh, t => {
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

test('README settings: every example keeps Claude and Codex on, and the state override is only an advanced option', () => {
  const examples = blocks(readme, ['json']).map(text => JSON.parse(text));
  assert.ok(examples.length);
  for (const example of examples) {
    assert.notEqual(example.peers, false, 'peers carries Claude as well as Pi'); assert.notEqual(example.codex, false);
    assert.equal(example.grok, false); assert.doesNotMatch(JSON.stringify(example), /absolute|path\/to|\.sock/);
  }
  for (const text of blocks(readme)) assert.doesNotMatch(text, /AGENT_LINK_(STATE|SOCKET)=|Projects\/agent-link/);
  assert.match(section('README.md', '## Optional daemon configuration and environment'), /\*\*Another state directory \(advanced\)\.\*\*/);
});

test('README Claude-first message: agent-link takes it as a request that is owed one answer; unmarked text is not', t => {
  const text = blocks(section('README.md', '### First messages'), ['text'])[1].trim().split('\n').at(-1);
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/rm-')), store = new Store(join(dir, 'mail.sqlite')), router = new Router(store);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const peer = (harness, native) => store.join({ native, harness, name: native, cwd: '/', binding: native, seen: Date.now() });
  const from = peer('claude', 'reviewer'), to = peer('codex', 'codex-1a2b3c4d');
  const stored = (key, body) => { const m = store.message(router.inbound(from, to, key, body).id); return { kind: m.kind, owed: m.request_state, body: m.body }; };
  const question = 'Reply once with exactly PONG-43. Do not read files or run commands.';
  assert.deepEqual(stored('marked', text), { kind: 'request', owed: 'open', body: question });
  assert.deepEqual(stored('unmarked', question), { kind: 'notification', owed: null, body: question });
});

test('README skill install: links the skill for both agents, and leaves a skill that is already there alone', t => {
  const install = blocks(section('README.md', '### The `agent-link` skill for agents')).at(-1); // from a checkout; packed.mjs runs the other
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

test('README: shell blocks can be pasted into zsh, and links within the page resolve', () => {
  // An interactive zsh does not treat a trailing `# note` as a comment: the words become arguments.
  for (const text of blocks(readme)) assert.doesNotMatch(text, /(^|\s)#\s/m, text);
  const slug = h => h.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
  const anchors = text => new Set(text.replace(/^```[\s\S]*?^```$/gm, '').split('\n').filter(l => /^#+ /.test(l)).map(slug));
  const workflow = readFileSync('WORKFLOW.md', 'utf8'), links = (text, to) => [...text.matchAll(to)].map(m => m[1]);
  const used = links(readme, /\]\(#([^)]+)\)/g);
  assert.ok(used.length > 5);
  for (const anchor of [...used, ...links(workflow, /\]\(README\.md#([^)]+)\)/g)]) assert.ok(anchors(readme).has(anchor), `no heading for #${anchor}`);
  for (const anchor of links(workflow, /\]\(#([^)]+)\)/g)) assert.ok(anchors(workflow).has(anchor), `no heading for WORKFLOW.md#${anchor}`);
});

test('platform pages: WSL2 stays pending until a run is recorded, links resolve, and every agent-link command is one the CLI has', () => {
  const pages = ['README.md', 'docs/platforms.md', 'docs/wsl2-check.md'], text = Object.fromEntries(pages.map(p => [p, readFileSync(p, 'utf8')]));
  const slug = h => h.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-');
  for (const page of pages.slice(1)) for (const [, path, anchor] of text[page].matchAll(/\]\((?!https?:)([^)#]*)(?:#([^)]+))?\)/g)) {
    const file = path ? join('docs', path) : page; assert.ok(existsSync(file), `${page}: ${path}`);
    if (anchor) assert.ok(readFileSync(file, 'utf8').split('\n').some(l => /^#+ /.test(l) && slug(l) === anchor), `${page}: ${path}#${anchor}`);
  }
  if (text['docs/wsl2-check.md'].includes('**Runs so far:** none.'))
    for (const page of pages.slice(0, 2)) assert.match(text[page], /^\| Ubuntu on WSL2 \| \*\*WSL2 verification pending\*\* \| [^|]*macOS only for now \|$/m, page);
  const help = execFileSync(process.execPath, ['dist/cli.js', 'help'], { encoding: 'utf8' });
  const used = pages.slice(1).flatMap(page => [...blocks(text[page]).join('').matchAll(/(?:^|\$\(|time )agent-link ([\w-]+)/gm)].map(m => m[1]));
  assert.ok(used.length > 8); for (const command of used.filter(c => c !== 'help')) assert.match(help, new RegExp(`(^|[ |])${command}\\b`, 'm'), command);
});
