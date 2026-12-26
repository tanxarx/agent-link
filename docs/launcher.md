# Launcher and install templates

## Using it

```sh
agent-link codex
agent-link codex "review the last commit"
agent-link codex resume
agent-link codex fork
agent-link codex -C /absolute/path/to/project
```

It opens the Codex you know, with your sign-in, settings, hooks and sessions, linked to agent-link. Everything after `codex` goes to Codex. Plain `codex` is not
changed. It works in bash and zsh and needs no service, launchd, Superset or tmux.

- **Not linked on purpose:** other subcommands (`exec`, `login`, `mcp` and so on), `--remote`, `--no-daemon` and `--cloud` run as
  typed. It says so.
- **Profiles:** Codex ignores `-p <profile>` in a linked session, so agent-link stops and tells you. Give the settings as options
  (`-m`, `-s`, `-a`, `-c`) instead.
- **One session, one place:** after you close a session, Codex keeps it for about a minute. Until then, opening it with plain
  `codex` (or the other way round) says that it is open in another app; press R to retry.
- **To come back to a session** use `agent-link codex resume`. The `codex --remote …` line that Codex prints when you leave works
  only while agent-link's server is running.
- **When agent-link's daemon restarts:** your windows say "Reconnecting to server…" and come back by themselves, usually within seconds.
  If Codex is working at that moment, that turn finishes first (10 minutes at most). After about 100 seconds Codex asks you to
  press Enter to try again. If the daemon crashed and nothing restarts it, run `agent-link ensure`.
  If Codex was replaced meanwhile by a version that agent-link has not verified, a window may not come back: `agent-link candidates`
  says so, and you open the session again.
- **Environment:** linked terminals share one Codex server, which has the environment of the terminal that started it. It ends
  by itself about a minute after you close the last one.

The rest of this page is how it works, the optional [zsh launcher](#the-codex-launcher) and the [files to install by hand](#templates).

## How `agent-link codex` works

`agent-link codex [any codex arguments]` opens Codex linked to agent-link, from any shell, with nothing sourced or configured
(`src/launch.ts`):

1. **Arguments.** `src/codex-args.ts` decides whether the line opens a session, and where `--remote` and `-C` go. The zsh launcher is
   generated from the same tables, and `test/codex-args.test.mjs` runs both on the same command lines. The [rules](#the-codex-launcher)
   are below. A line that is not a linked session runs as typed, with a note on stderr. A profile (`-p`) is refused, because Codex
   drops it silently in a linked session.
2. **Codex.** The first `codex` on `PATH` that answers `--version` as Codex does. Shell functions are not seen, a wrapper that leads
   back to `agent-link codex` is passed over, and Superset's wrapper is used like any other.
3. **Server.** With `codex.server` `"own"`, the daemon has a [keeper](#the-keeper) start `codex app-server --listen
   unix://<state>/u<random>/s` in the background, with agent-link's MCP server supplied by `-c` options, and puts a proxy socket
   `<state>/cx-<id>` in front of it. There is one per Codex program, version and `CODEX_HOME`, and `<id>` is made from those three,
   so a terminal that reconnects never reaches another account's server. Every launch compares the three themselves as well. With
   `"managed"` it does what the zsh launcher does: `codex app-server daemon start` and `<state>/codex.sock`. Without the setting:
   `managed` if `codex mcp get agent-link` finds an entry or `codex.backend` is set, else `own`. Whichever it is, it has to answer
   through the proxy, with a tested version, before Codex opens.
4. **Codex takes over the process** (same pid, terminal, job control and exit status). On Node before 22.15 it runs as a child instead.

Any failure prints its reason and `Codex was not opened`, and returns 1. It never falls back to an unlinked session.

The owned server gets the environment of the terminal that started it, without session and pane IDs. If it dies, the next
reconnecting terminal starts it again. No approval, sandbox or hook setting is passed, so Codex asks before it uses an agent-link
tool. Its log is `<state>/codex-server.log`, and `agent-link status` lists it (`codex_servers`). It ends when its windows are closed
and Codex has unloaded its sessions, about a minute after the last window closes. `agent-link stop` refuses while a linked session is
open; `--force` cuts it off. [Evidence and limits](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-26-owned-codex-server.md).

### The keeper

Each owned server is the child of a small process of its own, [`src/codex-keeper.ts`](https://github.com/tanxarx/agent-link/blob/main/src/codex-keeper.ts). Its rules:

- **Who starts it.** The daemon, one per server. The keeper makes a folder `<state>/u<random>`, starts Codex in it and tells the
  daemon where it listens.
- **What it watches.** Its child, and one pipe from the daemon.
- **When it ends the server.** At once when the daemon says so: nobody uses the server, or `agent-link stop`. When the pipe closes, the
  daemon has died or was restarted: then it lets a running turn finish, for 10 minutes at most, and ends the server. Without a running
  turn that is at once. A turn that waits for a person (an approval, a question) does not count, because nobody can answer it any more.
  A server that does not answer may be working, so it gets the 10 minutes too.
- **How.** SIGTERM, on which Codex closes cleanly, and SIGKILL after 5 seconds, both through the handle of the child it started.
- **What it never does.** It signals no process that it did not start, looks none up and signals no group. It removes only the socket link
  that its own child made, and its own folder if that is empty. It checks that each is still the same one right before.

agent-link ends or removes only what it can prove is its own at that moment. The rule has one limit: a program of the same user that replaces
a file of agent-link's within the instant in which agent-link creates it, inside a private folder with a random name. Node has no single
operation that rules this out.

**What a person sees when the daemon restarts**, for an upgrade or after a crash. The open window says "Reconnecting to server…" and
tries every second. The new daemon offers it the same socket, but lets it in only when the old server has ended, because Codex allows
one server at a time to hold a session. Without a running turn the session is back within seconds. With one, the turn first runs to its
end, and its answer is in the session afterwards. Codex stops trying by itself after about 100 seconds and offers "Try again": press
Enter once the turn can be over. A turn that is cut off after 10 minutes loses its answer; the session and everything before it are kept. Until the old
server has ended, `agent-link codex` for the same Codex says so and opens nothing. Without launchd, the next `agent-link codex` or
`agent-link ensure` starts the daemon again; windows wait until then.

To offer open windows their socket again, the daemon keeps a list of them in `<state>/codex-windows.json`: the Codex program, version
and home, and each window's process with its start time. A window that cannot be put on that list is not opened. Nothing is ended or removed because of that file, and it holds no environment,
so a server started for such a window before the next launch gets the daemon's own.

**If Codex was updated meanwhile**, an open window gets a server of the release it runs, when `codex` is a link to one that is still
there (Codex's own installer makes such links). Otherwise it gets the new one, if that is a verified version.

**The one limit:** if Codex was replaced in place by a release that agent-link has not verified, the window cannot come back. agent-link
does not start that release, because the window would no longer be linked. Close the window and open its session again: with
`agent-link codex resume` once your Codex is a verified one, or with `codex resume` without agent-link. The session is kept. The window
shows only Codex's own "Couldn't reconnect to the app server", which agent-link cannot change; `agent-link candidates` lists the window
with the reason and what to do ([compatibility](compatibility.md#when-your-codex-is-refused)).

**If a keeper is killed**, its server goes on. It is used while it answers, and agent-link never ends it, because nothing would prove
that the process is its own. `daemon.log` and `agent-link stop` name its process so that you can end it.

### What other parts of agent-link may use

| To know or do | Use |
|---|---|
| Which Codex the launcher finds | `findCodex()` in `src/launch.ts`: `{bin, version}`, or an error that lists what was passed over |
| Which server it would use, and why | `chooseServer(bin)` in `src/launch.ts`: `{server, because, backend?}` |
| How a command line is treated | `planCodex(args)` in `src/codex-args.ts` |
| Whether an app-server answers, and its version | `serverVersion(socket)` in `src/codex-server.ts`, also through a proxy socket |
| The servers agent-link owns | `codex_servers` in the owner method `status` |
| What a stop would cut off | the owner method `daemon.usage` |
| Restart the daemon when nothing uses it | `agent-link restart` (`src/operate.ts`) |
| Stop the daemon and its servers | `stopDaemon(dir, force)` in `src/stop.ts`, or `agent-link stop [--force]` |
| Whether a socket path fits | `socketFits(path)` in `src/ipc.ts` |
| What setup made, and what another install left | [setup and uninstall](setup.md#for-other-parts-of-agent-link) |

`codex-windows.json`, the folders `u…` and the sockets `cx-…` are private to `src/codex-server.ts` and the keeper.

The Paradev pane reporter below belongs to the zsh launcher only.

## Templates

`src/install.ts` renders the files a user installs to put Codex and Grok on the agent-link network.
None of them is needed for `agent-link codex`. `agent-link templates <folder>` writes them for this install, Node binary and state directory. It never overwrites
a file, so use a new folder to make them again, for example after the install or Node moved. Review each file before you install it, and merge TOML sections
instead of duplicating them. Rendering is pure: `templates()` reads no files and writes nothing. Installing any of them is an
owner action; agent-link never edits `~/.grok/config.toml`, `~/.zshrc`, LaunchAgents or Superset scripts itself, and
`~/.codex/config.toml` only with [`agent-link setup --codex-config`](setup.md#the-entry-in-codexs-configuration-optional).

## API

```ts
import { templates, codexPassthrough, launchdLabel, codexServerName } from './install.js';
templates(projectRoot: string, stateDirectory: string): Record<string, string>  // file name -> content
```

Both arguments must be absolute (relative paths throw). The Node binary is the one running the
call (`process.execPath`); regenerate after moving the checkout or upgrading Node.

| File | Install as | What it does |
|---|---|---|
| `codex-mcp.toml` | append to `~/.codex/config.toml` | `[mcp_servers.agent-link]`: absolute Node + `<root>/dist/mcp.js`, `AGENT_LINK_STATE` in `env`, `default_tools_approval_mode = "approve"` on this server only. Codex reads it when its app-server starts, so one that already runs may need a [restart](#restart-the-shared-codex-daemon) |
| `grok-config.toml` | merge into `~/.grok/config.toml` | `[cli] use_leader = true`, with the accepted risk R-1 spelled out: no sandbox profile, Grok's own `permission_mode` (always-approve in the tested setup) |
| `local.agent-link.daemon.plist` | `~/Library/LaunchAgents/`, then `launchctl bootstrap gui/$UID …` | runs `node <root>/dist/daemon.js` with `RunAtLoad`, `KeepAlive`, `ThrottleInterval 10`, `AGENT_LINK_STATE`, a `PATH` that finds `codex`/`grok`, and logs to `<state>/agentlinkd.log`. Create the state directory (mode 0700) first: launchd opens the log before starting the daemon. The commands are in [The daemon](daemon.md#start-it-at-login-macos-optional) |
| `agent-link-codex.zsh` | `source` it from `~/.zshrc` | defines `agent_link_codex`, `codex` and `agent_link_codex_restart` |
| `superset-preset.json` | `superset scripts add --name … --command agent_link_codex --execution-mode split-pane` | a Superset script that runs `agent_link_codex`; it fails visibly ("command not found") if the zsh file isn't sourced, instead of silently starting an off-network Codex |
| `local.agent-link.codex-watch.plist` | `~/Library/LaunchAgents/`, from a checkout only | the [Codex watcher](https://github.com/tanxarx/agent-link/blob/main/docs/codex-watch.md): when Codex updates, and every 3 hours, it compares the new release with an admitted one, runs live checks in Superset, and admits the release if both pass |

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

The zsh function, `agent_link_codex`. It is optional: `agent-link codex` needs no sourcing.

For a TUI launch (bare `codex`, a prompt, `resume`, `fork`):

1. `command codex app-server daemon start`. On failure it prints Codex's output and returns that
   exit status; nothing else runs.
2. `AGENT_LINK_STATE=<state> <node> <root>/dist/cli.js ensure`. On failure, or if it doesn't print
   exactly one absolute path, it returns non-zero; Codex is not started. If the Codex server behind it has a version that is
   [not verified](compatibility.md), `ensure` says so on stderr, with what to do, and still succeeds: Codex opens and works, but the session does not join.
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
  and any call that already names `--remote`, `--no-daemon` or `--cloud`.
- No permission, approval or sandbox option is ever added or removed; the caller's are kept.

### In a Paradev pane

Under agent-link every Codex pane runs `codex --remote`, so Codex's native hooks (SessionStart,
Stop, SessionEnd) fire inside the shared `codex app-server`, not in the pane. The server inherits
the environment of whichever pane started it, so without the steps below every Codex session's
hooks report against that one pane, and Paradev records no resumable session id for the others.

A pane counts as a Paradev pane when it has a terminal id (`SUPERSET_TERMINAL_ID`, or
`PARADEV_TERMINAL_ID`) and `$SUPERSET_HOME_DIR/hooks/notify.sh` (or `$PARADEV_HOME_DIR/…`) is an
executable file. There the launcher changes two things; everywhere else it runs as above.

1. Step 1 runs with `SUPERSET_`/`PARADEV_` `TERMINAL_ID`, `TAB_ID`, `PANE_ID` and `WORKSPACE_ID`
   unset, for that command only. notify.sh then exits early for hooks that fire in the shared
   server instead of reporting them against the wrong pane. (Paradev's codex wrapper also stops
   reporting a SessionEnd for the pane when `daemon start` returns.) `ensure` and the TUI keep the
   pane's identity. An app-server that is already running keeps the environment it started with
   until it is restarted.
2. While the TUI runs, `node <root>/dist/pane-session.js <notify.sh> <shell pid> [job pids]` runs
   in the background (disowned, no terminal output). It seeds its copy of the Codex endpoint rows
   from `endpoints` (read after `hello` and before subscribing from its `seq`, on every
   reconnection, including after a `resync`), then applies the owner socket's `subscribe` events
   one at a time, in stream order, so a thread that changes while an earlier notification is still
   running is reported too. Rows are kept per endpoint: an older row replayed behind the snapshot
   only makes the pane ambiguous for a moment (nothing is sent), and a replayed row of an older
   generation than the one kept (a thread that has since rejoined) is ignored, so a departed thread
   is never sent again. Activity is kept simple on purpose: right after a reconnection, an older busy/idle
   replayed behind the snapshot can produce a duplicate or briefly stale Start/Stop, which the
   next live change corrects. Codex subagent threads (endpoint `subagent: true`) are never the pane's thread:
   while one is open in the TUI, the pane keeps the main thread it last reported. The joined Codex
   endpoint whose
   `pid` descends from the launching shell (and not from a job the shell already held, such as a
   suspended Codex) is this pane's. Each time its thread id changes (start, `/new`, `/resume`) the
   reporter runs, in the pane's environment,
   `SUPERSET_HOOK_HARNESS=codex notify.sh '{"hook_event_name":"SessionStart","session_id":"<thread id>"}'`,
   the same call Codex's own SessionStart hook makes. After that, each change in that thread's
   `activity` is sent the same way: idle → busy as `{"hook_event_name":"Start"}`, busy → idle as
   `{"hook_event_name":"Stop","session_id":"<thread id>"}`. The first state seen for a thread is a
   baseline (nothing is sent), a repeated state sends nothing, and `unknown` neither sends nor
   resets. If more than one endpoint matches, it reports
   nothing rather than a wrong id. It is event-driven: no polling of the daemon, and one `ps` only
   when an unknown Codex pid appears. notify.sh runs in its own process group, so stopping the
   reporter also ends a notification still in flight. The launcher kills the reporter when Codex
   returns (a zsh `always` block, so also on an interrupt); if the shell itself dies, the reporter
   notices within 2 s and exits. If `dist/pane-session.js` is missing (a launcher rendered for a
   checkout that has not been rebuilt), the launcher says so on stderr before Codex starts, and
   only step 1's change applies.

Trade-off: Codex's native hooks no longer reach Paradev from a pane. The reporter's Start/Stop
stand in for them (turn completion comes from agent-link's `activity`, which also goes busy for a
peer-message turn in that pane); Paradev's wrapper still sends Start on each typed turn (so a
duplicate Start is possible) and reports the session's end when Codex exits.

## Packaged CLI

An installed package generates no `local.agent-link.codex-watch.plist`: the watcher is part of the checkout only.

- `agent-link ensure` (`node <root>/dist/cli.js ensure`): honour `AGENT_LINK_STATE`; start
  agent-linkd if it isn't running (or confirm the launchd one is) and its Codex native proxy is
  listening; print **only** the proxy's absolute socket path and a newline on stdout; on any failure
  print the reason on stderr and exit non-zero. The launcher passes the exit status through.
- `agent-link stop`: stop the daemon recorded in the state directory's `daemon.json`, only if that pid is still the process
  that wrote the record. Prints what it did; exits 0 when none is running, non-zero when it cannot tell. Refuses while a linked Codex or Grok session is
  open, a Codex turn runs in a server of agent-link's own, or either cannot say what it is doing
  (a daemon from before 0.4.0 never can). `--force` cuts these off and names them. A server from before a daemon restart that is
  finishing its turn is not touched: its keeper ends it. It ignores
  `AGENT_LINK_SOCKET`. A launchd service with `KeepAlive` starts again: use `launchctl` for that one.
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
construction and failure handling, not native TUI behavior. The Paradev tests add a recording
notify.sh and a stand-in owner socket: the daemon start sees no pane identity, the reporter sends
each new thread id of this pane's Codex (a grandchild of the shell) and never another pane's, a
departed one or a non-Codex one, threads that change during a slow notification are all sent in
order, earlier jobs are skipped, the reporter and any notification it is running are gone when
Codex returns or the shell is killed, and a missing reporter is announced.

`npm run check:ex6` separately passed real native Codex request/reply, close, resume and fork:
resume preserved the original endpoint with a new generation, fork joined a distinct native
thread, and both retained the exact caller folder. `check:ex1` covers the production proxy/MCP
paths across all four real harnesses. Actual CLI template generation and no-overwrite behavior
also passed. See [acceptance findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-acceptance.md).

Persistent launchd installation, user configuration merging and Grok ask-first approvals were
not performed or claimed tested. They remain owner actions; a parsed plist is not an installed
service.
