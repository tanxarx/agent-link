// `agent-link doctor`: what can be seen from here, what to do about it, and how to see that it worked. `gather` looks once, through
// src/look.ts, which only reads. Each check then judges the facts by itself; a new one is a function added to CHECKS.
import { homedir } from 'node:os';
import { dirname, isAbsolute, join as at, resolve } from 'node:path';
import { codexAdmitted, compareVersions, type Admission } from './admitted.js';
import { planCodex } from './codex-args.js';
import { codexRefusal } from './compatibility.js';
import type { Configuration } from './config.js';
import { launchdLabel } from './install.js';
import { socketFits } from './ipc.js';
import type { ServerChoice } from './launch.js';
import * as look from './look.js';
import { copiesOf, look as compare, manifestFile, readManifest, type Entry as Made, type Look } from './owned.js';
import { claudeConfigDir, codexHome, stateDir, toolSocket } from './paths.js';
import { claudeSocketDirs } from './peers.js';
import { commit, foreign, id, join, name, own, path, release, render, say, stateName, type Known, type Text } from './redact.js';
import type { Candidate, Endpoint, Message } from './store.js';
import { installRoot, version } from './version.js';

/** A warning always says what to do and how to see that it worked. `unknown`: a check that could not be made, and why. */
export type Finding = { code: string; title: Text } & ({ level: 'ok' | 'info' | 'unknown'; action?: Text; verify?: Text } | { level: 'warn'; action: Text; verify: Text });
/** A message without its text. */
export type Mail = Omit<Message, 'body'>;
export type Entry = { pid: number; harness: 'claude' | 'pi'; session?: string; live: boolean; cwd?: string; version?: string; socket?: string };
export type Settings = { file: string; managed: boolean; project: boolean; inbound?: string; denied: string[]; error?: true };
/** Where a Codex window is connected: to one of agent-link's proxies, to another server, around agent-link, or that cannot be told. */
export type Window = 'here' | 'elsewhere' | 'nowhere' | 'unknown';
/** What `agent-link setup` has on record, against what is there now; `copy`: of a file of the user's, made before setup changed it. Null: it has not run for this state directory. `error`: it cannot be told. */
type Thing = { path: string; kind: Made['kind'] | 'copy'; now?: Look; error?: string };
export type Setup = { made: Thing[] } | { error: string } | null;
export type Facts = {
  now: number; system: ReturnType<typeof look.system>; state: string; socket: string; socketSetting?: string; stateFolder?: ReturnType<typeof look.folder>;
  config: { value?: Configuration; error?: true }; admitted: Admission[]; build: { version: string; commit?: string; release: boolean; modified?: boolean; install: string };
  record?: { pid: number; socket?: string; seen: string };
  hello?: any; status?: any; endpoints: Endpoint[]; candidates: Candidate[]; mail: Mail[]; mailCut: boolean; using?: string[]; failed?: { code?: string; message: string };
  service?: { file: string; program?: string; state?: string }; setup: Setup;
  programs: { node: string; claude?: string; codex?: string };
  /** `unread`: files and folders of Claude Code that are there and could not be read. */
  claude: { config: string; registry: string; entries: Entry[]; other: Entry[]; unread: string[]; settings: Settings[] }; pi: Entry[];
  codex: { bin?: string; version?: string; error?: string; choice?: ServerChoice; choiceError?: string; entry?: any; entryScript?: boolean; server?: { version?: string; error?: string }; /** Undefined: the process list could not be had. */
    windows?: { pid: number; to: Window }[] };
};

export async function gather(): Promise<Facts> {
  const system = look.system(), state = stateDir(), socket = toolSocket(), linux = system.platform === 'linux';
  const ask = (method: Parameters<typeof look.ask>[1], args?: Parameters<typeof look.ask>[2]) => look.ask(socket, method, args);
  let hello = await ask('hello'); const up = !hello.error;
  const [status, endpoints, candidates, usage] = up ? await Promise.all([ask('status'), ask('endpoints', { include_left: true }), ask('candidates'), ask('daemon.usage')]) : [];
  // Half an answer is none: an empty list would look like nobody there.
  const lost = [status, endpoints, candidates].find(a => a?.error); if (lost) hello = lost;
  const mail: Mail[] = []; let mailCut = false;
  for (let after = 0, more = up && !lost, end = Date.now() + 10_000; more;) {
    const page = await ask('messages', { after_seq: after, limit: 1000 });
    if (page.error || Date.now() > end) { mailCut = true; break; }
    for (const { body, ...rest } of page.value.messages) mail.push(rest);
    after = page.value.seq; more = page.value.more;
  }
  const record = look.json(at(state, 'daemon.json')).value, config = look.json(at(state, 'config.json')), admitted = look.admitted(state);
  const claudeHome = claudeConfigDir(), registry = status?.value?.claude?.registry ?? config.value?.peers?.registry ?? at(system.home, '.claude', 'sessions');
  const joined: Endpoint[] = (endpoints?.value ?? []).filter((e: Endpoint) => e.joined);
  // What the daemon and the configuration have on record decides about a window's address, never what the address looks like.
  const own = !!record && !!hello.value && (hello.value.build ? hello.value.build.process === record.pid : look.observe({ pid: record.pid, start: record.start }) === 'same');
  const proxies: string[] | undefined = own ? [status?.value?.proxy, ...(record.sockets ?? []).slice(1).map((s: any) => s.path)].filter(p => typeof p === 'string') : undefined;
  const backend: string | undefined = status?.value ? status.value.codex_backend ?? undefined : config.error ? undefined : config.value?.codex?.backend ?? at(system.home, '.codex', 'app-server-control', 'app-server-control.sock');
  const unread: string[] = [], all = claudeEntries(registry, unread), entries = all.filter(e => e.harness === 'claude'), other = resolve(registry) === at(claudeHome, 'sessions') ? [] : claudeEntries(at(claudeHome, 'sessions'), unread).filter(e => e.harness === 'claude'), codexPath = look.programs('codex')[0], facts: Facts = {
    now: Date.now(), system, state, socket, socketSetting: process.env.AGENT_LINK_SOCKET, stateFolder: look.folder(state), config, admitted, build: { version, ...look.build(), install: installRoot },
    ...(record && Number.isSafeInteger(record.pid) ? { record: { pid: record.pid, socket: record.sockets?.[0]?.path, seen: look.observe({ pid: record.pid, start: record.start }) } } : {}),
    hello: hello.value, status: status?.value, endpoints: endpoints?.value ?? [], candidates: candidates?.value ?? [], mail, mailCut, using: usage?.value?.using, failed: hello.error,
    service: launchdJob(), setup: madeBySetup(state),
    programs: { node: process.execPath, claude: look.programs('claude')[0], codex: codexPath },
    pi: all.filter(e => e.harness === 'pi'),
    claude: { config: claudeHome, registry, entries, other, unread,
      settings: claudeSettings(system.platform, [...new Set([claudeHome, dirname(registry)])], [...new Set([...joined.filter(e => e.harness === 'claude').map(e => e.cwd), ...[...entries, ...other].filter(e => e.live && e.cwd).map(e => e.cwd!)])]) },
    codex: { windows: look.terminals()?.flatMap(p => { const to = codexWindow(p.words, proxies, backend); return to ? [{ ...p, to }] : []; }).filter((p, _, all) => !all.some(o => o.pid === p.parent)).map(({ pid, to }) => ({ pid, to })) },
  };
  // A program on the Windows side is reported, not run.
  if (config.value?.codex !== false && !(linux && codexPath?.startsWith('/mnt/'))) {
    const found = await look.codex(), c = facts.codex;
    if (found.error) c.error = found.error.message;
    else {
      const { bin } = found.value; Object.assign(c, found.value); c.entry = await look.entry(bin);
      const file = entryFile(c.entry); if (file) c.entryScript = look.readable(file);
      const choice = await look.choice(bin); if (choice.error) c.choiceError = choice.error.message; else c.choice = choice.value;
    }
    if (c.choice?.server === 'managed' && backend) { const s = await look.server(backend); c.server = s.error ? { error: s.error.message } : { version: s.value }; }
  }
  return facts;
}
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
export function madeBySetup(state: string): Setup {
  // Each thing is looked at by itself, so one that cannot be looked at hides none of the others.
  const thing = (path: string, kind: Thing['kind'], now: () => Look): Thing => { try { return { path, kind, now: now() }; } catch (error) { return { path, kind, error: reason(error) }; } };
  try {
    const manifest = readManifest(state); if (!manifest) return null;
    return { made: manifest.entries.flatMap(e => [thing(e.path, e.kind, () => compare(e)), ...(e.kind !== 'block' ? [] : e.backups.map(b =>
      thing(b.path, 'copy', () => { const [copy] = copiesOf({ ...e, backups: [b] }); return !copy ? 'gone' : copy.changed ? 'changed' : 'ours'; })))]) };
  } catch (error) { return { error: reason(error) }; }
}
/** Node's options that take the next word as their value when they have no `=` (from `node --help`, Node 22). Every other one is a switch. */
const VALUED = new Set(`--debug-port -C --conditions -r --require --import --loader --experimental-loader --allow-fs-read --allow-fs-write --build-snapshot-config --cpu-prof-dir --cpu-prof-interval --cpu-prof-name
  --diagnostic-dir --disable-proto --disable-warning --dns-result-order --env-file --env-file-if-exists --experimental-config-file --experimental-default-type --experimental-sea-config --heap-prof-dir
  --heap-prof-interval --heap-prof-name --heapsnapshot-near-heap-limit --heapsnapshot-signal --icu-data-dir --input-type --inspect-port --inspect-publish-uid --localstorage-file --max-http-header-size
  --network-family-autoselection-attempt-timeout --openssl-config --redirect-warnings --report-dir --report-directory --report-filename --report-signal --secure-heap --secure-heap-min --snapshot-blob --title
  --tls-cipher-list --tls-keylog --trace-event-categories --trace-event-file-pattern --unhandled-rejections --use-largepages --watch-path`.split(/\s+/));
/** The script that Node runs: the first word after its options. Undefined when it runs none. */
function scriptOf(args: unknown[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const word = args[i]; if (typeof word !== 'string' || /^(-e|-p|-pe|--eval|--print|--run)(=|$)/.test(word)) return;
    if (word === '--') return typeof args[i + 1] === 'string' ? args[i + 1] as string : undefined;
    if (VALUED.has(word)) i++; else if (!word.startsWith('-')) return word;
  }
}
/** The MCP server that an entry runs, when it is one of agent-link's: `node …/mcp.js`, or the command `agent-link-mcp`. The program decides:
 * what is not Node ignores a script among its arguments. */
export function entryFile(entry: any): string | undefined {
  const { command, args } = entry?.transport ?? {}; if (typeof command !== 'string') return;
  const base = command.split('/').at(-1)!;
  if (['node', 'nodejs', 'bun'].includes(base)) { const script = scriptOf(Array.isArray(args) ? args : []); return script && isAbsolute(script) && /\/mcp\.js$/.test(script) ? script : undefined; }
  if (['agent-link-mcp', 'mcp.js'].includes(base)) return isAbsolute(command) ? command : look.programs(base)[0];
}
/** The sessions in a registry folder: Claude Code's, and Pi's, which has other settings. agent-link's own stand-ins are left out. */
function claudeEntries(registry: string, unread: string[]): Entry[] {
  const files = look.list(registry); if (!files) unread.push(registry);
  return (files ?? []).filter(f => /^\d+\.json$/.test(f)).flatMap((f): Entry[] => {
    const { value: e, error } = look.json(at(registry, f)), pid = Number(f.slice(0, -5)), s = (v: unknown) => typeof v === 'string' && v ? v : undefined;
    if (error && look.live(pid)) unread.push(at(registry, f));
    return !e || e.entrypoint === 'agent-link' ? [] : [{ pid, harness: e.entrypoint === 'pi' ? 'pi' : 'claude', session: s(e.sessionId), live: look.live(pid), cwd: s(e.cwd), version: s(e.version), socket: s(e.messagingSocketPath) }];
  });
}
/** The two things in Claude Code's settings files that decide about peer messages. Nothing else is kept. */
function claudeSettings(platform: string, homes: string[], projects: string[]): Settings[] {
  const managed = platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code', more = at(managed, 'managed-settings.d');
  const files = [...[at(managed, 'managed-settings.json'), ...look.names(more).filter(f => f.endsWith('.json')).sort().map(f => at(more, f))].map(file => ({ file, managed: true, project: false })),
    ...homes.map(h => ({ file: at(h, 'settings.json'), managed: false, project: false })),
    ...projects.filter(isAbsolute).flatMap(p => ['settings.json', 'settings.local.json'].map(f => ({ file: at(p, '.claude', f), managed: false, project: true })))];
  return [...new Map(files.map(f => [f.file, f])).values()].flatMap((f): Settings[] => {
    const { value, error } = look.json(f.file); if (error) return [{ ...f, denied: [], error }];
    const deny = value?.permissions?.deny, inbound = value?.crossSessionInbound;
    return value ? [{ ...f, inbound: ['accept', 'hold', 'refuse'].includes(inbound) ? inbound : undefined, denied: ['SendMessage', 'ListAgents'].filter(t => Array.isArray(deny) && deny.includes(t)) }] : [];
  });
}
/** The parts of agent-link's own launchd file that say which daemon it runs. */
export function launchdJob(file = at(homedir(), 'Library', 'LaunchAgents', `${launchdLabel}.plist`)): Facts['service'] {
  if (process.platform !== 'darwin') return;
  let xml; try { xml = look.text(file); } catch { return { file }; }
  if (xml === undefined) return;
  const plain = (s?: string) => s?.replace(/&(amp|lt|gt|quot|apos);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[c as 'amp']);
  return { file, program: plain(/<string>([^<]*\/dist\/daemon\.js)<\/string>/.exec(xml)?.[1]), state: plain(/<key>AGENT_LINK_STATE<\/key>\s*<string>([^<]*)<\/string>/.exec(xml)?.[1]) };
}
/** Whether a command line is an open Codex window, and where it is connected. `proxies`: the sockets that the running daemon has on record as its
 * own; undefined when there is no such record. `backend`: the Codex server behind them, where nothing of agent-link is ever. */
export function codexWindow(words: string[], proxies?: string[], backend?: string): Window | undefined {
  const first = words[0]?.split('/').at(-1), from = first === 'codex' ? 1 : ['node', 'bun'].includes(first ?? '') && /\/codex(\.js)?$/.test(words[1] ?? '') ? 2 : 0;
  if (!from) return;
  const args = words.slice(from), plan = planCodex(args);
  if (plan.kind === 'linked') return 'nowhere';
  if (plan.kind === 'info' || !plan.because.startsWith('--')) return;
  if (plan.because !== '--remote') return 'nowhere';
  const i = args.findIndex(a => a === '--remote' || a.startsWith('--remote=')), to = args[i] === '--remote' ? args.slice(i + 1).join(' ') : args.slice(i).join(' ').slice('--remote='.length);
  if (!to.startsWith('unix://')) return 'elsewhere';
  // What follows the address in the same text are the next arguments. A second name of the same socket is that socket.
  const named = to.slice('unix://'.length), is = (socket: string) => named === socket || named.startsWith(`${socket} `) || look.same(named.split(' ')[0], socket);
  if (backend && is(backend)) return 'nowhere';
  return !proxies ? 'unknown' : proxies.some(is) ? 'here' : 'elsewhere';
}

const AGAIN = say`run agent-link doctor again`, plural = (n: number, one: string, many = one + 's') => own(`${n} ${n === 1 ? one : many}`);
const real = (f: Pick<Facts, 'endpoints'>) => f.endpoints.filter(e => e.harness !== 'service'), joined = (f: Pick<Facts, 'endpoints'>) => real(f).filter(e => e.joined);
export const PRODUCT = { claude: 'Claude Code', codex: 'Codex', pi: 'Pi', grok: 'Grok', service: 'agent-link' };
/** Whether an entry of the folder that the daemon reads is a session that joined. A session opened twice has one id and two processes. */
const isJoined = (f: Pick<Facts, 'endpoints'>, e: Entry) => joined(f).some(j => j.native === e.session && (j.pid == null || j.pid === e.pid));
const who = (e?: Endpoint): Text => e ? say`${own(PRODUCT[e.harness])} ${name(e.name)}` : say`a session that is gone`;
const ago = (ms: number) => own(ms < 90_000 ? 'just now' : ms < 5_400_000 ? `${Math.round(ms / 60_000)} minutes ago` : ms < 129_600_000 ? `${Math.round(ms / 3_600_000)} hours ago` : `${Math.round(ms / 86_400_000)} days ago`);

function computer(f: Facts): Finding[] {
  const out: Finding[] = [], [major, minor] = f.system.node.slice(1).split('.').map(Number), windows = (p?: string) => f.system.platform === 'linux' && !!p?.startsWith('/mnt/');
  if (major < 22 || (major === 22 && minor < 13)) out.push({ code: 'NODE_TOO_OLD', level: 'warn', title: say`Node ${release(f.system.node.slice(1))} is older than agent-link needs`, action: say`install Node 22.13 or newer`, verify: say`node --version` });
  if (windows(f.state)) out.push({ code: 'STATE_ON_WINDOWS', level: 'warn', title: say`the state directory is on the Windows side: ${path(f.state)}`, action: say`unset AGENT_LINK_STATE, or set it to a folder in your Linux home`, verify: AGAIN });
  else if (f.stateFolder && !(f.stateFolder.directory && f.stateFolder.mine && f.stateFolder.private)) out.push({ code: 'STATE_NOT_PRIVATE', level: 'warn', title: say`${path(f.state)} is not a private folder of yours`, action: say`look who owns it (ls -ld); if it is yours, run chmod 700 on it`, verify: AGAIN });
  if (f.config.error) out.push({ code: 'CONFIG_UNREADABLE', level: 'warn', title: say`${path(at(f.state, 'config.json'))} is not valid JSON, so the daemon cannot start with it`, action: say`correct that file`, verify: AGAIN });
  if (f.socketSetting !== undefined && !isAbsolute(f.socketSetting)) out.push({ code: 'SOCKET_SETTING_RELATIVE', level: 'warn', title: say`AGENT_LINK_SOCKET is a relative path, so it names another socket in every folder`, action: say`set it to a full path, or unset it`, verify: AGAIN });
  else try { for (const s of [f.socket, at(f.state, 'codex.sock')]) socketFits(s, f.system.platform as NodeJS.Platform); }
    catch { out.push({ code: 'SOCKET_PATH_TOO_LONG', level: 'warn', title: say`the path of agent-link's sockets is too long for this system: ${path(f.socket)}`, action: say`set AGENT_LINK_STATE to a shorter folder`, verify: AGAIN }); }
  for (const [program, file] of Object.entries(f.programs)) if (windows(file)) out.push({ code: 'PROGRAM_ON_WINDOWS', level: 'warn', title: say`${own(program)} is the Windows program: ${path(file!)}`, action: say`install the Linux build of ${own(program)} in this distribution, and open a new terminal`, verify: say`command -v ${own(program)} prints a path that does not begin with /mnt/` });
  // Without a daemon, what Claude Code and Pi list themselves. Of a session of Codex nothing is on record then (NOT_CHECKED).
  const listed = [...[...f.claude.entries, ...f.pi].filter(e => !isJoined(f, e)), ...f.claude.other].filter(e => e.live).map(e => ({ e, label: say`a ${own(PRODUCT[e.harness])} session` }));
  const sessions = [...joined(f).map(e => ({ cwd: e.cwd, label: who(e) })), ...listed.filter(({ e }) => e.cwd).map(({ e, label }) => ({ cwd: e.cwd!, label }))];
  for (const { cwd, label } of sessions) if (windows(cwd)) out.push({ code: 'SESSION_ON_WINDOWS', level: 'warn', title: say`${label} works in a folder on the Windows side: ${path(cwd)}`, action: say`keep the project under your Linux home and open the session there`, verify: AGAIN });
  return out.length ? out : [{ code: 'COMPUTER_OK', level: 'ok', title: say`Node ${release(f.system.node.slice(1))}, state directory ${path(f.state)}` }];
}

const sameFile = (a: string, b: string) => look.real(a) === look.real(b);
function daemon(f: Facts): Finding[] {
  const log = say`agent-link logs shows its last errors`, out: Finding[] = [], { service } = f, mine = service?.state === undefined || resolve(service.state) === f.state;
  const elsewhere = service?.program && mine && !sameFile(service.program, at(f.build.install, 'dist', 'daemon.js'));
  const conflict: Finding[] = elsewhere ? [{ code: 'SERVICE_OTHER_INSTALL', level: 'warn', title: say`launchd (${own(launchdLabel)}) runs the daemon of another agent-link install: ${path(service.program!)}`,
    action: say`keep one of the two: update that install, or remove its job with launchctl bootout gui/$(id -u)/${own(launchdLabel)} and move ${path(service.file)} away`, verify: say`${AGAIN}: the running daemon is this version` }] : [];
  if (!f.hello) {
    const { code } = f.failed ?? {}, silent = f.record?.seen === 'same';
    if (silent && f.record!.socket && f.record!.socket !== f.socket) return [{ code: 'DAEMON_OTHER_SOCKET', level: 'warn', title: say`the daemon (process ${f.record!.pid}) listens at ${path(f.record!.socket)}, and this shell looks at ${path(f.socket)}`, action: say`give AGENT_LINK_SOCKET the same value in both, or unset it and run agent-link restart`, verify: AGAIN }, ...conflict];
    if (code === 'STARTING') return [{ code: 'DAEMON_STARTING', level: 'warn', title: say`the daemon is starting`, action: say`wait a few seconds; if it stays so, ${log}`, verify: AGAIN }];
    if (silent || !['ENOENT', 'ECONNREFUSED'].includes(code ?? '')) return [{ code: 'DAEMON_SILENT', level: 'warn', title: silent ? say`the daemon (process ${f.record!.pid}) runs and does not answer` : say`the daemon's socket cannot be used (${foreign(f.failed?.message ?? '')})`, action: say`${log}. To end a daemon that does not answer, run agent-link stop --force: it cuts off open Codex windows`, verify: AGAIN }, ...conflict];
    return [{ code: 'DAEMON_NOT_RUNNING', level: 'warn', title: say`the agent-link daemon is not running. Stored messages are kept`, action: say`open Codex with agent-link codex, which starts it, or run agent-link ensure. If it does not start, ${log}`, verify: say`${AGAIN}: it says which version runs` }, ...conflict];
  }
  const b = f.hello.build, says = say`${release(f.hello.version)}${b ? b.commit ? say` (commit ${commit(b.commit)})` : [] : say` (its commit is not known)`}`, here = say`${release(f.build.version)}${f.build.commit ? say` (commit ${commit(f.build.commit)})` : []}`;
  const old = f.hello.version !== f.build.version || !b || (b.commit ?? undefined) !== (f.build.commit ?? undefined);
  if (old) {
    const busy = [...f.using ?? [], ...(f.status?.queued ? ['queued'] : [])].length || !f.using;
    out.push({ code: 'OLD_DAEMON', level: 'warn', title: say`the running daemon is ${says}, and this command is ${here}. ${own((b ? b.service : service && mine) ? 'launchd starts that daemon' : 'It was started from a terminal')}`,
      action: elsewhere ? say`first settle which install launchd runs (below)` : busy ? say`close the open Codex windows and let queued messages arrive, then run agent-link restart. It refuses while something is in use` : say`run agent-link restart. Nothing uses the daemon now, and messages are kept`, verify: say`${AGAIN}: both versions are the same` });
  } else out.push({ code: 'DAEMON_RUNNING', level: 'ok', title: say`daemon ${says} is running, the same as this command` });
  if (!old && b.modified) out.push({ code: 'MODIFIED_BUILD', level: 'info', title: say`it was started from a checkout with changed files, so the commit does not say everything about it` });
  if (f.status?.paused) out.push({ code: 'PAUSED', level: 'warn', title: say`delivery is paused: messages are stored and not passed on`, action: say`run agent-link resume`, verify: say`agent-link status shows "paused": false` });
  return [...out, ...conflict];
}

function agents(f: Facts): Finding[] {
  if (!f.hello) return [{ code: 'NOT_CHECKED', level: 'unknown', title: say`without an answer from the daemon it cannot be told who has joined, under which names and in which folders, which sessions were refused, and what became of a message` }];
  const all = joined(f);
  if (!all.length) return [{ code: 'NO_AGENTS', level: 'warn', title: say`0 agents joined: only agent-link's own service is there`,
    action: say`open Claude Code in one terminal (claude), and Codex through the bridge in another (agent-link codex)`, verify: say`${AGAIN}: it lists both sessions` }];
  const out: Finding[] = [{ code: 'AGENTS_JOINED', level: 'ok', title: say`${plural(all.length, 'agent')} joined` }], named = new Map<string, Endpoint[]>();
  for (const e of all) named.set(e.name, [...named.get(e.name) ?? [], e]);
  for (const same of named.values()) if (same.length > 1) out.push({ code: 'NAME_SHARED', level: 'warn', title: say`${same.length} joined sessions are called ${name(same[0].name)}: ${join(same.map(e => say`${own(PRODUCT[e.harness])} ${id(e.id)} in ${path(e.cwd)}`))}`,
    action: say`choose one: address it by its id, or rename one of them (in Claude Code: /rename). agent-link does not pick for you`, verify: say`${AGAIN}: every name is there once` });
  return out;
}

const STRICT = ['accept', 'hold', 'refuse'];
/** The inbound policy that the files decide for sessions in `cwd`: managed or else user settings, and a stricter one of the project. */
export function inbound(settings: Settings[], home: string, cwd?: string): Settings | undefined {
  const set = settings.filter(s => s.inbound), base = set.filter(s => s.managed).at(-1) ?? set.find(s => s.file === at(home, 'settings.json'));
  return set.filter(s => s.project && cwd && dirname(dirname(s.file)) === cwd).reduce((a, s) => STRICT.indexOf(s.inbound!) > STRICT.indexOf(a?.inbound ?? 'accept') ? s : a, base);
}
function claude(f: Facts): Finding[] {
  const out: Finding[] = [], here = joined(f).filter(e => e.harness === 'claude'), linux = f.system.platform === 'linux';
  if (f.status?.adapters?.claude === 'off' || f.config.value?.peers === false) return [{ code: 'CLAUDE_OFF', level: 'warn', title: say`Claude Code is turned off in ${path(at(f.state, 'config.json'))} ("peers": false)`, action: say`remove that setting if you want Claude Code to take part, then run agent-link restart`, verify: AGAIN }];
  const others = f.claude.other.filter(e => e.live);
  if (others.length) out.push({ code: 'CLAUDE_OTHER_CONFIG', level: 'warn', title: say`${plural(others.length, 'Claude Code session')} of the config directory ${path(f.claude.config)} cannot be seen: the daemon looks in ${path(f.claude.registry)}`,
    action: say`open Claude Code without CLAUDE_CONFIG_DIR, or name the folder in ${path(at(f.state, 'config.json'))} as "peers": {"registry": "<config directory>/sessions"} and run agent-link restart`, verify: say`${AGAIN}: the session is listed` });
  const dirs: string[] = f.status?.claude?.socket_dirs ?? claudeSocketDirs(f.system.env, f.system.tmp, f.system.uid), outside = f.claude.entries.filter(e => e.live && e.socket && !dirs.map(d => resolve(d)).includes(dirname(resolve(e.socket))));
  const seen = f.candidates.filter(c => c.harness === 'claude');
  if (f.hello && outside.length) out.push({ code: 'CLAUDE_SOCKET_FOLDER', level: 'warn', title: say`${plural(outside.length, 'Claude Code session')} put the socket in ${join([...new Set(outside.map(e => dirname(e.socket!)))].map(d => say`${path(d)}`))}, and the daemon looks only in ${join(dirs.map(d => say`${path(d)}`))}`,
    action: say`run agent-link restart in a terminal like the one Claude Code runs in, so that both have the same ${own(linux ? 'XDG_RUNTIME_DIR, CLAUDE_CODE_TMPDIR' : 'CLAUDE_CODE_TMPDIR')} and TMPDIR`, verify: say`${AGAIN}, and compare with "Peer address" in Claude's /status` });
  for (const c of seen.filter(c => c.code !== 'SOCKET_OUTSIDE_ALLOWED_DIR' && f.claude.entries.some(e => e.pid === c.pid && e.live))) out.push({ code: 'CLAUDE_REFUSED', level: 'warn', title: say`the Claude Code session of process ${c.pid ?? 0} was not taken (${own(/^[A-Z_]+$/.test(c.code) ? c.code : 'UNKNOWN')}): ${foreign(c.reason)}`,
    action: say`close and reopen that session; in it, /status has to show a "Peer address"`, verify: AGAIN });
  const tooOld = f.claude.entries.filter(e => e.live && e.version && /^\d+\.\d+\.\d+$/.test(e.version) && compareVersions(e.version, '2.1.224') < 0);
  if (tooOld.length) out.push({ code: 'CLAUDE_TOO_OLD', level: 'warn', title: say`Claude Code ${release(tooOld[0].version)} has no messages between sessions (2.1.224 is the first)`, action: say`run claude update and reopen the session`, verify: say`in Claude Code, /list-agents is a known command` });
  // Each session by the settings of its own config directory: the joined ones, and those that Claude Code lists itself. The user's and the
  // organisation's settings count for one whose folder is not known, too; only its project's cannot be read then.
  const { settings } = f.claude, home = dirname(f.claude.registry), effective = new Map<string, Text[]>(), folder = (cwd?: string) => cwd && isAbsolute(cwd) ? cwd : undefined, unseen = (all: Entry[], home: string) =>
    all.filter(e => e.live).map(e => ({ cwd: folder(e.cwd), home, label: folder(e.cwd) ? say`the session in ${path(e.cwd!)}` : say`the session of process ${e.pid}` }));
  const open: { cwd?: string; home: string; label: Text }[] = [...here.map(e => ({ cwd: folder(e.cwd), home, label: who(e) })), ...unseen(f.claude.entries.filter(e => !isJoined(f, e)), home), ...unseen(f.claude.other, f.claude.config)], blind = open.filter(e => !e.cwd);
  if (blind.length) out.push({ code: 'CLAUDE_FOLDER_UNKNOWN', level: 'unknown', title: say`the folder of ${join(blind.map(e => e.label))} is not on record, so the settings of its project could not be checked` });
  if (f.claude.unread.length) out.push({ code: 'CLAUDE_UNREADABLE', level: 'unknown', title: say`${join(f.claude.unread.map(p => say`${path(p)}`))} could not be read, so sessions may be missing here` });
  if (!open.length) for (const h of new Set([home, f.claude.config])) open.push({ home: h, label: say`every session` });
  for (const { cwd, home, label } of open) { const s = inbound(settings, home, cwd); if (s && s.inbound !== 'accept') effective.set(s.file, [...effective.get(s.file) ?? [], label]); }
  for (const [file, whom] of effective) {
    const s = settings.find(s => s.file === file)!, refuse = s.inbound === 'refuse';
    out.push({ code: refuse ? 'CLAUDE_REFUSES' : 'CLAUDE_HOLDS', level: 'warn', title: say`Claude Code is set to ${own(refuse ? 'drop messages from other sessions without a word' : 'hold back messages from other sessions')} ("crossSessionInbound": "${own(s.inbound!)}" in ${path(file)}): ${join(whom)}`,
      action: s.managed ? say`this is your organisation's setting, and agent-link respects it: ask whoever manages it` : say`if you want messages there, change that setting yourself (/config in Claude Code) and reopen the session. agent-link does not change it`,
      verify: say`send one real request: agent-link test. A session that refuses looks the same in /status` });
  }
  for (const s of settings.filter(s => s.denied.length && (s.managed || open.some(e => s.project ? dirname(dirname(s.file)) === e.cwd : dirname(s.file) === e.home)))) out.push({ code: 'CLAUDE_TOOLS_DENIED', level: 'warn', title: say`${path(s.file)} denies Claude Code ${own(s.denied.join(' and '))}, so it cannot ${own(s.denied.includes('SendMessage') ? 'send or answer' : 'list other sessions')}`,
    action: s.managed ? say`this is your organisation's rule, and agent-link respects it: ask whoever manages it` : say`if you want Claude Code to answer, remove that rule from permissions.deny yourself and reopen the session`,
    verify: say`in Claude Code, /permissions lists no deny rule for ${own(s.denied.join(' or '))}. Then ${own(s.denied.includes('SendMessage') ? 'agent-link test with this session shows that it can send' : '/list-agents lists the Codex session')}` });
  for (const s of settings.filter(s => s.error)) out.push({ code: 'CLAUDE_SETTINGS_UNREADABLE', level: 'unknown', title: say`${path(s.file)} could not be read, so what it says about messages is not known` });
  // A request that was handed over and never answered, and nothing later that was.
  for (const e of here) {
    const asked = byAge(f.mail).filter(m => m.to_id === e.id && m.to_gen === e.generation && m.kind === 'request' && m.state === 'delivered' && f.now - m.created < 86_400_000);
    if (asked.length && asked.at(-1)!.request_state === 'unanswered') out.push({ code: 'CLAUDE_NO_ANSWER', level: 'warn', title: say`${who(e)} was handed the last request and did not answer it in time. Its socket works, which does not show that Claude Code let the message in`,
      action: say`in that session: run /list-agents (it has to list the Codex session), look at "Peer address" in /status, allow SendMessage if it asks, and check crossSessionInbound in /config`, verify: say`agent-link test with this session` });
  }
  if (f.hello && !here.length && joined(f).length) out.push({ code: 'CLAUDE_ABSENT', level: 'warn', title: say`no Claude Code session joined${f.programs.claude ? [] : say`, and there is no claude on PATH`}`, action: say`open Claude Code in a terminal${f.programs.claude ? [] : say` after installing it`}. If it is open, look at "Peer address" in its /status: "unavailable" names the reason`, verify: say`${AGAIN}: the session is listed` });
  if (here.length && !out.length) out.push({ code: 'CLAUDE_JOINED', level: 'ok', title: say`Claude Code: ${plural(here.length, 'session')}, and no settings file read here refuses messages` });
  return out;
}

const pids = (all: { pid: number }[]) => own(all.slice(0, 5).map(w => w.pid).join(', ') + (all.length > 5 ? ', …' : ''));
function codex(f: Facts): Finding[] {
  const c = f.codex, out: Finding[] = [], here = joined(f).filter(e => e.harness === 'codex'), file = at(f.state, 'config.json');
  if (f.config.value?.codex === false) return [{ code: 'CODEX_OFF', level: 'warn', title: say`Codex is turned off in ${path(file)}`, action: say`remove "codex": false if you want Codex to take part, then run agent-link restart`, verify: AGAIN }];
  const refusal = (v: unknown, what: Text, code: string): Finding => { const r = codexRefusal(v, f.admitted), known = render(say`${release(v)}`) === v || v === undefined || v === null;
    return { code, level: 'warn', title: say`${what}: ${known ? own(r.reason) : foreign(r.reason)}`, action: say`use Codex ${own(r.suggested)} (npm install -g @openai/codex@${own(r.suggested)}), or update agent-link if it lists your release by now. Supported here: ${own(r.supported.join(', '))}`, verify: say`${AGAIN}: it names a supported Codex` }; };
  if (c.error) out.push({ code: 'CODEX_NOT_FOUND', level: 'warn', title: say`no Codex was found on PATH (${foreign(c.error)})`, action: say`install Codex and open a new terminal`, verify: say`codex --version` });
  // With Codex's own server it is that server's release that counts, as for the launcher; the program would only start one.
  else if (c.bin && !c.server?.version && !codexAdmitted(c.version, f.admitted)) out.push(refusal(c.version, say`the Codex on PATH`, 'CODEX_UNTESTED'));
  if (c.choiceError) out.push({ code: 'CODEX_SETUP_UNREADABLE', level: 'warn', title: say`which Codex server to use cannot be decided: ${foreign(c.choiceError)}`, action: say`correct what it names, in ${path(at(codexHome(), 'config.toml'))} or ${path(file)}`, verify: say`codex mcp list` });
  if (c.server?.error) out.push({ code: 'CODEX_SERVER_SILENT', level: f.status?.codex_linked ? 'warn' : 'info', title: say`Codex's background server does not answer (${foreign(c.server.error)})`, action: say`open Codex with agent-link codex, which starts it`, verify: AGAIN });
  else if (c.server && !codexAdmitted(c.server.version, f.admitted) && (c.server.version || codexAdmitted(c.version, f.admitted))) out.push(refusal(c.server.version, say`Codex's background server`, 'CODEX_SERVER_UNTESTED'));
  for (const r of f.candidates.filter(r => r.harness === 'codex' && r.code === 'UNTESTED_VERSION')) out.push(refusal(r.observed, say`an open Codex window (process ${r.pid ?? 0}) is not linked`, 'CODEX_WINDOW_UNTESTED'));
  // agent-link's tools: an entry is what Codex's own server needs. A server of agent-link's gets them by itself, unless an entry turns them off.
  const e = c.entry, t = e?.transport, again = say`run agent-link templates <new folder> and put its codex-mcp.toml in the place of the entry in ${path(at(codexHome(), 'config.toml'))}. Codex reads it when its server starts`, tools = say`codex mcp get agent-link, then /mcp in a new Codex window`;
  if (e?.enabled === false) out.push({ code: 'MCP_DISABLED', level: 'warn', title: say`agent-link's tools are turned off in Codex's configuration (enabled = false), so Codex cannot send or answer`, action: say`remove that line from [mcp_servers.agent-link] if you want Codex to take part`, verify: tools });
  if (c.choice?.server === 'managed' && !e) out.push({ code: 'MCP_MISSING', level: 'warn', title: say`Codex's own server is used (${own(c.choice.because)}), and it has no agent-link entry, so Codex has no agent-link tools`, action: say`${again}; or remove codex.server and codex.backend from ${path(file)}, and agent-link starts a server that has them`, verify: tools });
  if (e && c.choice?.server === 'managed' && t?.type === 'stdio') {
    const script = entryFile(e), install = f.hello?.build?.install ?? f.build.install, state = resolve(t.env?.AGENT_LINK_STATE ?? at(f.system.home, '.local', 'state', 'agent-link'));
    if (script && c.entryScript === false) out.push({ code: 'MCP_GONE', level: 'warn', title: say`Codex's agent-link entry names a file that is not there or cannot be read: ${path(script)}`, action: again, verify: tools });
    else if (script && !sameFile(script, at(install, 'dist', 'mcp.js'))) out.push({ code: 'MCP_OTHER_INSTALL', level: 'warn', title: say`Codex's agent-link entry is for another install: ${path(script)}`, action: again, verify: tools });
    if (!script) out.push({ code: 'MCP_NOT_KNOWN', level: 'unknown', title: say`Codex's agent-link entry starts a program that doctor does not know, so whether it is this install cannot be told`, action: say`look at it with codex mcp get agent-link`, verify: tools });
    // A socket in the entry counts before the state directory (toolSocket). A relative one is another in every folder.
    const socket = t.env?.AGENT_LINK_SOCKET;
    if (typeof socket === 'string' && socket !== f.socket && !(isAbsolute(socket) && look.same(socket, f.socket))) out.push({ code: 'MCP_OTHER_SOCKET', level: 'warn', title: say`Codex's agent-link entry names another socket than this daemon's: ${path(socket)}. Codex would get messages and could not send or answer`, action: say`remove AGENT_LINK_SOCKET from the entry, or give it this daemon's socket. Or ${again}`, verify: tools });
    if (state !== f.state) out.push({ code: 'MCP_OTHER_STATE', level: 'warn', title: say`Codex's agent-link entry uses another state directory: ${path(state)}`, action: again, verify: tools });
  }
  const around = (c.windows ?? []).filter(w => w.to === 'nowhere'), other = (c.windows ?? []).filter(w => w.to === 'elsewhere'), unsure = (c.windows ?? []).filter(w => w.to === 'unknown');
  if (!c.windows) out.push({ code: 'CODEX_WINDOWS_UNKNOWN', level: 'unknown', title: say`the list of processes could not be read, so a Codex window that was opened without agent-link would not be seen` });
  if (unsure.length) out.push({ code: 'CODEX_WINDOWS_UNKNOWN', level: 'unknown', title: say`${plural(unsure.length, 'open Codex window')} (process ${pids(unsure)}) ${own(unsure.length > 1 ? 'use' : 'uses')} a server by its address. Whether that is agent-link's ${own(f.hello ? 'cannot be told, because this daemon has no record of its own in the state directory' : 'cannot be told while the daemon is down')}` });
  if (around.length) out.push({ code: 'CODEX_BYPASS', level: 'warn', title: say`${plural(around.length, 'open Codex window')} (process ${pids(around)}) ${own(around.length > 1 ? 'were' : 'was')} started without agent-link, so agent-link cannot see ${own(around.length > 1 ? 'them' : 'it')}`,
    action: say`to link that work, close the window and open the session again with agent-link codex resume`, verify: say`${AGAIN}: the session is listed` });
  if (other.length) out.push({ code: 'CODEX_ELSEWHERE', level: 'info', title: say`${plural(other.length, 'open Codex window')} (process ${pids(other)}) ${own(other.length > 1 ? 'use' : 'uses')} a server that is not behind this agent-link` });
  const early = (f.status?.codex_linked ?? 0) - here.length - f.candidates.filter(r => r.harness === 'codex').length;
  if (early > 0) out.push({ code: 'CODEX_NO_SESSION', level: 'warn', title: say`${plural(early, 'Codex window')} connected, without a session yet`, action: say`look at that window: Codex may ask whether you trust the folder, or wait for a first message`, verify: say`${AGAIN}: the session is listed` });
  if (f.hello && !here.length && joined(f).length && !out.some(x => x.level === 'warn')) out.push({ code: 'CODEX_ABSENT', level: 'warn', title: say`no Codex session joined`, action: say`open Codex with agent-link codex`, verify: say`${AGAIN}: the session is listed` });
  if (c.version && !out.some(x => x.level === 'warn')) out.unshift({ code: out.some(x => x.level === 'unknown') || !f.hello ? 'CODEX_VERIFIED' : 'CODEX_READY', level: 'ok', title: say`Codex ${release(c.server?.version ?? c.version)} is verified with this agent-link${f.hello ? say`; ${plural(here.length, 'session')} joined` : []}` });
  return out;
}

/** The daemon lists messages by their last change, so one that expired just now comes after a newer one that was answered before. */
const byAge = (mail: Mail[]) => [...mail].sort((a, b) => a.created - b.created);
export type MailState = 'queued' | 'awaiting human approval' | 'submitted' | 'answered' | 'expired' | 'uncertain' | 'failed' | 'closed';
/** The store calls a message unknown from the moment before it is handed over until the recipient's side answers, for the case that the daemon
 * dies in between (Store.beginSubmission). While the daemon runs, that is a message on its way. */
export const inFlight = (m: Pick<Mail, 'state' | 'reason'>) => m.state === 'unknown' && m.reason === 'native submission pending';
/** What the mailbox knows about a message, in the user's words. `waiting`: endpoints whose turn waits for a person. */
export function mailState(m: Mail, waiting: ReadonlySet<string>): MailState {
  if (inFlight(m)) return 'submitted';
  if (m.state === 'unknown') return 'uncertain';
  if (m.state === 'queued') return 'queued';
  if (m.state === 'resolved') return 'closed';
  if (m.state === 'failed') return m.reason === 'expired' ? 'expired' : 'failed';
  if (m.request_state === 'answered') return 'answered';
  if (m.request_state === 'unanswered') return 'expired';
  return m.request_state === 'open' && waiting.has(m.to_id) ? 'awaiting human approval' : 'submitted';
}
const RECENT = 3_600_000;
/** Every message between agents. `fresh`: it still matters now, because it is unsettled or not older than an hour. */
export function agentMail(f: Pick<Facts, 'mail' | 'endpoints' | 'status' | 'now'>): { m: Mail; state: MailState; fresh: boolean }[] {
  const service = new Set(f.endpoints.filter(e => e.harness === 'service').map(e => e.id)), waiting = new Set<string>(f.status?.codex_waiting ?? []);
  return byAge(f.mail).filter(m => !service.has(m.from_id) && !service.has(m.to_id)).map(m => { const state = mailState(m, waiting);
    return { m, state, fresh: ['queued', 'uncertain', 'awaiting human approval'].includes(state) || (state === 'submitted' && m.request_state === 'open') || f.now - m.created < RECENT }; });
}
function mail(f: Facts): Finding[] {
  if (!f.hello) return [];
  const out: Finding[] = [], all = agentMail(f), find = (i: string) => f.endpoints.find(e => e.id === i), of = (...states: MailState[]) => all.filter(r => states.includes(r.state));
  type Rows = typeof all;
  const line = ({ m }: { m: Mail }) => say`${id(m.id)} from ${who(find(m.from_id))} to ${who(find(m.to_id))}, ${ago(f.now - m.created)}`, list = (rows: Rows) => say`${join(rows.slice(-3).map(line), '; ')}${rows.length > 3 ? say`; and ${rows.length - 3} more` : []}`;
  const settled = say`agent-link trace <message id>`;
  /** Old ones are named too, but only what happened in the last hour calls for something. */
  const over = (code: string, rows: Rows, what: Text, action: Text, verify: Text) => {
    const fresh = rows.filter(r => r.fresh), old = rows.length - fresh.length;
    if (fresh.length) out.push({ code, level: 'warn', title: say`${plural(fresh.length, 'message')} ${what} in the last hour: ${list(fresh)}${old ? say`. Before that: ${old}` : []}`, action, verify });
    else if (old) out.push({ code, level: 'info', title: say`${plural(old, 'message')} ${what}, none in the last hour. The latest: ${list(rows.slice(-1))}`, action, verify });
  };
  const [queued, waits, uncertain, failed, submitted, answered] = [of('queued'), of('awaiting human approval'), of('uncertain'), of('failed'), of('submitted'), of('answered')];
  if (queued.length) out.push({ code: 'MAIL_QUEUED', level: 'info', title: say`${plural(queued.length, 'message')} queued: ${list(queued)}`, action: say`nothing, if the recipient is busy: it gets the message when its turn ends`, verify: settled });
  if (waits.length) out.push({ code: 'MAIL_AWAITING_APPROVAL', level: 'warn', title: say`${plural(waits.length, 'request')} awaiting human approval: ${list(waits)}. That session waits for a person`, action: say`answer the question in that window. agent-link does not approve anything for you`, verify: say`${settled} shows "request_state": "answered"` });
  if (uncertain.length) out.push({ code: 'MAIL_UNCERTAIN', level: 'warn', title: say`${plural(uncertain.length, 'message')} uncertain: ${list(uncertain)}. Each may or may not have arrived, and agent-link does not send it again`,
    action: say`look in the recipient's window. If it arrived: agent-link resolve <message id> done. If not: agent-link resolve <message id> drop, and ask again`, verify: say`${AGAIN}: it is not listed any more` });
  over('MAIL_EXPIRED', of('expired'), say`ended without an answer (the time was up, or the recipient closed)`, say`look in the recipient's window for the reason, then ask again from the sending session`, say`the new request is answered: agent-link test with the two sessions`);
  const gone = failed.filter(r => /gone|generation/.test(r.m.reason ?? ''));
  over('MAIL_NOT_REDIRECTED', gone, say`did not reach a session that had closed or restarted, and no newer session of that name got them`, say`ask again, and choose the session that is open now (listed below)`, say`${settled} shows the new message as delivered`);
  over('MAIL_FAILED', failed.filter(r => !gone.includes(r)), say`not delivered`, say`see the reason with ${settled}, then ask again`, say`${settled} shows the new message as delivered`);
  if (submitted.length) out.push({ code: 'MAIL_SUBMITTED', level: 'info', title: say`${plural(submitted.length, 'message')} submitted: handed to the recipient, which does not show that it was read` });
  if (answered.length) out.push({ code: 'MAIL_ANSWERED', level: 'ok', title: say`${plural(answered.length, 'request')} answered` });
  if (f.mailCut) out.push({ code: 'MAIL_INCOMPLETE', level: 'info', title: say`the mailbox could not be read to its end, so newer messages may be missing here` });
  return out;
}

/** The success condition: a request and its own answer, both delivered, between two sessions that are open now. */
export function matched(f: Pick<Facts, 'mail' | 'endpoints'>): { request: Mail; answer: Mail; from: Endpoint; to: Endpoint } | undefined {
  const now = new Map(f.endpoints.filter(e => e.joined && e.harness !== 'service').map(e => [`${e.id}@${e.generation}`, e])), requests = new Map(f.mail.filter(m => m.kind === 'request').map(m => [m.id, m]));
  for (const answer of [...f.mail].sort((a, b) => b.created - a.created)) {
    const request = answer.in_reply_to ? requests.get(answer.in_reply_to) : undefined, from = request && now.get(`${request.from_id}@${request.from_gen}`), to = request && now.get(`${request.to_id}@${request.to_gen}`);
    if (request && from && to && request.request_state === 'answered' && answer.state === 'delivered' && answer.from_id === request.to_id && answer.to_id === request.from_id) return { request, answer, from, to };
  }
}
function exchange(f: Facts): Finding[] {
  if (!f.hello || joined(f).length < 2) return [];
  const m = matched(f);
  return [m ? { code: 'MATCHED', level: 'ok', title: say`a matched request and reply is on record: ${who(m.from)} asked and ${who(m.to)} answered, ${ago(f.now - m.answer.created)}` }
    : { code: 'NO_MATCH_YET', level: 'info', title: say`no matched request and reply yet between the sessions that are open now, so nothing here proves that they can talk`, action: say`agent-link test <session> <session> (it uses a few model turns)`, verify: say`it ends with "Two-way messaging verified"` }];
}

const MADE = { directory: 'the folder', file: 'the file', link: 'the link to the instructions', block: 'the agent-link entry in', copy: 'the copy of a file of yours' };
function setup(f: Facts): Finding[] {
  const s = f.setup, preview = say`agent-link setup --dry-run shows it and changes nothing`;
  if (!s) return [{ code: 'SETUP_NOT_RUN', level: 'info', title: say`agent-link setup has not run for this state directory. It would link the instructions for the agents that it finds, and turn Grok off for a new install. Messages work without it`, action: say`if you want that, run agent-link setup. It shows its plan and asks first`, verify: preview }];
  if ('error' in s) {
    // The words after the file's name are agent-link's own; any other error may name anything.
    const file = manifestFile(f.state), why = s.error.startsWith(`${file} `) ? own(s.error.slice(file.length + 1).replace(/; nothing was changed$/, '')) : foreign(s.error);
    return [{ code: 'SETUP_UNREADABLE', level: 'unknown', title: say`what agent-link setup made cannot be told: setup.json in ${path(f.state)} ${why}`, action: say`look at that file. agent-link setup and uninstall stop at it too`, verify: AGAIN }];
  }
  const out = s.made.flatMap(({ path: at, kind, now, error }): Finding[] => {
    const what = say`${own(MADE[kind])} ${path(at)}`;
    if (error !== undefined) return [{ code: 'SETUP_NOT_COMPARED', level: 'unknown', title: say`${what}, which agent-link setup made, cannot be looked at: ${foreign(error)}` }];
    // Nothing makes a copy again, and nothing depends on it.
    if (kind === 'copy' && now !== 'ours') return [{ code: 'SETUP_COPY', level: 'info', title: say`${what}, which agent-link setup made before it changed that file, ${own(now === 'gone' ? 'is gone' : 'was changed since, or cannot be read')}`, action: say`nothing: agent-link does not need it. It only held that file as it was before`, verify: say`agent-link uninstall --dry-run shows what would be removed and what stays` }];
    if (now === 'gone') return [{ code: 'SETUP_GONE', level: 'warn', title: say`${what}, which agent-link setup made, is gone`, action: say`run agent-link setup${own(kind === 'block' ? ' --codex-config' : '')}. It makes it again if it is still needed, and shows its plan first`, verify: AGAIN }];
    if (now === 'changed') return [{ code: 'SETUP_CHANGED', level: 'info', title: say`${what} is not as agent-link setup made it, or cannot be read. Setup and uninstall leave it as it is`, action: say`nothing, if you changed it. To get setup's own back, ${own(kind === 'block' ? 'take the entry out' : 'move it away')} and run agent-link setup${own(kind === 'block' ? ' --codex-config' : '')}`, verify: AGAIN }];
    return [];
  });
  return out.length ? out : [{ code: 'SETUP_AS_MADE', level: 'ok', title: say`what agent-link setup made is as it made it` }];
}

/** Each one judges by itself. To add one, add a line. */
export const CHECKS: { name: string; run: (f: Facts) => Finding[] | Promise<Finding[]> }[] = [
  { name: 'computer', run: computer }, { name: 'daemon', run: daemon }, { name: 'agents', run: agents }, { name: 'claude', run: claude },
  { name: 'codex', run: codex }, { name: 'messages', run: mail }, { name: 'exchange', run: exchange }, { name: 'setup', run: setup },
];
/** What nobody can see from outside the sessions without asking a model. */
export const NOT_VISIBLE: Text[] = [
  say`whether Claude Code let a message in: a session that drops messages looks like any other. Settings given with --settings, by a server or by device management are not read here`,
  say`whether Claude Code waits for your approval, and whether a tool will ask for one`,
  say`whether an open Codex window has loaded agent-link's tools: /mcp in that window shows it`,
  say`a Codex window whose command line looks like something else, for example one opened with a first message that begins with a Codex command ("review …")`,
];
export type Checked = Finding & { check: string };
export async function examine(f: Facts, checks = CHECKS): Promise<Checked[]> {
  const all: Checked[] = [];
  for (const { name: check, run } of checks) {
    try { for (const x of await run(f)) all.push({ ...x, check }); }
    catch (error) { all.push({ check, code: 'CHECK_FAILED', level: 'warn', title: say`the check "${own(check)}" could not be finished: ${foreign(String(error))}`, action: say`report it with agent-link doctor --json`, verify: AGAIN }); }
  }
  return all;
}

export function known(f: Pick<Facts, 'endpoints' | 'state' | 'system'> & { claude: { config: string; registry: string } }): Known {
  const names = new Map<string, string>(), count: Record<string, number> = {};
  for (const e of [...joined(f), ...real(f)]) if (!names.has(e.name)) names.set(e.name, `${e.harness}-${count[e.harness] = (count[e.harness] ?? 0) + 1}`);
  return { home: f.system.home, user: f.system.user, names, places: [[f.state, stateName(f.system.env)], [f.claude.config, '<claude config>'], [dirname(f.claude.registry), '<claude config>'], [codexHome(), '<codex home>'], [installRoot.replace(/\/$/, ''), '<install>']] };
}
const MARK = { ok: '✓', info: '·', unknown: '?', warn: '!' };
export function human(f: Facts, found: Checked[]): string {
  const lines = [`agent-link ${render(say`${release(f.build.version)}`)}${f.build.release ? '' : ' (development build)'}`, ''], show = (t: Text) => render(t), warnings = found.filter(x => x.level === 'warn').length, unmade = found.filter(x => x.level === 'unknown').length;
  for (const x of found) {
    lines.push(`${MARK[x.level]} ${show(x.title)}`);
    if (x.action) lines.push(`    do:    ${show(x.action)}`);
    if (x.verify) lines.push(`    check: ${show(x.verify)}`);
  }
  if (joined(f).length) lines.push('', 'Open sessions', ...joined(f).map(e => `  ${show(who(e))}  ${e.activity ?? 'unknown'}  ${show(say`${path(e.cwd)}`)}  ${e.id}@${e.generation}`));
  lines.push('', 'Not visible from here', ...NOT_VISIBLE.map(t => `  - ${show(t)}`), '');
  if (unmade) lines.push(`${unmade} check${unmade > 1 ? 's' : ''} could not be made (marked ?).`);
  lines.push(warnings ? `${warnings} thing${warnings > 1 ? 's need' : ' needs'} attention (marked !).` : matched(f) ? 'Nothing needs attention, and a matched request and reply is on record.' : unmade ? 'Nothing that could be checked needs attention. Not proven: a matched request and reply (agent-link test).' : 'Nothing needs attention. Not proven yet: a matched request and reply (agent-link test).');
  return lines.join('\n');
}
/** The same for a bug report. Nothing gets in as it is: numbers, fixed words, checked versions and ids, and texts rendered for sharing. */
export function report(f: Facts, found: Checked[]) {
  const k = known(f), show = (t: Text) => render(t, k), v = (x: unknown) => show(say`${release(x)}`), sha = (x: unknown) => x ? show(say`${commit(x)}`) : null, count = (rows: { state: MailState }[]) => { const n: Partial<Record<MailState, number>> = {}; for (const { state } of rows) n[state] = (n[state] ?? 0) + 1; return n; }, letters = agentMail(f);
  return { report: 1, attention: found.filter(x => x.level === 'warn').length, not_checked: found.filter(x => x.level === 'unknown').length,
    agent_link: { version: v(f.build.version), commit: sha(f.build.commit), release: f.build.release, modified: f.build.modified ?? false },
    daemon: f.hello ? { version: v(f.hello.version), commit: sha(f.hello.build?.commit), service: f.hello.build ? f.hello.build.service ? 'launchd' : 'none' : 'unknown', paused: f.status?.paused === true } : null,
    platform: { system: f.system.platform, release: /^\d+(\.\d+)*/.exec(f.system.release)?.[0] ?? 'unknown', wsl: /microsoft/i.test(f.system.release), arch: f.system.arch, node: v(f.system.node.slice(1)) },
    codex: { version: f.codex.version ? v(f.codex.version) : null, server: f.codex.choice?.server ?? null, because: f.codex.choice?.because ?? null, server_version: f.codex.server?.version ? v(f.codex.server.version) : null, supported: codexRefusal(undefined, f.admitted).supported },
    claude: { versions: [...new Set(f.claude.entries.filter(e => e.live).map(e => v(e.version)))] },
    agents: { joined: joined(f).length }, sessions: joined(f).map(e => ({ session: show(say`${name(e.name)}`), agent: e.harness, id: show(say`${id(e.id)}`), generation: e.generation, activity: e.activity ?? 'unknown', folder: show(say`${path(e.cwd)}`) })),
    messages: { recent: count(letters.filter(r => r.fresh)), all: count(letters), queued: f.status?.queued ?? null, uncertain: f.hello && !f.mailCut ? count(letters).uncertain ?? 0 : null }, matched_reply: !!matched(f),
    checks: found.map(x => ({ check: x.check, code: x.code, level: x.level, title: show(x.title), ...(x.action ? { action: show(x.action) } : {}), ...(x.verify ? { verify: show(x.verify) } : {}) })),
    not_visible: NOT_VISIBLE.map(show) };
}
/** 0: nothing needs attention. 1: something does. */
export async function doctorCommand(args: string[], facing = gather): Promise<number> {
  if (args.some(a => a !== '--json')) throw new Error(`unknown doctor option: ${args.find(a => a !== '--json')}`);
  try {
    const facts = await facing(), found = await examine(facts);
    console.log(args.length ? JSON.stringify(report(facts, found), null, 2) : human(facts, found));
    return found.some(x => x.level === 'warn') ? 1 : 0;
  } catch (error) {
    if (!args.length) throw error;
    // The text of an unforeseen error may name anything; its code does not.
    const code = String((error as NodeJS.ErrnoException)?.code ?? '');
    console.log(JSON.stringify({ report: 1, attention: 1, agent_link: { version }, failed: /^[A-Z_]{1,40}$/.test(code) ? code : 'unknown', checks: [] }, null, 2));
    return 1;
  }
}
