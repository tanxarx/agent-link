# The daemon and its commands

You do not have to start or stop anything for messages: `agent-link codex` starts the daemon when it is needed. When something does not work, begin with
`agent-link doctor` ([troubleshooting](troubleshooting.md)).

## Run and inspect it

To watch a daemon in the foreground, stop the running one first and use
`agent-linkd` (in a checkout: `node dist/daemon.js`). These commands work while a daemon is running:

```sh
agent-link status
agent-link list
agent-link candidates
agent-link trace
agent-link trace msg_REPLACE_WITH_REAL_ID
agent-link pause
agent-link resume
```

- `status`: `agents` counts the agents that are joined now, `adapters` says which kinds are enabled. Also the pause state,
  queued/unknown counts and proxy path. The older `endpoints` counts agent-link's own service too, and `readiness` only means enabled.
- `list`: joined endpoints, including exact ids/generations and native bindings (and the status
  service). Use exact endpoint ids when names collide.
- `candidates`: sessions that were found but refused, each with a `code` and a `reason`; `[]` means none were. A Codex session in
  neither list was most likely opened with plain `codex`.
- `trace`: stored messages; with an id, the message plus submission attempts, notices and owner-action audit.
- `pause` / `resume`: persistently stop/re-enable queued delivery. Pause does not cancel a turn
  already submitted; expiry still runs.

App clients should use the [versioned owner API](owner-api.md), not poll the whole `trace`
mailbox. CLI equivalents include `hello`, `endpoints --include-left`,
`messages '{"after_seq":0}'`, `subscribe 0`, and explicit
`resolve <id> <done|drop|resend> [--confirm-duplicate]`. In a checkout, `npm run demo:owner` is an offline
walkthrough with discovery of real sessions turned off. After an update, restart the daemon: a new
install or build does not replace the process that runs ([Updating](setup.md#updating)).

These inspection/control commands need a running daemon. `agent-link ensure` is different:
it starts a detached daemon if needed, logs to `<state>/daemon.log`, and prints only the absolute
Codex proxy socket path when available. The launchers use it; it fails if Codex is disabled.
`agent-link stop` stops the daemon that the state directory's own record names, and nothing if none runs. It refuses while a
linked Codex or Grok session is open; `--force` cuts those off and names them. Stop a
foreground daemon with Ctrl-C (SIGINT), and manage an installed service via launchd, which restarts one that was stopped.
`agent-link restart` restarts either kind, only when nothing uses it and no message is queued. `agent-link logs` shows its latest errors.

## Start it at login (macOS, optional)

A service keeps the daemon running from login instead of from the first `agent-link codex`. Nothing else needs it. `agent-link setup` never makes one, and
`agent-link uninstall` asks you to remove it first.

Stop a daemon that is already running first (`agent-link stop`). Then:

```sh
mkdir -p -m 700 ~/.local/state/agent-link ~/Library/LaunchAgents
agent-link templates ~/.config/agent-link/install
cp ~/.config/agent-link/install/local.agent-link.daemon.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.agent-link.daemon.plist
```

The service uses the absolute paths rendered at generation time and logs to
`<state>/agentlinkd.log`. Do not start a second daemon against the same state.
To take the service out again:

```sh
launchctl bootout "gui/$(id -u)/local.agent-link.daemon"
rm ~/Library/LaunchAgents/local.agent-link.daemon.plist
```
