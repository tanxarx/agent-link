# Findings: a Codex app-server owned by agent-link (2026-12-26)

**Verdict: parity holds.** agent-link can start its own Codex app-server on a private Unix socket, supply its MCP tools at
launch, and share that server between terminals. `agent-link codex` works this way unless Codex's configuration already has an
agent-link entry. Such an install stays on Codex's own background server, as before.

Everything here was observed with the standalone Codex 0.180.0 (and 0.179.0 where named) on macOS, Apple silicon.

## The question

The zsh launcher puts agent-link's proxy in front of Codex's own background server. That server reads its MCP servers from
`~/.codex/config.toml`, so a new user had to edit that file, and restart a server their other sessions share if it was already
running. `scripts/live-peers.mjs` avoided this in tests with `codex app-server --listen unix://<path> -c mcp_servers…`. Does a
session on such a server behave like the user's own Codex?

## How it was checked

`node scripts/live-launcher.mjs` opens the real Codex TUI through `agent-link codex` in plain pseudo-terminals
(`scripts/terminal.py`), from `bash --norc` and `zsh -f` with a clean environment: no Superset, tmux or launchd. It uses a
throwaway Codex home and a local stand-in for the model, so it needs no sign-in and no usage. `--sign-in` runs one request and its
answer with the real account and Codex home, on isolated agent-link state.

| Item | Result | How |
|---|---|---|
| Sign-in | Same `CODEX_HOME`, same account: a request between two sessions got its matched answer. `config.toml` and `auth.json` were unchanged | live, real account |
| Project configuration | Two projects at once each get their own `.codex/config.toml`; an untrusted project's file is not loaded | live, stand-in model |
| Folder trust | Codex shows its own prompt in a new folder, and nothing joins before it is answered | live, stand-in model |
| Hooks | Codex asks to review new hooks; `SessionStart` and `Stop` then run | live, stand-in model |
| Options `-m -s -a -c -C` | Applied | live, stand-in model |
| Profile `-p` | **Not applied**, see below | live, stand-in model |
| Resume and fork | Same session with its history, a new endpoint generation; fork makes a new one | live, stand-in model |
| Sessions made elsewhere | Codex allows one server at a time to hold a session, see below | live, stand-in model |
| Two terminals at the same moment | One daemon, one server | live, and `test/launch.test.mjs` with four |
| Server killed | The TUIs say "Reconnecting to server…"; agent-link starts another, and they rejoin with their sessions | live, stand-in model |
| Daemon killed | The next launch starts a daemon that takes over the same server; open TUIs rejoin | live, stand-in model |
| Codex updated | Another version gets its own server beside the running one. TUI and server of 0.179.0 and 0.180.0 also work mixed, both ways | live, stand-in model |
| Clean-up | The server ended about a minute after its last window closed, also when the daemon had been killed and not replaced. No process, socket or updater was left | live, stand-in model |

`codex app-server daemon start` leaves an updater process that outlives `daemon stop`. A server started with `--listen` has none.

## Differences that remain

- **Profiles.** A TUI with `--remote` drops `-p <profile>` without a message, and `app-server` refuses the option. The zsh launcher
  has the same problem today. A dropped profile can loosen someone's sandbox or approvals, so `agent-link codex -p …` stops with an
  explanation. The zsh launcher is unchanged.
- **One place per session.** A server keeps a session loaded for 60 s after its last terminal leaves. Until then another server is
  refused ("already has an active writer"), and Codex shows "This conversation is open in another app" with a retry key. On Codex's
  own server this does not arise between linked and plain sessions, since they share it.
- **A killed server leaves a link.** Codex binds its socket in `/tmp/codex-daemon-<uid>/` and puts a link at the path it was given. After
  a kill the link stays. agent-link gives each start a new path and removes a link only if it is exactly the recorded one.
- **Environment.** Commands run with the environment of the terminal that started the server. The same is true of Codex's own server.
- **Analytics.** Codex starts its own server with `--analytics-default-enabled`. agent-link does not pass that, so Codex's default
  for an app-server applies: off, unless the user turned analytics on.

## Decisions

- **No pre-approval.** `live-peers.mjs` passes `default_tools_approval_mode="approve"`. The owned server does not: Codex asks before it
  uses `send` or another agent-link tool, and offers to allow it for the session or always. "Always allow" was checked: it writes no
  agent-link entry to `config.toml`, and plain Codex still loads. A user's own setting for the server is respected.
- **Which server.** An agent-link entry in Codex's configuration is what the background server needs and an owned one does not, so it
  marks an install that was set up for the former. `codex.server` in `config.json` (`own` or `managed`) overrides it.
- **The daemon owns the server.** It already is the single process for a state directory, so two launches cannot start two servers.
  The launcher starts the daemon through a process that exits: it then becomes Codex itself, and as the daemon's parent Codex would
  never collect it, so a dead daemon looked alive. The live check found this.
- **Ending.** A server ends when its windows are closed and Codex has unloaded every session. The launcher becomes the Codex process, so the
  daemon knows each window by its pid and start time, connected or not. A daemon that ends leaves a server in
  use running for the next daemon; if none comes, a helper that waits on a pipe from the daemon ends it. `agent-link stop` refuses
  while a linked session is open, unless `--force` is given.
- **Only its own.** Each server listens at a random path that agent-link writes down before the start and that is on the command line of
  the server and of any wrapper script around it. Only processes that have this path at that moment are ended, one by one, never a
  group. No pid is recorded for a server. What agent-link cannot prove is its own, it leaves alone and reports.
- **Socket names** are made from the Codex program, version and `CODEX_HOME`, which are also compared on every use. A TUI reconnects by
  path, so a free number could have brought it to another account's server after a restart.
- **Socket paths.** Everything stays in the state directory, with names five characters longer than `codex.sock`. A path over the
  system's limit (103 bytes on macOS, 107 on Linux) is refused by name before anything starts.

## Not verified

- Linux and WSL2 with a real Codex. The launcher and server manager run there against a stand-in (`test/packed.mjs` in CI).
- Codex installed through npm or Homebrew, API-key sign-in, and a keychain-only credential store.
- `agent-link codex` on Codex's own background server with a real Codex: only against a stand-in. The zsh launcher uses the same path
  every day.
