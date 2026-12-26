# Run from a checkout, with the zsh launcher

This is the setup from before `agent-link codex`. It still works, and an install that has it keeps it. Linked sessions then run on Codex's own background
server, together with your other Codex sessions, and `codex` itself opens a linked one. [Spawned workers](spawn.md)
need it too. You do **not** need any of it for `agent-link codex`.

Build in the checkout, and keep it where it is afterwards: the generated files contain its path.

```sh
npm ci
npm run build
node dist/cli.js templates .build/install
cat .build/install/codex-mcp.toml
```

Paste what the last command printed at the end of `~/.codex/config.toml` (create the file if you have none). If the file already
has an agent-link entry, replace that one instead. The entry runs `dist/mcp.js` and pre-approves agent-link's own five tools
(`send`, `reply`, `list_agents`, `message_status`, `inbox`) and nothing else. Codex should now list `agent-link` as enabled. If
it prints an error instead, take the pasted lines out again: something else in the file clashes with them.

```sh
codex mcp list
```

Then, in a zsh, load the launcher, go to your own project and start Codex:

```zsh
source .build/install/agent-link-codex.zsh
cd ~/Projects/my-app
codex
```

**Loading that file redefines `codex` in this one shell**: here, `codex` now means "Codex, joined to agent-link". Other
terminals keep the ordinary `codex`. In this shell, `command codex` still runs the ordinary one, and `unfunction codex` gives the
name back and leaves `agent_link_codex` as the way to open a joined session. In `~/.zshrc`, that `source` line (with its full
path) redefines `codex` in **every** interactive zsh.

If Codex has joined but says it has no agent-link tools, its background server was started before the entry was there: when no
Codex work is running, run [`agent_link_codex_restart`](launcher.md#restart-the-shared-codex-daemon) in that shell.

With this entry in place, `agent-link codex` uses Codex's own server as well. To go back, remove the
`[mcp_servers.agent-link]` and `[mcp_servers.agent-link.env]` tables from `~/.codex/config.toml` and the `source` line.
[`codex.server`](configuration.md) decides it either way. In a checkout, write `node dist/cli.js` for
`agent-link`. Use one install or the other, the checkout or the package: both would serve the same messages.

## The instructions for agents, from a checkout

`node dist/cli.js setup` links them ([setup](setup.md)). To do it by hand, run this in the checkout. The links go to its own folder, so they follow it:

```sh
mkdir -p ~/.claude/skills ~/.agents/skills
[ -e ~/.claude/skills/agent-link ] || [ -L ~/.claude/skills/agent-link ] || ln -s "$(pwd -P)/skills/agent-link" ~/.claude/skills/agent-link
[ -e ~/.agents/skills/agent-link ] || [ -L ~/.agents/skills/agent-link ] || ln -s "$(pwd -P)/skills/agent-link" ~/.agents/skills/agent-link
```
