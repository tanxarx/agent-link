# Launcher and install templates

`src/install.ts` renders the files a user installs to put Codex and Grok on the agent-link network.
Rendering is pure: `templates()` reads no files and writes nothing. Installing any of them is an
owner action; agent-link never edits `~/.codex/config.toml`, `~/.grok/config.toml`, `~/.zshrc`,
LaunchAgents or Superset scripts itself.

## API

```ts
import { templates, codexPassthrough, launchdLabel, codexServerName } from './install.js';
templates(projectRoot: string, stateDirectory: string): Record<string, string>  // file name -> content
```

Both arguments must be absolute (relative paths throw). The Node binary is the one running the
call (`process.execPath`); regenerate after moving the checkout or upgrading Node.

| File | Install as | What it does |
|---|---|---|
| `codex-mcp.toml` | append to `~/.codex/config.toml` | `[mcp_servers.agent-link]`: absolute Node + `<root>/dist/mcp.js`, `AGENT_LINK_STATE` in `env`, `default_tools_approval_mode = "approve"` on this server only |
| `grok-config.toml` | merge into `~/.grok/config.toml` | `[cli] use_leader = true`, with the accepted risk R-1 spelled out: no sandbox profile, Grok's own `permission_mode` (always-approve in the tested setup) |
| `local.agent-link.daemon.plist` | `~/Library/LaunchAgents/`, then `launchctl bootstrap gui/$UID …` | runs `node <root>/dist/daemon.js` with `RunAtLoad`, `KeepAlive`, `ThrottleInterval 10`, `AGENT_LINK_STATE`, a `PATH` that finds `codex`/`grok`, and logs to `<state>/agentlinkd.log`. Create the state directory (mode 0700) first: launchd opens the log before starting the daemon |
| `agent-link-codex.zsh` | `source` it from `~/.zshrc` | defines `agent_link_codex`, `codex` and `agent_link_codex_restart` |
| `superset-preset.json` | `superset scripts add --name … --command agent_link_codex --execution-mode split-pane` | a Superset script that runs `agent_link_codex`; it fails visibly ("command not found") if the zsh file isn't sourced, instead of silently starting an off-network Codex |

## Restart the shared Codex daemon

Once all Codex turns, workers and background jobs are idle, run this in an interactive zsh
that has sourced the current generated launcher. A restart can disconnect clients.

```zsh
agent_link_codex_restart
```

A shared daemon keeps the environment it started with. A stale ID can make session saves
fail because a Codex shell sees both its own thread ID and another session's ID. Updating the
launcher prevents future leaks. An already affected daemon needs one clean restart.
Reconnect clients if needed and check a new Codex shell with
`env | grep -E '^(CLAUDE_CODE_SESSION_ID|CODEX_THREAD_ID|PI_SESSION_ID|PI_SESSION_FILE)='`.
Only its own `CODEX_THREAD_ID` should appear.

The launcher and worker spawn remove these four variables only from the managed daemon
start. The restart helper also clears the Superset and Paradev terminal, tab, pane and
workspace IDs in its subshell. The calling shell and TUI keep their environment, and
`HOME`, `CODEX_HOME` and `PATH` still select the same installation. Direct binary calls and
explicit `codex app-server daemon restart` bypass the helper and can reintroduce stale IDs.

## The Codex launcher

For a TUI launch (bare `codex`, a prompt, `resume`, `fork`):

1. `command codex app-server daemon start`. On failure it prints Codex's output and returns that
   exit status; nothing else runs.
2. `AGENT_LINK_STATE=<state> <node> <root>/dist/cli.js ensure`. On failure, or if it doesn't print
   exactly one absolute path, it returns non-zero; Codex is not started.
3. `command codex … --remote unix://<proxy> [-C "$PWD"] …`, returning Codex's exit status.
   `command codex` still resolves to Superset's wrapper inside Superset.

Argument rules:

- `--remote` and `-C` go **after** `resume`/`fork`, and before everything else for a bare or prompt
  launch. Options before the subcommand stay where they were.
- `-C "$PWD"` is added unless the caller passed `-C`/`--cd` in any form (`-C dir`, `-Cdir`,
  `--cd dir`, `--cd=dir`), before or after the subcommand. Under `--remote`, Codex otherwise runs
  in the daemon's folder (`findings-2026-10-15-remote.md`). The first launch in a new folder shows
  Codex's own folder-trust prompt; that is the user's consent step and nothing answers it.
- Values of options are never mistaken for subcommands or `-C` (`-m resume`, `-c x=-C`). `-i`
  consumes following non-option words, as Codex does. Anything after `--` is a prompt.
- Passed through unchanged, with no daemon start or ensure: every non-TUI subcommand in
  `codexPassthrough` (Codex 0.162.1's documented list, unchanged in 0.163.0, plus 0.164.0's `migrate-nfs-db` and the hidden `responses-api-proxy`,
  `stdio-to-uds`, `execpolicy` and the `cloud-tasks` alias), `-h`/`--help`/`-V`/`--version` anywhere before `--`,
  and any call that already names `--remote` or `--no-daemon`.
- No permission, approval or sandbox option is ever added or removed; the caller's are kept.

## Packaged CLI

- `agent-link ensure` (`node <root>/dist/cli.js ensure`): honour `AGENT_LINK_STATE`; start
  agent-linkd if it isn't running (or confirm the launchd one is) and its Codex native proxy is
  listening; print **only** the proxy's absolute socket path and a newline on stdout; on any failure
  print the reason on stderr and exit non-zero. The launcher passes the exit status through.
- The proxy socket path must not contain a newline. The TUI connects to `unix://<proxy>`, never to
  the backend daemon socket.
- `node <root>/dist/cli.js templates [output-directory]` writes the generated files into the
  given directory (default `<cwd>/.build/install`) and prints owner instructions. It creates
  private directories/files and uses exclusive-create: existing files are never overwritten.
  It does not perform the installation actions above.

## What the checks prove

`test/install.test.mjs` runs the generated launcher in real zsh 5.9 against fixture `codex` and
`dist/cli.js` executables (paths containing `'`, `"`, `$`, backticks, `\`, `&`, `<`), parses the
TOML with Python's `tomllib` and the plist with `plutil`, and checks that rendering creates no
files. Authoring-time mutation checks in the isolated launcher lane killed all six tested
regressions; those check receipts remain in `.build/checks.log`. These local tests own argv
construction and failure handling, not native TUI behavior.

`npm run check:ex6` separately passed real native Codex request/reply, close, resume and fork:
resume preserved the original endpoint with a new generation, fork joined a distinct native
thread, and both retained the exact caller folder. `check:ex1` covers the production proxy/MCP
paths across all four real harnesses. Actual CLI template generation and no-overwrite behavior
also passed. See [acceptance findings](findings-2026-10-15-acceptance.md).

Persistent launchd installation, user configuration merging and Grok ask-first approvals were
not performed or claimed tested. They remain owner actions; a parsed plist is not an installed
service.
