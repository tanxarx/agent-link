// `agent-link setup`: look, show a plan, and after a yes change as little as possible (docs/setup.md). What is already there is
// never replaced; src/owned.ts holds the only code that changes anything.
import { accessSync, constants, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { admittedFile, codexAdmitted, compareVersions, FIRST_CLAUDE, readAdmitted } from './admitted.js';
import { codexRefusal } from './compatibility.js';
import type { Configuration } from './config.js';
import { checkServerSockets } from './codex-server.js';
import { codexEntry, codexSkills, daemons, findClaude, otherCommands, samePath, shellLaunchers, skillAt, word } from './found.js';
import { readStart } from './identity.js';
import { codexServerName, toml } from './install.js';
import { checkSocketPath } from './ipc.js';
import { findCodex } from './launch.js';
import { services, startsHere } from './services.js';
import { BEGIN, holdSetup, look, manifestFile, Owned, readManifest, textOf, closedTo, type Entry, type Manifest } from './owned.js';
import { claudeConfigDir, codexHome, stateDir, toolSocket } from './paths.js';
import { describeVersion, version } from './version.js';

export const packageRoot = () => fileURLToPath(new URL('../', import.meta.url)).replace(/\/$/, '');
/** Some of it comes from other files and programs, so no control characters. The home is `~`, but not in quotes, where a shell would not expand it. */
const plain = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '?').replaceAll(`${homedir()}/`, (all, at: number) => at === 0 || /[\s(]/.test(text[at - 1]!) ? '~/' : all);
export const print = (text: string) => { process.stdout.write(plain(text) + '\n'); };
export const list = (title: string, lines: string[]) => { if (lines.length) print(`\n${title}\n${lines.map(l => `  - ${l.replace(/\n/g, '\n    ')}`).join('\n')}`); };
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Asks on the terminal. Without one there is no yes. */
export async function confirmed(yes: boolean, question: string): Promise<boolean> {
  if (yes) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY) { print('\nNothing was changed: this is not a terminal that can answer. To apply this plan, add --yes.'); return false; }
  const ask = createInterface({ input: process.stdin, output: process.stdout }), stop = new AbortController();
  ask.once('close', () => stop.abort());
  const answer = await ask.question(`\n${question} [y/N] `, { signal: stop.signal }).catch(() => ''); ask.close();
  if (/^\s*y(es)?\s*$/i.test(answer)) return true;
  print('Nothing was changed.'); return false;
}
export function options<K extends string>(args: string[], known: readonly K[], usage: string): Set<K> {
  for (const a of args) if (!(known as readonly string[]).includes(a)) throw new Error(`unknown option: ${a}\n${usage}`);
  return new Set(args as K[]);
}

export const SETUP_USAGE = 'agent-link setup [--dry-run] [--yes] [--no-claude-instructions] [--no-codex-instructions] [--codex-config [--approve-tools]]';
/** `run` can return what takes the step back. */
type Step = { say: string; run(owned: Owned): void | (() => boolean) };
/** `ready`: what is as it should be. `problems`: with one of them nothing is changed. */
type Plan = { ready: string[]; problems: string[]; found: string[]; steps: Step[]; left: string[]; codex?: string };

/** Whether a Grok session has ever joined this mailbox. The file is read as a copy where SQLite would otherwise leave files beside it. */
async function grokJoined(state: string): Promise<boolean> {
  const file = join(state, 'mail.sqlite');
  if (!existsSync(file)) return false;
  const { DatabaseSync } = await import('node:sqlite');
  const ask = (path: string) => { const db = new DatabaseSync(path, { readOnly: true }); try { return !!db.prepare("SELECT 1 FROM endpoints WHERE harness = 'grok' LIMIT 1").get(); } finally { db.close(); } };
  if (statSync(file).size === 0) return false;
  if (existsSync(`${file}-shm`)) return ask(file);
  const copy = mkdtempSync(join(tmpdir(), 'agent-link-'));
  try { for (const end of ['', '-wal']) if (existsSync(file + end)) copyFileSync(file + end, join(copy, `mail.sqlite${end}`)); return ask(join(copy, 'mail.sqlite')); }
  finally { rmSync(copy, { recursive: true, force: true }); }
}

/** The state directory as the daemon wants it: the user's own and private, or possible to make. */
function checkState(state: string): string | undefined {
  const now = lstatSync(state, { throwIfNoEntry: false });
  if (now) {
    if (!now.isDirectory()) return `The state directory ${state} is not a folder. Move it away, or set AGENT_LINK_STATE to another place`;
    if (now.uid !== process.getuid?.()) return `The state directory ${state} belongs to another user. Set AGENT_LINK_STATE to a folder of your own`;
    if (now.mode & 0o077) return `The state directory ${state} can be read by others. Make it private: chmod 700 ${word(state)}`;
  }
  let at = state; while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
  try { if (!statSync(at).isDirectory()) throw 0; accessSync(at, constants.W_OK | constants.X_OK); } catch { return `The state directory ${state} cannot be ${now ? 'written' : 'made'}: check ${at}, or set AGENT_LINK_STATE to another place`; }
  return undefined;
}

/** agent-link's entry for Codex's configuration, with what the owned server passes as well. */
function entryBlock(root: string, state: string, approve: boolean): string {
  return `${BEGIN} (--codex-config). agent-link uninstall takes it out while it is unchanged.
[mcp_servers.${codexServerName}]
command = ${toml(process.execPath)}
args = [${toml(join(root, 'dist', 'mcp.js'))}]
${approve ? '# --approve-tools: Codex uses the tools of this server without asking. It says nothing about any other tool.\ndefault_tools_approval_mode = "approve"\n' : ''}
[mcp_servers.${codexServerName}.env]
AGENT_LINK_STATE = ${toml(state)}
${process.env.AGENT_LINK_SOCKET ? `AGENT_LINK_SOCKET = ${toml(toolSocket())}\n` : ''}`;
}
const approves = (block: string) => /^default_tools_approval_mode = "approve"$/m.test(block);

async function plan(chosen: Set<string>): Promise<Plan> {
  const root = packageRoot(), state = stateDir(), p: Plan = { ready: [], problems: [], found: [], steps: [], left: [] };
  const mine = (install?: string) => install !== undefined && samePath(install, root), whose = (install?: string) => install ? mine(install) ? 'this install' : `the install in ${install}` : 'an install that is not there any more';

  // What has to work.
  if (process.getuid?.() === 0 && process.env.SUDO_USER) p.problems.push('This runs with sudo, so what it makes would belong to root. Run it as yourself');
  if (/\/_npx\//.test(root)) p.problems.push('This runs from npx, whose folder can disappear. Install it first: npm install -g @tanxarx/agent-link');
  try { await import('node:sqlite'); p.ready.push(`Node ${process.versions.node}, with SQLite`); }
  catch { p.problems.push(`Node ${process.versions.node} has no SQLite. Use Node 22.13 or later`); }
  if (!readStart(process.pid)) p.problems.push(process.platform === 'linux' ? '/proc cannot be read here, and the daemon needs it to know its own process' : 'ps cannot run here (a sandbox can block it), and the daemon needs it to know its own process');
  let codex: string | undefined, claude: string | undefined; const missing: string[] = [];
  try {
    const found = await findCodex(), admitted = readAdmitted(admittedFile(state)); codex = found.bin;
    if (codexAdmitted(found.version, admitted)) p.ready.push(`Codex ${found.version} (${found.bin})`);
    else p.found.push(codexRefusal(found.version, admitted).reason);
  } catch (error) { missing.push(reason(error)); }
  { const { found, passed } = await findClaude();
    if (!found) missing.push(`Claude Code was not found on PATH.${passed.length ? ` Passed over:\n  ${passed.join('\n  ')}` : ' Install it, then try again.'}`);
    else {
      claude = found.bin;
      if (compareVersions(found.version, FIRST_CLAUDE) < 0) p.found.push(`Claude Code ${found.version} (${found.bin}) is too old for messages between sessions. Update it to ${FIRST_CLAUDE} or later`);
      else p.ready.push(`Claude Code ${found.version} (${found.bin})`);
    } }
  (codex || claude ? p.found : p.problems).push(...missing.map(m => codex || claude ? `${m}\nThe rest can be set up now; run setup again when it is there` : m));
  const stateProblem = checkState(state);
  if (stateProblem) p.problems.push(stateProblem); else p.ready.push(`State directory ${state}${existsSync(state) ? '' : ' (new)'}`);
  if (process.env.AGENT_LINK_STATE && state !== join(homedir(), '.local', 'state', 'agent-link')) p.found.push(`AGENT_LINK_STATE is set to ${state}. Every terminal needs the same setting, or its sessions do not see the others`);
  for (const socket of new Set([toolSocket(), join(state, 'codex.sock')])) try { checkSocketPath(socket); } catch (error) { const m = reason(error); p.problems.push(m[0]!.toUpperCase() + m.slice(1)); }
  for (const [name, home, agent] of [['CODEX_HOME', codexHome(), 'Codex'], ['CLAUDE_CONFIG_DIR', claudeConfigDir(), 'Claude Code']] as const) {
    const at = statSync(home, { throwIfNoEntry: false });
    if (at && !at.isDirectory()) p.problems.push(`${home}, where ${agent} keeps its settings, is not a folder`);
    else if (process.env[name]) at ? p.ready.push(`${agent}'s settings are in ${home} (${name})`) : p.found.push(`${name} is set to ${home}, which does not exist${name === 'CODEX_HOME' ? '. Codex does not start without it' : ''}`);
  }
  let manifest: Manifest | null = null, running = false;
  if (!stateProblem) try { manifest = readManifest(state); } catch (error) { p.problems.push(reason(error)); }

  // What is there already. All of it stays as it is.
  let config: Configuration | undefined; const configFile = join(state, 'config.json');
  const entry = (path: string) => manifest?.entries.find(e => e.path === path), owned = (path: string) => { const e = entry(path); return e && look(e) === 'ours' ? e : undefined; };
  if (!stateProblem && lstatSync(configFile, { throwIfNoEntry: false })) try {
    config = JSON.parse(readFileSync(configFile, 'utf8')); if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('it holds no JSON object');
  } catch (error) { p.problems.push(`${configFile} cannot be read (${reason(error)}). Correct it, or move it away`); config = undefined; }
  const { server, backend } = config?.codex || {};
  if (server !== undefined && !['own', 'managed'].includes(server)) p.problems.push(`codex.server in ${configFile} must be "own" or "managed"`);
  if (backend !== undefined && typeof backend !== 'string') p.problems.push(`codex.backend in ${configFile} must be the path of a socket`);
  if (config?.codex === false) p.found.push(`Codex is turned off in ${configFile} ("codex": false)`);
  if (config?.peers === false) p.found.push(`Claude Code is turned off in ${configFile} ("peers": false)`);
  const jobs = services();
  for (const s of jobs) {
    const here = startsHere(s, state), of = s.install ? `the daemon of ${whose(s.install)}` : 'agent-link\'s daemon'; if (s.states && here && mine(s.install)) continue;
    p.found.push(`${!s.states ? `${s.label} may start ${of} by itself, also on this state directory: ${s.why}` : `${s.label} starts ${of} by itself, ${here ? 'on this state directory' : `on another state directory, ${s.states.join(', ')}, whose sessions do not see the ones here`}`} (${s.file}).` +
      `${s.states && here ? '\nOnly one daemon can use it, so that one keeps running here instead of this install\'s.' : ''} To end that:\n${s.remove.join('\n')}`);
  }
  for (const l of shellLaunchers()) {
    const same = l.state !== undefined && samePath(l.state, state);
    p.found.push(l.missing ? `${l.file}, line ${l.line}, loads ${l.launcher}, which does not exist. That line can go`
      : `${l.file}, line ${l.line}, gives a typed codex another meaning: it opens Codex through ${whose(l.install)}${l.state === undefined ? '' : same ? ', on this state directory' : `, on another state directory, ${l.state}`} (${l.launcher}).${mine(l.install) && same ? '' : '\nTo use this install, take that line out and type agent-link codex'}`);
  }
  if (!stateProblem) for (const d of await daemons(state)) {
    if (!d.mine) { p.found.push(`Another agent-link daemon runs (process ${d.pid}, of ${whose(d.install)}) on another state directory. Its sessions do not see the ones here`); continue; }
    running = true;
    const job = jobs.some(s => startsHere(s, state)), next = job ? '' : '\nClose linked Codex windows and run agent-link stop; the next agent-link codex starts this install\'s';
    if (!mine(d.install)) p.found.push(`The daemon that runs on this state directory (process ${d.pid}) is of ${d.install ? whose(d.install) : 'an install that could not be found out'}, not of this one.${next}`);
    else if (d.version && d.version !== version) p.found.push(`The running daemon (process ${d.pid}) is still agent-link ${d.version}.${next}`);
    const means = config?.codex === false ? null : config?.codex?.backend ?? join(codexHome(), 'app-server-control', 'app-server-control.sock');
    if (d.backend !== undefined && d.backend !== means && !(d.backend && means && samePath(d.backend, means)))
      p.found.push(`The running daemon (process ${d.pid}) uses another background server of Codex (${d.backend ?? 'none'}) than your settings here mean (${means ?? 'none'}): it was started with other settings.${next || '\nRestart it where it is started'}`);
  }
  for (const o of otherCommands(root)) p.found.push(`${o.file} is the agent-link command of another install (${o.install}). Which one a terminal runs depends on its PATH`);

  // agent-link's entry in Codex's configuration: one that is there stays, one is added only if asked for.
  const file = join(codexHome(), 'config.toml'), blockThere = manifest?.entries.find((e): e is Entry & { kind: 'block' } => e.kind === 'block' && samePath(e.path, file)), blockOurs = blockThere && look(blockThere) === 'ours' ? blockThere : undefined;
  const wantsBlock = chosen.has('--codex-config'), has = codex && existsSync(file) ? await codexEntry(codex) : { none: true as const };
  if ('none' in has && !has.none && !blockOurs) {
    const here = has.state === undefined || samePath(has.state, state);
    p.found.push(`Codex has an agent-link entry already (codex mcp get agent-link): ${has.install ? `of ${whose(has.install)}` : has.command}${here ? '' : `, on another state directory, ${has.state}`}. It stays as it is${mine(has.install) && here ? '' : `. To use this install, change its paths in ${file}, or take it out`}`);
  }
  if ('failed' in has) p.found.push(`Codex cannot read its configuration, so agent-link codex will not open it:\n${has.failed}`);
  const unusable = () => {
    if (!lstatSync(file, { throwIfNoEntry: false })) return;
    if (!existsSync(file)) return `${file} is a link to something that does not exist`;
    try { const closed = blockOurs ? undefined : closedTo(textOf(file)); return closed && `${file} cannot take it: ${closed}. Add the entry yourself: agent-link templates shows it`; } catch (error) { return reason(error); }
  };
  // agent-link's own Codex server needs longer socket paths than the daemon alone.
  if (!stateProblem && config?.codex !== false && (server === 'own' || !server && !backend && ('none' in has && (has.none || blockOurs)))) try { checkServerSockets(state); } catch (error) { const m = reason(error); if (!p.problems.some(x => x.startsWith('Socket path'))) p.problems.push(m[0]!.toUpperCase() + m.slice(1)); }
  let block: string | undefined, blockSay = '';
  if (wantsBlock || blockOurs) {
    const approve = wantsBlock ? chosen.has('--approve-tools') : approves(blockOurs!.text), text = entryBlock(root, state, approve);
    const why = !codex ? 'Codex was not found' : !statSync(codexHome(), { throwIfNoEntry: false }) ? `${codexHome()} does not exist: open Codex once, then run this again`
      : 'failed' in has ? `Codex cannot read its configuration:\n${has.failed}`
      : config?.codex === false ? `Codex is turned off in ${configFile}`
      : config && !owned(configFile) && !config.codex?.server && !config.codex?.backend ? `${configFile} is yours and does not say which Codex server agent-link codex uses. With an entry in ${file} it would change from agent-link's own server to Codex's background server. Say which one you want there, "codex": { "server": "own" } or "codex": { "server": "managed" }, and run this again`
      : unusable();
    if ('none' in has && !has.none && !blockOurs) p.left.push(`${file}: no second entry is added`);
    else if (why) { if (wantsBlock) p.problems.push(`No entry can be added to Codex's configuration: ${why}`); }
    else {
      block = text;
      blockSay = approve ? 'It approves agent-link\'s own tools in advance (--approve-tools): Codex lists sessions, reads waiting messages, sends and replies through agent-link without asking you, in every session. Spawned workers need that to reply unattended. No other tool is approved.'
        : 'It approves nothing: Codex asks before it uses agent-link\'s tools, so a spawned worker stops there until you approve in its window. To approve them in advance, add --approve-tools.';
    }
  }

  // The plan itself. First what setup made earlier and nobody changed since, then what is missing.
  const wantConfig = async () => {
    const c: { grok?: false; codex?: { server: 'own' } } = {}, ours = owned(configFile);
    let grok: boolean | undefined; try { grok = ours?.kind === 'file' ? !('grok' in JSON.parse(ours.text)) : await grokJoined(state); } catch { /* cannot tell */ }
    if (grok === false) c.grok = false;
    else if (!ours) p.left.push(`Grok stays on: ${grok ? 'a Grok session has used this mailbox before' : 'the mailbox could not be read, so it may have been used'}. To turn it off, put { "grok": false } into ${configFile}`);
    if (block || blockOurs) c.codex = { server: 'own' };
    return Object.keys(c).length ? JSON.stringify(c, null, 2) + '\n' : undefined;
  };
  if (!stateProblem && !p.problems.length) {
    const missing = (path: string) => { const all: string[] = []; for (let at = path; !lstatSync(at, { throwIfNoEntry: false }); at = dirname(at)) all.unshift(at); return all; };
    if (!config || owned(configFile)) {
      const text = await wantConfig(), ours = owned(configFile), what = [text?.includes('"grok"') ? 'Grok off' : '', text?.includes('"codex"') ? 'agent-link codex stays on agent-link\'s own Codex server' : ''].filter(Boolean).join('; ');
      if (text && ours?.kind === 'file' && ours.text !== text) p.steps.push({ say: `change ${configFile}, which setup made: ${what}`, run: o => o.update(o.entries.find(e => e.path === configFile) as Entry & { kind: 'file' }, text) });
      else if (text && !ours) p.steps.push({ say: `make ${configFile}: ${what}${running ? ' (from the daemon\'s next start on)' : ''}`, run: o => { const old = o.entries.find(e => e.path === configFile); if (old) o.remove(old); o.make({ kind: 'file', path: configFile, text }); } });
    } else p.left.push(`${configFile}: your settings${'grok' in config ? '' : '. It does not mention Grok, so Grok stays on'}`);

    const target = join(root, 'skills', 'agent-link'), places: { agent: string; path: string }[] = [];
    if (claude && !chosen.has('--no-claude-instructions')) places.push({ agent: 'Claude Code', path: join(claudeConfigDir(), 'skills', 'agent-link') });
    if (codex && !chosen.has('--no-codex-instructions')) places.push({ agent: 'Codex', path: codexSkills()[0]! });
    for (const e of manifest?.entries ?? []) if (e.kind === 'link' && look(e) === 'ours' && e.text !== target)
      p.steps.push({ say: `point ${e.path}, which setup made, to ${target} (was ${e.text})`, run: o => o.update(o.entries.find(x => x.path === e.path) as Entry & { kind: 'link' }, target) });
    for (const { agent, path } of places) {
      if (owned(path)) continue;
      const at = skillAt(path) !== undefined ? path : agent === 'Codex' ? codexSkills().find(s => skillAt(s) !== undefined) : undefined;
      if (at) { p.left.push(`${at}: ${skillAt(at)}. ${agent} uses that${entry(at) ? '; setup had made something else there' : ''}`); continue; }
      const folder = missing(dirname(path)).length ? `, in a new folder` : '';
      p.steps.push({ say: `give ${agent} the instructions for agent-link: link ${path} to ${target}${folder}`, run: o => {
        for (const at of missing(dirname(path))) o.make({ kind: 'directory', path: at });
        const old = o.entries.find(e => e.path === path); if (old) o.remove(old);
        // Two agents can share one skills folder through a link.
        if (o.entries.some(e => e.kind === 'link' && e.path !== path && existsSync(path) && samePath(dirname(e.path), dirname(path)))) return;
        o.make({ kind: 'link', path, text: target });
      } });
    }
    if (block) {
      const now = blockOurs?.text.replace(/^\n*/, '');
      if (now !== block) p.steps.push({ say: `${blockOurs ? 'change agent-link\'s entry, which setup made, in' : 'add agent-link\'s entry to'} ${file}, after a copy of that file into ${state}. ${blockSay}`, run: o => o.block(blockOurs?.path ?? file, block!) });
      else p.ready.push(`Codex's entry for agent-link. ${blockSay}`);
    }
    if (manifest && (manifest.root !== root || manifest.version !== version)) p.steps.push({ say: `note in ${manifestFile(state)} that this install (${root}, ${version}) is the one in use now`, run: o => o.save() });
  }
  if (p.steps.length && !existsSync(state)) p.steps.unshift({ say: `make the state directory ${state}, private to you, with setup.json, the list of what setup made`, run: () => {} });
  p.codex = codex;
  return p;
}

export async function setupCommand(args: string[]): Promise<number> {
  const chosen = options(args, ['--dry-run', '--yes', '--no-claude-instructions', '--no-codex-instructions', '--codex-config', '--approve-tools'] as const, SETUP_USAGE);
  if (chosen.has('--approve-tools') && !chosen.has('--codex-config')) throw new Error('--approve-tools belongs to --codex-config: it says what that entry allows');
  process.removeAllListeners('warning'); // Node 22 calls its SQLite experimental, in the middle of the plan
  const state = stateDir(), p = await plan(chosen);
  print(`agent-link ${describeVersion()}, setup\nThis install: ${packageRoot()}`);
  list('Checked', p.ready);
  list('To know', p.found);
  if (p.problems.length) { list('This has to be put right first', p.problems); print('\nNothing was changed.'); return 1; }
  list('Stays as it is', p.left);
  if (!p.steps.length) { print('\nNothing to change.'); next(); return 0; }
  list('Plan', p.steps.map(s => s.say));
  if (chosen.has('--dry-run')) { print('\nNothing was changed (--dry-run).'); return 0; }
  if (!await confirmed(chosen.has('--yes'), 'Apply this plan?')) return 1;

  const folders: string[] = []; for (let at = state; !existsSync(at); at = dirname(at)) folders.unshift(at);
  for (const at of folders) mkdirSync(at, { mode: at === state ? 0o700 : 0o777 });
  const release = holdSetup(state), says = (x: Plan) => JSON.stringify([x.problems, x.steps.map(s => s.say).filter(s => !s.startsWith('make the state directory'))]);
  try {
    // Time has passed since the plan was shown.
    if (says(await plan(chosen)) !== says(p)) throw new Error('something in this plan changed while it was waiting for your answer. Nothing was changed; run agent-link setup again');
    const owned = new Owned(state, version, packageRoot());
    for (const path of folders) owned.entries.push({ kind: 'directory', path });
    let back: (() => boolean) | undefined;
    for (const step of p.steps) {
      try { back = step.run(owned) || back; } catch (error) { throw new Error(`stopped at: ${step.say}\n${reason(error)}\nWhat was done before that is on record: run agent-link setup again to go on, or agent-link uninstall to take it back`); }
    }
    owned.save();
    // Codex has the last word on its own configuration.
    if (back && p.codex) {
      const now = await codexEntry(p.codex);
      if (!('none' in now) || now.none) throw new Error(`Codex did not accept the change of its configuration${back() ? ', so that was taken back' : `. It is still there, because ${join(codexHome(), 'config.toml')} was changed meanwhile: look at it there`}${'failed' in now ? `:\n${now.failed}` : ''}`);
    }
  } finally { release(); for (const at of folders.toReversed()) try { rmdirSync(at); } catch { break; } } // only what was made for nothing is empty
  print(`\nDone. ${manifestFile(state)} says what setup made; agent-link uninstall takes it back.`); next();
  return 0;
}
const next = () => print('\nNext: open Claude Code with a name, claude --name reviewer, and in another terminal agent-link codex. Then ask Codex to send a request to reviewer.\nWhether a message from another session needs your approval is each agent\'s own setting. Setup does not change it.');
