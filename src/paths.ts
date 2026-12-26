import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
export const stateDir = () => resolve(process.env.AGENT_LINK_STATE ?? join(homedir(), '.local', 'state', 'agent-link'));
export const toolSocket = () => process.env.AGENT_LINK_SOCKET ?? join(stateDir(), 'tools.sock');
export const codexHome = () => resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex'));
export const claudeConfigDir = () => resolve(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'));
