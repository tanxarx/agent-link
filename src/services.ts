// Which services of this user could start agent-link's daemon again? One in the plain form that agent-link writes says it: a direct command and one literal
// state directory. Any other that names agent-link or its daemon is "not plain" and counts as one that does: nothing here reads shell commands or
// guesses. Reads only; no service manager is asked.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { installOf, samePath, word } from './found.js';

/** What a unit says. `state`: the one state directory it names; undefined: it is not plain. `install`: whose daemon, if that install is there. */
export type Reads = { install?: string; state?: string };
export type Service = Reads & { file: string; label: string; remove: string[] };

/** Whether a text has anything of agent-link: its name, or the path of an install's daemon in a folder of another name. */
function names(text: string): boolean {
  if (/agent[-_]?link/i.test(text)) return true;
  for (const m of text.matchAll(/\/dist\/daemon\.js(?![\w.-])/g)) {
    const line = text.slice(text.lastIndexOf('\n', m.index) + 1, m.index + m[0].length);
    for (let i = line.indexOf('/'); i >= 0; i = line.indexOf('/', i + 1)) if (installOf(line.slice(i))) return true;
  }
  return false;
}
/** A direct command `<node> <install>/dist/<program>.js` with one state directory. Null: it has nothing to do with the daemon. */
function direct(args: unknown[], state: unknown, text: string): Reads | null {
  const full = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/');
  if (args.length !== 2 || !full(args[0]) || !full(args[1]) || !/^node[\d.]*$/.test(basename(args[0]))) return names(text) ? {} : null;
  const install = installOf(join(dirname(args[1]), 'daemon.js'));
  if (install && !/\/dist\/daemon\.js$/.test(args[1]) || !names(text) && !install) return null; // agent-link's watcher, or another program
  return /\/dist\/daemon\.js$/.test(args[1]) && full(state) ? { install, state } : {};
}

/** The plain values of a property list as agent-link writes it: keys with text, numbers, yes or no, a list of texts, or one more level of texts. */
function plist(text: string): Record<string, unknown> | undefined {
  const plain = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, n: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[n]!);
  const body = /^\s*<\?xml[^>]*\?>\s*(?:<!DOCTYPE[^>]*>\s*)?<plist version="1\.0">\s*<dict>([\s\S]*)<\/dict>\s*<\/plist>\s*$/.exec(text.replace(/<!--[\s\S]*?-->/g, ''))?.[1];
  // `plain` knows the five references that agent-link and plutil write. With any other, a path would be read as another one than launchd uses.
  if (body === undefined || /&(?!(?:lt|gt|quot|apos|amp);)/.test(body)) return undefined;
  const pairs = (part: string, value: string, take: (m: RegExpMatchArray) => unknown) => {
    const all: Record<string, unknown> = {}; let at = 0;
    for (const m of part.matchAll(new RegExp(`\\s*<key>([^<]*)</key>\\s*(?:${value})\\s*`, 'gy'))) { const key = plain(m[1]!); if (key in all) return undefined; all[key] = take(m); at = m.index + m[0].length; }
    return at === part.trimEnd().length || part.slice(at).trim() === '' ? all : undefined;
  };
  return pairs(body, '<(string|integer)>([^<]*)</\\2>|<(true|false)/>|<array>((?:\\s*<string>[^<]*</string>)*)\\s*</array>|<dict>((?:\\s*<key>[^<]*</key>\\s*<string>[^<]*</string>)*)\\s*</dict>', m =>
    m[2] ? plain(m[3]!) : m[4] ? m[4] === 'true' : m[5] !== undefined ? [...m[5].matchAll(/<string>([^<]*)</g)].map(s => plain(s[1]!)) : pairs(m[6]!, '<string>([^<]*)</string>', s => plain(s[2]!)));
}
/** What the LaunchAgent template (src/install.ts) sets, and nothing else. */
const LAUNCHD = ['Label', 'ProgramArguments', 'EnvironmentVariables', 'WorkingDirectory', 'RunAtLoad', 'KeepAlive', 'ThrottleInterval', 'StartInterval', 'WatchPaths', 'StandardOutPath', 'StandardErrorPath'];
export function readLaunchd(text: string): Reads | null {
  const job = plist(text), env = job?.EnvironmentVariables as Record<string, unknown> | undefined;
  const plain = job && Object.keys(job).every(k => LAUNCHD.includes(k)) && Array.isArray(job.ProgramArguments) && Object.keys(env ?? {}).every(k => ['AGENT_LINK_STATE', 'PATH'].includes(k));
  return plain ? direct(job.ProgramArguments as unknown[], env?.AGENT_LINK_STATE, text) : names(text.replace(/\0/g, '')) ? {} : null; // NUL: Apple's binary form
}
/** agent-link writes no systemd unit. Plain is one file with a direct command and at most these settings, in words without quotes, escapes, `%` or `$`. */
const SYSTEMD = ['Type', 'Restart', 'RestartSec', 'ExecStart', 'Environment'];
export function readSystemd(text: string, more = false): Reads | null {
  let section = ''; const set: [string, string][] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (line === '' || /^[#;]/.test(line)) continue;
    if (line.startsWith('[')) section = line; else if (section === '[Service]') set.push([line.replace(/\s*=.*$/, ''), line.replace(/^[^=]*=\s*/, '')]);
  }
  const of = (key: string) => set.filter(([k]) => k === key).map(([, v]) => v), literal = (v: string) => /^[\w@+=:,./ -]*$/.test(v);
  const [command, two] = of('ExecStart'), [env, other] = of('Environment'), state = /^AGENT_LINK_STATE=(\/\S*)$/.exec(env ?? '')?.[1];
  const plain = !more && command && two === undefined && other === undefined && set.every(([k, v]) => SYSTEMD.includes(k) && literal(v));
  return plain ? direct(command.split(' '), state, text) : names(text) ? {} : null;
}

/** Every service of this user that starts agent-link's daemon, or is not plain. */
export function services(): Service[] {
  const home = homedir(), all: Service[] = [], files = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };
  /** One that cannot be read is known by its name only. */
  const content = (path: string) => { try { return readFileSync(path, 'utf8'); } catch { return `cannot be read: ${basename(path)}`; } };
  const agents = join(home, 'Library', 'LaunchAgents');
  for (const name of files(agents).filter(n => n.endsWith('.plist'))) {
    const file = join(agents, name), text = content(file), reads = readLaunchd(text), label = /<key>Label<\/key>\s*<string>([^<&]+)</.exec(text)?.[1] ?? basename(name, '.plist');
    if (reads) all.push({ file, label, ...reads, remove: [`launchctl bootout gui/$(id -u)/${word(label)}`, `rm ${word(file)}`] });
  }
  for (const base of [process.env.XDG_CONFIG_HOME || join(home, '.config'), process.env.XDG_DATA_HOME || join(home, '.local', 'share')]) {
    const dir = join(base, 'systemd', 'user');
    for (const label of new Set(files(dir).filter(n => /\.service(\.d)?$/.test(n)).map(n => n.replace(/\.d$/, '')))) {
      const main = join(dir, label), parts = files(`${main}.d`).filter(n => n.endsWith('.conf')).map(n => join(`${main}.d`, n)), found = [...(existsSync(main) ? [main] : []), ...parts];
      const reads = found.length ? readSystemd(found.map(content).join('\n'), parts.length > 0) : null;
      if (reads) all.push({ file: found[0]!, label, ...reads, remove: [`systemctl --user disable --now ${word(label)}`, ...found.map(f => `rm ${word(f)}`), 'systemctl --user daemon-reload'] });
    }
  }
  return all;
}
/** Whether it stands in the way of an uninstall for this state directory: it names it, or it is not plain. */
export const startsHere = (s: Reads, state: string) => s.state === undefined || samePath(s.state, state);
export const NOT_PLAIN = 'It names agent-link and is not in the form that agent-link writes, so it cannot be ruled out that it starts the daemon here';
