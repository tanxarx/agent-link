import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GrokOptions } from './grok.js';
import type { WorkerOptions } from './workers.js';

export type Configuration = {
  /** `server`: which Codex app-server `agent-link codex` uses. `own`: one that agent-link starts and stops. `managed`:
   * Codex's own background server (or the one `backend` names), which needs agent-link's entry in Codex's config.toml. */
  codex?: false | { backend?: string; steer?: boolean; server?: 'own' | 'managed' };
  peers?: false | { registry?: string; socketDir?: string };
  grok?: false | Omit<GrokOptions, 'mcpScript' | 'toolSocket'>;
  /** Owner scope files for `spawn --scope <name>`; default ~/.config/agent-link/scopes. */
  scopes?: string;
  workers?: Omit<WorkerOptions, 'scopes'>;
};
export async function configuration(dir: string): Promise<Configuration> {
  try { return JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw error; }
}
