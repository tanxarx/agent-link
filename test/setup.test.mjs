// Boundary owner: `agent-link setup` and `agent-link uninstall`, run as programs on a home of their own (test/setup-home.mjs).
// Catches: a change before the plan is shown or without a yes, a user's file that is replaced or lost, a second run that changes something,
// an upgrade or an uninstall that touches what setup did not make or what was changed since, a second Codex entry, tools approved
// without being asked for, messages lost, and another install on the same state directory that nobody is told about.
// Codex and Claude are stand-ins that say their version; Codex's own reading of the entry is checked by scripts/check-codex-entry.mjs.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { templates } from '../dist/install.js';
import { Owned, readManifest } from '../dist/owned.js';
import { Store } from '../dist/store.js';
import { appServer, tui } from './app-server.mjs';
import { linux } from './platform.mjs';
import { makeHome, tree } from './setup-home.mjs';

const root = resolve('.'), skill = join(root, 'skills', 'agent-link');
const ok = r => { assert.equal(r.status, 0, r.all); return r; };
const refused = (r, why) => { assert.equal(r.status, 1, r.all); assert.match(r.all, why); return r; };
const claudeLink = h => join(h.home, '.claude', 'skills', 'agent-link'), codexLink = h => join(h.home, '.agents', 'skills', 'agent-link');
const config = h => join(h.state, 'config.json'), toml = h => join(h.home, '.codex', 'config.toml');
const join_ = (store, native, harness) => store.join({ native, harness, name: native, cwd: '/', binding: native, seen: Date.now() });
/** A mailbox with one message in it, from sessions of these agents. */
function mailbox(h, ...harnesses) {
  mkdirSync(h.state, { recursive: true, mode: 0o700 }); const store = new Store(join(h.state, 'mail.sqlite'));
  for (const x of harnesses) join_(store, `${x}-1`, x);
  store.close();
}
const sessions = h => { const store = new Store(join(h.state, 'mail.sqlite')); try { return store.endpoints().map(e => e.native).sort(); } finally { store.close(); } };
const CODEX = '# mine\nmodel = "o3" # kept\r\n\n[mcp_servers.other]\ncommand = "x"\n\n[projects."/a b"]\ntrust_level = "trusted"';

test('setup: a new home gets the state directory, the instructions for both agents and nothing else, after a yes to the plan', async t => {
  const h = makeHome(t); h.put(join(h.home, '.zshrc'), 'export A=1\n'); h.put(join(h.home, '.claude', 'settings.json'), '{}\n'); h.put(toml(h), CODEX, 0o600);
  const before = h.tree();
  const dry = ok(await h.run(['setup', '--dry-run'])); assert.deepEqual(h.tree(), before);
  for (const said of [/Codex 0\.180\.0/, /Claude Code 2\.1\.358/, /with SQLite/, /State directory .*\(new\)/, /Plan\n/, /config\.json: Grok off/, /link ~\/\.claude\/skills\/agent-link to /, /link ~\/\.agents\/skills\/agent-link to /]) assert.match(dry.out, said);
  refused(await h.run(['setup']), /Nothing was changed: this is not a terminal/); assert.deepEqual(h.tree(), before);
  const done = ok(await h.run(['setup', '--yes'])); assert.ok(done.out.indexOf('Plan') < done.out.indexOf('Done'));
  const after = h.tree(), added = Object.keys(after).filter(k => !(k in before)), at = h.state.slice(h.home.length + 1);
  for (const k of Object.keys(before)) assert.equal(after[k], before[k], k);
  const folders = at.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'));
  assert.deepEqual(added.sort(), [...folders, `${at}/config.json`, `${at}/setup.json`, '.agents', '.agents/skills', '.agents/skills/agent-link', '.claude/skills', '.claude/skills/agent-link'].sort());
  assert.equal(statSync(h.state).mode & 0o777, 0o700); assert.deepEqual(JSON.parse(h.read(config(h))), { grok: false });
  for (const link of [claudeLink(h), codexLink(h)]) { assert.equal(readlinkSync(link), skill); assert.match(h.read(join(link, 'SKILL.md')), /^name: agent-link$/m); }
});

/** The command on a terminal, where `text` is typed at its question; `meanwhile` happens before that. */
const typed = (h, args, text, meanwhile = () => {}) => new Promise(done => {
  const cmd = [process.execPath, resolve('dist/cli.js'), ...args], quoted = cmd.map(c => `'${c}'`).join(' ');
  // `script` gives it a terminal. It does not take the socket that Node would hand it as input, hence cat.
  const p = spawn('/bin/sh', ['-c', 'cat | script "$@"', 'sh', ...(linux ? ['-qec', quoted, '/dev/null'] : ['-q', '/dev/null', ...cmd])], { cwd: h.home, env: h.env, stdio: ['pipe', 'pipe', 'ignore'] });
  let out = '', sent = false; p.stdout.on('data', async d => { out += d; if (!sent && out.includes('[y/N]')) { sent = true; await meanwhile(); p.stdin.end(text); } }); p.stdin.on('error', () => {});
  const late = setTimeout(() => p.stdin.end(), 20_000); p.on('exit', () => { clearTimeout(late); done(out); }); // it never asked: the assertion says so
});
test('setup: the question on a terminal is answered with yes or no', async t => {
  const h = makeHome(t); for (const no of ['\n', 'no\n', '\x04']) assert.match(await typed(h, ['setup'], no), /Nothing was changed/); assert.deepEqual(h.tree(), {});
  assert.match(await typed(h, ['setup'], 'y\n'), /Done\./); assert.ok(existsSync(claudeLink(h)));
});

test('setup and uninstall do only what the plan showed, whatever happened while it waited for an answer', async t => {
  const h = makeHome(t), mine = `${CODEX}\n\n[mcp_servers.agent-link]\ncommand = "mine"\n`; h.put(toml(h), CODEX);
  assert.match(await typed(h, ['setup', '--codex-config'], 'y\n', () => writeFileSync(toml(h), mine)), /something in this plan changed while it was waiting/);
  assert.equal(h.read(toml(h)), mine); assert.deepEqual(Object.keys(h.tree()), ['.codex', '.codex/config.toml'], 'and nothing else is left behind');
  writeFileSync(toml(h), CODEX); ok(await h.run(['setup', '--yes']));
  assert.match(await typed(h, ['uninstall'], 'y\n', async () => ok(await h.run(['setup', '--yes', '--codex-config']))), /what is here changed while the plan was waiting/); assert.match(h.read(toml(h)), /mcp_servers\.agent-link/); assert.ok(existsSync(claudeLink(h)));
  // The last look, in the same step as the change.
  ok(await h.run(['uninstall', '--yes'])); for (const own of [mine, `${CODEX}\n["mcp_servers"."agent-link"]\n`, `${CODEX}\n["mcp_servers"."\\U00000061gent-link"]\n`, `${CODEX}\n[mcp_servers]\nagent-link = { command = "x" }\n`, 'mcp_servers.x.command = "y"\n']) { writeFileSync(toml(h), own); mkdirSync(h.state, { recursive: true, mode: 0o700 }); assert.throws(() => new Owned(h.state, '1', '/r').block(toml(h), 'x'), /nothing was added to/); assert.equal(h.read(toml(h)), own); }
});

test('setup: what would keep agent-link from working is named with what to do, and nothing is changed', async t => {
  const cases = [
    ['a state directory others can read', h => { mkdirSync(join(h.home, 'st')); chmodSync(join(h.home, 'st'), 0o755); return { AGENT_LINK_STATE: join(h.home, 'st') }; }, /can be read by others\. Make it private: chmod 700/],
    ['a state directory that is a file', h => ({ AGENT_LINK_STATE: h.put(join(h.home, 'st'), 'x') }), /is not a folder/],
    ['a state directory that cannot be made', h => { mkdirSync(join(h.home, 'ro')); chmodSync(join(h.home, 'ro'), 0o500); return { AGENT_LINK_STATE: join(h.home, 'ro', 'st') }; }, /cannot be made: check/],
    ['a socket path that is too long', h => ({ AGENT_LINK_STATE: join(h.home, 'd'.repeat(100)) }), /Socket path is \d+ bytes and this system allows \d+/],
    ['settings that are not JSON', h => { mkdirSync(join(h.home, 'st'), { mode: 0o700 }); h.put(join(h.home, 'st', 'config.json'), '{ grok: no }'); return { AGENT_LINK_STATE: join(h.home, 'st') }; }, /config\.json cannot be read .*Correct it, or move it away/],
    ['a record that setup did not write', h => { mkdirSync(join(h.home, 'st'), { mode: 0o700 }); h.put(join(h.home, 'st', 'setup.json'), '{"entries":1}'); return { AGENT_LINK_STATE: join(h.home, 'st') }; }, /is not the record that agent-link setup writes/],
    ['a record of a newer agent-link', h => { mkdirSync(join(h.home, 'st'), { mode: 0o700 }); h.put(join(h.home, 'st', 'setup.json'), '{"format":2}'); return { AGENT_LINK_STATE: join(h.home, 'st') }; }, /written by a newer agent-link/],
    ['a file of that name that setup did not write', h => { mkdirSync(join(h.home, 'st'), { mode: 0o700 }); h.put(join(h.home, 'st', 'setup.json'), '{"format":1,"entries":[]}'); return { AGENT_LINK_STATE: join(h.home, 'st') }; }, /is not the record that agent-link setup writes/],
    ['a state directory in which only the sockets of agent-link\'s own Codex server do not fit', h => ({ AGENT_LINK_STATE: join(h.home, 'd'.repeat((linux ? 107 : 103) - 13 - Buffer.byteLength(h.home) - 1)) }), /Socket path is \d+ bytes and this system allows \d+: .*\/cx-/],
    ['a Codex server that is none', h => { mkdirSync(join(h.home, 'st'), { mode: 0o700 }); h.put(join(h.home, 'st', 'config.json'), '{"codex":{"server":"bogus"}}'); return { AGENT_LINK_STATE: join(h.home, 'st') }; }, /codex\.server in .*config\.json must be "own" or "managed"/],
    ['a Codex home that is a file', h => ({ CODEX_HOME: h.put(join(h.home, 'cx'), 'x') }), /where Codex keeps its settings, is not a folder/],
  ];
  for (const [name, make, why] of cases) {
    const h = makeHome(t), env = make(h), before = h.tree();
    refused(await h.run(['setup', '--yes'], env), why); assert.deepEqual(h.tree(), before, name);
  }
  const none = makeHome(t, { agents: [] }); none.script('claude', 'echo "2.1.358 (Something else)"');
  const r = refused(await none.run(['setup', '--yes']), /Codex was not found on PATH/); assert.match(r.out, /Claude Code was not found on PATH\. Passed over:\s+\S.*claude: did not answer/); assert.deepEqual(none.tree(), {});
  refused(await none.run(['setup', '--approve-tools']), /belongs to --codex-config/); refused(await none.run(['setup', '--force']), /unknown option: --force/); assert.deepEqual(none.tree(), {});
});

test('setup: with one agent it prepares that one and says what is missing; old and untested versions are named', async t => {
  const h = makeHome(t, { agents: ['claude'] }), r = ok(await h.run(['setup', '--yes'], { FAKE_CLAUDE: '2.1.100' }));
  assert.match(r.out, /Codex was not found on PATH/); assert.match(r.out, /Claude Code 2\.1\.100 .* is too old/); assert.ok(existsSync(claudeLink(h))); assert.equal(existsSync(join(h.home, '.agents')), false);
  const c = makeHome(t, { agents: ['codex'] }); assert.match(ok(await c.run(['setup', '--yes', '--no-codex-instructions'], { FAKE_CODEX: '0.179.0' })).out, /Codex 0\.179\.0 is outside the tested/);
  assert.equal(existsSync(join(c.home, '.agents')), false); assert.equal(existsSync(join(c.home, '.claude')), false);
});

test('setup: Grok is turned off for a new install, and nothing changes for one whose settings or sessions say otherwise', async t => {
  const used = makeHome(t); mailbox(used, 'codex', 'grok'); const kept = tree(used.state);
  assert.match(ok(await used.run(['setup', '--yes'])).out, /Grok stays on: a Grok session has used this mailbox before/);
  assert.deepEqual(tree(used.state, ['setup.json']), kept, 'not one file more beside the mailbox');
  const reused = makeHome(t); mailbox(reused, 'codex'); ok(await reused.run(['setup', '--yes'])); assert.deepEqual(JSON.parse(reused.read(config(reused))), { grok: false });
  const own = makeHome(t); mkdirSync(own.state, { recursive: true, mode: 0o700 }); own.put(config(own), '{"codex":{"steer":true}}');
  assert.match(ok(await own.run(['setup', '--yes'])).out, /your settings\. It does not mention Grok, so Grok stays on/); assert.equal(own.read(config(own)), '{"codex":{"steer":true}}');
  ok(await own.run(['uninstall', '--yes'])); assert.equal(own.read(config(own)), '{"codex":{"steer":true}}');
});

test('setup twice, an upgrade and uninstall: a user\'s own skill, Codex entry, settings and messages stay as they are', async t => {
  const h = makeHome(t), old = h.install('one/node_modules/@tanxarx/agent-link'), now = h.install('two/node_modules/@tanxarx/agent-link');
  h.put(join(claudeLink(h), 'SKILL.md'), 'my own\n'); h.put(toml(h), `${CODEX}\n\n[mcp_servers.agent-link]\ncommand = "mine"\nargs = []\n`, 0o600); mailbox(h, 'codex', 'claude');
  const before = h.tree(), at = h.state.slice(h.home.length + 1), same = () => { const all = h.tree(); for (const k of Object.keys(before)) if (!/mail\.sqlite/.test(k)) assert.equal(all[k], before[k], k); };
  const first = ok(await h.run(['setup', '--yes', '--codex-config'], { root: old })); same();
  assert.match(first.out, /skills\/agent-link: a folder of yours\. Claude Code uses that/); assert.match(first.out, /no second entry is added/); assert.equal(readlinkSync(codexLink(h)), join(old, 'skills', 'agent-link'));
  const once = h.tree(); assert.match(ok(await h.run(['setup', '--yes', '--codex-config'], { root: old })).out, /Nothing to change/); assert.deepEqual(h.tree(), once, 'a second run changes nothing');
  assert.match(ok(await h.run(['setup', '--yes'], { root: now })).out, /point ~\/\.agents\/skills\/agent-link, which setup made, to /); same();
  assert.equal(readlinkSync(codexLink(h)), join(now, 'skills', 'agent-link')); assert.equal(readManifest(h.state).root, now);
  assert.deepEqual(Object.keys(h.tree()), Object.keys(once));
  const twice = h.tree(); assert.match(ok(await h.run(['setup', '--yes'], { root: now })).out, /Nothing to change/); assert.deepEqual(h.tree(), twice);
  const dry = ok(await h.run(['uninstall', '--dry-run'], { root: now })); assert.deepEqual(h.tree(), twice); assert.match(dry.out, /remove the link ~\/\.agents\/skills\/agent-link/); assert.match(dry.out, /your messages, in/);
  refused(await h.run(['uninstall'], { root: now }), /not a terminal/); assert.deepEqual(h.tree(), twice);
  const gone = ok(await h.run(['uninstall', '--yes'], { root: now })); same(); assert.match(gone.out, /npm uninstall -g @tanxarx\/agent-link/);
  assert.deepEqual(Object.keys(h.tree()).sort(), Object.keys(before).sort()); assert.deepEqual(sessions(h), ['claude-1', 'codex-1']);
  assert.match(ok(await h.run(['uninstall', '--yes'], { root: now })).out, /has not made anything/); assert.deepEqual(sessions(h), ['claude-1', 'codex-1']);
  ok(await h.run(['uninstall', '--yes', '--delete-mailbox'], { root: now })); assert.deepEqual(Object.keys(h.tree()).filter(k => k.includes('mail')), []); assert.ok(h.tree()[at], 'a folder that was there before stays');
});

test('uninstall: what was changed since setup is left, named, and still on record; it goes once it is as setup made it', async t => {
  const h = makeHome(t); ok(await h.run(['setup', '--yes'])); const text = h.read(config(h));
  writeFileSync(config(h), '{"grok":true}'); unlinkSync(claudeLink(h)); symlinkSync('/elsewhere', claudeLink(h)); h.put(join(h.home, '.agents', 'skills', 'mine', 'SKILL.md'), 'x');
  assert.match(ok(await h.run(['setup', '--yes'])).out, /a link to \/elsewhere, which does not exist/); assert.equal(h.read(config(h)), '{"grok":true}');
  const r = ok(await h.run(['uninstall', '--yes'])); assert.match(r.out, /config\.json: it is not as setup left it/); assert.match(r.out, /\.claude\/skills\/agent-link: it is not as setup left it/); assert.match(r.out, /\.agents\/skills: something of yours is in it/);
  assert.equal(h.read(config(h)), '{"grok":true}'); assert.equal(readlinkSync(claudeLink(h)), '/elsewhere'); assert.equal(h.read(join(h.home, '.agents', 'skills', 'mine', 'SKILL.md')), 'x'); assert.equal(existsSync(codexLink(h)), false);
  assert.deepEqual(readManifest(h.state).entries.filter(e => e.kind !== 'directory').map(e => e.path), [config(h), claudeLink(h)]);
  writeFileSync(config(h), text); unlinkSync(claudeLink(h)); symlinkSync(skill, claudeLink(h)); ok(await h.run(['uninstall', '--yes']));
  assert.deepEqual(Object.keys(h.tree()), ['.agents', '.agents/skills', '.agents/skills/mine', '.agents/skills/mine/SKILL.md']);
});

test('uninstall: stops this install\'s daemon first, and not one that is in use', async t => {
  const h = makeHome(t); ok(await h.run(['setup', '--yes'])); ok(await h.run(['ensure', '--daemon-only'])); const { pid } = h.daemon();
  assert.match(ok(await h.run(['setup', '--yes'])).out, /Nothing to change/);
  const r = ok(await h.run(['uninstall', '--yes'])); assert.match(r.out, new RegExp(`Stopped the daemon \\(process ${pid}\\)`)); assert.equal(h.daemon(), undefined); assert.ok(existsSync(join(h.state, 'mail.sqlite'))); assert.equal(existsSync(config(h)), false);
  // A Codex window is connected: nothing is stopped and nothing removed, until --force says so.
  const u = makeHome(t), up = join(u.dir, 'up'), ws = await import('ws'), server = await appServer(ws, up, '0.180.0'); t.after(() => server.close());
  mkdirSync(u.state, { recursive: true, mode: 0o700 }); u.put(config(u), JSON.stringify({ grok: false, codex: { backend: up } })); ok(await u.run(['setup', '--yes'])); ok(await u.run(['ensure', '--daemon-only']));
  const w = await tui(ws, join(u.state, 'codex.sock')); t.after(() => w.close()); await w.open('0.180.0'); const at = u.daemon().pid, links = [claudeLink(u), codexLink(u)];
  refused(await u.run(['uninstall', '--yes']), /nothing was stopped, because this is in use/); assert.equal(u.daemon().pid, at); assert.ok(links.every(existsSync));
  assert.match(ok(await u.run(['uninstall', '--yes', '--force'])).out, /Stopped the daemon .* Cut off:/); assert.ok(!links.some(existsSync)); assert.equal(u.daemon(), undefined);
});

/** A checkout install as this project's README and templates made it: LaunchAgent, zsh launcher, skill links, Codex entry. */
function checkout(h, state = h.state) {
  const at = h.install("src/agent link"), files = templates(at, state), zsh = h.put(join(at, '.build', 'install', 'agent-link-codex.zsh'), files['agent-link-codex.zsh']);
  const plist = h.put(join(h.home, 'Library', 'LaunchAgents', 'local.agent-link.daemon.plist'), files['local.agent-link.daemon.plist']);
  h.put(join(h.home, '.zshrc'), `alias ll='ls -l'\n# source /old/agent-link-codex.zsh\n[ -f "${zsh}" ] && source "${zsh}"\n`); h.put(toml(h), `${CODEX}\n\n${files['codex-mcp.toml']}`);
  for (const link of [claudeLink(h), codexLink(h)]) mkdirSync(dirname(link), { recursive: true });
  symlinkSync(join(at, 'skills', 'agent-link'), claudeLink(h)); symlinkSync(claudeLink(h), codexLink(h)); mkdirSync(h.state, { recursive: true, mode: 0o700 }); h.put(config(h), '{ "grok": false }\n');
  return { at, plist, zsh };
}
test('setup from a new package names every part of a checkout install on the same state directory, and changes none', async t => {
  const h = makeHome(t), { at, plist } = checkout(h), pkg = h.install('npm/node_modules/@tanxarx/agent-link'), other = join(h.home, 'other codex');
  // Its daemon runs (and writes its own files), and was started for another Codex home.
  ok(await h.run(['ensure', '--daemon-only'], { root: at, CODEX_HOME: other })); symlinkSync(join(at, 'dist', 'cli.js'), join(h.dir, 'bin', 'agent-link'));
  const quiet = ['.claude/sessions', ...['mail', 'daemon', 'codex.sock', 'tools.sock'].map(f => `${h.state.slice(h.home.length + 1)}/${f}`)], keep = all => Object.fromEntries(Object.entries(all).filter(([k]) => !quiet.some(q => k.startsWith(q))));
  const before = keep(h.tree()), r = ok(await h.run(['setup', '--yes'], { root: pkg })), pid = h.daemon().pid, where = at.replace(/[.\\+*?[^\]$(){}=!<>|:\-/]/g, '\\$&');
  assert.deepEqual(keep(h.tree()), before); assert.match(r.out, /Nothing to change/);
  for (const said of [`local\\.agent-link\\.daemon starts the daemon of the install in ${where} by itself, on this state directory`, 'launchctl bootout gui/\\$\\(id -u\\)/local\\.agent-link\\.daemon\\s+rm ', `\\.zshrc, line 3, gives a typed codex another meaning: it opens Codex through the install in ${where}, on this state directory`,
    `Codex has an agent-link entry already .*: of the install in ${where}\\. It stays as it is`, `The daemon that runs on this state directory \\(process ${pid}\\) is of the install in ${where}, not of this one`, 'uses another background server of Codex \\(.*other codex/app-server-control',
    `\\.claude/skills/agent-link: a link to the instructions of the install in ${where}\\. Claude Code uses that`, `\\.agents/skills/agent-link: a link to the instructions of the install in ${where}`, `is the agent-link command of another install \\(${where}\\)`]) assert.match(r.out, new RegExp(said));
  assert.equal((r.out.match(/zshrc/g) ?? []).length, 1, 'a commented line is not one');
  // The service would start the daemon again: that has to go first.
  const no = refused(await h.run(['uninstall', '--yes'], { root: pkg }), /This has to go first/); assert.match(no.out, /local\.agent-link\.daemon, in .*local\.agent-link\.daemon\.plist/); assert.match(no.out, /launchctl bootout gui\/\$\(id -u\)\/local\.agent-link\.daemon\s+rm .*\.plist/); assert.match(no.out, /run agent-link uninstall again/);
  assert.deepEqual(keep(h.tree()), before); assert.equal(h.daemon().pid, pid, 'the daemon runs on');
  // Without it, the other install's daemon still is not this one's to stop, and its mailbox not this one's to delete.
  unlinkSync(plist); refused(await h.run(['uninstall', '--yes', '--delete-mailbox'], { root: pkg }), /uses the mailbox\. Stop it with that install's agent-link stop first/);
  assert.match(ok(await h.run(['uninstall', '--yes'], { root: pkg })).out, /the daemon of the install in/); assert.equal(h.daemon().pid, pid);
});

test('setup: a checkout install on another state directory is told apart; a systemd unit counts like a LaunchAgent', async t => {
  const h = makeHome(t), far = join(h.home, 'far'), { at } = checkout(h, far), r = ok(await h.run(['setup', '--dry-run']));
  assert.match(r.out, /by itself, on another state directory, .*far, whose sessions do not see the ones here/); assert.match(r.out, /\.zshrc, line 3, .*, on another state directory, .*far/); assert.match(r.out, /Codex has an agent-link entry already .*, on another state directory, .*far/);
  ok(await h.run(['uninstall', '--dry-run'])); // that service does not start a daemon here
  const u = makeHome(t), unit = u.put(join(u.home, '.config', 'systemd', 'user', 'agent-link.service'), `[Service]\nEnvironment="AGENT_LINK_STATE=${u.state.replace(u.home, '%h')}"\nExecStart=/usr/bin/node "${join(at, 'dist', 'daemon.js')}"\nRestart=always\n`);
  ok(await u.run(['setup', '--yes'])); const before = u.tree(), no = refused(await u.run(['uninstall', '--yes']), /This has to go first/); assert.deepEqual(u.tree(), before);
  assert.match(no.out, /systemctl --user disable --now agent-link\.service\s+rm .*agent-link\.service/); unlinkSync(unit); ok(await u.run(['uninstall', '--yes']));
});

test('uninstall: a copy that changes while it takes the daemon\'s lock stops it, and the plan and the report name the same copies', async t => {
  const h = makeHome(t), at = "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const was = fs.promises.open; fs.promises.open = function (p, f, ...r) { if (String(p).endsWith('/daemon.json') && f === 'wx') fs.writeFileSync(process.env.LATE_PATH, process.env.LATE_TEXT); return was.call(this, p, f, ...r); }; syncBuiltinESMExports();";
  const copy = () => readManifest(h.state).entries.find(e => e.kind === 'block').backups[0].path, late = text => h.run(['uninstall', '--yes'], { NODE_OPTIONS: `${h.env.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(at)}`, LATE_PATH: copy(), LATE_TEXT: text });
  h.put(toml(h), CODEX); ok(await h.run(['setup', '--yes', '--codex-config'])); const path = copy(), all = () => Object.keys(h.tree()).join() + JSON.stringify(readManifest(h.state)) + h.read(toml(h));
  // Changed when the plan was shown and as setup made it at the last look, the other way round, and missing until then.
  for (const [first, then] of [['changed', CODEX], [CODEX, 'changed'], [undefined, CODEX]]) {
    if (first === undefined) unlinkSync(path); else writeFileSync(path, first); const before = JSON.stringify(readManifest(h.state)) + h.read(toml(h)); refused(await late(then), /what is here changed while the plan was waiting\. Nothing was changed/);
    assert.equal(h.read(path), then); assert.equal(JSON.stringify(readManifest(h.state)) + h.read(toml(h)), before); assert.ok(existsSync(claudeLink(h)));
  }
  writeFileSync(path, 'again');
  const named = text => [...text.matchAll(/^  - (.*before-setup-\w+: .*)$/gm)].map(m => m[1]), out = ok(await h.run(['uninstall', '--yes'])).out, [plan, left] = out.split('\nLeft\n');
  assert.equal(named(left).length, 1); assert.deepEqual(named(left), named(plan)); assert.equal(h.read(path), 'again'); assert.equal(h.read(toml(h)), CODEX);
});

test('uninstall: only the copies that its plan named go, whatever happens to one during the removal; one that cannot be read stays', async t => {
  const h = makeHome(t), hook = "import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; const was = fs.renameSync; fs.renameSync = function (a, b) { was.call(this, a, b); if (String(b).endsWith('/config.toml')) fs.writeFileSync(process.env.LATE_PATH, process.env.LATE_TEXT); }; syncBuiltinESMExports();";
  h.put(toml(h), CODEX); ok(await h.run(['setup', '--yes', '--codex-config'])); let [{ path }] = readManifest(h.state).entries.find(e => e.kind === 'block').backups; writeFileSync(path, 'changed');
  const r = ok(await h.run(['uninstall', '--yes'], { NODE_OPTIONS: `${h.env.NODE_OPTIONS} --import=data:text/javascript,${encodeURIComponent(hook)}`, LATE_PATH: path, LATE_TEXT: CODEX }));
  assert.equal(h.read(path), CODEX); assert.equal(h.read(toml(h)), CODEX); assert.equal((r.out.match(/before-setup-/g) ?? []).length, 2, 'named in the plan and in the report'); rmSync(path);
  // An edited entry, and a copy that cannot be read: both stay and are named, and the rest goes.
  ok(await h.run(['setup', '--yes', '--codex-config'])); [{ path }] = readManifest(h.state).entries.find(e => e.kind === 'block').backups; const mine = h.read(toml(h)).replace('# agent-link setup made', '# mine, made'); writeFileSync(toml(h), mine); chmodSync(path, 0);
  const s = ok(await h.run(['uninstall', '--yes'])); chmodSync(path, 0o600); assert.equal((s.out.match(/before-setup-\w+: .*This copy was changed since, or cannot be read/g) ?? []).length, 2); assert.equal(h.read(path), CODEX); assert.equal(h.read(toml(h)), mine); assert.equal(existsSync(claudeLink(h)), false);
});

test('uninstall: --delete-mailbox does not go past a unit that starts the daemon there, or that is not in the plain form', async t => {
  // The forms are in test/services.test.mjs. Here: that uninstall asks, that nothing is deleted, and that a plain job for another state directory is not in the way.
  const h = makeHome(t), at = h.install('src/agent-link'), unit = join(h.home, '.config', 'systemd', 'user', 'mine.service'), job = join(h.home, 'Library', 'LaunchAgents', 'mine.plist'), daemon = join(at, 'dist', 'daemon.js');
  const systemd = (...lines) => h.put(unit, `[Service]\n${lines.join('\n')}\n`), plain = state => templates(at, state)['local.agent-link.daemon.plist'].replace('>local.agent-link.daemon<', '>mine<');
  const shell = (state, command, home = '') => h.put(job, plain(state).replace(/<array>[\s\S]*?<\/array>/, `<array><string>/bin/sh</string><string>-c</string><string>${command}</string></array>`).replace(/<key>AGENT_LINK_STATE<\/key><string>[^<]*<\/string>/, home));
  const wipe = async (name, make, why) => {
    const state = join(h.home, name); mkdirSync(state, { recursive: true, mode: 0o700 }); if (!existsSync(join(state, 'mail.sqlite'))) mailbox({ state }, 'codex'); make(state);
    const r = await h.run(['uninstall', '--yes', '--delete-mailbox'], { AGENT_LINK_STATE: state }), kept = existsSync(join(state, 'mail.sqlite')); for (const f of [unit, job]) rmSync(f, { force: true });
    if (why) { refused(r, why); assert.ok(kept, r.out); } else { ok(r); assert.ok(!kept, r.out); }
  };
  const odd = /mine(\.service)?, in .*mine\.(service|plist)\. It names agent-link and is not in the form that agent-link writes, so it cannot be ruled out .* Run:\n\s+(launchctl bootout gui\/\$\(id -u\)\/mine|systemctl --user disable --now mine\.service)\n\s+rm .*mine\.(service|plist)/;
  await wipe('st', state => h.put(job, plain(state)), /mine, in .*mine\.plist \(of the install in .*agent-link\)\. Setup did not make it/);
  await wipe('st', state => systemd(`Environment=AGENT_LINK_STATE=${state}`, 'ExecStart=/usr/bin/nice -n 10 /usr/local/bin/agent-linkd'), odd); // F15
  await wipe('a&b', state => systemd(`Environment=AGENT_LINK_STATE=${state}`, `ExecStart=/usr/bin/node ${daemon}`), odd); // F17
  await wipe('st', state => systemd(`Environment=AGENT_LINK_STATE=${state}`, 'Environment=AGENT_LINK_STATE=/elsewhere', `ExecStart=/usr/bin/node ${daemon}`), odd); // F20
  await wipe('custom/state', state => shell(state, `AGENT_LINK_STATE="$HOME/state" exec node '${daemon}'`, `<key>HOME</key><string>${join(h.home, 'custom')}</string>`), odd); // F21
  await wipe('st', state => shell(state, `exec node '${daemon}' # AGENT_LINK_STATE=/other`), odd); // F22
  await wipe('st', state => shell(state, `cp '${daemon}' /backup`), odd); // F19, accepted by the owner
  await wipe('data', state => h.put(job, plain(state).replace(`<string>${state}</string>`, `<string>${state.replace(/data$/, 'd&#97;ta')}</string>`)), odd); // #66: launchd reads a letter there
  await wipe('st', () => h.put(job, plain(join(h.home, '100%local')))); // F16: another state directory
});

test('setup and uninstall follow CODEX_HOME and CLAUDE_CONFIG_DIR, and uninstall finds what it made without them', async t => {
  const h = makeHome(t), at = { CODEX_HOME: join(h.home, 'co dex'), CLAUDE_CONFIG_DIR: join(h.home, 'cl ä') }; h.put(join(at.CODEX_HOME, 'config.toml'), CODEX, 0o600); mkdirSync(at.CLAUDE_CONFIG_DIR); const before = h.tree();
  ok(await h.run(['setup', '--yes', '--codex-config'], at));
  assert.equal(readlinkSync(join(at.CLAUDE_CONFIG_DIR, 'skills', 'agent-link')), skill); assert.match(h.read(join(at.CODEX_HOME, 'config.toml')), /mcp_servers\.agent-link/); for (const usual of ['.codex', '.claude']) assert.equal(existsSync(join(h.home, usual)), false);
  const once = h.tree(); assert.match(ok(await h.run(['setup', '--yes'], at)).out, /Nothing to change/); assert.deepEqual(h.tree(), once);
  ok(await h.run(['uninstall', '--yes'])); assert.deepEqual(h.tree(), before);
});

test('setup --codex-config: one marked block without approval, approval only when typed, and out again without a trace', async t => {
  const h = makeHome(t); h.put(toml(h), CODEX, 0o600); const before = h.tree(), added = () => h.read(toml(h)).slice(CODEX.length);
  assert.doesNotMatch(ok(await h.run(['setup', '--dry-run'])).out, /config\.toml/);
  const plan = ok(await h.run(['setup', '--dry-run', '--codex-config'])); assert.deepEqual(h.tree(), before); assert.match(plan.out, /It approves nothing: .*a spawned worker stops there until you approve.*add --approve-tools/);
  ok(await h.run(['setup', '--yes', '--codex-config'])); assert.ok(h.read(toml(h)).startsWith(CODEX), 'what was there stays, byte for byte'); assert.equal(statSync(toml(h)).mode & 0o777, 0o600);
  const block = added(); assert.match(block, /^\n\n# agent-link setup made this entry .*\n\[mcp_servers/); assert.doesNotMatch(block, /approv/);
  assert.deepEqual(block.match(/^[\[\w].*/gm), ['[mcp_servers.agent-link]', `command = ${JSON.stringify(process.execPath)}`, `args = [${JSON.stringify(join(root, 'dist', 'mcp.js'))}]`, '[mcp_servers.agent-link.env]', `AGENT_LINK_STATE = ${JSON.stringify(h.state)}`]);
  assert.deepEqual(JSON.parse(h.read(config(h))), { grok: false, codex: { server: 'own' } }, 'agent-link codex stays on its own server');
  const [{ backups: [copy] }] = readManifest(h.state).entries.filter(e => e.kind === 'block'); assert.equal(h.read(copy.path), CODEX); assert.equal(statSync(copy.path).mode & 0o777, 0o600);
  const once = h.tree(); for (const again of [['--codex-config'], []]) { assert.match(ok(await h.run(['setup', '--yes', ...again])).out, /Nothing to change/); assert.deepEqual(h.tree(), once); }
  const more = ok(await h.run(['setup', '--yes', '--codex-config', '--approve-tools'])); assert.match(more.out, /It approves agent-link's own tools in advance .*Spawned workers need that to reply unattended\. No other tool is approved/);
  assert.equal((added().match(/^default_tools_approval_mode = "approve"$/gm) ?? []).length, 1); assert.equal((h.read(toml(h)).match(/^\[mcp_servers\.agent-link\]$/gm) ?? []).length, 1);
  const approved = h.tree(); assert.match(ok(await h.run(['setup', '--yes'])).out, /Nothing to change/); assert.deepEqual(h.tree(), approved, 'a plain run leaves the choice as it was made');
  // Codex and the user write in that file too: only the block goes.
  writeFileSync(toml(h), h.read(toml(h)).replace('"o3"', '"o4"') + '\n[projects."/new"]\ntrust_level = "trusted"\n');
  const before2 = readManifest(h.state).entries.find(e => e.kind === 'block').backups.map(b => b.path), shown = ok(await h.run(['uninstall', '--dry-run'])).out; assert.equal(before2.length, 2);
  for (const path of before2) assert.match(shown, new RegExp(`delete ~.*/${path.split('/').at(-1)}, a copy that setup made`), 'every copy that will go is in the plan');
  ok(await h.run(['uninstall', '--yes'])); assert.ok(!before2.some(existsSync)); assert.equal(h.read(toml(h)), CODEX.replace('"o3"', '"o4"') + '\n[projects."/new"]\ntrust_level = "trusted"\n'); assert.deepEqual(Object.keys(h.tree()), Object.keys(before));
});

test('setup --codex-config: refused where it would change more than it says, and a changed block is left', async t => {
  const own = makeHome(t); own.put(toml(own), CODEX); mkdirSync(own.state, { recursive: true, mode: 0o700 }); own.put(config(own), '{"grok":false}'); let before = own.tree();
  refused(await own.run(['setup', '--yes', '--codex-config']), /is yours and does not say which Codex server agent-link codex uses\. .*"server": "own"/); assert.deepEqual(own.tree(), before);
  own.put(config(own), '{"grok":false,"codex":{"server":"managed"}}'); ok(await own.run(['setup', '--yes', '--codex-config'])); assert.equal(own.read(config(own)), '{"grok":false,"codex":{"server":"managed"}}');
  const changed = own.read(toml(own)).replace('[mcp_servers.agent-link]\ncommand = ', '[mcp_servers.agent-link]\ncommand = "other" # '); writeFileSync(toml(own), changed);
  assert.match(ok(await own.run(['uninstall', '--yes'])).out, /config\.toml: it is not as setup left it/); assert.equal(own.read(toml(own)), changed);
  // Codex writes a tool that is always allowed beside the entry, and does not start with that alone. A line after the block belongs to its last table.
  for (const more of ['\n[mcp_servers.agent-link.tools.send]\napproval_mode = "approve"\n', '\n["mcp_servers"."agent-link".tools.send]\napproval_mode = "approve"\n', "\n[ mcp_servers . 'agent-link' . tools ]\n", 'MINE = "1"\n']) {
    const b = makeHome(t); b.put(toml(b), CODEX); ok(await b.run(['setup', '--yes', '--codex-config'])); const both = b.read(toml(b)) + more; writeFileSync(toml(b), both);
    assert.match(ok(await b.run(['uninstall', '--dry-run'])).out, /config\.toml: it is not as setup left it any more\. If you do not need .* take out every table/); ok(await b.run(['uninstall', '--yes'])); assert.equal(b.read(toml(b)), both);
  }
  // The comment above it is not what makes it an entry; and a copy that somebody changed is not deleted unnoticed.
  const c = makeHome(t); c.put(toml(c), CODEX); ok(await c.run(['setup', '--yes', '--codex-config'])); const [saved] = readManifest(c.state).entries.find(e => e.kind === 'block').backups, whole = c.read(toml(c)), renamed = whole.replace('# agent-link setup made this entry', '# mine now'); writeFileSync(saved.path, 'changed');
  writeFileSync(toml(c), renamed); const leaves = ok(await c.run(['uninstall', '--yes'])).out; assert.match(leaves, /config\.toml: it is not as setup left it/); assert.match(leaves, /before-setup-\w+: ~\/\.codex\/config\.toml as it was before setup changed it/); assert.equal(c.read(toml(c)), renamed); assert.ok(readManifest(c.state).entries.some(e => e.kind === 'block'));
  writeFileSync(toml(c), whole); assert.match(ok(await c.run(['uninstall', '--yes'])).out, /before-setup-\w+: .* as it was before setup changed it\. This copy was changed since/); assert.equal(c.read(saved.path), 'changed'); assert.equal(c.read(toml(c)), CODEX);
  // What was named to stay stays, also when it is as setup made it again by the time of the answer.
  ok(await c.run(['setup', '--yes', '--codex-config'])); const [second] = readManifest(c.state).entries.find(e => e.kind === 'block').backups; writeFileSync(second.path, 'changed');
  assert.match(await typed(c, ['uninstall'], 'y\n', () => writeFileSync(second.path, CODEX)), /what is here changed while the plan was waiting\. Nothing was changed/); assert.equal(c.read(second.path), CODEX); assert.ok(existsSync(claudeLink(c)));
  // Cut short while the approval was taken out: what is on disk counts, not what was meant.
  const cut = makeHome(t); cut.put(toml(cut), CODEX); ok(await cut.run(['setup', '--yes', '--codex-config', '--approve-tools'])); const file = join(cut.state, 'setup.json'), m = JSON.parse(cut.read(file)), b = m.entries.find(e => e.kind === 'block');
  b.before = b.text; b.text = b.text.replace(/# --approve-tools.*\ndefault_tools_approval_mode.*\n/, ''); writeFileSync(file, JSON.stringify(m)); assert.match(ok(await cut.run(['setup', '--yes', '--codex-config'])).out, /Done\./); assert.doesNotMatch(cut.read(toml(cut)), /default_tools_approval_mode/);
  const [copy] = readManifest(own.state).entries.find(e => e.kind === 'block').backups; assert.equal(own.read(copy.path), CODEX, 'the copy stays with it');
  const inline = makeHome(t); inline.put(toml(inline), 'mcp_servers = { x = { command = "y" } }\n'); before = inline.tree(); refused(await inline.run(['setup', '--yes', '--codex-config']), /to that no block can be added/); assert.deepEqual(inline.tree(), before);
  unlinkSync(toml(inline)); symlinkSync('/nowhere', toml(inline)); before = inline.tree(); refused(await inline.run(['setup', '--yes', '--codex-config']), /is a link to something that does not exist/); assert.deepEqual(inline.tree(), before);
  // Codex says no afterwards: the block goes out again.
  const no = makeHome(t); no.put(toml(no), CODEX); refused(await no.run(['setup', '--yes', '--codex-config'], { FAKE_REFUSES: '1' }), /Codex did not accept the change of its configuration, so that was taken back/); assert.equal(no.read(toml(no)), CODEX); assert.deepEqual(readManifest(no.state).entries.filter(e => e.kind === 'block'), []);
  // The same for a change of an entry that Codex had accepted: it is what it was, with what the user has beside it.
  const was = makeHome(t); was.put(toml(was), CODEX); ok(await was.run(['setup', '--yes', '--codex-config'])); writeFileSync(toml(was), was.read(toml(was)) + '\n[mcp_servers.agent-link.tools.send]\napproval_mode = "approve"\n'); const both = was.read(toml(was)), record = JSON.stringify(readManifest(was.state));
  refused(await was.run(['setup', '--yes', '--codex-config', '--approve-tools'], { FAKE_REFUSES: '1', FAKE_TAKES: '1' }), /so that was taken back/); assert.equal(was.read(toml(was)), both); assert.equal(JSON.stringify(readManifest(was.state)), record);
  // A key may be long. An example in a longer text is no entry.
  const long = makeHome(t), keyed = `${CODEX}\n\n[mcp_servers.other.env]\n${'K'.repeat(1001)} = "1"\n`; long.put(toml(long), keyed); ok(await long.run(['setup', '--yes', '--codex-config'])); ok(await long.run(['uninstall', '--yes'])); assert.equal(long.read(toml(long)), keyed);
  const told = makeHome(t), text = `developer_instructions = """\n["mcp_servers"."agent-link"]\ncommand = "x"\n"""\n${CODEX}`; told.put(toml(told), text); ok(await told.run(['setup', '--yes', '--codex-config'])); assert.ok(told.read(toml(told)).startsWith(text)); ok(await told.run(['uninstall', '--yes'])); assert.equal(told.read(toml(told)), text);
  const fresh = makeHome(t); mkdirSync(join(fresh.home, '.codex')); before = fresh.tree(); ok(await fresh.run(['setup', '--yes', '--codex-config'])); assert.equal(statSync(toml(fresh)).mode & 0o777, 0o600); ok(await fresh.run(['uninstall', '--yes'])); assert.deepEqual(fresh.tree(), before);
  // The last line had no end, and the next table was written right behind the block: both stay readable.
  const tight = makeHome(t); tight.put(toml(tight), CODEX); ok(await tight.run(['setup', '--yes', '--codex-config'])); writeFileSync(toml(tight), tight.read(toml(tight)) + '[late]\n'); ok(await tight.run(['uninstall', '--yes'])); assert.equal(tight.read(toml(tight)), CODEX + '\n[late]\n');
  // A configuration kept elsewhere through a link stays there.
  const dot = makeHome(t), kept = dot.put(join(dot.home, 'dotfiles', 'config.toml'), CODEX); mkdirSync(join(dot.home, '.codex')); symlinkSync(kept, toml(dot)); before = dot.tree();
  ok(await dot.run(['setup', '--yes', '--codex-config'])); assert.ok(lstatSync(toml(dot)).isSymbolicLink()); assert.match(dot.read(kept), /mcp_servers\.agent-link/); ok(await dot.run(['uninstall', '--yes'])); assert.deepEqual(dot.tree(), before);
});

test('setup: two agents that share one skills folder get one link', async t => {
  const h = makeHome(t); mkdirSync(join(h.home, '.claude', 'skills'), { recursive: true }); mkdirSync(join(h.home, '.agents')); symlinkSync('../.claude/skills', join(h.home, '.agents', 'skills')); const before = h.tree();
  ok(await h.run(['setup', '--yes'])); assert.ok(existsSync(codexLink(h))); const once = h.tree(); assert.match(ok(await h.run(['setup', '--yes'])).out, /Nothing to change/); assert.deepEqual(h.tree(), once);
  ok(await h.run(['uninstall', '--yes'])); assert.deepEqual(h.tree(), before);
});

test('the manifest: every change is on record before it is made, and a change that was cut short is taken up again', t => {
  const h = makeHome(t); mkdirSync(h.state, { recursive: true, mode: 0o700 }); const a = join(h.home, 'a'), l = join(h.home, 'l'), fresh = () => new Owned(h.state, '1', '/r');
  assert.equal(readManifest(h.state), null);
  let o = fresh(); o.make({ kind: 'file', path: a, text: 'one' }); o.make({ kind: 'link', path: l, text: '/x' });
  assert.throws(() => o.make({ kind: 'file', path: a, text: 'two' }), /EEXIST/); assert.equal(h.read(a), 'one'); assert.equal(readManifest(h.state).entries.length, 2);
  // Killed between the record and the change, or between the change and the last note.
  const record = join(h.state, 'setup.json'), cut = () => { const m = JSON.parse(h.read(record)); for (const e of m.entries) { e.before = e.text; e.text = e.kind === 'file' ? 'two' : '/y'; } writeFileSync(record, JSON.stringify(m)); };
  cut(); assert.deepEqual(readManifest(h.state).entries.map(e => [e.text, e.before]), [['one', undefined], ['/x', undefined]], 'not made yet: what is on disk counts');
  o = fresh(); for (const e of [...o.entries]) o.update(e, e.kind === 'file' ? 'two' : '/y'); assert.equal(h.read(a), 'two'); assert.equal(readlinkSync(l), '/y'); assert.equal(readManifest(h.state).entries.some(e => e.before), false);
  writeFileSync(a, 'user'); assert.equal(o.remove(o.entries.find(e => e.path === a)), 'changed'); assert.equal(h.read(a), 'user'); assert.throws(() => o.update(o.entries.find(e => e.path === a), 'three'), /was changed just now/); assert.equal(h.read(a), 'user');
  unlinkSync(a); mkdirSync(a); assert.equal(o.remove(o.entries.find(e => e.path === a)), 'changed'); assert.ok(existsSync(a));
  renameSync(l, join(h.home, 'l2')); assert.equal(o.remove(o.entries.find(e => e.path === l)), 'gone'); assert.ok(lstatSync(join(h.home, 'l2')));
  rmSync(a, { recursive: true }); o.remove(o.entries[0]); o.close(); assert.equal(existsSync(record), false);
});

test('setup: one at a time in a state directory; one that was killed does not count', async t => {
  const h = makeHome(t); mkdirSync(h.state, { recursive: true, mode: 0o700 }); const { readStart } = await import('../dist/identity.js'), lock = join(h.state, 'setup.lock');
  writeFileSync(lock, JSON.stringify({ pid: process.pid, start: readStart(process.pid) }), { mode: 0o600 }); refused(await h.run(['setup', '--yes']), /another agent-link setup or uninstall is running/); assert.equal(existsSync(claudeLink(h)), false);
  writeFileSync(lock, JSON.stringify({ pid: 99999999, start: readStart(process.pid) })); ok(await h.run(['setup', '--yes'])); assert.equal(existsSync(lock), false);
});

test('the write guard of these tests refuses a write outside, also through a link', async t => {
  const h = makeHome(t), out = join(dirname(h.dir), `out-${process.pid}`), log = join(h.dir, 'guard.log'), node = code => new Promise(done => spawn(process.execPath, ['-e', code], { cwd: h.home, env: h.env, stdio: 'ignore' }).on('exit', done));
  symlinkSync(out, join(h.home, 'l')); symlinkSync(dirname(h.dir), join(h.home, 'd'));
  mkdirSync(join(h.dir, 'deep')); symlinkSync(join(h.dir, 'deep'), join(h.home, 'jump')); symlinkSync(`jump/../../out-${process.pid}`, join(h.home, 'up')); // `..` counts from where the link led
  for (const to of [out, join(h.home, 'l'), join(h.home, 'up'), join(h.home, 'd', `out-${process.pid}`)]) for (const f of ['writeFileSync', 'appendFileSync']) { assert.notEqual(await node(`fs.${f}(${JSON.stringify(to)}, 'x')`), 0); assert.equal(existsSync(out), false); }
  assert.equal(await node("fs.writeFileSync('in', 'x'); fs.unlinkSync('l')"), 0); assert.equal(h.read(log).trim().split('\n').length, 8); unlinkSync(log);
});
