// What `agent-link setup` made on this computer, and the only code that makes, changes or removes it. One rule: a thing is changed or
// removed only if the manifest says that setup wrote it and it is still exactly what setup wrote. Anything else is left alone, and said so.
// Each look and the change that follows it happen in one step of this program. Only a program of the same user that changes the
// file within that instant is not excluded.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { observe, readStart } from './identity.js';
import { tomlKeys, type Key } from './toml.js';

/** One thing that setup made. `directory`: a folder that was missing. `file`: a whole file. `link`: a symbolic link. `block`: a part of a
 * file of the user's, with the copies that were made of that file before each change (`made`: setup made the file too).
 * `before`: while a change is under way, what was there until then. */
export type Entry =
  | { kind: 'directory'; path: string }
  | { kind: 'file'; path: string; text: string; before?: string }
  | { kind: 'link'; path: string; text: string; before?: string }
  | { kind: 'block'; path: string; text: string; before?: string; made: boolean; backups: { path: string; sha256: string }[] };
/** `<state>/setup.json`. `version` and `root`: the package that setup ran from last. */
export type Manifest = { format: 1; version: string; root: string; entries: Entry[] };
/** `ours`: as setup wrote it. `gone`: there is nothing at that place. `changed`: something else is there. */
export type Look = 'ours' | 'gone' | 'changed';

export const manifestFile = (state: string) => join(state, 'setup.json');
export const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const there = (path: string) => lstatSync(path, { throwIfNoEntry: false });
const times = (text: string, part: string) => text.split(part).length - 1;
/** Text that is written back exactly as it was read. */
export function textOf(path: string): string {
  const raw = readFileSync(path), text = raw.toString('utf8');
  if (!Buffer.from(text).equals(raw)) throw new Error(`${path} is not UTF-8 text`);
  return text;
}

/** What setup made, or null if it has not run for this state directory. Reads one file and changes nothing. */
export function readManifest(state: string): Manifest | null {
  const path = manifestFile(state), file = there(path);
  if (!file) return null;
  const bad = (why: string) => new Error(`${path} ${why}; nothing was changed`);
  if (!file.isFile() || file.uid !== process.getuid?.()) throw bad('is not a file of yours');
  let m: any; try { m = JSON.parse(textOf(path)); } catch { throw bad('is not the record that agent-link setup writes'); }
  if (Number.isInteger(m?.format) && m.format > 1) throw bad('was written by a newer agent-link: use that one');
  const text = (v: unknown) => typeof v === 'string' && v !== '', at = (v: unknown) => typeof v === 'string' && isAbsolute(v);
  if (m?.format !== 1 || !text(m.version) || !at(m.root) || !Array.isArray(m.entries) || !m.entries.every((e: any) => at(e?.path) && (e.kind === 'directory' ||
    ['file', 'link', 'block'].includes(e.kind) && text(e.text) && (e.before === undefined || text(e.before)) &&
    (e.kind !== 'block' || typeof e.made === 'boolean' && Array.isArray(e.backups) && e.backups.every((b: any) => at(b?.path) && text(b.sha256)))))) throw bad('is not the record that agent-link setup writes');
  // A change that was cut short: what is on disk says whether it was made.
  for (const e of m.entries) if (e.before !== undefined) for (const was of [e.text, e.before]) if (look({ ...e, text: was, before: undefined }) === 'ours') { e.text = was; delete e.before; break; }
  return m;
}

const ofEntry = (k: Key) => k.path[0] === 'mcp_servers' && k.path[1] === 'agent-link';
/** Whether a text of Codex's configuration has anything of an entry named agent-link. One that cannot be read may have. */
const mentions = (text: string) => { try { return tomlKeys(text).some(ofEntry); } catch { return true; } };
/** Why a block cannot be added at the end of this text, if so. */
export function closedTo(text: string): string | undefined {
  let keys; try { keys = tomlKeys(text); } catch (error) { return (error as Error).message; }
  if (keys.some(ofEntry)) return 'it has an agent-link entry already';
  if (keys.some(k => !k.opens && !k.under.length && k.path[0] === 'mcp_servers')) return 'it writes its mcp_servers without a table, and to that no block can be added';
  return undefined;
}
/** Whether a block in a configuration is the entry there, and not an example inside a string; and (`out`) whether the rest is still one that Codex reads
 * without it: no other setting of the entry, and no line that belongs to the block's last table. */
function stands(text: string, block: string, out: boolean): boolean {
  const from = text.indexOf(block), end = from + block.length;
  let keys; try { keys = tomlKeys(text); } catch { return false; }
  if (!keys.some(k => k.opens && ofEntry(k) && k.at >= from && k.at < end)) return false;
  return !out || !keys.some(k => ofEntry(k) && (k.at < from || k.at >= end)) && keys.find(k => k.at >= end)?.opens !== false;
}

/** What is at an entry's place now, against what setup wrote. `out`: whether it can go. For a block that asks more: with a setting of agent-link's
 * entry beside it (Codex writes one for a tool that you always allow), or a line of its last table after it, the rest would not be a
 * configuration that Codex reads. */
export function look(e: Entry, out = false): Look {
  const now = there(e.path);
  if (!now) return 'gone';
  const written = [e.kind === 'directory' ? '' : e.text, e.kind === 'directory' ? undefined : e.before];
  if (e.kind === 'directory') return now.isDirectory() ? 'ours' : 'changed';
  if (e.kind === 'link') return now.isSymbolicLink() && written.includes(readlinkSync(e.path)) ? 'ours' : 'changed';
  if (e.kind === 'file') { try { return now.isFile() && written.includes(textOf(e.path)) ? 'ours' : 'changed'; } catch { return 'changed'; } }
  let text; try { text = textOf(e.path); } catch { return 'changed'; }
  if (written.reduce((n, w) => n + (w ? times(text, w) : 0), 0) === 1 && stands(text, written.find(w => w && text.includes(w))!, out)) return 'ours';
  return text.includes(BEGIN) || mentions(text) ? 'changed' : 'gone';
}
/** The first line of a block. There is no last one: Codex puts what it adds later before a comment at the end of the file, so inside the block. */
export const BEGIN = '# agent-link setup made this entry';

/** Puts a new file in place whole. It never replaces one. */
function place(path: string, text: string, mode: number) {
  const temporary = join(dirname(path), `.agent-link-${randomBytes(6).toString('hex')}`);
  writeFileSync(temporary, text, { flag: 'wx', mode });
  try { linkSync(temporary, path); } finally { unlinkSync(temporary); }
}
/** Replaces a file whole, if `same` still says that it is the one to replace. Its permissions stay. */
function replace(path: string, text: string, same: () => boolean) {
  const temporary = join(dirname(path), `.agent-link-${randomBytes(6).toString('hex')}`), mode = statSync(path).mode & 0o7777;
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
  try {
    chmodSync(temporary, mode);
    if (!same()) throw new Error(`${path} was changed just now; run the command again`);
    renameSync(temporary, path);
  } catch (error) { unlinkSync(temporary); throw error; }
}

/** The manifest of one state directory, and the changes that it proves. Every change is on record before it is made. */
export class Owned {
  readonly manifest: Manifest;
  private saved: string | undefined;
  constructor(readonly state: string, version: string, root: string) {
    const old = readManifest(state);
    this.saved = old ? readFileSync(manifestFile(state), 'utf8') : undefined;
    this.manifest = { ...(old ?? { entries: [] }), format: 1, version, root };
  }
  get entries() { return this.manifest.entries; }
  save() {
    const path = manifestFile(this.state), text = JSON.stringify(this.manifest, null, 2) + '\n';
    if (text === this.saved) return;
    if (this.saved === undefined) place(path, text, 0o600);
    else replace(path, text, () => readFileSync(path, 'utf8') === this.saved);
    this.saved = text;
  }
  private drop(e: Entry) { this.manifest.entries = this.entries.filter(x => x !== e); this.save(); }
  /** Makes something new. If something is at that place by now, it stays, and this fails. */
  make(e: Entry & { kind: 'directory' | 'file' | 'link' }) {
    this.entries.push(e); this.save();
    try {
      if (e.kind === 'directory') mkdirSync(e.path);
      else if (e.kind === 'link') symlinkSync(e.text, e.path);
      else place(e.path, e.text, 0o600);
    } catch (error) { this.drop(e); throw error; }
  }
  /** Changes a file or a link that is still ours. */
  update(e: Entry & { kind: 'file' | 'link' }, text: string) {
    if (look(e) !== 'ours') throw new Error(`${e.path} was changed just now; run the command again`);
    e.before = e.kind === 'link' ? readlinkSync(e.path) : textOf(e.path); e.text = text; this.save();
    if (e.kind === 'file') replace(e.path, text, () => look(e) === 'ours');
    else {
      const temporary = join(dirname(e.path), `.agent-link-${randomBytes(6).toString('hex')}`);
      symlinkSync(text, temporary);
      try { if (look(e) !== 'ours') throw new Error(`${e.path} was changed just now; run the command again`); renameSync(temporary, e.path); } catch (error) { unlinkSync(temporary); throw error; }
    }
    delete e.before; this.save();
  }
  /** Adds a block at the end of a file of the user's, or exchanges ours in it for another. The file is copied into the state directory first. Returns
   * what puts the file back as it was, if nobody wrote in it since; it says whether it did. */
  block(path: string, text: string): () => boolean {
    let e = this.entries.find((x): x is Entry & { kind: 'block' } => x.kind === 'block' && x.path === path);
    if (e && look(e) === 'changed') throw new Error(`${path} was changed just now; run the command again`);
    if (e && look(e) === 'gone') { this.drop(e); e = undefined; }
    if (!there(path)) {
      const made: Entry = { kind: 'block', path, text, made: true, backups: [] }; this.entries.push(made); this.save();
      try { place(path, text, 0o600); } catch (error) { this.drop(made); throw error; }
      return () => { if (!there(path)?.isFile() || textOf(path) !== text) return false; unlinkSync(path); this.drop(made); return true; };
    }
    const real = realpathSync(path), was = textOf(path), same = () => textOf(real) === was; // through a link: the user's file may be kept elsewhere
    const closed = e ? undefined : closedTo(was); if (closed) throw new Error(`nothing was added to ${path}: ${closed}`);
    const copy = join(this.state, `${basename(path)}.before-setup-${randomBytes(4).toString('hex')}`), backup = { path: copy, sha256: hash(Buffer.from(was)) };
    // The line ends in front of the block belong to it, so that taking it out restores the file exactly.
    const old = e && (e.before && was.includes(e.before) ? e.before : e.text), full = (old !== undefined ? /^\n*/.exec(old)![0] : was === '' ? '' : was.endsWith('\n') ? '\n' : '\n\n') + text;
    const next = old !== undefined ? was.replace(old, () => full) : was + full;
    if (e) { e.before = old; e.text = full; e.backups.push(backup); }
    else { e = { kind: 'block', path, text: full, made: false, backups: [backup] }; this.entries.push(e); }
    const entry = e, back = () => {
      if (there(copy)?.isFile() && textOf(copy) === was) unlinkSync(copy);
      entry.backups.pop(); if (old === undefined) this.drop(entry); else { entry.text = old; delete entry.before; this.save(); }
    };
    this.save();
    try { place(copy, was, 0o600); replace(real, next, same); } catch (error) { back(); throw error; }
    delete e.before; this.save();
    return () => { if (!there(real)?.isFile() || textOf(real) !== next) return false; replace(real, was, () => textOf(real) === next); back(); return true; };
  }
  /** Removes what an entry made, if it is still ours, and its line in the manifest. Returns what was found; `changed` stays on record. A folder goes
   * only when it is empty. Otherwise (`changed`) it is the user's from now on. `copies`: the copies of the user's file that may go with a block. */
  remove(e: Entry, copies: string[] = []): Look {
    let found = look(e, true);
    if (found === 'changed' && e.kind !== 'directory') return found;
    if (found === 'ours') {
      if (e.kind === 'directory') { try { rmdirSync(e.path); } catch { found = 'changed'; } }
      else if (e.kind !== 'block') unlinkSync(e.path);
      else {
        const real = realpathSync(e.path), was = textOf(real), [before, after] = was.split(e.before && was.includes(e.before) ? e.before : e.text) as [string, string];
        // What was written after the block must not end up on the last line before it.
        const rest = before + (before === '' || after === '' || before.endsWith('\n') || /^\r?\n/.test(after) ? '' : '\n') + after;
        if (e.made && rest === '' && there(e.path)!.isFile()) unlinkSync(e.path);
        else replace(real, rest, () => textOf(real) === was);
      }
    }
    // The copies held the user's file as it was; it is that again, but for what the user did. Only those go that the plan named.
    if (found === 'ours') for (const c of copiesOf(e)) if (!c.changed && copies.includes(c.path)) unlinkSync(c.path);
    this.drop(e); return found;
  }
  /** The manifest itself, once it holds nothing. */
  close() {
    const path = manifestFile(this.state);
    if (!this.entries.length && this.saved !== undefined && there(path)?.isFile() && readFileSync(path, 'utf8') === this.saved) { unlinkSync(path); this.saved = undefined; }
  }
}

/** The copies of the user's file that are there. `changed`: not as setup made it, or it cannot be read to see that. */
export const copiesOf = (e: Entry) => e.kind !== 'block' ? [] : e.backups.filter(b => there(b.path)).map(b => {
  let same = false; try { same = there(b.path)!.isFile() && hash(readFileSync(b.path)) === b.sha256; } catch { /* unreadable */ }
  return { path: b.path, changed: !same };
});

/** One setup or uninstall at a time in a state directory. The holder is named by process and start time; one that is gone does not count. */
export function holdSetup(state: string): () => void {
  const path = join(state, 'setup.lock'), mine = JSON.stringify({ pid: process.pid, start: readStart(process.pid) ?? null });
  const old = there(path)?.isFile() ? readFileSync(path, 'utf8') : undefined;
  if (old !== undefined) {
    let who; try { who = JSON.parse(old); } catch { /* cut short */ }
    if (!who || !['absent', 'different'].includes(observe(who))) throw new Error(`another agent-link setup or uninstall is running (${path}). If none is, remove that file`);
    if (readFileSync(path, 'utf8') === old) unlinkSync(path);
  }
  try { place(path, mine, 0o600); } catch (error) { throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? new Error(`another agent-link setup or uninstall is running (${path}). If none is, remove that file`) : error; }
  return () => { if (there(path)?.isFile() && readFileSync(path, 'utf8') === mine) unlinkSync(path); };
}
