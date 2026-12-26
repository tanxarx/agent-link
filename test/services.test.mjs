// Boundary owner: whether a LaunchAgent or a systemd user unit would start agent-link's daemon on a state directory (src/services.ts). Uninstall deletes a
// mailbox only if no unit would, so what cannot be told has to say so. One table per service manager: what its unit refers to, after that manager's own rules.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { plist, readLaunchd, readSystemd, shellWords, startsHere, systemdWords } from '../dist/services.js';

/** An install of agent-link, one of another program that also has a dist/daemon.js, and scripts. */
function place(t) {
  mkdirSync('.build', { recursive: true }); const dir = realpathSync(mkdtempSync(resolve('.build/sv-'))); t.after(() => rmSync(dir, { recursive: true }));
  const make = (at, name) => { const root = join(dir, at); mkdirSync(join(root, 'dist'), { recursive: true }); writeFileSync(join(root, 'package.json'), JSON.stringify({ name })); for (const f of ['daemon', 'cli', 'codex-watch']) writeFileSync(join(root, 'dist', `${f}.js`), ''); return root; };
  const run = join(dir, 'run.sh'), plain = join(dir, 'plain.sh'); writeFileSync(run, '#!/bin/sh\nexec agent-linkd\n'); writeFileSync(plain, '#!/bin/sh\necho hello\n');
  return { ours: make('a b/agent-link', '@tanxarx/agent-link'), other: make('srv/other', 'other'), run, plain };
}
const home = '/home/fake', here = '/home/fake/agent link', usual = '/home/fake/.local/state/agent-link';
/** yes, no or unclear, for the state directory `here`. */
const says = reads => !reads ? 'no' : !reads.states ? 'unclear' : startsHere(reads, here) ? 'yes' : 'no';
const table = (rows, ask) => { for (const [want, name, ...unit] of rows) { const reads = ask(...unit); assert.equal(says(reads), want, `${name}: ${JSON.stringify(reads)}`); } };

test('launchd: what a job refers to, with nothing expanded', t => {
  const { ours, other, run, plain } = place(t), d = `${ours}/dist/daemon.js`, xml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const job = (args, env = {}, more = '') => `<?xml version="1.0"?>\n<!DOCTYPE plist PUBLIC "a" "b">\n<!-- agent-link --><plist version="1.0"><dict><key>Label</key><string>x</string><key>ProgramArguments</key><array>${args.map(a => `<string>${xml(a)}</string>`).join('')}</array>` +
    `<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>${more}<key>KeepAlive</key><true/></dict></plist>`;
  const at = { AGENT_LINK_STATE: here }, sh = (c, env) => job(['/bin/sh', '-c', c], env);
  table([
    ['yes', 'the generated job', job(['/usr/bin/node', d], at)], ['no', 'another state directory', job(['/usr/bin/node', d], { AGENT_LINK_STATE: '/home/fake/other' })],
    ['no', 'the usual state directory', job(['/usr/bin/node', d])], ['no', 'another program with a daemon.js', job(['/usr/bin/node', `${other}/dist/daemon.js`], at)],
    ['no', 'agent-link\'s watcher', job(['/usr/bin/node', `${ours}/dist/codex-watch.js`], at)], ['no', 'a copy of the file under another name', job(['/bin/cp', `${d}.bak`, '/x'], at)],
    ['yes', 'the command by name', job(['/usr/local/bin/agent-linkd'], at)], ['yes', 'behind nice (F15)', job(['/usr/bin/nice', '-n', '10', '/usr/local/bin/agent-linkd'], at)], ['yes', 'behind caffeinate and node options', job(['/usr/bin/caffeinate', '-i', '/x/node', '--no-warnings', d], at)],
    ['yes', 'an install that is gone', job(['/usr/bin/node', '/gone/agent-link/dist/daemon.js'], at)], ['yes', 'agent-link ensure', job(['/usr/local/bin/agent-link', 'ensure'], at)], ['no', 'agent-link status', job(['/usr/local/bin/agent-link', 'status'], at)],
    ['no', 'a % is a % (F16)', job(['/usr/bin/node', d], { AGENT_LINK_STATE: '/home/fake/100%local' })], ['no', 'a $ is a $', job(['/usr/bin/node', d], { AGENT_LINK_STATE: '/home/fake/$x' })], ['no', 'a ~ is a ~', job(['/usr/bin/node', d], { AGENT_LINK_STATE: '~/agent link' })],
    ['unclear', 'file patterns', job(['/usr/bin/node', '/opt/agent-link*/dist/daemon.js'], at, '<key>EnableGlobbing</key><true/>')], ['yes', 'a folder of its own', job(['/usr/bin/node', 'dist/daemon.js'], at, `<key>WorkingDirectory</key><string>${xml(ours)}</string>`)], ['unclear', 'no folder', job(['/usr/bin/node', 'dist/daemon.js'], at)],
    ['yes', 'env in front', job(['/usr/bin/env', `AGENT_LINK_STATE=${here}`, 'node', d])], ['unclear', 'another home', job(['/usr/bin/node', d], { HOME: '/elsewhere' })],
    ['yes', 'Program instead of the first argument', job(['agent'], at, '<key>Program</key><string>/usr/local/bin/agent-linkd</string>')],
    ['yes', 'a shell command', sh(`exec node '${d}' >> /tmp/log 2>&1`, at)], ['yes', 'its own setting there', sh(`cd /x && AGENT_LINK_STATE="$HOME/agent link" exec node "${d}"&`)], ['no', 'another one there', sh(`AGENT_LINK_STATE=~/other exec node '${d}'`)],
    ['yes', 'a shell in a shell', sh(`/bin/bash -lc "nice agent-linkd"`, at)], ['unclear', 'a variable for the state', sh(`AGENT_LINK_STATE=$S node '${d}'`)], ['unclear', 'a variable for the program', sh('node "$AGENT_LINK/dist/daemon.js"', at)],
    ['yes', 'a program from a command', sh('$(which agent-linkd)', at)], ['unclear', 'cd and a short name', sh('cd /opt/agent-link; node dist/daemon.js', at)], ['unclear', 'quotes that do not end', sh('exec "agent-linkd', at)],
    ['unclear', 'another language', job(['/usr/bin/osascript', '-e', `do shell script "node ${d} &"`], at)], ['unclear', 'a script that names it', job(['/bin/sh', run], at)], ['no', 'a script that does not', job(['/bin/sh', plain], at)],
    ['unclear', 'a list that is none', '<plist><dict><key>Label</key><string>agent-link</string><key>ProgramArguments</key><string>agent-linkd</string></dict></plist>'], ['unclear', 'not a property list', 'agent-link <plist><dict>'], ['no', 'not one, and nothing of agent-link', '<plist><dict>'],
  ], text => readLaunchd(text, home));
  assert.deepEqual(plist('<plist><dict><key>a&#x26;b</key><array><string/><integer>1</integer><false/><dict/></array></dict></plist>'), { 'a&b': ['', '1', false, {}] });
  assert.deepEqual(readLaunchd(job(['/usr/bin/node', d], at), home), { install: ours, states: [here] });
});

test('systemd: what a unit refers to, with its own specifiers and quotes', t => {
  const { ours, other, run } = place(t), d = `"${ours}/dist/daemon.js"`, unit = (...lines) => [`[Unit]\nDescription=agent-link\n[Service]\n${lines.join('\n')}\nRestart=always\n`], set = 'Environment="AGENT_LINK_STATE=%h/agent link"', node = `ExecStart=/usr/bin/node ${d}`;
  table([
    ['yes', 'a specifier and quotes around the entry', unit(set, node)], ['yes', 'quotes inside the entry', unit('Environment=A=1 AGENT_LINK_STATE="%h/agent link"', node)], ['yes', 'an escaped space', unit('Environment=AGENT_LINK_STATE=%h/agent\\x20link', node)],
    ['no', 'another state directory', unit('Environment=AGENT_LINK_STATE=%h/other', node)], ['no', 'the usual one', unit(node)], ['no', 'another program', unit(set, `ExecStart=/usr/bin/node ${other}/dist/daemon.js`)],
    ['yes', 'behind nice (F15)', unit(set, 'ExecStart=/usr/bin/nice -n 10 /usr/local/bin/agent-linkd')], ['yes', 'marks before the program, and a line that goes on', unit(set, `ExecStart=-/usr/bin/node \\\n  ${d}`)],
    ['no', 'a %% is a %', unit('Environment=AGENT_LINK_STATE=%h/100%%local', node)], ['unclear', 'a specifier that is only known to systemd', unit('Environment=AGENT_LINK_STATE=%t/x', node)], ['unclear', 'a template', unit(set, 'ExecStart=/usr/bin/node /opt/agent-link-%i/dist/daemon.js')],
    ['unclear', 'a file with settings', unit('EnvironmentFile=-/etc/x', node)], ['unclear', 'settings passed on', unit('PassEnvironment=AGENT_LINK_STATE', node)], ['no', 'a $ in an entry is a $', unit('Environment=AGENT_LINK_STATE=/x/$y', node)], ['unclear', 'a variable in the command', unit(set, 'ExecStart=/usr/bin/node ${AGENT_LINK}/dist/daemon.js')],
    ['yes', 'a shell command', unit(set, `ExecStart=/bin/sh -c 'exec node ${d} & wait'`)], ['unclear', 'a script', unit(set, `ExecStart=${run}`)], ['unclear', 'quotes that do not end', unit(set, 'ExecStart="/usr/local/bin/agent-linkd')],
    ['yes', 'a drop-in file adds the setting', [...unit(node), `[Service]\n${set}\n`]], ['no', 'a drop-in file takes it back', [...unit(set, node), '[Service]\nEnvironment=\n']], ['yes', 'a drop-in file takes another one back', [...unit('Environment=AGENT_LINK_STATE=/x', node), `[Service]\nEnvironment=\n${set}\n`]],
    ['no', 'another section or a comment', unit('Type=simple', `# ${node}`, '[Install]', node)],
  ], texts => readSystemd(texts, home));
  // F17: `&`, `;` and `|` separate nothing outside a shell.
  for (const c of '&;|') assert.deepEqual(readSystemd(unit(`Environment=AGENT_LINK_STATE=%h/a${c}b`, node), home).states, [`/home/fake/a${c}b`]);
  assert.deepEqual(readSystemd(unit(node), home), { install: ours, states: [usual] });
  assert.deepEqual(systemdWords(`a'b c'd %u "e\\tf" $$ \\x41`, home, true).map(w => w.text), ['ab cd', userInfo().username, 'e\tf', '$', 'A']);
});

test('shell words: separators, quotes, the home, and what is only known when it runs', () => {
  assert.deepEqual(shellWords(`a;b&&c|d>e 'f g' "h $HOME" ~/i \\j x="k l" ""`, '/h').map(w => w.text), ['a', 'b', 'c', 'd', 'e', 'f g', 'h /h', '/h/i', 'j', 'x=k l', '']);
  for (const open of ['$x', '`x`', '"a$x"', '*', '~u/x', '"a']) assert.ok(shellWords(open, '/h').some(w => w.open), open);
  for (const known of ["'$x'", '\\$x', '"~"', 'a~b']) assert.ok(!shellWords(known, '/h').some(w => w.open), known);
});
