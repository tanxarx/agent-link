// `agent-link uninstall`: takes back what `agent-link setup` made and nobody changed since (src/owned.ts), and says what it leaves.
import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join, sep } from 'node:path';
import { daemons, samePath } from './found.js';
import { acquireLock } from './lock.js';
import { copiesOf, holdSetup, look, Owned, readManifest, type Entry } from './owned.js';
import { stateDir } from './paths.js';
import { NOT_PLAIN, services, startsHere } from './services.js';
import { confirmed, list, options, packageRoot, print } from './setup.js';
import { stopDaemon } from './stop.js';
import { describeVersion, version } from './version.js';

export const UNINSTALL_USAGE = 'agent-link uninstall [--dry-run] [--yes] [--force] [--delete-mailbox]';
const MAILBOX = ['mail.sqlite', 'mail.sqlite-wal', 'mail.sqlite-shm'];
const named = (e: Entry) => ({ directory: e.path, file: e.path, link: `the link ${e.path}`, block: `agent-link's entry in ${e.path}` })[e.kind];
const keeps = (e: Entry) => `${e.path}: it is not as setup left it any more${e.kind === 'block' ? '. If you do not need agent-link\'s entry there, take out every table whose name starts with mcp_servers.agent-link: Codex does not start with only some of them' : ''}`;
/** What uninstall would remove and what it would leave of the things that setup made, by what is there now. */
function sort(entries: Entry[]) {
  const seen = entries.map(e => ({ e, now: look(e, true) }));
  return {
    going: seen.filter(s => s.now === 'ours' && s.e.kind !== 'directory').map(s => s.e), folders: seen.filter(s => s.now === 'ours' && s.e.kind === 'directory').map(s => s.e.path),
    copies: seen.flatMap(s => s.now === 'ours' ? copiesOf(s.e).filter(c => !c.changed).map(c => c.path) : []),
    stays: [...seen.filter(s => s.now === 'changed' && s.e.kind !== 'directory').map(s => keeps(s.e)),
      ...seen.flatMap(s => copiesOf(s.e).filter(c => c.changed || s.now !== 'ours').map(c => `${c.path}: ${s.e.path} as it was before setup changed it${c.changed ? '. This copy was changed since, or cannot be read' : ''}`))],
  };
}

export async function uninstallCommand(args: string[]): Promise<number> {
  const chosen = options(args, ['--dry-run', '--yes', '--force', '--delete-mailbox'] as const, UNINSTALL_USAGE), wipe = chosen.has('--delete-mailbox');
  const state = stateDir(), root = packageRoot(), manifest = readManifest(state), entries = [...manifest?.entries ?? []].reverse();
  const mailbox = MAILBOX.map(f => join(state, f)).filter(f => lstatSync(f, { throwIfNoEntry: false })?.isFile());
  print(`agent-link ${describeVersion()}, uninstall\nState directory: ${state}`);

  // A service would start the daemon again right after it is stopped. It is not setup's, so it is the user's to remove.
  const jobs = services().filter(s => startsHere(s, state));
  if (jobs.length) {
    list('This has to go first, because it starts the daemon on this state directory again, or could', jobs.map(s =>
      `${s.label}, in ${s.file}${s.install ? ` (of the install in ${s.install})` : ''}.${s.state ? '' : ` ${NOT_PLAIN}.`} Setup did not make it, so uninstall leaves it to you. Run:\n${s.remove.join('\n')}`));
    print('\nThen run agent-link uninstall again. Nothing was changed.'); return 1;
  }
  const running = (await daemons(state)).find(d => d.mine), ours = running && (!running.install || samePath(running.install, root));
  if (wipe && running && !ours) { print(`\nThe daemon that runs on this state directory (process ${running.pid}) is of the install in ${running.install} and uses the mailbox. Stop it with that install's agent-link stop first. Nothing was changed.`); return 1; }

  const { going, folders, copies, stays: kept } = sort(entries);
  const plan = [...(ours ? [`stop the daemon (process ${running.pid})${chosen.has('--force') ? ', also if it is in use' : ', unless it is in use'}`] : []),
    ...going.map(e => `remove ${named(e)}`), ...copies.map(c => `delete ${c}, a copy that setup made of a file of yours before it changed that`), ...(folders.length ? [`remove the folders that setup made, where nothing is left in them: ${folders.join(', ')}`] : []), ...(wipe && mailbox.length ? [`delete the mailbox for good, with every message in it: ${mailbox.join(', ')}`] : [])];
  if (!manifest) print('\nagent-link setup has not made anything for this state directory. If you ran it with another AGENT_LINK_STATE, set that again.');
  const stays = [...kept, ...(running && !ours ? [`the daemon of the install in ${running.install} (process ${running.pid})`] : []),
    ...(!wipe && mailbox.length ? [`your messages, in ${state}. To delete them as well, add --delete-mailbox`] : [])];
  list('Stays as it is', stays);
  if (plan.length || entries.length) {
    list('Plan', plan.length ? plan : ['forget what setup made, since none of it is there any more']);
    if (chosen.has('--dry-run')) { print('\nNothing was changed (--dry-run).'); return 0; }
    if (!await confirmed(chosen.has('--yes'), 'Do this?')) return 1;
    const release = holdSetup(state);
    let lock: Awaited<ReturnType<typeof acquireLock>> | undefined; const left: string[] = [], above: string[] = [];
    try {
      // Time has passed since the plan was shown, and passes again while the daemon stops: only what the plan named may go, and what it named to stay stays.
      const still = (done: string) => {
        if (JSON.stringify([readManifest(state), sort(entries)]) !== JSON.stringify([manifest, { going, folders, copies, stays: kept }]) || services().some(s => startsHere(s, state)))
          throw new Error(`what is here changed while the plan was waiting. ${done}; run agent-link uninstall again`);
      };
      still('Nothing was changed');
      if (ours) {
        const { pid, cut, kept } = await stopDaemon(state, chosen.has('--force'));
        if (pid) print(`\nStopped the daemon (process ${pid}).${cut.length ? ` Cut off:\n  ${cut.join('\n  ')}` : ''}`);
        for (const k of kept) print(`Left alone: ${k}`);
      }
      // While this holds the daemon's own lock, none can start on what goes away. With another install's daemon there it is that one's.
      if (!running || ours) lock = await acquireLock(state).catch(error => { throw new Error(`nothing was removed, because the state directory could not be held against a new daemon: ${(error as Error).message}. If one was started again meanwhile, a service may do that`); });
      still(ours ? 'The daemon was stopped, and nothing was removed' : 'Nothing was changed');
      if (manifest) {
        const owned = new Owned(state, version, root);
        for (const e of [...owned.entries].reverse()) {
          // The state directory and those above it hold the manifest until the end.
          if (e.kind === 'directory' && `${state}${sep}`.startsWith(`${e.path}${sep}`)) { above.push(e.path); continue; }
          // Still needed on record: it is around something that stays on record.
          if (e.kind === 'directory' && owned.entries.some(x => x.kind !== 'directory' && x.path.startsWith(e.path + sep))) continue;
          const was = owned.remove(e, copies);
          if (was === 'changed' && e.kind === 'directory') left.push(`${e.path}: something of yours is in it`);
        }
        if (!owned.entries.some(e => e.kind !== 'directory')) { for (const e of [...owned.entries]) owned.entries.splice(owned.entries.indexOf(e), 1); owned.close(); }
        else above.length = 0;
      }
      if (wipe) for (const f of mailbox) if (lstatSync(f, { throwIfNoEntry: false })?.isFile()) unlinkSync(f);
    } finally { await lock?.release(); release(); }
    for (const at of above) try { rmdirSync(at); } catch { break; } // not empty: the messages, logs or something of the user's
    // The same look as for the plan, at what is there now.
    list('Left', [...sort(entries).stays, ...left, ...(existsSync(state) && readdirSync(state).length ? [`${state}, with ${mailbox.length && !wipe ? 'the messages, ' : ''}agent-link's logs and whatever you put there`] : [])]);
    print('\nDone.');
  } else { print('\nNothing to change.'); }
  print(`Last step, for the program itself: ${/\/node_modules\/@tanxarx\/agent-link$/.test(root) ? 'npm uninstall -g @tanxarx/agent-link' : `it runs from ${root}, which is not a global npm install. What happens to that folder is up to you`}`);
  return 0;
}
