// What is on this computer already: the agents, and what an earlier or another agent-link install left. Reads only.
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { observe } from './identity.js';
import { call } from './ipc.js';
import { firstOnPath } from './launch.js';
import { codexHome, stateDir } from './paths.js';

const read = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };
const real = (path: string) => { try { return realpathSync(path); } catch { return resolve(path); } };
export const samePath = (a: string, b: string) => real(a) === real(b);

/** The first `claude` on PATH that is Claude Code: it answers `--version` as Claude Code does. */
export const findClaude = () => firstOnPath('claude', bin => new Promise(done =>
  execFile(bin, ['--version'], { encoding: 'utf8', timeout: 60_000 }, (error, out, err) =>
    done({ version: /^(\d+\.\d+\.\d+\S*) \(Claude Code\)$/m.exec(out)?.[1], said: (err || (error && typeof error.code !== 'number' ? String(error) : '')).trim() }))));

/** The folder of the install that a program file belongs to: `<install>/dist/daemon.js`, also through npm's links. */
export function installOf(file: string): string | undefined {
  const at = real(file);
  return /^(cli|daemon|mcp|pane-session)\.js$/.test(basename(at)) && basename(dirname(at)) === 'dist' ? dirname(dirname(at)) : undefined;
}
/** The program file in a command line whose paths may hold spaces: the first part from a ` /` on that is a file of an install. */
function installIn(command: string): string | undefined {
  for (let i = command.indexOf(' /'); i >= 0; i = command.indexOf(' /', i + 1)) {
    const file = command.slice(i + 1).trim(), install = installOf(file);
    if (install && existsSync(file)) return install;
  }
  return undefined;
}

/** Every process of this user with its command line. Empty when this shell may not look. The locale: in another one `ps` writes é as \303\251. */
async function commands(): Promise<{ pid: number; command: string }[]> {
  if (process.platform === 'linux') return readdirSync('/proc').filter(p => /^\d+$/.test(p)).flatMap(p => {
    try { return lstatSync(`/proc/${p}`).uid === process.getuid?.() ? [{ pid: Number(p), command: readFileSync(`/proc/${p}/cmdline`, 'utf8').replace(/\0/g, ' ').trim() }] : []; } catch { return []; }
  });
  return new Promise(done => execFile('ps', ['-ww', '-U', String(process.getuid?.()), '-o', 'pid=,command='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 32 << 20, env: { ...process.env, LC_ALL: 'en_US.UTF-8' } }, (_, out) =>
    done((out ?? '').split('\n').flatMap(l => { const m = /^\s*(\d+)\s+(.*)$/.exec(l); return m ? [{ pid: Number(m[1]), command: m[2]! }] : []; }))));
}

/** A running daemon. `mine`: the one of this state directory; `backend`, `version`: what that one answers. */
export type Daemon = { pid: number; install?: string; mine: boolean; backend?: string | null; version?: string };
export async function daemons(state: string): Promise<Daemon[]> {
  let record: any; try { record = JSON.parse(read(join(state, 'daemon.json')) ?? 'null'); } catch { /* the daemon says so itself when it starts */ }
  const own = record && Number.isSafeInteger(record.pid) && !['absent', 'different'].includes(observe({ pid: record.pid, start: record.start })) ? record.pid as number : undefined;
  const list: Daemon[] = [];
  for (const { pid, command } of await commands()) {
    if (pid !== own && !/(dist\/daemon\.js|agent-linkd)$/.test(command)) continue;
    const install = installIn(command);
    if (pid === own || install) list.push({ pid, install, mine: pid === own });
  }
  if (own !== undefined && !list.some(d => d.mine)) list.push({ pid: own, mine: true });
  const mine = list.find(d => d.mine), socket = record?.sockets?.[0]?.path;
  if (mine && typeof socket === 'string') try {
    mine.backend = (await call(socket, { method: 'status' })).codex_backend; mine.version = (await call(socket, { method: 'hello' })).version;
  } catch { /* it does not answer: `agent-link stop` says that */ }
  return list;
}

/** Something that starts the daemon by itself: a LaunchAgent, or a systemd user unit. */
export type Service = { file: string; label: string; install?: string; state: string; remove: string[] };
const unxml = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]!);
/** One word of a shell command. */
export const word = (s: string) => /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
export function services(): Service[] {
  const home = homedir(), usual = join(home, '.local', 'state', 'agent-link'), list: Service[] = [];
  const files = (dir: string, end: string) => { try { return readdirSync(dir).filter(f => f.endsWith(end)).map(f => join(dir, f)); } catch { return []; } };
  for (const file of files(join(home, 'Library', 'LaunchAgents'), '.plist')) {
    const text = (read(file) ?? '').replace(/<!--[\s\S]*?-->/g, ''), strings = [...text.matchAll(/<string>([^<]*)<\/string>/g)].map(m => unxml(m[1]!));
    const binary = text.startsWith('bplist'), program = binary ? /(\/dist\/daemon\.js|\/agent-linkd)/.exec(text)?.[0] : strings.find(s => /(\/dist\/daemon\.js|\/agent-linkd)\b/.test(s)); if (!program) continue;
    const label = unxml(/<key>Label<\/key>\s*<string>([^<]*)</.exec(text)?.[1] ?? basename(file, '.plist')), at = /<key>AGENT_LINK_STATE<\/key>\s*<string>([^<]*)</.exec(text)?.[1];
    list.push({ file, label, install: installIn(` ${program}`), // One in Apple's binary form, or one that sets it inside a shell command, could mean this state directory, so it counts as that.
      state: binary || program.includes('AGENT_LINK_STATE') ? stateDir() : at ? unxml(at) : usual, remove: [`launchctl bootout gui/$(id -u)/${word(label)}`, `rm ${word(file)}`] });
  }
  for (const file of files(join(process.env.XDG_CONFIG_HOME || join(home, '.config'), 'systemd', 'user'), '.service')) {
    const text = [file, ...files(`${file}.d`, '.conf')].map(f => read(f) ?? '').join('\n').replace(/\\\n/g, ' '), start = /^ExecStart=(.*(?:\/dist\/daemon\.js|agent-linkd)\b.*)$/m.exec(text)?.[1]; if (!start) continue;
    // Like systemd: the last setting counts, and quotes go around a word or a part of it.
    const words = [...[...text.matchAll(/^\s*Environment=(.*)$/gm)].map(m => m[1]!), start].flatMap(l => [...l.matchAll(/(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'])+/g)].map(m => m[0].replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (_, a?: string, b?: string) => a?.replace(/\\(.)/g, '$1') ?? b!)));
    const label = basename(file), at = words.findLast(w => w.startsWith('AGENT_LINK_STATE='))?.slice('AGENT_LINK_STATE='.length).replace(/%h/g, home);
    list.push({ file, label, install: installIn(` ${start.replace(/["']/g, '')}`), // What cannot be read here could be this state directory, so it counts as that.
      state: /^\s*EnvironmentFile=/m.test(text) || at?.includes('%') ? stateDir() : at || usual, remove: [`systemctl --user disable --now ${word(label)}`, `rm ${word(file)}`, 'systemctl --user daemon-reload'] });
  }
  return list;
}

/** A shell startup file that loads the generated zsh launcher, which gives a typed `codex` another meaning. */
export type ShellLauncher = { file: string; line: number; launcher: string; install?: string; state?: string; missing: boolean };
const zshWord = (text: string, name: string) => { const m = new RegExp(`\\b${name}=((?:'[^']*'|\\\\')+)`).exec(text); return m ? m[1]!.replace(/'([^']*)'|\\'/g, (_, w?: string) => w ?? "'") : undefined; };
export function shellLaunchers(): ShellLauncher[] {
  const home = homedir(), zdot = process.env.ZDOTDIR || home, list: ShellLauncher[] = [];
  const files = [...new Set([home, zdot].flatMap(d => ['.zshenv', '.zprofile', '.zshrc', '.zlogin'].map(f => join(d, f))))];
  for (const file of files) (read(file) ?? '').split('\n').forEach((text, i) => {
    if (/^\s*#/.test(text)) return;
    const inline = /^\s*agent_link_codex\s*\(\)/.test(text), paths = [...text.matchAll(/"([^"]*agent-link-codex\.zsh)"|'([^']*agent-link-codex\.zsh)'|((?:\\.|[^\s'"\\;&|])*agent-link-codex\.zsh)/g)];
    if (!inline && !paths.length) return;
    const last = paths.at(-1), at = inline ? file : (last![1] ?? last![2] ?? last![3]!.replace(/\\(.)/g, '$1')).replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, home);
    const body = read(at), cli = body && zshWord(body, 'cli');
    list.push({ file, line: i + 1, launcher: at, install: cli ? installOf(cli) ?? dirname(dirname(cli)) : undefined, state: body ? zshWord(body, 'state') : undefined, missing: body === undefined });
  });
  return list;
}

/** Codex's own answer about its agent-link entry. `none`: it has none. */
export type CodexEntry = { none: true } | { none: false; install?: string; state?: string; command: string } | { failed: string };
export const codexEntry = (bin: string): Promise<CodexEntry> => new Promise(done =>
  execFile(bin, ['mcp', 'get', 'agent-link', '--json'], { cwd: homedir(), encoding: 'utf8', timeout: 60_000 }, (error, out, err) => {
    if (error) return done(/No MCP server named/.test(err) ? { none: true } : { failed: (err || String(error)).trim() });
    let t: any; try { t = JSON.parse(out).transport; } catch { /* another form of answer: it has an entry all the same */ }
    const args: string[] = Array.isArray(t?.args) ? t.args : [];
    done({ none: false, install: args.map(a => installOf(String(a))).find(Boolean), state: t?.env?.AGENT_LINK_STATE, command: [t?.command, ...args].filter(Boolean).join(' ') });
  }));

/** What is at the place where agent-link's instructions go. Undefined: nothing. */
export function skillAt(path: string): string | undefined {
  const now = lstatSync(path, { throwIfNoEntry: false });
  if (!now) return undefined;
  if (!now.isSymbolicLink()) return now.isDirectory() ? 'a folder of yours' : 'a file of yours';
  const to = resolve(dirname(path), readlinkSync(path)), end = real(to);
  if (!existsSync(to)) return `a link to ${to}, which does not exist`;
  const install = basename(dirname(end)) === 'skills' && existsSync(join(dirname(dirname(end)), 'dist', 'cli.js')) ? dirname(dirname(end)) : undefined;
  return install ? `a link to the instructions of the install in ${install}` : `a link to ${end}`;
}
/** Every place where Codex would find a skill of that name. The second is its older folder. */
export const codexSkills = () => [join(homedir(), '.agents', 'skills', 'agent-link'), join(codexHome(), 'skills', 'agent-link')];

/** Other `agent-link` commands on PATH than this install's. */
export const otherCommands = (root: string) => [...new Set((process.env.PATH ?? '').split(':').filter(Boolean).map(d => join(d, 'agent-link')))]
  .flatMap(file => { const install = existsSync(file) ? installOf(file) : undefined; return install && install !== real(root) ? [{ file, install }] : []; });
