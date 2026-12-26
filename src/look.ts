// How `agent-link doctor` looks at things. This is the only module of doctor that opens a file, a socket or a program, and everything here
// only reads: no writing function is imported, the daemon is asked by a fixed list of methods that change nothing, and the programs are
// asked for their version and their configuration.
import { lstatSync, openSync, closeSync, readSync, fstatSync, readdirSync, realpathSync, statSync, constants } from 'node:fs';
import { homedir, release, tmpdir, userInfo } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { admittedFile, readAdmitted } from './admitted.js';
import { serverVersion } from './app-server.js';
import { PROBE } from './codex-env.js';
import { observe, readStat } from './identity.js';
import { call, checkSocketLength } from './ipc.js';
import { chooseServer, findCodex, type ServerChoice } from './launch.js';
import { alive, executable, run } from './procs.js';
import { ownBuild } from './version.js';

const METHODS = ['hello', 'status', 'endpoints', 'candidates', 'messages', 'daemon.usage'] as const;
const LIMIT = 4 << 20;
const uid = process.getuid?.();
const user = () => { try { return userInfo().username; } catch { return ''; } };

export const system = () => ({ platform: process.platform as string, release: release(), arch: process.arch as string, node: process.version, home: homedir(), user: user(), uid, tmp: tmpdir(), env: process.env });
/** The end of a regular file, at most `max` bytes. Undefined when there is none. Never waits (a pipe, a device). */
export function text(file: string, max = LIMIT): string | undefined {
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK); } catch (e) { if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return; throw e; }
  try {
    const s = fstatSync(fd); if (!s.isFile()) throw new Error('not a regular file');
    const size = Math.min(s.size, max), buffer = Buffer.alloc(size);
    return buffer.subarray(0, readSync(fd, buffer, 0, size, s.size - size)).toString('utf8');
  } finally { closeSync(fd); }
}
/** The first line of a file, when it is a JSON object. */
export function first(file: string): any | undefined {
  try { const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK); try { const b = Buffer.alloc(1024), v = JSON.parse(b.subarray(0, readSync(fd, b, 0, 1024, 0)).toString('utf8').split('\n')[0]); return v && typeof v === 'object' ? v : undefined; } finally { closeSync(fd); } } catch { return; }
}
export const size = (file: string): number => { try { return statSync(file).size; } catch { return 0; } };
/** The lines in the first `bytes` of a file. `cut`: only the first 64 MiB were read. A line that goes on after them is marked, so it is not taken for a whole one. */
export function head(file: string, bytes: number): { lines: string[]; cut: boolean } {
  const none = { lines: [], cut: false }; let fd: number; try { fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK); } catch { return none; }
  try {
    const s = fstatSync(fd); if (!s.isFile()) return none;
    const want = Math.min(s.size, bytes), buffer = Buffer.alloc(Math.min(want, 64 << 20)), text = buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)).toString('utf8');
    return { lines: (text.endsWith('\n') || buffer.length === s.size ? text : `${text}…`).split('\n'), cut: buffer.length < want };
  } finally { closeSync(fd); }
}
/** A JSON object; `error` when the file is there and is not one. */
export function json(file: string): { value?: any; error?: true } {
  try {
    const t = text(file); if (t === undefined) return {};
    const value = JSON.parse(t); return value && typeof value === 'object' && !Array.isArray(value) ? { value } : { error: true };
  } catch { return { error: true }; }
}
/** Whether there is a file that can be read. */
export const readable = (file: string): boolean => { try { return text(file, 1) !== undefined; } catch { return false; } };
export const admitted = (state: string) => readAdmitted(admittedFile(state));
/** What this agent-link was built from. */
export const build = ownBuild;
/** Undefined when a folder is there and cannot be read. */
export const list = (dir: string): string[] | undefined => { try { return readdirSync(dir); } catch (e) { return ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '') ? [] : undefined; } };
export const names = (dir: string): string[] => list(dir) ?? [];
export function folder(dir: string): { directory: boolean; mine: boolean; private: boolean } | undefined {
  try { const s = lstatSync(dir); return { directory: s.isDirectory(), mine: s.uid === uid, private: !(s.mode & 0o077) }; } catch { return; }
}
/** Two names of one file, as the system resolves them (`x/..` leaves the folder that a link x leads to). */
export const same = (a: string, b: string): boolean => { try { const x = statSync(a), y = statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; } };
export const real = (file: string): string => { try { return realpathSync(file); } catch { return file; } };
/** Every program of that name on PATH, in order. Runs none. */
export const programs = (name: string): string[] => [...new Set((process.env.PATH ?? '').split(':').filter(d => d.startsWith('/')).map(d => join(d, name)))].filter(executable);
export const live = (pid: number): boolean => alive(pid);
export { observe };

export type Answer<T = any> = { value: T; error?: undefined } | { value?: undefined; error: { code?: string; message: string } };
const answer = async <T>(what: Promise<T>): Promise<Answer<T>> => what.then(value => ({ value }), error => ({ error: { code: error?.code, message: error instanceof Error ? error.message : String(error) } }));
export const ask = (socket: string, method: typeof METHODS[number], args: { include_left?: boolean; after_seq?: number; limit?: number } = {}): Promise<Answer> =>
  METHODS.includes(method) ? answer(call(socket, { ...args, method })) : Promise.reject(new Error('doctor does not ask that'));
/** The release of a Codex server, by the same question and limit as everywhere. */
export const server = (socket: string): Promise<Answer<string | undefined>> => answer((async () => { checkSocketLength(socket); return serverVersion(socket); })());
export const codex = (): Promise<Answer<{ bin: string; version: string }>> => answer(findCodex());
export const choice = (bin: string): Promise<Answer<ServerChoice>> => answer(chooseServer(bin));
/** agent-link's entry in Codex's configuration, as that Codex reads it. */
export async function entry(bin: string): Promise<any | undefined> {
  const r = await run(bin, ['mcp', 'get', 'agent-link', '--json'], 20_000, { ...process.env, [PROBE]: '1' });
  try { return r.code === 0 ? JSON.parse(r.stdout) : undefined; } catch { return; }
}
/** This user's processes that have a terminal, by command line (words split at spaces on macOS, where `ps` does not say more). Undefined when the list cannot be had. */
export function terminals(): { pid: number; parent: number; words: string[] }[] | undefined {
  try {
    if (process.platform === 'linux') return list('/proc')?.filter(f => /^\d+$/.test(f)).flatMap(f => {
      try {
        if (lstatSync(`/proc/${f}`).uid !== uid || !Number(procFile(f, 'stat').replace(/^.*\) /s, '').split(' ')[4])) return [];
        return [{ pid: Number(f), parent: readStat(Number(f))?.parent ?? 0, words: procFile(f, 'cmdline').split('\0').slice(0, -1) }];
      } catch { return []; }
    });
    return execFileSync('/bin/ps', ['-U', String(uid), '-ww', '-o', 'pid=,ppid=,tty=,command='], { encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').flatMap(line => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      return m && !m[3].startsWith('?') ? [{ pid: Number(m[1]), parent: Number(m[2]), words: m[4].split(/\s+/) }] : [];
    });
  } catch { return; }
}
/** /proc files say that they are empty. */
function procFile(pid: string, file: string): string {
  const fd = openSync(`/proc/${pid}/${file}`, 'r');
  try { const b = Buffer.alloc(128 * 1024); return b.subarray(0, readSync(fd, b, 0, b.length, null)).toString('utf8'); } finally { closeSync(fd); }
}
