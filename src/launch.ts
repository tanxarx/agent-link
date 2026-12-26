import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { constants as os, homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';
import { admittedFile, codexAdmitted, readAdmitted } from './admitted.js';
import { linkedArgs, planCodex } from './codex-args.js';
import { codexDaemonEnv, ownServerEnv, PROBE } from './codex-env.js';
import { programVersion, serverVersion } from './app-server.js';
import { codexRefusal } from './compatibility.js';
import { configuration } from './config.js';
import { call, checkSocketLength } from './ipc.js';
import { codexHome, stateDir, toolSocket } from './paths.js';

/** Why nothing was opened. Never followed by an unlinked session. */
class Refusal extends Error {}
const say = (text: string) => { process.stderr.write(`agent-link: ${text}\n`); };
const run = (file: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string): Promise<{ code: number | null; out: string; err: string }> =>
  new Promise(done => execFile(file, args, { env, cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 16 << 20 }, (error, out, err) =>
    done({ code: error ? typeof error.code === 'number' ? error.code : null : 0, out, err: err || (error && typeof error.code !== 'number' ? String(error) : '') })));

/** The first `codex` on PATH that is Codex: it answers `--version` as Codex does. A shell function is invisible here, and a
 * script that leads back to `agent-link codex` ends at once (PROBE) and is skipped, so this cannot call itself. */
export async function findCodex(): Promise<{ bin: string; version: string }> {
  const { found, passed } = await firstOnPath('codex', bin => programVersion(bin, process.env));
  if (found) return found;
  throw new Refusal(`Codex was not found on PATH.${passed.length ? ` Passed over:\n  ${passed.join('\n  ')}` : ' Install it, then try again.'}`);
}
/** The first program of that name on PATH that says its version as `ask` expects it, and what was passed over before it. */
export async function firstOnPath(name: string, ask: (bin: string) => Promise<{ version?: string; said: string }>): Promise<{ found?: { bin: string; version: string }; passed: string[] }> {
  const passed: string[] = [];
  for (const dir of new Set((process.env.PATH ?? '').split(':').map(d => resolve(d || '.')))) {
    const bin = join(dir, name);
    try { if (!statSync(bin).isFile()) continue; accessSync(bin, constants.X_OK); } catch { continue; }
    const { version, said } = await ask(bin);
    if (version) return { found: { bin, version }, passed };
    passed.push(`${bin}: ${said.split('\n')[0] || `did not answer --version as ${name === 'codex' ? 'Codex' : 'Claude Code'} does`}`);
  }
  return { passed };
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

/** Which app-server `agent-link codex` uses, and what decided it. `own`: one that agent-link starts. `managed`: Codex's own
 * background server, or `backend`. An entry for agent-link in Codex's configuration is what the background server needs and an
 * owned one does not, so an install that has it was set up for the former and stays with it. Changes nothing. */
export type ServerChoice = { server: 'own' | 'managed'; because: 'codex.server' | 'codex.backend' | 'entry' | 'no entry'; backend?: string };
export async function chooseServer(bin: string): Promise<ServerChoice> {
  const file = join(stateDir(), 'config.json'), { codex } = await configuration(stateDir());
  if (codex === false) throw new Refusal(`Codex is turned off in ${file}`);
  if (codex?.server !== undefined && !['own', 'managed'].includes(codex.server)) throw new Refusal(`codex.server in ${file} must be "own" or "managed"`);
  const backend = codex?.backend ? { backend: codex.backend } : {};
  if (codex?.server === 'own') return { server: 'own', because: 'codex.server' };
  if (codex?.server) return { server: 'managed', because: 'codex.server', ...backend };
  if (codex?.backend) return { server: 'managed', because: 'codex.backend', ...backend };
  const { code, err } = await run(bin, ['mcp', 'get', 'agent-link', '--json'], process.env, homedir());
  if (code === 0) return { server: 'managed', because: 'entry' };
  if (/No MCP server named/.test(err)) return { server: 'own', because: 'no entry' };
  throw new Refusal(`Codex could not read its configuration:\n${err.trim()}`);
}

/** The Codex home in full, links resolved: it says whose account a server is for. */
const realCodexHome = () => { const home = codexHome(); try { return realpathSync(home); } catch { return home; } };
/** Two names of one file. */
const same = (a: string, b: string) => { try { const x = statSync(a), y = statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return resolve(a) === resolve(b); } };

async function link(bin: string, version: string): Promise<string> {
  const admitted = readAdmitted(admittedFile(stateDir()));
  /** A version that could not join would open an unlinked session, so it is refused first. */
  const tested = (v: string | undefined) => { if (!codexAdmitted(v, admitted)) throw new Refusal(`${codexRefusal(v, admitted).reason}\nagent-link: To open this Codex without agent-link, run codex.`); };
  const { server: kind, backend } = await chooseServer(bin), own = kind === 'own';
  let background: string | undefined;
  if (own) tested(version);
  else if (!backend) {
    const started = await run(bin, ['app-server', 'daemon', 'start'], codexDaemonEnv());
    if (started.code !== 0) throw new Refusal(`'codex app-server daemon start' failed:\n${(started.err || started.out).trim()}`);
    const path = /"socketPath":("(?:[^"\\]|\\.)*")/.exec(started.out)?.[1];
    background = path && JSON.parse(path);
  }
  // A process of its own starts the daemon and ends. This one becomes Codex, which would be left as the daemon's parent and
  // never collect it: a daemon that had died would look alive for as long as that Codex ran.
  const ensured = await run(process.execPath, [fileURLToPath(new URL('./cli.js', import.meta.url)), 'ensure', '--daemon-only'], process.env);
  let proxy = ensured.out.trim(), behind = 'its own Codex server';
  if (ensured.code !== 0 || !isAbsolute(proxy)) throw new Refusal(ensured.err.trim().replace(/^(\w*Error): /, '') || 'the agent-link daemon did not start');
  if (own) {
    const request = { method: 'codex.serve', bin, version, home: realCodexHome(), env: ownServerEnv(), pid: process.pid };
    if (Buffer.byteLength(JSON.stringify(request)) > 120 * 1024) throw new Refusal('the environment of this shell is too large to pass on (over 120 KB)');
    try { proxy = (await call(toolSocket(), request, 30_000)).proxy; }
    catch (error) {
      if ((error as { code?: string }).code === 'UNKNOWN_METHOD')
        throw new Refusal('the running agent-link daemon is older than this command. Close linked Codex sessions, stop it with agent-link stop --force (or restart it through launchd, if that runs it) and try again');
      throw error;
    }
  } else {
    const used: string = (await call(toolSocket(), { method: 'status' })).codex_backend; behind = used;
    try { checkSocketLength(used); } catch (error) { throw new Refusal(`the Codex server cannot be reached: ${(error as Error).message.replace(/;[^;]*$/, '')}`); }
    // The daemon reads config.json when it starts, so it may still be in front of another server than the one set now.
    const file = join(stateDir(), 'config.json'), again = `The daemon reads ${file} when it starts: close linked sessions, run agent-link stop, and try again`;
    if (backend && !same(backend, used)) throw new Refusal(`${file} now names the Codex server ${backend} (codex.backend), but the running agent-link daemon still uses ${used}. ${again}`);
    if (background && !same(background, used)) throw new Refusal(`Codex's background server here is ${background}, but the running agent-link daemon uses ${used}, which may be another account. ${again}, or set codex.server to "own"`);
  }
  // The whole way, as the TUI will take it: through the proxy to the server that is really behind it.
  let server; try { server = await serverVersion(proxy); }
  catch (error) { throw new Refusal(`the Codex app-server behind agent-link (${behind}) does not answer: ${error instanceof Error ? error.message : String(error)}`); }
  tested(server);
  return proxy;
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
