import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { constants as os, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';
import { admittedFile, admittedRange, codexAdmitted, readAdmitted } from './admitted.js';
import { linkedArgs, planCodex } from './codex-args.js';
import { codexDaemonEnv, ownServerEnv, PROBE } from './codex-env.js';
import { serverVersion } from './codex-server.js';
import { configuration } from './config.js';
import { call } from './ipc.js';
import { stateDir, toolSocket } from './paths.js';

/** Why nothing was opened. Never followed by an unlinked session. */
class Refusal extends Error {}
const say = (text: string) => { process.stderr.write(`agent-link: ${text}\n`); };
const run = (file: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<{ code: number | null; out: string; err: string }> =>
  new Promise(done => execFile(file, args, { env, cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 << 20 }, (error, out, err) =>
    done({ code: error ? typeof error.code === 'number' ? error.code : null : 0, out, err: err || (error && typeof error.code !== 'number' ? String(error) : '') })));

/** The first `codex` on PATH that is Codex: it answers `--version` as Codex does. A shell function is invisible here, and a
 * script that leads back to `agent-link codex` ends at once (PROBE) and is skipped, so this cannot call itself. */
export async function findCodex(): Promise<{ bin: string; version: string }> {
  const passed: string[] = [];
  for (const dir of new Set((process.env.PATH ?? '').split(':').map(d => resolve(d || '.')))) {
    const bin = join(dir, 'codex');
    try { if (!statSync(bin).isFile()) continue; accessSync(bin, constants.X_OK); } catch { continue; }
    const { out, err } = await run(bin, ['--version'], { ...process.env, [PROBE]: '1' });
    const version = /^codex-cli (\d+\.\d+\.\d+\S*)$/m.exec(out)?.[1];
    if (version) return { bin, version };
    passed.push(`${bin}: ${err.trim().split('\n')[0] || 'did not answer --version as Codex does'}`);
  }
  throw new Refusal(`Codex was not found on PATH.${passed.length ? ` Passed over:\n  ${passed.join('\n  ')}` : ' Install it, then try again.'}`);
}

/** The shell's name for the current folder ($PWD, symlinks kept) when it is this folder: Codex trusts folders by path. */
function folder(): string {
  const here = process.cwd(), named = process.env.PWD;
  try { const a = statSync(here), b = statSync(named ?? ''); if (isAbsolute(named!) && a.dev === b.dev && a.ino === b.ino) return named!; } catch { /* unset or gone */ }
  return here;
}

/** Codex in place of this process: same terminal, same pid, its own signals, job control and exit status. */
function become(bin: string, args: string[]): Promise<number> {
  const replace = (process as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve;
  if (replace) {
    process.removeAllListeners('warning'); // Node calls execve experimental, on Codex's screen
    replace.call(process, bin, [bin, ...args], process.env);
  }
  // Node before 22.15 cannot do that: wait for Codex instead, and leave the terminal's signals to it.
  const child = spawn(bin, args, { stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGQUIT'] as const) process.on(signal, () => {});
  for (const signal of ['SIGTERM', 'SIGHUP'] as const) process.on(signal, () => child.kill(signal));
  return new Promise((done, fail) => {
    child.once('error', fail);
    child.once('exit', (code, signal) => done(code ?? 128 + (signal ? os.signals[signal] : 0)));
  });
}

/** Which app-server to use. An entry for agent-link in Codex's own configuration is what Codex's background server needs and
 * an owned one does not, so an install that has it was set up for the former and stays with it. `codex.server` decides otherwise. */
async function managed(bin: string): Promise<boolean> {
  const { codex } = await configuration(stateDir());
  if (codex === false) throw new Refusal(`Codex is turned off in ${join(stateDir(), 'config.json')}`);
  if (codex?.server !== undefined && !['own', 'managed'].includes(codex.server)) throw new Refusal(`codex.server in ${join(stateDir(), 'config.json')} must be "own" or "managed"`);
  if (codex?.server) return codex.server === 'managed';
  if (codex?.backend) return true;
  const { code, err } = await run(bin, ['mcp', 'get', 'agent-link', '--json'], process.env, homedir());
  if (code === 0) return true;
  if (/No MCP server named/.test(err)) return false;
  throw new Refusal(`Codex could not read its configuration:\n${err.trim()}`);
}

async function link(bin: string, version: string): Promise<string> {
  const admitted = readAdmitted(admittedFile(stateDir()));
  /** A version that could not join would open an unlinked session, so it is refused first. */
  const tested = (v: string | undefined) => { if (!codexAdmitted(v, admitted)) throw new Refusal(`Codex ${v ?? 'of an unknown version'} is not one this agent-link was tested with (${admittedRange(admitted)}), so it could not join. Update agent-link, or run codex to work without it`); };
  const own = !await managed(bin), { codex } = await configuration(stateDir()), backend = codex ? codex.backend : undefined;
  if (own) tested(version);
  else if (backend) {
    let server; try { server = await serverVersion(backend); } catch (error) { throw new Refusal(`the Codex app-server in config.json (codex.backend, ${backend}) does not answer: ${error instanceof Error ? error.message : String(error)}`); }
    tested(server);
  } else {
    const started = await run(bin, ['app-server', 'daemon', 'start'], codexDaemonEnv());
    if (started.code !== 0) throw new Refusal(`'codex app-server daemon start' failed:\n${(started.err || started.out).trim()}`);
    // The background server can be another version than this program; it is the one that has to be known, and to answer.
    const socket = /"socketPath":("(?:[^"\\]|\\.)*")/.exec(started.out)?.[1], at = socket ? JSON.parse(socket) : join(homedir(), '.codex', 'app-server-control', 'app-server-control.sock');
    let server; try { server = await serverVersion(at); } catch (error) { throw new Refusal(`Codex's background server (${at}) does not answer: ${error instanceof Error ? error.message : String(error)}`); }
    tested(server);
  }
  // A process of its own starts the daemon and ends. This one becomes Codex, which would be left as the daemon's parent and
  // never collect it: a daemon that had died would look alive for as long as that Codex ran.
  const ensured = await run(process.execPath, [fileURLToPath(new URL('./cli.js', import.meta.url)), 'ensure'], process.env);
  const proxy = ensured.out.trim();
  if (ensured.code !== 0 || !isAbsolute(proxy)) throw new Refusal(ensured.err.trim().replace(/^(\w*Error): /, '') || 'the agent-link daemon did not start');
  if (!own) return proxy;
  const request = { method: 'codex.serve', bin, version, home: resolve(process.env.CODEX_HOME || join(homedir(), '.codex')), env: ownServerEnv() };
  if (Buffer.byteLength(JSON.stringify(request)) > 120 * 1024) throw new Refusal('the environment of this shell is too large to pass on (over 120 KB)');
  try { return (await call(toolSocket(), request, 30_000)).proxy; }
  catch (error) {
    if ((error as { code?: string }).code === 'UNKNOWN_METHOD')
      throw new Refusal('the running agent-link daemon is older than this command. When no linked session is working, run agent-link stop and try again');
    throw error;
  }
}

/** `agent-link codex [args...]`: resolves to an exit status, unless Codex takes this process over. */
export async function codexCommand(args: string[]): Promise<number> {
  if (process.env[PROBE]) { say('this codex leads back to agent-link'); return 97; }
  try {
    const plan = planCodex(args), { bin, version } = await findCodex();
    if (plan.kind === 'unlinked') say(`running Codex as typed, not linked to agent-link (${plan.because}).`);
    if (plan.kind !== 'linked') return await become(bin, args);
    // Codex drops -p without a word when its server is another process, and with it any stricter setting in the profile.
    if (plan.profile !== undefined) throw new Refusal(`Codex does not apply a profile (-p ${plan.profile}) to a linked session. Give its settings as options instead (-m, -s, -a, -c key=value), or run codex -p ${plan.profile} to work without agent-link`);
    const proxy = await link(bin, version);
    return await become(bin, linkedArgs(args, plan, proxy, folder()));
  } catch (error) {
    say(`${error instanceof Refusal ? '' : 'could not link this session: '}${error instanceof Error ? error.message : String(error)}\nagent-link: Codex was not opened.`);
    return 1;
  }
}
