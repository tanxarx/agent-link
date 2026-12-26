// Boundary owner: which LaunchAgent or systemd user unit stands in the way of an uninstall (src/services.ts). Uninstall can delete a mailbox, so only the
// plain form that agent-link writes is believed. Catches: a unit that starts the daemon and is not seen, one that is read as naming another state
// directory than it uses, and an unrelated one that the user would be told to remove.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { launchdLabel, templates, watchLabel } from '../dist/install.js';
import { readLaunchd, readSystemd, startsHere } from '../dist/services.js';

const here = '/home/fake/agent link', far = '/home/fake/other';
/** An install, one in a folder of another name, and another program that also has a dist/daemon.js. */
function place(t) {
  mkdirSync('.build', { recursive: true }); const dir = realpathSync(mkdtempSync(resolve('.build/sv-'))); t.after(() => rmSync(dir, { recursive: true }));
  const make = (at, name) => { const root = join(dir, at); mkdirSync(join(root, 'dist'), { recursive: true }); writeFileSync(join(root, 'package.json'), JSON.stringify({ name })); for (const f of ['daemon', 'codex-watch']) writeFileSync(join(root, 'dist', `${f}.js`), ''); return root; };
  return { ours: make('a & b/it', '@tanxarx/agent-link'), other: make('other', 'other') };
}
const says = reads => !reads ? 'nothing' : !reads.state ? 'not plain' : startsHere(reads, here) ? 'here' : 'elsewhere';
const table = (rows, read) => { for (const [want, name, ...unit] of rows) assert.equal(says(read(...unit)), want, name); };

test('launchd: the generated jobs are believed; anything else that names agent-link is not plain', t => {
  const { ours, other } = place(t), made = (state, root = ours) => templates(root, state)[`${launchdLabel}.plist`], plain = made(here), xml = s => s.replace(/&/g, '&amp;');
  const daemon = `${ours}/dist/daemon.js`, swap = (from, to, text = plain) => { assert.ok(text.includes(from), from); return text.replace(from, to); };
  const args = (...list) => plain.replace(/<array>[\s\S]*?<\/array>/, `<array>${list.map(a => `<string>${xml(a)}</string>`).join('')}</array>`), sh = command => args('/bin/sh', '-c', command);
  const bare = text => text.replace(/<!--[\s\S]*?-->/g, '').replace(/<key>EnvironmentVariables<\/key>\s*<dict>[\s\S]*?<\/dict>/, '').replace(/local\.agent-link\.daemon/, 'x').replaceAll(here, '/x').replaceAll('agentlinkd', 'x');
  table([
    ['here', 'as generated', plain], ['elsewhere', 'as generated, for another state directory', made(far)], ['elsewhere', 'a % in its path (F16)', made('/home/fake/100%local')], ['here', 'of an install that is gone', made(here, '/gone/agent-link')],
    ['here', 'the five references that it writes', made(here).replace(here, '/home/fake/a&amp;b&lt;c&gt;d&quot;e&apos;f'), '/home/fake/a&b<c>d"e\'f'],
    ...['&#97;', '&#x61;', '&nbsp;', '&'].map(ref => ['not plain', `another reference in the state directory: ${ref} (#66)`, plain.replace(here, `/home/fake/${ref}gent link`)]),
    ['nothing', 'the generated watcher', templates(ours, here)[`${watchLabel}.plist`]],
    ['not plain', 'a HOME of its own (F21)', swap('<key>AGENT_LINK_STATE</key>', '<key>HOME</key><string>/x</string><key>AGENT_LINK_STATE</key>')], ['not plain', '$HOME in a shell command (F21)', sh(`AGENT_LINK_STATE="$HOME/state" exec node '${daemon}'`)],
    ['not plain', 'a shell comment naming another directory (F22)', sh(`exec node '${daemon}' # AGENT_LINK_STATE=${far}`)], ['not plain', 'nice', args('/usr/bin/nice', '-n', '10', '/usr/local/bin/agent-linkd')],
    ['not plain', 'a job that only copies the file (F19)', args('/bin/cp', daemon, '/backup')], ['not plain', 'the command by name', args('/usr/local/bin/agent-linkd')], ['not plain', 'an option for node', args('/x/node', '--no-warnings', daemon)],
    ['not plain', 'no state directory', swap('<key>AGENT_LINK_STATE</key>', '<key>PATH2</key>')], ['not plain', 'one that is not a full path', swap(`<string>${here}</string>`, '<string>~/x</string>')], ['not plain', 'the state directory twice', swap('<key>AGENT_LINK_STATE</key>', `<key>AGENT_LINK_STATE</key><string>${far}</string><key>AGENT_LINK_STATE</key>`)],
    ['not plain', 'another setting', swap('<key>RunAtLoad</key>', '<key>RootDirectory</key><string>/x</string><key>RunAtLoad</key>')], ['not plain', 'cut short', plain.slice(0, 900)], ['not plain', 'Apple\'s binary form', 'bplist00\u0001/usr/local/bin/agent-linkd'], ['not plain', 'the same with wide letters', 'bplist00a\0g\0e\0n\0t\0-\0l\0i\0n\0k\0'],
    ['not plain', 'an install in a folder of another name', bare(args('/bin/sh', '-c', `exec node "${daemon}"`)).replace(/&amp;/g, '&')],
    ['nothing', 'another program with a daemon.js', bare(args('/usr/bin/node', '/data/dist/daemon.js'))], ['nothing', 'the same, with more words', bare(args('/usr/bin/node', '/data/dist/daemon.js', '-v'))], ['nothing', 'a copy of another file', bare(args('/bin/cp', '/data/dist/daemon.js.bak', '/x'))], ['nothing', 'no property list', 'x'],
  ], (text, state = here) => { const reads = readLaunchd(text); return reads?.state === state ? { ...reads, state: here } : reads; });
  assert.deepEqual(readLaunchd(plain), { install: ours, state: here }); assert.ok(other);
});

test('systemd: a direct command with one literal state directory is believed; anything else that names agent-link is not plain', t => {
  const { ours } = place(t), node = 'ExecStart=/usr/bin/node /opt/agent-link/dist/daemon.js', set = state => `Environment=AGENT_LINK_STATE=${state}`, unit = (...lines) => `[Unit]\nDescription=x\n[Service]\nType=simple\n${lines.join('\n')}\nRestart=always\n[Install]\nWantedBy=default.target\n`;
  table([
    ['elsewhere', 'plain, for another state directory', unit(set(far), node)], ['not plain', 'the state directory twice (F20)', unit(set(here), set(far), node)], ['not plain', 'behind nice (F15)', unit(set(far), 'ExecStart=/usr/bin/nice -n 10 /usr/local/bin/agent-linkd')],
    ['not plain', 'an & (F17)', unit(set('/x/a&b'), node)], ['not plain', 'a specifier', unit(set('%h/x'), node)], ['not plain', 'quotes', unit(`Environment="AGENT_LINK_STATE=${here}"`, node)], ['not plain', 'a file with settings', unit(set(far), 'EnvironmentFile=/x', node)],
    ['not plain', 'no state directory', unit(node)], ['not plain', 'a HOME of its own', unit('Environment=HOME=/x', node)], ['not plain', 'two commands', unit(set(far), node, node)], ['not plain', 'a copy of the file (F19)', unit(set(far), 'ExecStart=/bin/cp /opt/agent-link/dist/daemon.js /x')],
    ['not plain', 'a line that goes on', unit(set(far), `${node} \\`, '  -v')], ['not plain', 'with drop-in files', unit(set(far), node), true], ['nothing', 'another program', unit('ExecStart=/usr/bin/node /data/dist/daemon.js')], ['nothing', 'no unit at all', ''],
  ], readSystemd);
  assert.deepEqual(readSystemd(unit(set('/home/fake/s'), node)), { install: undefined, state: '/home/fake/s' }); assert.ok(startsHere({ state: '/home/fake/s' }, '/home/fake/s')); assert.ok(ours);
});
