#!/usr/bin/env node
import { call } from './ipc.js';
import { connect } from 'node:net';
import { integer } from './errors.js';
import { stateDir, toolSocket } from './paths.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { templates, watchLabel } from './install.js';
import { fileURLToPath } from 'node:url';
import { ensureDaemon } from './ensure.js';
import { backendRefusal } from './compatibility.js';
import { stopDaemon } from './stop.js';
import { codexCommand } from './launch.js';
import { describeVersion } from './version.js';
import { existsSync } from 'node:fs';
import { workerCommand } from './spawn.js';
import { workerSupport } from './peer-pid.js';
import { setupCommand, SETUP_USAGE } from './setup.js';
import { uninstallCommand, UNINSTALL_USAGE } from './uninstall.js';
import { doctorCommand } from './doctor.js';
import { logsCommand, restartCommand } from './operate.js';
import { testCommand } from './exchange.js';
const workers = workerSupport();
const [command = 'help', id, action, ...flags] = process.argv.slice(2);
async function ensure() {
  const proxy = await ensureDaemon();
  if (id === '--daemon-only') { console.log(proxy); return; } // `agent-link codex` asks the server that it uses, and no other
  // The launcher reads stdout and leaves stderr to the user: say now what `candidates` would say once the session is refused.
  const refused = await backendRefusal();
  if (refused) console.error(`agent-link: ${refused}`);
  console.log(proxy);
}
try {
  if (command === 'help' || command === '--help') console.log(`agent-link ${describeVersion()}\n  codex [any codex arguments]   open Codex linked to agent-link, in this folder\n  --version | status | list | pause | resume | trace [message_id] | ensure | stop [--force] | templates [output-dir]\n  hello | candidates | endpoints [--include-left] | messages ['{"after_seq":0,"limit":100}']\n  subscribe [after_seq] | resolve <message_id> <done|drop|resend> [--confirm-duplicate]\n  spawn codex --name <name> --cwd <dir> [--scope <owner scope>] [--worktree <path>] [--env K=V]... [--model M] [--effort E]\n    [--request-id <id>] [--timeout 90s] [--orchestrator <endpoint>] [--hang-minutes 20] [--codex-bin <path>] --json\n  kill <worker> [--remove-worktree] --json | workers [--all] [--name <worker>] --json | escalations --json\n  doctor [--json]               what is wrong, what to do and how to check it; --json is safe to share\n  restart | logs [--lines 20]   restart the daemon when nothing uses it; its latest errors\n  test <session> <session>      a real request and answer each way between two open sessions (uses model turns)\nState directory: AGENT_LINK_STATE (default ~/.local/state/agent-link).\nDaemon in the foreground: agent-linkd (in a checkout: node dist/daemon.js)\nConfiguration: <state>/config.json; set codex, peers or grok to false to disable discovery.\nOn this machine: ${workers.supported ? 'messaging and worker spawning.' : `messaging; ${workers.reason}.`}`);
  else if (command === '--version' || command === '-V') console.log(describeVersion());
  else if (command === 'ensure') await ensure();
  // Everything after `codex` is Codex's, options included.
  else if (command === 'codex') process.exitCode = await codexCommand(process.argv.slice(3));
  else if (command === 'setup') process.exitCode = await setupCommand(process.argv.slice(3));
  else if (command === 'uninstall') process.exitCode = await uninstallCommand(process.argv.slice(3));
  else if (command === 'stop') {
    if (id !== undefined && id !== '--force') throw new Error(`unknown stop option: ${id}`);
    const { pid, servers, cut, kept } = await stopDaemon(stateDir(), id === '--force');
    if (cut.length) console.log(`Cut off:\n  ${cut.join('\n  ')}`);
    for (const p of kept) console.error(`agent-link: left alone: ${p}`);
    console.log(pid ? `Stopped the agent-link daemon (process ${pid}). Messages are kept in ${stateDir()}.` : `No agent-link daemon is running for ${stateDir()}.`);
    if (servers) console.log(`Stopped ${servers} Codex server${servers > 1 ? 's' : ''} that agent-link had started. Codex keeps the sessions: open one again with agent-link codex resume.`);
  }
  else if (command === 'doctor') process.exitCode = await doctorCommand(process.argv.slice(3));
  else if (command === 'restart') process.exitCode = await restartCommand(process.argv.slice(3));
  else if (command === 'logs') await logsCommand(process.argv.slice(3));
  else if (command === 'test') process.exitCode = await testCommand(process.argv.slice(3));
  else if (['spawn', 'kill', 'workers', 'escalations'].includes(command)) process.exitCode = await workerCommand(command, process.argv.slice(3));
  else if (command === 'templates') {
    const directory = resolve(id ?? '.build/install');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const root = fileURLToPath(new URL('../', import.meta.url));
    const files = templates(root, stateDir());
    // The Codex watcher is maintainer code: an installed package does not have it, so it gets no job for it.
    if (!existsSync(join(root, 'dist', 'codex-watch.js'))) delete files[`${watchLabel}.plist`];
    for (const [name, content] of Object.entries(files))
      await writeFile(join(directory, name), content, { flag: 'wx', mode: 0o600 });
    console.log(`Generated installation templates in ${directory}. No user settings were changed.\nReview ${join(root, 'docs', 'launcher.md')} before merging configuration or loading launchd. Existing files are never overwritten.`);
  }
  else if (command === 'subscribe') {
    const after_seq = integer(id === undefined ? undefined : Number(id), 0, 'after_seq');
    await new Promise<void>((resolve, reject) => {
      const conn = connect(toolSocket());
      const stop = () => conn.destroy();
      process.once('SIGINT', stop);
      conn.on('connect', () => conn.write(JSON.stringify({ method: 'subscribe', after_seq }) + '\n'));
      conn.on('error', reject);
      conn.on('close', () => { process.removeListener('SIGINT', stop); resolve(); });
      conn.pipe(process.stdout, { end: false });
    });
  }
  else if (command === 'resolve') {
    if (flags.some(flag => flag !== '--confirm-duplicate')) throw new Error('unknown resolve flag');
    console.log(JSON.stringify(await call(toolSocket(), { method: command, id, action, confirm_duplicate: flags.includes('--confirm-duplicate') }), null, 2));
  }
  else if (['hello', 'candidates', 'endpoints', 'messages'].includes(command)) {
    const args = command === 'endpoints' && id === '--include-left' ? { include_left: true } : id === undefined ? {} : JSON.parse(id);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('options must be a JSON object');
    console.log(JSON.stringify(await call(toolSocket(), { ...args, method: command }), null, 2));
  }
  else if (['status', 'list', 'pause', 'resume', 'trace'].includes(command))
    console.log(JSON.stringify(await call(toolSocket(), { method: command, id }), null, 2));
  else throw new Error(`unknown command: ${command}`);
  if (command === 'help' || command === '--help') console.log(`First and last:\n  ${SETUP_USAGE}\n  ${UNINSTALL_USAGE}`);
} catch (error) { console.error(String(error)); process.exitCode = 1; }
