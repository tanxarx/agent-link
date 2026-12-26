import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
// An empty setting counts as none. A relative socket means the folder of the program that reads it first: from here on it is a full path, also for
// the programs that this one starts, which run in other folders. Not shortened: `x/..` is another place where x is a link.
for (const name of ['AGENT_LINK_STATE', 'AGENT_LINK_SOCKET', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) if (process.env[name] === '') delete process.env[name];
if (process.env.AGENT_LINK_SOCKET && !isAbsolute(process.env.AGENT_LINK_SOCKET)) process.env.AGENT_LINK_SOCKET = `${process.cwd()}/${process.env.AGENT_LINK_SOCKET.replace(/^(\.\/+)+/, '')}`;
export const stateDir = () => resolve(process.env.AGENT_LINK_STATE ?? join(homedir(), '.local', 'state', 'agent-link'));
export const toolSocket = () => process.env.AGENT_LINK_SOCKET ?? join(stateDir(), 'tools.sock');
export const codexHome = () => resolve(process.env.CODEX_HOME ?? join(homedir(), '.codex'));
export const claudeConfigDir = () => resolve(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'));
