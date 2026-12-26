// `agent-link restart` and `agent-link logs`. Stopping is src/stop.ts and starting is src/ensure.ts; nothing here signals a process.
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { known, launchdJob } from './doctor.js';
import { ensureDaemon } from './ensure.js';
import { integer } from './errors.js';
import * as look from './look.js';
import { claudeConfigDir, stateDir, toolSocket } from './paths.js';
import { redactLog } from './redact.js';
import { stopDaemon } from './stop.js';
import { describeVersion, ownBuild, version } from './version.js';

/** How long launchd may take to start its daemon again: it waits 10 s between two starts. */
const LAUNCHD_MS = 25_000;
const ask = async (method: 'hello' | 'status') => (await look.ask(toolSocket(), method)).value;

/** Only when nothing uses the daemon and no message is queued: a message that waits for a session of the old daemon could fail after it. */
export async function restartCommand(args: string[]): Promise<number> {
  if (args.length) throw new Error(`unknown restart option: ${args[0]}. agent-link restart never cuts anything off; agent-link stop --force does`);
  const dir = stateDir(), before = await ask('hello'), job = launchdJob();
  const record = look.json(join(dir, 'daemon.json')).value, own = record && ['same', 'unknown'].includes(look.observe({ pid: record.pid, start: record.start })) && record.sockets?.[0]?.path;
  // The stop goes by the record in the state directory, everything else by the socket: both have to be the same daemon.
  if (own ? (own !== toolSocket() && !look.same(own, toolSocket())) || (before?.build && before.build.process !== record.pid) : before)
    throw new Error(`nothing was restarted: AGENT_LINK_SOCKET (${toolSocket()}) and the state directory (${dir}) belong to two different daemons. Unset one of AGENT_LINK_SOCKET and AGENT_LINK_STATE, or set both for the same daemon`);
  const queued = (await ask('status'))?.queued ?? 0;
  // The daemon looks at its queue again itself when it is asked to stop. One from before that would not.
  if (queued) throw new Error(`nothing was restarted: ${queued} message${queued > 1 ? 's are' : ' is'} queued and could be lost to a session that has to join again. Let ${queued > 1 ? 'them' : 'it'} arrive (agent-link doctor lists ${queued > 1 ? 'them' : 'it'}) and try again`);
  const { pid, kept } = await stopDaemon(dir, false, 30_000, true);
  for (const p of kept) console.error(`agent-link: left alone: ${p}`);
  // launchd starts its own daemon again. Another one started here meanwhile would keep that from running.
  if (pid && (before?.build ? before.build.service : job && (job.state ?? dir) === dir))
    for (const end = Date.now() + LAUNCHD_MS; Date.now() < end && !await ask('hello'); await sleep(200));
  let trouble: unknown; await ensureDaemon().catch(error => { trouble = error; });
  const now = await ask('hello'), status = await ask('status');
  if (!now) throw new Error(`${pid ? `the daemon (process ${pid}) was stopped, messages are kept in ${dir}, and ` : ''}no daemon answers: ${trouble instanceof Error ? trouble.message : 'see agent-link logs'}`);
  const next = look.json(join(dir, 'daemon.json')).value?.pid;
  if (now.build && next !== now.build.process) throw new Error(`${pid ? `the daemon (process ${pid}) was stopped, messages are kept in ${dir}, and ` : ''}the daemon that answers at ${toolSocket()} is not the one of that state directory. Unset AGENT_LINK_SOCKET and run agent-link ensure`);
  console.log(`${pid ? `Restarted the agent-link daemon (process ${pid} ended)` : 'No agent-link daemon was running; started one'}: version ${now.version}${now.build ? `, process ${now.build.process}` : ''}.\nMessages are kept${status?.unknown ? `; ${status.unknown} uncertain, not sent again` : ''}. Open Claude Code sessions join again by themselves within seconds.`);
  if (now.version === version && (now.build?.commit ?? undefined) === ownBuild().commit) return 0;
  console.error(`agent-link: the daemon that runs now is not this version (${describeVersion()}). agent-link doctor says who starts it.`);
  return 1;
}

/** Lines that are no news. */
const QUIET = /^\s*$|^agent-linkd listening on |ExperimentalWarning: SQLite|^\(Use `node --trace-warnings/;
export async function logsCommand(args: string[]): Promise<void> {
  if (args.length && (args.length !== 2 || args[0] !== '--lines')) throw new Error('usage: agent-link logs [--lines <number>]');
  const count = integer(args.length ? Number(args[1]) : undefined, 20, '--lines', 1, 1000), dir = stateDir(), endpoints = (await look.ask(toolSocket(), 'endpoints', { include_left: true })).value,
    k = known({ endpoints: endpoints ?? [], state: dir, system: look.system(), claude: { config: claudeConfigDir(), registry: join(claudeConfigDir(), 'sessions') } });
  let any = false;
  for (const file of ['daemon.log', 'agentlinkd.log']) {
    let all: string | undefined; try { all = look.text(join(dir, file), 256 * 1024); } catch { console.log(`<state>/${file} cannot be read`); any = true; continue; }
    // The first line of a cut file is a part of one.
    const lines = (all ?? '').split('\n').slice(all && Buffer.byteLength(all) >= 256 * 1024 ? 1 : 0).filter(l => !QUIET.test(l));
    if (!lines.length) continue;
    any = true; const { entries, others } = redactLog(lines, k);
    console.log(`<state>/${file}${entries.length ? `:\n${entries.slice(-count).map(l => `  ${l}`).join('\n')}` : ''}${others ? `${entries.length ? '\n  ' : ': '}${others} line${others > 1 ? 's' : ''} not shown: an older daemon or Node wrote ${others > 1 ? 'them' : 'it'}, so where a quoted text ends cannot be told` : ''}`);
  }
  if (!any) console.log('No errors in the daemon\'s log.');
  else console.log(`\nFolders, quoted text${endpoints ? ' and the names of sessions' : ''} are left out.${endpoints ? '' : ' The daemon does not answer, so names of sessions could not be replaced.'} Read it before you share it. The files are in the state directory${process.env.AGENT_LINK_STATE ? ' (AGENT_LINK_STATE)' : ', ~/.local/state/agent-link'}.`);
}
