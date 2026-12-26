# Configuration

Nothing here is needed for `agent-link codex` and Claude Code. `agent-link setup` writes the one setting that a new install starts with, Grok off.

## The settings file

`<state>/config.json` is optional; an absent file enables all three discovery paths. It is read on
daemon startup, so restart deliberately after changes. For Claude Code and Codex, without Grok:

```json
{ "grok": false }
```

Do not set `"peers": false` to leave Pi out: Claude Code and Pi share that path, so it turns Claude off too.

Supported optional fields (omit a block for defaults; set it to `false` to disable):

| Block | Fields/defaults |
|---|---|
| `codex` | `server`: what `agent-link codex` uses: `"own"`, a Codex server that agent-link starts and ends, or `"managed"`, Codex's own background server. Default: `managed` if Codex's configuration has an agent-link entry or `backend` is set here, else `own`; `backend`: `app-server-control/app-server-control.sock` in `~/.codex` or `CODEX_HOME`, the server behind `managed` and the zsh launcher; `steer`: `false` (owner opt-in: deliver into a busy thread's running turn with `turn/steer`; a thread attached mid-turn is steerable from its next turn) |
| `peers` | `registry`: `sessions` in `~/.claude` or `CLAUDE_CONFIG_DIR`; `socketDir`: private owned native socket directory (auto-selects, as Claude Code does, from `cc-socks` in `$XDG_RUNTIME_DIR`, `$CLAUDE_CODE_TMPDIR`, the temp folder and `/tmp`, then `/tmp/cc-socks-<uid>`) |
| `grok` | `binary`: `grok`; `leaderSockets`: array, default `["~/.grok/leader.sock"]`; `registry`: `~/.grok/active_sessions.json`; `node`: running Node binary; `stallMs`: 300000, `submitMs`: 15000, `interactionMs`: 10000 |
| `scopes` | A folder path, not a block: the owner's scope files for spawned workers; default `~/.config/agent-link/scopes` |
| `codexRepair` | `true` lets the Codex watcher repair, merge and deploy agent-link by itself when a Codex release breaks it; default off. Experimental: read [Repair](https://github.com/tanxarx/agent-link/blob/main/docs/codex-watch.md#repair) first. The watcher reads it, not the daemon |

The `~` paths above describe defaults, **not JSON tilde expansion**; use absolute paths in your
configuration. Grok's MCP script/socket are supplied by the daemon, not configurable fields.

## Another state directory (advanced)

The default is `~/.local/state/agent-link`. `AGENT_LINK_STATE` chooses another one.
Use the **same absolute path** in every terminal, daemon and generated file: export it before generating the templates, which
capture it. Keep it short: a Unix socket path may be 103 bytes long on macOS and 107 on Linux, and the daemon refuses a longer one.

## Another socket

`AGENT_LINK_SOCKET` optionally overrides the
owner-control/MCP socket (default `<state>/tools.sock`), in a folder of at most 93 bytes on macOS and 97 on Linux. A relative path means the folder of the command that reads it; keep it consistent across clients and
daemon, with a private owned parent directory. Generated templates capture the state path, not a
custom socket override. `AGENT_LINK_GROK_TOKEN` is adapter-managed, not an owner-assigned identity.
