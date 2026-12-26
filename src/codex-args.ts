/** How a `codex` command line is linked to agent-link: the one definition behind `agent-link codex` and the generated zsh
 * launcher (src/install.ts renders these tables into it; test/codex-args.test.mjs runs both on the same command lines). */

/** Codex subcommands (and aliases) that never open the interactive TUI, as of Codex 0.162.1
 * (unchanged in 0.163.0; 0.164.0 adds `migrate-nfs-db`; compared by scripts/compare-codex.mjs):
 * the documented list plus the hidden `responses-api-proxy`, `stdio-to-uds`, `execpolicy` and the
 * `cloud-tasks` alias. The launcher passes these through unchanged. `resume` and `fork` are TUI.
 * Codex 0.175.0 removed `apply`/`a` and `cloud`/`cloud-tasks` and refuses them as unrecognized subcommands, so they
 * stay here for older releases (scripts/compare-codex.mjs checks that a removed word is refused). */
export const codexPassthrough = [
  'agents', 'exec', 'e', 'review', 'login', 'logout', 'mcp', 'plugin', 'app-server', 'remote-control',
  'app', 'completion', 'update', 'doctor', 'sandbox', 'debug', 'apply', 'a', 'queue', 'archive', 'delete',
  'migrate-rollouts', 'migrate-nfs-db', 'unarchive', 'cloud', 'cloud-tasks', 'exec-server', 'features', 'help',
  'responses-api-proxy', 'stdio-to-uds', 'execpolicy',
];
/** Codex options that take one separate value (`-m o3`); their value is never a subcommand. */
export const codexValued = ['-c', '--config', '--enable', '--disable', '--remote-auth-token-env', '-m', '--model',
  '--local-provider', '-p', '--profile', '-s', '--sandbox', '--add-dir', '-a', '--ask-for-approval', '--env'];
/** Options that only print something. */
export const codexInfo = ['-h', '--help', '-V', '--version'];
/** Options that choose another place for the session (`--remote=<addr>` too), so there is nothing to link. */
export const codexElsewhere = ['--remote', '--no-daemon', '--cloud'];

export type CodexPlan =
  /** Run as typed: it prints something. */
  | { kind: 'info' }
  /** Run as typed, and on purpose not linked: `because` names the word that decided it. */
  | { kind: 'unlinked'; because: string }
  /** A TUI launch. The link options go after the first `at` arguments (after `resume`/`fork`, else in front); `cd`: the
   * caller chose the folder; `profile`: the caller asked for a profile. */
  | { kind: 'linked'; at: number; cd: boolean; profile?: string };

export function planCodex(args: readonly string[]): CodexPlan {
  let at = 0, cd = false, sub = false, profile: string | undefined;
  for (let i = 0; i < args.length;) {
    const word = args[i];
    if (word === '--') break; // the rest is a prompt
    if (codexInfo.includes(word)) return { kind: 'info' };
    if (codexElsewhere.includes(word) || word.startsWith('--remote=')) return { kind: 'unlinked', because: word.split('=')[0] };
    if (word === '-C' || word === '--cd') { cd = true; i += 2; continue; }
    if ((word.startsWith('-C') && word.length > 2) || word.startsWith('--cd=')) cd = true;
    else if (codexValued.includes(word)) { if (word === '-p' || word === '--profile') profile = args[i + 1] ?? ''; i += 2; continue; }
    else if (word === '-i' || word === '--image') {
      i++; while (i < args.length && !args[i].startsWith('-')) i++;
      continue;
    } else if (word.startsWith('-p') && word.length > 2) profile = word.slice(2).replace(/^=/, '');
    else if (word.startsWith('--profile=')) profile = word.slice('--profile='.length);
    else if (!word.startsWith('-') && !sub) {
      if (codexPassthrough.includes(word)) return { kind: 'unlinked', because: word };
      sub = true; if (word === 'resume' || word === 'fork') at = i + 1;
    }
    i++;
  }
  return { kind: 'linked', at, cd, ...(profile !== undefined ? { profile } : {}) };
}

/** The TUI's arguments on a proxy socket. Without -C a remote thread runs in the app-server's folder, not the caller's. */
export const linkedArgs = (args: readonly string[], plan: { at: number; cd: boolean }, proxy: string, cwd: string): string[] =>
  [...args.slice(0, plan.at), '--remote', `unix://${proxy}`, ...(plan.cd ? [] : ['-C', cwd]), ...args.slice(plan.at)];
