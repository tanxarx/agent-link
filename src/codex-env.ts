/** A shared Codex daemon outlives its launcher. Its shells must never inherit the launching session's identity. */
export const sessionIdentity = ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'PI_SESSION_ID', 'PI_SESSION_FILE'];

export function codexDaemonEnv() {
  const env = { ...process.env };
  for (const key of sessionIdentity) delete env[key];
  return env;
}
