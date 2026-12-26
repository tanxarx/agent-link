/** A shared Codex daemon outlives its launcher. Its shells must never inherit the launching session's identity. */
export const sessionIdentity = ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE'];
/** The pane identity Paradev's notify hook reads (SUPERSET_* first, PARADEV_* as its fallback). */
export const paneIdentity = ['TERMINAL_ID', 'TAB_ID', 'PANE_ID', 'WORKSPACE_ID'].flatMap(v => [`SUPERSET_${v}`, `PARADEV_${v}`]);
/** Set while agent-link asks a `codex` on PATH for its version: a wrapper that leads back to agent-link gives up at once. */
export const PROBE = 'AGENT_LINK_CODEX_PROBE';

export function codexDaemonEnv() {
  const env = { ...process.env };
  for (const key of sessionIdentity) delete env[key];
  return env;
}
/** For the app-server that agent-link owns: it serves several terminals, so it keeps no pane's identity either. */
export function ownServerEnv() {
  const env = codexDaemonEnv();
  for (const key of [...paneIdentity, PROBE]) delete env[key];
  return env;
}
