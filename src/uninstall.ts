// `agent-link uninstall`: takes back what `agent-link setup` made and nobody changed since (src/owned.ts), and says what it leaves.
import { existsSync, lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { daemons, samePath, services } from './found.js';
import { acquireLock } from './lock.js';
import { changedCopies, holdSetup, look, manifestFile, Owned, readManifest, type Entry } from './owned.js';
import { stateDir } from './paths.js';
import { confirmed, list, options, packageRoot, print } from './setup.js';
import { stopDaemon } from './stop.js';
import { describeVersion, version } from './version.js';

export const UNINSTALL_USAGE = 'agent-link uninstall [--dry-run] [--yes] [--force] [--delete-mailbox]';
const MAILBOX = ['mail.sqlite', 'mail.sqlite-wal', 'mail.sqlite-shm'];
const named = (e: Entry) => ({ directory: e.path, file: e.path, link: `the link ${e.path}`, block: `agent-link's entry in ${e.path}` })[e.kind];

export async function uninstallCommand(args: string[]): Promise<number> {
  const chosen = options(args, ['--dry-run', '--yes', '--force', '--delete-mailbox'] as const, UNINSTALL_USAGE), wipe = chosen.has('--delete-mailbox');
  const state = stateDir(), root = packageRoot(), manifest = readManifest(state), entries = [...manifest?.entries ?? []].reverse();
  const mailbox = MAILBOX.map(f => join(state, f)).filter(f => lstatSync(f, { throwIfNoEntry: false })?.isFile());
  print(`agent-link ${describeVersion()}, uninstall\nState directory: ${state}`);

  // A service would start the daemon again right after it is stopped. It is not setup's, so it is the user's to remove.
  const jobs = services().filter(s => samePath(s.state, state));
  if (jobs.length) {
    list('This has to go first, because it starts the daemon on this state directory again whenever that ends', jobs.map(s =>
      `${s.label}, in ${s.file}${s.install ? ` (of the install in ${s.install})` : ''}. Setup did not make it, so uninstall leaves it to you. Run:\n${s.remove.join('\n')}`));
    print('\nThen run agent-link uninstall again. Nothing was changed.'); return 1;
  }
  const running = (await daemons(state)).find(d => d.mine), ours = running && (!running.install || samePath(running.install, root));
  if (wipe && running && !ours) { print(`\nThe daemon that runs on this state directory (process ${running.pid}) is of the install in ${running.install} and uses the mailbox. Stop it with that install's agent-link stop first. Nothing was changed.`); return 1; }

  const own = entries.filter(e => look(e, true) === 'ours'), changed = entries.filter(e => e.kind !== 'directory' && look(e, true) === 'changed');
  const folders = own.flatMap(e => e.kind === 'directory' ? [e.path] : []), keeps = (e: Entry) => `${e.path}: it is not as setup left it any more${e.kind === 'block' ? '. If you do not need agent-link\'s entry there, take out every table whose name starts with mcp_servers.agent-link: Codex does not start with only some of them' : ''}`;
  const plan = [...(ours ? [`stop the daemon (process ${running.pid})${chosen.has('--force') ? ', also if it is in use' : ', unless it is in use'}`] : []),
    ...own.filter(e => e.kind !== 'directory').map(e => `remove ${named(e)}`), ...(folders.length ? [`remove the folders that setup made, where nothing is left in them: ${folders.join(', ')}`] : []), ...(wipe && mailbox.length ? [`delete the mailbox for good, with every message in it: ${mailbox.join(', ')}`] : [])];
  if (!manifest) print('\nagent-link setup has not made anything for this state directory. If you ran it with another AGENT_LINK_STATE, set that again.');
  const copyKept = (path: string) => `${path}: a copy that setup made of your file. It was changed since`;
  const stays = [...changed.map(keeps), ...own.flatMap(changedCopies).map(copyKept), ...(running && !ours ? [`the daemon of the install in ${running.install} (process ${running.pid})`] : []),
    ...(!wipe && mailbox.length ? [`your messages, in ${state}. To delete them as well, add --delete-mailbox`] : [])];
  list('Stays as it is', stays);
  if (plan.length || entries.length) {
    list('Plan', plan.length ? plan : ['forget what setup made, since none of it is there any more']);
    if (chosen.has('--dry-run')) { print('\nNothing was changed (--dry-run).'); return 0; }
    if (!await confirmed(chosen.has('--yes'), 'Do this?')) return 1;
    const release = holdSetup(state);
    let lock: Awaited<ReturnType<typeof acquireLock>> | undefined; const left: string[] = [], above: string[] = [];
    try {
      // Time has passed since the plan was shown: only what it named may go.
      if (JSON.stringify(readManifest(state)) !== JSON.stringify(manifest) || services().some(s => samePath(s.state, state))) throw new Error('what is here changed while the plan was waiting for your answer. Nothing was changed; run agent-link uninstall again');
      if (ours) {
        const { pid, cut, kept } = await stopDaemon(state, chosen.has('--force'));
        if (pid) print(`\nStopped the daemon (process ${pid}).${cut.length ? ` Cut off:\n  ${cut.join('\n  ')}` : ''}`);
        for (const k of kept) print(`Left alone: ${k}`);
      }
      // While this holds the daemon's own lock, none can start on what goes away. With another install's daemon there it is that one's.
      if (!running || ours) lock = await acquireLock(state).catch(error => { throw new Error(`nothing was removed, because the state directory could not be held against a new daemon: ${(error as Error).message}. If one was started again meanwhile, a service may do that`); });
      if (manifest) {
        const owned = new Owned(state, version, root);
        for (const e of [...owned.entries].reverse()) {
          // The state directory and those above it hold the manifest until the end.
          if (e.kind === 'directory' && `${state}${sep}`.startsWith(`${e.path}${sep}`)) { above.push(e.path); continue; }
          // Still needed on record: it is around something that stays on record.
          if (e.kind === 'directory' && owned.entries.some(x => x.kind !== 'directory' && x.path.startsWith(e.path + sep))) continue;
          if (!own.some(x => x.path === e.path && x.kind === e.kind) && look(e, true) !== 'gone') { if (e.kind !== 'directory') left.push(keeps(e)); continue; }
          const copies = e.kind === 'block' ? e.backups.map(b => b.path) : [], was = owned.remove(e);
          if (was === 'changed') left.push(e.kind === 'directory' ? `${e.path}: something of yours is in it` : keeps(e));
          else if (was === 'ours') left.push(...copies.filter(existsSync).map(copyKept));
          else if (copies.some(existsSync)) left.push(`${copies.filter(existsSync).join(', ')}: ${e.path} as it was before setup, because agent-link's entry was not in it any more`);
        }
        if (!owned.entries.some(e => e.kind !== 'directory')) { for (const e of [...owned.entries]) owned.entries.splice(owned.entries.indexOf(e), 1); owned.close(); }
        else above.length = 0;
      }
      if (wipe) for (const f of mailbox) if (lstatSync(f, { throwIfNoEntry: false })?.isFile()) unlinkSync(f);
    } finally { await lock?.release(); release(); }
    for (const at of above) try { rmdirSync(at); } catch { break; } // not empty: the messages, logs or something of the user's
    list('Left', [...left, ...(existsSync(state) && readdirSync(state).length ? [`${state}, with ${mailbox.length && !wipe ? 'the messages, ' : ''}agent-link's logs and whatever you put there`] : [])]);
    print('\nDone.');
  } else { print('\nNothing to change.'); }
  print(`Last step, for the program itself: ${/\/node_modules\/@tanxarx\/agent-link$/.test(root) ? 'npm uninstall -g @tanxarx/agent-link' : `it runs from ${root}, which is not a global npm install. What happens to that folder is up to you`}`);
  return 0;
}
