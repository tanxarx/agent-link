// `agent-link restart` and `agent-link logs`. Stopping is src/stop.ts and starting is src/ensure.ts; nothing here signals a process.
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { known, launchdJob } from './doctor.js';
import { ensureDaemon } from './ensure.js';
import { integer } from './errors.js';
import { ERRORS, RAW } from './log.js';
import * as look from './look.js';
import { claudeConfigDir, stateDir, toolSocket } from './paths.js';
import { redactLog, stateName } from './redact.js';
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
  // Starting one is another matter: what is still queued from before fails then, unless its session has joined again.
  const none = new Error(`nothing was restarted: no agent-link daemon is running for ${dir}. agent-link ensure starts one; a message that was still queued can fail then, because its session has to join again`);
  if (!own) throw none;
  const { pid, kept } = await stopDaemon(dir, false, 30_000, true); if (!pid) throw none;
  for (const p of kept) console.error(`agent-link: left alone: ${p}`);
  // launchd starts its own daemon again. Another one started here meanwhile would keep that from running.
  if (before?.build ? before.build.service : job && (job.state ?? dir) === dir)
    for (const end = Date.now() + LAUNCHD_MS; Date.now() < end && !await ask('hello'); await sleep(200));
  let trouble: unknown; await ensureDaemon().catch(error => { trouble = error; });
  const now = await ask('hello'), status = await ask('status');
  if (!now) throw new Error(`the daemon (process ${pid}) was stopped, messages are kept in ${dir}, and no daemon answers: ${trouble instanceof Error ? trouble.message : 'see agent-link logs'}`);
  const next = look.json(join(dir, 'daemon.json')).value?.pid;
  if (now.build && next !== now.build.process) throw new Error(`the daemon (process ${pid}) was stopped, messages are kept in ${dir}, and the daemon that answers at ${toolSocket()} is not the one of that state directory. Unset AGENT_LINK_SOCKET and run agent-link ensure`);
  console.log(`Restarted the agent-link daemon (process ${pid} ended): version ${now.version}${now.build ? `, process ${now.build.process}` : ''}.\nMessages are kept${status?.unknown ? `; ${status.unknown} uncertain, not sent again` : ''}. Open Claude Code sessions join again by themselves within seconds.`);
  if (now.version === version && (now.build?.commit ?? undefined) === ownBuild().commit) return 0;
  console.error(`agent-link: the daemon that runs now is not this version (${describeVersion()}). agent-link doctor says who starts it.`);
  return 1;
}

/** Lines that are no news. */
const news = (line: string) => !/^\s*$|^agent-linkd listening on |ExperimentalWarning: SQLite|^\(Use `node --trace-warnings/.test(line);
export async function logsCommand(args: string[]): Promise<void> {
  if (args.length && (args.length !== 2 || args[0] !== '--lines')) throw new Error('usage: agent-link logs [--lines <number>]');
  const count = integer(args.length ? Number(args[1]) : undefined, 20, '--lines', 1, 1000), dir = stateDir(), file = join(dir, ERRORS);
  const endpoints = (await look.ask(toolSocket(), 'endpoints', { include_left: true })).value;
  const k = known({ endpoints: endpoints ?? [], state: dir, system: look.system(), claude: { config: claudeConfigDir(), registry: join(claudeConfigDir(), 'sessions') } });
  const at = (f: string) => `${stateName(process.env)}/${f}`;
  const TAIL = 256 * 1024, first = look.first(file), all = (look.text(file, TAIL) ?? '').split('\n');
  if (look.size(file) > TAIL) all.shift(); // a part of a line
  const shown = redactLog(all.filter(l => news(l.replace(/^\S+Z /, ''))), k).slice(-count);
  const files = RAW.filter(raw => look.size(join(dir, raw))), older = files.filter(raw => first ? first.before?.[raw] : true);
  if (shown.length) console.log(`The latest errors of the daemon (${at(ERRORS)}):\n${shown.map(l => `  ${l}`).join('\n')}\n\nFolders, quoted text${endpoints ? ' and the names of sessions' : ''} are left out.${endpoints ? '' : ' The daemon does not answer, so names of sessions could not be replaced.'} Read it before you share it.`);
  else console.log(look.size(file) ? `The daemon has written nothing to ${at(ERRORS)} since this version first ran.` : 'This version of the daemon has not run here yet, so it has written nothing.');
  // A process that ended in order takes its record with it.
  const record = look.json(join(dir, 'daemon.json')).value;
  if (record && ['absent', 'different'].includes(look.observe({ pid: record.pid, start: record.start }))) console.log(`\nThe daemon (process ${Number(record.pid)}) ended without closing: it was killed, or it crashed.`);
  console.log(`\nA crash of Node itself is not in ${at(ERRORS)}. What the process writes then goes ${files.length ? `to ${files.map(at).join(' and ')}, or ` : ''}to the terminal that it was started in; this command does not read it.`);
  if (older.length) console.log(`${older.map(at).join(' and ')} also ${older.length > 1 ? 'have' : 'has'} what was written before this version first ran. Open ${older.length > 1 ? 'them' : 'it'} to read that.`);
}
