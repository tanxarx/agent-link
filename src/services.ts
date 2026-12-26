// Would a service of this user start agent-link's daemon on a state directory again? Decided by what its unit refers to, after the expansion that its
// service manager does, and not by how its command is written. What cannot be read for certain is "cannot tell", which counts as yes for a unit that
// mentions agent-link. Reads only; no service manager is asked.
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { installOf, samePath, word } from './found.js';

/** What a unit says about agent-link's daemon. `states`: the state directories it may use; undefined: cannot tell, because of `why`. */
export type Reads = { install?: string; states?: string[]; why?: string };
export type Service = Reads & { file: string; label: string; remove: string[] };
/** A piece of a unit after expansion. `open`: something in it is only known when the unit runs. */
type Value = { text: string; open?: boolean };
/** A command's arguments, the environment entries as NAME=value, and the folder that it runs in. */
type Unit = { args: Value[]; env: Value[]; folder?: string };

const mentions = (text: string) => /agent-?link/i.test(text);
const SHELL = /(^|\/)(ba|z|da|k|a|fi)?sh$/;

/** The words of a shell command. The one place where `;`, `&` and `|` separate, quotes are a shell's, and `~` and `$HOME` are the home. */
export function shellWords(line: string, home: string): Value[] {
  const all: Value[] = []; let now: Value | undefined, quote = '';
  const add = (text: string, open = false) => { now ??= { text: '' }; now.text += text; if (open) now.open = true; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!, rest = line.slice(i);
    if (quote === "'") { if (c === "'") quote = ''; else add(c); continue; }
    const variable = /^\$(HOME\b|\{HOME\})/.exec(rest);
    if (variable) { add(home); i += variable[0].length - 1; }
    else if (c === '$' || c === '`') add(c, true);
    else if (c === '\\') { const next = line[++i]; if (next === undefined) add('', true); else if (next !== '\n') add(quote && !'"\\$`'.includes(next) ? `\\${next}` : next); }
    else if (quote) { if (c === '"') quote = ''; else add(c); }
    else if (c === "'" || c === '"') { quote = c; add(''); }
    else if (/[\s;&|()<>]/.test(c)) { if (now) all.push(now); now = undefined; }
    else if (c === '~' && (!now || /^\w+=$/.test(now.text))) { if (/^~(?=\/|[\s;&|]|$)/.test(rest)) add(home); else add(c, true); }
    else add(c, /[*?[{]/.test(c));
  }
  if (quote) add('', true);
  if (now) all.push(now);
  return all;
}
/** With the words of every command that is given to a shell among them. */
function spread(args: Value[], home: string): Value[] {
  let shell = false, command = false;
  return args.flatMap(a => {
    if (command) { command = false; return spread(shellWords(a.text, home).map(w => ({ ...w, open: w.open || a.open })), home); }
    if (SHELL.test(a.text)) shell = true; else if (shell && /^-\w*c\w*$/.test(a.text)) command = true;
    return [a];
  });
}
/** The start of a shell script. */
function script(path: string): string {
  try {
    if (!statSync(path).isFile()) return '';
    const file = openSync(path, 'r'), data = Buffer.alloc(65_536);
    try { const text = data.toString('utf8', 0, readSync(file, data)); return /^#!.*sh\b/.test(text) ? text : ''; } finally { closeSync(file); }
  } catch { return ''; }
}

/** The programs that run the daemon, or start it: the last two with a word after them that does. */
const DAEMON = /(^|\/)(dist\/daemon\.js|agent-linkd)$/, STARTER = /(^|\/)(dist\/cli\.js|agent-link)$/, STARTS = /^(ensure|codex|spawn)$/;
const NAMED = /(dist\/daemon\.js|agent-linkd)(?![\w.-])|(dist\/cli\.js|agent-link)["']?\s+["']?(ensure|codex|spawn)\b/;
/** Whether the package around a program is another one than agent-link. */
const another = (file: string) => { try { return typeof JSON.parse(readFileSync(resolve(file, '..', '..', 'package.json'), 'utf8')).name === 'string' && !installOf(file); } catch { return false; } };

/** The answer for one unit, the same for every service manager. Null: it has nothing to do with the daemon. */
function read(unit: Unit | undefined, text: string, home: string): Reads | null {
  const unsure = (why: string): Reads | null => mentions(text) ? { why } : null;
  if (!unit) return unsure('it could not be read');
  const args = spread(unit.args, home), folder = args.some(a => /^(cd|pushd)$/.test(a.text)) ? undefined : unit.folder;
  const at = (path: string) => path.startsWith('/') ? path : folder === undefined ? undefined : resolve(folder, path);
  let runs = false, install: string | undefined, why: string | undefined, hidden = false;
  [...args, ...unit.env].forEach(({ text: said, open }, i) => {
    const value = /^\w+=/.test(said) ? said.slice(said.indexOf('=') + 1) : said;
    if (!DAEMON.test(value) && !(STARTER.test(value) && i < args.length && STARTS.test(args[i + 1]?.text ?? ''))) {
      const inside = value.startsWith('/') ? script(value) : '';
      if (NAMED.test(value)) why ??= `how it uses ${value} is not clear`; // not as a whole value: another way to write a command
      else if (mentions(inside) && NAMED.test(inside)) { why ??= `it runs the script ${value}, which names agent-link's daemon`; hidden = true; }
      return;
    }
    const path = open ? undefined : at(value), found = path && installOf(path);
    if (found) { runs = true; install = found; }
    else if (open) why ??= `which program ${value} is can only be known when it runs`;
    else if (/^agent-linkd?$/.test(value) || path && !existsSync(path) && mentions(path)) runs = true; // a command on PATH, or an install that is gone
    else if (!value.startsWith('/')) why ??= `in which folder it looks for ${value} is not clear`;
    else if (mentions(value) && !another(value)) why ??= `whose program ${value} is could not be found out`;
  });
  if (!runs && !why && args.some(a => a.open)) why = 'its command can only be known when it runs';
  if (!runs && !why) return null;
  if (why) return hidden || runs ? { install, why } : unsure(why);
  const settings = (name: string) => [...unit.env, ...args].filter(v => v.text.startsWith(`${name}=`)).map(v => ({ text: v.text.slice(name.length + 1), open: v.open }));
  const states = settings('AGENT_LINK_STATE'), usual = join(home, '.local', 'state', 'agent-link');
  if (states.some(s => s.open)) return { install, why: 'its state directory can only be known when it runs' };
  if (!states.length && settings('HOME').length) return { install, why: 'it sets another HOME and no state directory' };
  const full = states.map(s => s.text ? at(s.text) : usual);
  return full.includes(undefined) ? { install, why: 'its state directory is not a full path' } : { install, states: full.length ? full as string[] : [usual] };
}

/** An XML property list as plain values. Throws on what it does not know. */
export function plist(text: string): any {
  const tokens = [...text.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([\w!?[]+)([^>]*?)(\/?)>([^<]*)/g)]; let i = 0;
  const plain = (s: string) => s.replace(/&(?:#x([\da-fA-F]+)|#(\d+)|(\w+));/g, (_, hex, dec, name) => hex || dec ? String.fromCodePoint(hex ? Number.parseInt(hex, 16) : Number(dec)) : ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' } as Record<string, string>)[name] ?? (() => { throw new Error(`&${name};`); })());
  const bad = (): never => { throw new Error('not a property list that agent-link reads'); };
  const value = (): any => {
    const [, close, tag, , empty, inner] = tokens[i++] ?? bad(); if (close) bad();
    if (tag === 'true' || tag === 'false') { if (!empty && tokens[i++]?.[2] !== tag) bad(); return tag === 'true'; }
    if (tag === 'array') { const all: any[] = []; if (!empty) { while (tokens[i] && !tokens[i]![1]) all.push(value()); if (tokens[i++]?.[2] !== 'array') bad(); } return all; }
    if (tag === 'dict') { const all: Record<string, any> = {}; if (!empty) { while (tokens[i] && !tokens[i]![1]) { if (tokens[i]![2] !== 'key') bad(); const key = value(); all[key] = value(); } if (tokens[i++]?.[2] !== 'dict') bad(); } return all; }
    if (!['key', 'string', 'integer', 'real', 'date', 'data'].includes(tag!)) bad();
    if (empty) return ''; const end = tokens[i++]; if (!end?.[1] || end[2] !== tag) bad(); return plain(inner!);
  };
  while (tokens[i] && /^[?!]/.test(tokens[i]![2]!)) i++;
  if (tokens[i]?.[2] !== 'plist' || tokens[i]![1]) bad(); i++;
  const all = value(); if (tokens[i]?.[2] !== 'plist' || !tokens[i]![1]) bad(); return all;
}
/** launchd passes what stands there as it is: no `%`, no quotes, no `~`, unless the job asks for file patterns. */
export function readLaunchd(text: string, home: string): Reads | null {
  let job: any; try { job = plist(text); } catch { return read(undefined, text, home); }
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string'), vars = job?.EnvironmentVariables ?? {};
  const args = [...(typeof job?.Program === 'string' ? [job.Program] : []), ...(strings(job?.ProgramArguments) ? job.ProgramArguments : [])];
  if (!args.length || job.ProgramArguments !== undefined && !strings(job.ProgramArguments) || typeof vars !== 'object' || job.WorkingDirectory !== undefined && typeof job.WorkingDirectory !== 'string') return read(undefined, text, home);
  return read({ args: args.map(a => ({ text: a, open: !!job.EnableGlobbing && /[*?~[]/.test(a) })), env: Object.entries(vars).map(([k, v]) => ({ text: `${k}=${v}` })), folder: job.WorkingDirectory ?? '/' }, text, home);
}

/** The words of a systemd setting: its own quotes, escapes and `%` specifiers. `;`, `&` and `|` mean nothing. `variables`: `$` does (in a command). */
export function systemdWords(line: string, home: string, variables: boolean): Value[] | undefined {
  const all: Value[] = []; let now: Value | undefined, quote = '';
  const add = (text: string, open = false) => { now ??= { text: '' }; now.text += text; if (open) now.open = true; };
  const user = userInfo(), known: Record<string, string> = { '%': '%', h: home, u: user.username, U: String(user.uid), G: String(user.gid) };
  const escapes: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', s: ' ', '\\': '\\', '"': '"', "'": "'" };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!, two = line[i + 1];
    if (c === '\\') {
      const code = /^\\(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|U([\da-fA-F]{8})|([0-7]{3}))/.exec(line.slice(i, i + 10)), number = code && (code[4] ? Number.parseInt(code[4], 8) : Number.parseInt((code[1] ?? code[2] ?? code[3])!, 16));
      if (code && number! > 0 && number! < 0x80) { add(String.fromCharCode(number!)); i += code[0].length - 1; } else if (!code && two !== undefined && two in escapes) { add(escapes[two]!); i++; } else add(c, true);
    } else if (c === '%') { i++; if (two !== undefined && two in known) add(known[two]!); else add(`%${two ?? ''}`, true); }
    else if (c === '$' && variables) { if (two === '$') { add('$'); i++; } else add(c, true); }
    else if (quote) { if (c === quote) quote = ''; else add(c); }
    else if (c === '"' || c === "'") { quote = c; add(''); }
    else if (/\s/.test(c)) { if (now) all.push(now); now = undefined; }
    else add(c);
  }
  if (quote) return undefined;
  if (now) all.push(now);
  return all;
}
/** A systemd service with its drop-in files, in their order. */
export function readSystemd(texts: string[], home: string): Reads | null {
  const text = texts.join('\n'), commands: string[] = []; let env: Value[] = [], folder: string | undefined = '/', unsure: string | undefined, section = '';
  for (const file of texts) for (const raw of file.replace(/\\\r?\n(?:[ \t]*[#;].*\n)*/g, ' ').split(/\r?\n/)) {
    const line = raw.trim(); if (line === '' || /^[#;]/.test(line)) continue;
    if (line.startsWith('[')) { section = line; continue; } if (section !== '[Service]') continue;
    const [, key, value] = /^([^=]*?)\s*=\s*(.*)$/.exec(line) ?? []; if (key === undefined) return read(undefined, text, home);
    if (key === 'Environment') { if (value === '') env = []; else { const words = systemdWords(value!, home, false); if (!words) return read(undefined, text, home); env.push(...words); } }
    else if (key === 'EnvironmentFile' && value !== '') unsure = `its environment comes from another file (${value})`;
    else if (/^(PassEnvironment|UnsetEnvironment)$/.test(key) && /AGENT_LINK_STATE|HOME/.test(value!)) unsure = `it changes its environment (${key})`;
    else if (key === 'WorkingDirectory' && value !== '') { const [w, more] = systemdWords(value!.replace(/^-/, ''), home, false) ?? []; folder = w && !w.open && !more ? w.text.replace(/^~$/, home) : undefined; }
    else if (/^(RootDirectory|RootImage|User|DynamicUser)$/.test(key)) unsure = `it runs in another place or as another user (${key})`;
    else if (/^Exec/.test(key) && value !== '') commands.push(value!.replace(/^[-@:+!|]+/, ''));
  }
  const args = commands.map(c => systemdWords(c, home, true)); if (args.includes(undefined)) return read(undefined, text, home);
  // Each command on its own, for the words of a shell; what one of them refers to counts for the unit. What it does not know matters only if it runs the daemon.
  const all = args.map(a => read({ args: a!, env, folder }, text, home)).filter(r => r !== null), some = all.find(r => !r.states) ?? all[0];
  if (!some) return null;
  return unsure ? { install: some.install, why: unsure } : some.states ? { ...some, states: all.flatMap(r => r.states!) } : some;
}

/** Every service of this user that starts agent-link's daemon, or may. */
export function services(): Service[] {
  const home = homedir(), all: Service[] = [], names = (dir: string) => { try { return readdirSync(dir); } catch { return []; } };
  /** Undefined: it is there and cannot be read. */
  const content = (path: string) => { try { return readFileSync(path); } catch { return undefined; } };
  const agents = join(home, 'Library', 'LaunchAgents');
  for (const name of names(agents).filter(n => n.endsWith('.plist'))) {
    const file = join(agents, name), raw = content(file); let text = raw?.toString('utf8') ?? name, label = basename(name, '.plist');
    if (raw?.toString('latin1', 0, 6) === 'bplist') try { text = execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { text = raw.toString('latin1'); } // Apple's binary form
    const reads = readLaunchd(text, home); if (!reads) continue;
    try { const said = plist(text).Label; if (typeof said === 'string' && said) label = said; } catch { /* its file name then */ }
    all.push({ file, label, ...reads, remove: [`launchctl bootout gui/$(id -u)/${word(label)}`, `rm ${word(file)}`] });
  }
  const config = process.env.XDG_CONFIG_HOME || join(home, '.config'), data = process.env.XDG_DATA_HOME || join(home, '.local', 'share');
  for (const dir of [join(config, 'systemd', 'user'), join(data, 'systemd', 'user')]) for (const label of new Set(names(dir).filter(n => /\.service(\.d)?$/.test(n)).map(n => n.replace(/\.d$/, '')))) {
    const main = join(dir, label), parts = names(`${main}.d`).filter(n => n.endsWith('.conf')).sort().map(n => join(`${main}.d`, n)), files = [...(existsSync(main) ? [main] : []), ...parts];
    const texts = files.map(f => content(f)?.toString('utf8')), reads = texts.includes(undefined) ? read(undefined, label, home) : readSystemd(texts as string[], home); if (!reads || !files.length) continue;
    all.push({ file: files[0]!, label, ...reads, remove: [`systemctl --user disable --now ${word(label)}`, ...files.map(f => `rm ${word(f)}`), 'systemctl --user daemon-reload'] });
  }
  return all;
}
/** Whether it starts the daemon on this state directory, as far as anybody can tell: not being able to counts as yes. */
export const startsHere = (s: Reads, state: string) => !s.states || s.states.some(at => samePath(at, state));
