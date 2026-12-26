// For every test file that starts a daemon, spawns a worker or opens a Codex connection (test/ci.test.mjs checks that): the Codex home, which says where
// Codex's background server is, has to be a test's own. This is apart from test/sockets.cjs, which refuses the connection itself.
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const made = new Set(), scratch = resolve('.build') + '/';
/** A home in /tmp, for the one test whose Codex socket has to be at its usual place below the home: that path is too long in the worktree. */
export function shortHome() { const dir = mkdtempSync('/tmp/al-home-'); made.add(dir); return { dir, remove() { rmSync(dir, { recursive: true, force: true }); made.delete(dir); } }; }
/** Throws unless a program with this environment uses a Codex home below the worktree's .build/, or in a `shortHome`. Returns the environment. */
export function ownCodexHome(env = process.env, cwd = process.cwd()) {
  const [name, home] = env.CODEX_HOME ? ['CODEX_HOME', resolve(cwd, env.CODEX_HOME)] : ['HOME', resolve(cwd, env.HOME ?? homedir(), '.codex')];
  if (!(home + '/').startsWith(scratch) && ![...made].some(dir => home.startsWith(dir + '/'))) throw new Error(`${name} makes ${home} the Codex home, which is not this test's: a test must never reach a real Codex server. Set CODEX_HOME to a folder in ${scratch}`);
  return env;
}
if (process.env.CODEX_HOME) ownCodexHome(); else process.env.CODEX_HOME = join(scratch, 'no-codex'); // nothing is there
