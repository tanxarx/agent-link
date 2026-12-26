import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The one version: the CLI, the MCP server, the daemon's `hello` and the clients it opens all report package.json's. */
export const version: string = createRequire(import.meta.url)('../package.json').version;

export type Build = { release: boolean; commit?: string; modified?: boolean };
/** What a checkout is: a release is exactly the commit tagged with its version, with no changed or added files. */
export function checkoutBuild(root: string, v = version): Build {
  // Only this folder's own repository. An installed copy may sit inside someone else's.
  if (!existsSync(join(root, '.git'))) return { release: false };
  const { GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, ...env } = process.env;
  // Only a look: `git status` would else refresh the index file, and could start a file monitor. Each question on its own: undefined when git cannot answer it, or answers with more than fits (a long list of files).
  const git = (...args: string[]) => {
    try { return execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', root, ...args], { encoding: 'utf8', env, timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
    catch { return undefined; }
  };
  const commit = git('rev-parse', 'HEAD');
  if (!commit) return { release: false };
  const modified = git('status', '--porcelain', '--untracked-files=normal') !== ''; // no answer is not a clean checkout
  return { release: !modified && !!git('tag', '--points-at', 'HEAD')?.split('\n').includes(`v${v}`), commit, modified };
}
/** A package carries commit.json, which `npm pack` writes (scripts/prepack.mjs). A checkout asks git. */
export function buildOf(root: string): Build {
  if (existsSync(join(root, '.git'))) return checkoutBuild(root);
  try { return JSON.parse(readFileSync(join(root, 'commit.json'), 'utf8')); } catch { return { release: false }; }
}
/** The folder agent-link runs from, and what it is. Asked once, the first time: a checkout can move on under a running daemon. */
export const installRoot = fileURLToPath(new URL('../', import.meta.url));
let started: Build | undefined;
export const ownBuild = (): Build => started ??= buildOf(installRoot);
/** `0.4.0` for a release; otherwise the commit too, so a report says which code it is about. */
export function describeVersion(root = installRoot): string {
  const { release, commit, modified } = buildOf(root);
  if (release) return version;
  return `${version} (development, ${commit ? commit.slice(0, 12) : 'commit unknown'}${modified ? ', modified' : ''})`;
}
