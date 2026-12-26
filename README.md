# agent-link

[![CI](https://github.com/tanxarx/agent-link/actions/workflows/ci.yml/badge.svg)](https://github.com/tanxarx/agent-link/actions/workflows/ci.yml)

Local messaging between **visible Claude Code, Pi, Codex and Grok TUIs**. A Node/TypeScript daemon
owns a durable SQLite mailbox and translates native peer, Codex app-server and Grok ACP protocols.
It does **not** wrap the TUIs or inject keystrokes. Sessions keep their own approval/trust UI.

What it does:

- **Messages** between visible sessions, as requests with a matched answer or as notifications, kept in a durable mailbox
  ([delivery meaning](#mcp-tools-identity-and-delivery-meaning)). Claude and Pi reach each other directly, without it.
- **[Spawned Codex workers](#spawned-codex-workers)**: a session opens visible Codex TUIs, directs them and stops them.
- **[Codex updates](docs/codex-watch.md)**: an optional watcher checks each new Codex release and admits it when nothing
  agent-link relies on has changed.
- **An [owner socket API](docs/owner-api.md)** for apps: endpoints and their activity, messages, events, and settling
  uncertain deliveries.

This is a single-user local bridge, not a sandbox or a secure boundary between agents. All twelve routes between the four
harnesses passed a live run in October 2026 ([evidence and limits](docs/findings-2026-10-15-acceptance.md)); see
[Validation](#validation) for what is tested now. What changed: [changelog](CHANGELOG.md).

## Prerequisites

**Support:** macOS preview. WSL2 verification pending. Claude Code and Codex are the supported pair; Pi is best effort and
Grok is optional.

- macOS (or Ubuntu, with the limits [below](#supported-platforms)), with Node **>=22.13** and npm. Node 22 may print an experimental SQLite warning.
- **Claude Code 2.1.224 or later**, signed in. `/list-agents` must work in a session
  ([Claude's messaging requirements](https://code.claude.com/docs/en/cross-session-messaging#availability)).
- **Codex**, signed in, at one of these versions (`codex --version`):
  <!-- compat:codex-list -->
  **0.162.x–0.164.x**, **0.173.x**, **0.178.0**, **0.180.0**.
  <!-- /compat:codex-list -->
  Any other release is refused, by the version of Codex's background server: its sessions work as usual but do not join, also when
  the number lies between two of these. Codex can update that server by itself, so a setup that worked can move to a release that
  is refused. The launcher and [`candidates`](#when-a-session-is-missing) then say so, with what to do.
  [Compatibility](docs/compatibility.md) has the evidence, the Claude Code versions and the steps.

Only for the features that need them: macOS and `tmux` for [spawned workers](#spawned-codex-workers);
**[pi-claude-link](https://github.com/alonw0/pi-claude-link)** for Pi; Grok **1.0.52** (other releases are refused).
agent-link does not install these or replace their permissions.

This is a **local single-user MVP**, not an authenticated multi-user network. Claude/Pi sender
identity is claimed by the native peer frame and checked against live registry/process bindings;
that is not cryptographic authentication.

### Supported platforms

| Platform | Messaging | Worker spawning |
|---|---|---|
| macOS | Preview | Preview |
| Ubuntu on WSL2 | **WSL2 verification pending** | macOS only for now |
| Native Linux | Best effort | macOS only for now |
| Native Windows, WSL1, or one agent on Windows and the other inside WSL | Not supported | Not supported |

"Pending" means: the offline tests and an install of the packed file pass on GitHub's Ubuntu runners, and real Claude Code and
Codex sessions inside WSL2 have not been tried. [Platforms](docs/platforms.md) has the details and the (untested) setup rules for
WSL2. If you have such a machine, [the WSL2 check](docs/wsl2-check.md) is what is missing.

## First setup on macOS

Two things are required: agent-link's entry in Codex's configuration, and the Codex launcher. The launcher starts the
agent-link daemon when it is not running, so there is no service to install. You do **not** need a foreground daemon, launchd,
Superset or tmux.

Use Terminal with zsh, the macOS default (from bash, type `zsh` first). The steps assume the default folders `~/.codex` and
`~/.claude`, and [the default state directory](#optional-daemon-configuration-and-environment).

**1. Get it and build it.** Any folder works. Keep the checkout where it is afterwards: the generated files contain its path.

```sh
git clone https://github.com/tanxarx/agent-link.git
cd agent-link
npm ci
npm run build
```

**2. Leave Grok off.** This writes a small settings file, unless you already have one. Claude Code and Codex stay on.

```sh
mkdir -p -m 700 ~/.local/state/agent-link
[ -e ~/.local/state/agent-link/config.json ] || echo '{ "grok": false }' > ~/.local/state/agent-link/config.json
```

**3. Tell Codex about agent-link.** These commands write files into this checkout and print the entry that Codex needs:

```sh
node dist/cli.js templates .build/install
cat .build/install/codex-mcp.toml
```

Paste what the second command printed at the end of `~/.codex/config.toml` (create the file if you have none). If the file already
has an agent-link entry, replace that one instead. The entry runs `dist/mcp.js` and pre-approves agent-link's own five tools
(`send`, `reply`, `list_agents`, `message_status`, `inbox`) and nothing else. Codex should now list `agent-link` as enabled. If it prints an error instead, take the pasted lines out again:
something else in the file clashes with them.

```sh
codex mcp list
```

**4. Open Codex through the launcher.** Still in the checkout, load the launcher, go to your own project (here
`~/Projects/my-app`) and start Codex:

```zsh
source .build/install/agent-link-codex.zsh
cd ~/Projects/my-app
codex
```

**Loading that file redefines `codex` in this one shell**: here, `codex` now means "Codex, joined to agent-link". Other
terminals keep the ordinary `codex`. In this shell, `command codex` still runs the ordinary one, and `unfunction codex` gives the
name back and leaves `agent_link_codex` as the way to open a joined session. If agent-link cannot connect, the launcher says why
and does not open an unlinked session. Codex may ask whether you trust the folder; that question is yours to answer.

**5. Open Claude Code** as usual, in a second terminal. A name makes it easy to address:

```sh
claude --name reviewer
```

### First messages

**From Codex to Claude.** Type this in Codex:

```text
Use agent-link to send a request to reviewer. Ask it to reply once with exactly PONG-42, without reading files or running commands. Finish your turn after sending.
```

The answer comes back into that Codex session as a new message.

**From Claude to Codex.** Run `/list-agents` in Claude to see the Codex session's name, such as `codex-1a2b3c4d`. Then type this,
with that name:

```text
Use SendMessage to send codex-1a2b3c4d exactly the next line, then finish your turn.
[agent-link request] Reply once with exactly PONG-43. Do not read files or run commands.
```

Keep `[agent-link request]` at the very start of the message. It is what makes agent-link expect an answer and match it to
your question. Without it, the message is only a notification and nobody owes a reply.

Each message starts a turn in the session that receives it, which uses that agent's account. A Claude session that
[bypasses permission prompts](https://code.claude.com/docs/en/cross-session-messaging#control-inbound-messages) may hold an
incoming message until you approve it. agent-link does not change either setting.

### When a session is missing

In Claude, `/list-agents` shows the sessions it can reach. From the checkout:

```sh
node dist/cli.js list
node dist/cli.js candidates
```

`list` shows who has joined, plus the internal `agent-link` service. `candidates` shows sessions that were found but refused,
each with a `code` and a `reason`; `[]` means none were. A Codex session in neither list was most likely opened without the
launcher. If Codex has joined but says it has no agent-link tools, its background server was started before step 3: when no
Codex work is running, run [`agent_link_codex_restart`](docs/launcher.md#restart-the-shared-codex-daemon) in the shell from
step 4.

### Later sessions, updates and undoing it

For a new terminal or after a reboot, load the launcher again by its full path, or add that `source` line to your `~/.zshrc`.
In `~/.zshrc` it redefines `codex` in **every** interactive zsh.

After updating or rebuilding, stop the daemon from the checkout while no joined session is working. The next launch starts the
new one. A Codex session that was open may need to be reopened:

```sh
node dist/cli.js stop
```

To undo the setup: stop the daemon that way, remove the `[mcp_servers.agent-link]` and `[mcp_servers.agent-link.env]` tables from
`~/.codex/config.toml`, remove the `source` line if you added one, and remove the [skill links](#the-agent-link-skill-for-agents)
if you made them. Your messages stay in `~/.local/state/agent-link`.

## Install the command

The setup above runs agent-link from its checkout. You can install it as a command instead, so that nothing depends on where
the checkout is. The package is **not on the npm registry yet**, so make it from the checkout, after `npm ci`:

```sh
npm pack
npm install -g ./tanxarx-agent-link-0.4.0.tgz
agent-link --version
```

Once it is published, `npm install -g @tanxarx/agent-link` will replace the first two lines. That command does not work today.
Installing changes no settings and starts nothing.

Then follow steps 2 to 5 above, with `agent-link` in place of `node dist/cli.js`, and put the generated files in a folder of your
own. Use one install or the other: both would serve the same messages.

```sh
agent-link templates ~/.config/agent-link/install
cat ~/.config/agent-link/install/codex-mcp.toml
```

Load the launcher in step 4 with `source ~/.config/agent-link/install/agent-link-codex.zsh`. Generated files contain the paths of
the install and of Node, so make them again, in a new folder, if either moves. A Node version manager keeps separate global
packages for each Node version.

To give your agents the [skill](#the-agent-link-skill-for-agents) from the installed package:

```sh
mkdir -p ~/.claude/skills ~/.agents/skills
[ -e ~/.claude/skills/agent-link ] || [ -L ~/.claude/skills/agent-link ] || ln -s "$(npm root -g)/@tanxarx/agent-link/skills/agent-link" ~/.claude/skills/agent-link
[ -e ~/.agents/skills/agent-link ] || [ -L ~/.agents/skills/agent-link ] || ln -s "$(npm root -g)/@tanxarx/agent-link/skills/agent-link" ~/.agents/skills/agent-link
```

To update, install the new package and run `agent-link stop`. To remove it, [undo the setup](#later-sessions-updates-and-undoing-it),
then run `npm uninstall -g @tanxarx/agent-link`.

## Generate and explicitly install templates

`node dist/cli.js templates .build/install` (step 3 above) generates checkout-, Node-binary- and state-specific files, **not
installed configuration**. It never overwrites an existing output file (use a fresh output directory to regenerate). Regenerate
if the checkout or Node path changes. Review [`docs/launcher.md`](docs/launcher.md) and each file
before installing; merge existing TOML sections rather than duplicating them.

| Generated file | Needed? | Owner's explicit action |
|---|---|---|
| `codex-mcp.toml` | **Required** | Merge into `~/.codex/config.toml`. It runs `dist/mcp.js` with the chosen state and pre-approves only this server's `send`, `reply`, `list_agents`, `message_status`, `inbox` tools. Apply it before starting the shared Codex app-server; an already-running server may need an owner-managed restart. |
| `agent-link-codex.zsh` | **Required** | Source the reviewed file in an interactive zsh; optionally add its absolute `source` path to your own `~/.zshrc`. It defines `agent_link_codex`, `codex` and [`agent_link_codex_restart`](docs/launcher.md#restart-the-shared-codex-daemon). |
| `local.agent-link.daemon.plist` | Optional | Install/load the service yourself, to keep the daemon running from login instead of from the first Codex launch. Create the chosen state directory with mode 0700 **before** loading: launchd opens its logs first. |
| `superset-preset.json` | Optional | Create a Superset split-pane script running `agent_link_codex`, as described in `docs/launcher.md`. The shell must source the launcher first. |
| `grok-config.toml` | Optional | Merge `[cli] use_leader = true` into `~/.grok/config.toml`. Review the Grok risk below first; the template does not remove a sandbox profile or change `permission_mode`. |
| `local.agent-link.codex-watch.plist` | Optional | Install/load the Codex watcher ([`docs/codex-watch.md`](docs/codex-watch.md)): when Codex updates, and every 3 hours, it compares the new release with an admitted one and runs live checks in Superset. It admits the release if both pass, and notifies you otherwise. |

For example, after review, the optional launchd installation is an owner-run operation. Stop a daemon that the launcher
started first ([as above](#later-sessions-updates-and-undoing-it)):

```sh
mkdir -p -m 700 ~/.local/state/agent-link ~/Library/LaunchAgents
cp .build/install/local.agent-link.daemon.plist ~/Library/LaunchAgents/
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/local.agent-link.daemon.plist
```

The service uses the absolute paths rendered at generation time and logs to
`<state>/agentlinkd.log`. **agent-link never automatically edits** Codex/Grok config, shell startup
files, LaunchAgents or Superset settings. Do not start a second daemon against the same state.

## Manual daemon and operator CLI

The launcher starts the daemon for you. To watch one in the foreground instead, stop the running one first and use:

```sh
node dist/daemon.js
```

These commands work from the checkout while a daemon is running:

```sh
node dist/cli.js status
node dist/cli.js list
node dist/cli.js trace
node dist/cli.js trace msg_REPLACE_WITH_REAL_ID
node dist/cli.js pause
node dist/cli.js resume
```

- `status`: pause state, joined endpoint count, queued/unknown counts, proxy path and configured
  adapter readiness. Readiness does **not** prove a live harness is connected.
- `list`: joined endpoints, including exact ids/generations and native bindings (and the status
  service). Use exact endpoint ids when names collide.
- `trace`: stored messages; with an id, the message plus submission attempts, notices and owner-action audit.
- `pause` / `resume`: persistently stop/re-enable queued delivery. Pause does not cancel a turn
  already submitted; expiry still runs.

App clients should use the [versioned owner API](docs/owner-api.md), not poll the whole `trace`
mailbox. CLI equivalents include `hello`, `endpoints --include-left`, `candidates`,
`messages '{"after_seq":0}'`, `subscribe 0`, and explicit
`resolve <id> <done|drop|resend> [--confirm-duplicate]`. Try `npm run demo:owner` for an offline
walkthrough with native discovery disabled. **Restart your daemon deliberately after upgrading**
to load the new socket methods; compilation does not replace an already-running process.

These inspection/control commands need a running daemon. `node dist/cli.js ensure` is different:
it starts a detached daemon if needed, logs to `<state>/daemon.log`, and prints only the absolute
Codex proxy socket path when available. The Codex launcher uses it; it fails if Codex is disabled.
`node dist/cli.js stop` stops the daemon that the state directory's own record names, and nothing if none runs. Stop a
foreground daemon with Ctrl-C (SIGINT), and manage an installed service via launchd, which restarts one that was stopped.

State includes `mail.sqlite`, `daemon.json`, `tools.sock` and `codex.sock`. Restart can remove only
exact recorded socket inodes belonging to a proven-dead daemon. Unknown/replaced sockets are not
blindly unlinked: inspect ownership and ensure no daemon is running before manual intervention.
Do not delete the mailbox to clear a socket error.

## Join visible sessions

### Codex: use the native proxy launcher

In a zsh that has [loaded the launcher](#first-setup-on-macos), each of these opens a joined session:

```sh
codex
codex resume
codex fork
codex -C /absolute/path/to/project
```

The function starts the shared upstream with `codex app-server daemon start`, obtains the
agent-link proxy via `ensure`, and connects the TUI to `--remote unix://<state>/codex.sock`.
The proxy observes the exact TUI thread attachment/disconnect and sends peer turns on that same
native client. A direct-upstream TUI, `exec` or helper thread is not a joined sender/recipient.

Bare/prompt launches, `resume` and `fork` are routed through the proxy. The launcher inserts
`--remote` after `resume`/`fork` and adds **`-C "$PWD"` unless you supplied `-C`/`--cd`**. Without
that flag, a remote thread can run in the app-server's folder instead of yours. Codex's own
**folder-trust prompt** may appear for a new exact path; only the owner answers it, never agent-link.

Non-TUI subcommands pass through unchanged, as do calls already specifying `--remote` or
`--no-daemon` (those may remain off-network). No permission, sandbox or approval option is added
or removed. In Superset, `command codex` still resolves through Superset's executable wrapper.
Launcher argv/failure behavior is locally tested; native live `resume` and `fork` also passed with
explicit cwd forwarding in an already-trusted folder. Persistent launchd installation remains manual.

### Grok: leader, visible conversation, one open session per TUI

After reviewing/merging the leader template, launch a visible Grok TUI:

```sh
grok --leader
```

Start a normal conversation yourself: **the home screen with no turn does not join**. The adapter
requires a matching live TUI PID/start time, a proven socket link to the configured leader,
resident roster membership, and conversation history. Saved history or leader residency alone
is not liveness. Discovery uses `~/.grok/active_sessions.json` and `~/.grok/leader.sock` by default.
agent-link attaches its own per-session MCP server through native `session/load`; there is no
shared static Grok MCP identity to configure manually.

Keep **one open session/tab per TUI process**. After `/new`, multiple open registry entries for
the same TUI make visibility ambiguous: **all that TUI's sessions fail closed and leave the
network**. Use a fresh single-session TUI to rejoin, and verify with `list`.

**Accepted risk, not an ask-first assurance:** Grok leader mode refuses a sandbox profile. The
approved/tested setup is unsandboxed with `permission_mode = "always-approve"`; a peer message can
therefore run tools without a prompt. agent-link does not remove a profile or change that mode;
a session retaining a sandbox profile stays off-network. A tested `--permission-mode default`
flag still did not make the leader ask. **Grok ask-first safety is not established or supported by
this MVP.** Native requests received by agent-link are refused, not approved, but that does not
prevent Grok itself from always-approving. See the [Grok findings](docs/findings-2026-10-15-grok.md).

### Claude Code and Pi: existing native messaging

Start normal visible sessions with their native messaging prerequisites enabled. The daemon scans
the native peer registry (default `~/.claude/sessions`) and verifies process/socket bindings.
Codex/Grok endpoints appear as native peer stubs anchored on dedicated real PIDs. On macOS each
anchor is `/bin/cat`, shown as `agent-link-anchor` in `ps`; elsewhere it is a Node helper. Use Claude's
`ListAgents`/`SendMessage` or Pi's `claude-link` tool; no agent-link MCP configuration is required
for these two harnesses. Claude/Pi direct peer routes remain native, outside the mailbox.

For a request sent through a stub, put `[agent-link request]` at the **start** of the body.
For a reply, send to the original sender's stub and start with
`[agent-link reply_to=msg_REPLACE_WITH_REQUEST_ID]`, followed by whitespace/newline and the answer.
Unmarked messages are notifications. Follow the exact request id in the received frame, not a
name or whichever request was most recent.

### Spawned Codex workers

A session can start visible Codex workers itself and direct them over agent-link only:

```sh
node dist/cli.js spawn codex --name w1 --cwd ~/Projects/my-app --json
node dist/cli.js workers --json
node dist/cli.js kill w1 --json
```

`spawn` opens the worker in the tmux session `al-w1`, joined as `w1`, and returns once it is ready. `workers` shows activity,
waiting on a human, and pending messages. `kill` interrupts it and stops its commands in the app-server, its TUI and its pane.
It needs macOS and `tmux`; elsewhere `spawn` says so at once and creates nothing.

`--scope <name>` adds standing instructions from you. Scope text comes only from owner files in `~/.config/agent-link/scopes/`
(or `scopes` in `config.json`). Failures are named (`trust_prompt` with its path, `update_menu`, `version_refused`,
`join_timeout`, `ready_timeout`) and leave nothing running. The spawning Claude session gets short
pushed events. See [spawned workers](docs/spawn.md).

### The `agent-link` skill for agents

[`skills/agent-link/SKILL.md`](skills/agent-link/SKILL.md) tells any session how to use the network:
finding peers, request and reply conventions per harness, what delivery states mean, how to treat a
received peer message, and how to report a session that has not joined. It is the one source for these
rules for agents; this README stays the owner's reference. Messages work without it: each received message says how to
answer. To install it for Claude Code and Codex, run this from the checkout. It links the folder, so the skill follows this
checkout. A skill you already have under that name is left alone:

```sh
mkdir -p ~/.claude/skills ~/.agents/skills
[ -e ~/.claude/skills/agent-link ] || [ -L ~/.claude/skills/agent-link ] || ln -s "$(pwd -P)/skills/agent-link" ~/.claude/skills/agent-link
[ -e ~/.agents/skills/agent-link ] || [ -L ~/.agents/skills/agent-link ] || ln -s "$(pwd -P)/skills/agent-link" ~/.agents/skills/agent-link
```

## MCP tools, identity and delivery meaning

Codex and Grok expose the official-SDK MCP server's five tools (the harness may prefix their names):

| Tool | Arguments |
|---|---|
| `list_agents` | `{ "filter": "optional name substring" }` or `{}` |
| `send` | `{ "to": "exact endpoint id or unambiguous name", "body": "text", "kind": "request" }` (`kind` can also be `notification`) |
| `reply` | `{ "message_id": "original request id", "body": "answer" }` |
| `message_status` | `{ "message_id": "id sent or received by this session" }` |
| `inbox` | `{ "limit": 20 }` or `{}`: the caller's own waiting (queued) messages, oldest first, 1–50 per call |

There is no caller-supplied `from` or identity-registration tool. Codex identity is read only from
harness-set **top-level MCP `_meta`** (`x-codex-turn-metadata.thread_id`, `callId`, with consistency
checking of `threadId`), never model arguments. Grok identity comes from the per-session
`AGENT_LINK_GROK_TOKEN` environment of the MCP process attached by the leader. Neither method
joins an otherwise unjoined session. Working directory and display name are not identity.

- `accepted` means **durably stored**, not read or acted on. Finish the sending turn; do not block
  waiting for a reply. Bodies are limited to 16 KiB UTF-8; ambiguous names are rejected.
- `delivered` means native transport/submission acknowledgement, **not model action, approval or
  successful work**. Busy Codex/Grok sessions queue until idle. A queued message fails as expired
  after 10 minutes, except while its target is still joined and busy: then it keeps waiting for the
  turn to end. A request's 10-minute answer deadline starts when it is delivered. With
  `"codex": { "steer": true }` a busy Codex thread instead receives the message inside its running
  turn (`turn/steer`); that turn's final answer is never forwarded, so steered requests need an
  explicit `reply`. A busy Codex thread whose **goal is active** (`thread/goal/updated`, or the probe's
  `thread/goal/get`) is steered the same way without the owner's opt-in: Codex starts each next goal
  turn itself the moment one ends, so that thread is never idle and would otherwise never get its mail.
  A paused, completed or cleared goal waits for idle as before.
- `inbox` is pull delivery: a Codex/Grok session reads its own waiting messages at any time, even
  mid-turn. Each message read is marked `delivered` (reason `read via inbox`, an `inbox` attempt in
  `trace`) and is never pushed into the conversation afterwards; a request read this way stays open
  for 10 minutes from the read and is answered with `reply`. A message whose native submission is in
  flight is left to that submission. A retried call (same harness `callId`) returns the first read.
  Native Claude/Pi scheduling still applies. No synthetic Claude `delivered`/approval-release control receipt is sent.
- Requests correlate to exact endpoint generations and request/turn ids. Explicit replies close
  only their intended request; a clean, exactly attributed Codex/Grok turn can auto-forward one
  answer. Human-contaminated output is not auto-forwarded; notifications/answers owe no answer.
- An uncertain submission (including a crash around native submission) becomes `unknown` and is
  **not blindly retried**. Inspect `trace` and the real conversation before deciding what to do;
  resending as a new call may duplicate work. The owner API can mark it `resolved` (owner-confirmed
  arrival, **not** daemon-observed delivery), drop it with a sender notice, or explicitly resend
  with duplicate confirmation and provenance/audit. Durable call deduplication is not exactly-once action.
- Closed/rebound endpoints are not silently retargeted. Expiry/failure notices are notifications,
  not new requests. Pair/hop limits bound automatic exchanges.

## Optional daemon configuration and environment

`<state>/config.json` is optional; an absent file enables all three discovery paths. It is read on
daemon startup, so restart deliberately after changes. For Claude Code and Codex, without Grok:

```json
{ "grok": false }
```

Do not set `"peers": false` to leave Pi out: Claude Code and Pi share that path, so it turns Claude off too.

Supported optional fields (omit a block for defaults; set it to `false` to disable):

| Block | Fields/defaults |
|---|---|
| `codex` | `backend`: `~/.codex/app-server-control/app-server-control.sock`; `steer`: `false` (owner opt-in: deliver into a busy thread's running turn with `turn/steer`; a thread attached mid-turn is steerable from its next turn) |
| `peers` | `registry`: `~/.claude/sessions`; `socketDir`: private owned native socket directory (auto-selects, as Claude Code does, from `cc-socks` in `$XDG_RUNTIME_DIR`, `$CLAUDE_CODE_TMPDIR`, the temp folder and `/tmp`, then `/tmp/cc-socks-<uid>`) |
| `grok` | `binary`: `grok`; `leaderSockets`: array, default `["~/.grok/leader.sock"]`; `registry`: `~/.grok/active_sessions.json`; `node`: running Node binary; `stallMs`: 300000, `submitMs`: 15000, `interactionMs`: 10000 |
| `scopes` | A folder path, not a block: the owner's scope files for spawned workers; default `~/.config/agent-link/scopes` |
| `codexRepair` | `true` lets the Codex watcher repair, merge and deploy agent-link by itself when a Codex release breaks it; default off. Experimental: read [Repair](docs/codex-watch.md#repair) first. The watcher reads it, not the daemon |

The `~` paths above describe defaults, **not JSON tilde expansion**; use absolute paths in your
configuration. Grok's MCP script/socket are supplied by the daemon, not configurable fields.

**Another state directory (advanced).** The default is `~/.local/state/agent-link`. `AGENT_LINK_STATE` chooses another one.
Use the **same absolute path** in every terminal, daemon and generated file: export it before generating the templates, which
capture it. Keep it short: a Unix socket path may be 103 bytes long on macOS and 107 on Linux, and the daemon refuses a longer one.

`AGENT_LINK_SOCKET` optionally overrides the
owner-control/MCP socket (default `<state>/tools.sock`); keep it consistent across clients and
daemon, with a private owned parent directory. Generated templates capture the state path, not a
custom socket override. `AGENT_LINK_GROK_TOKEN` is adapter-managed, not an owner-assigned identity.

## Validation

`npm test` runs the whole suite offline (about five minutes): mailbox and router, the Codex proxy, stubs, launcher, spawned
workers in a real tmux, the watcher and its repair, crash recovery. [CI](.github/workflows/ci.yml) runs the same on every pull
request and every push to `main`, on GitHub's Intel Macs, and the messaging core also on Ubuntu. Neither uses a real Codex, Claude, Pi or Grok: the live scripts do,
on the owner's machine ([what runs where](WORKFLOW.md)).

Live evidence recorded by earlier builds (not a claim that these checks ran for the current version):

| Evidence | Scope / limitation |
|---|---|
| [`live-codex`](docs/findings-2026-10-15-build-codex.md) | Two real visible same-folder Codex TUIs: production MCP request, exact receiver turn/correlated answer, membership removal on close. |
| `node scripts/tui-steady.mjs` (`--plugin-list`) | A real Codex TUI through an isolated, freshly built proxy in front of the running app-server stays on one tunnel for 12 s with no reconnect screens; `--plugin-list` compares the >16 MiB `plugin/list` reply direct vs proxied. Read-only; leaves the launchd daemon alone. |
| `live-peers` (October 2026) | Real Claude, Pi and Codex TUIs, six directed routes and correlated replies; earlier failed runs and parser repair are recorded, not hidden. This is a **three-harness** check. |
| [`grok-live`](docs/findings-2026-10-15-grok.md) | Real Grok TUIs/leader and adapter, visible delivery, busy queue, ambiguity/close behavior and token identity via a **fixture MCP server**, not the production MCP. See ex1/ex5 below for final production MCP and native lifecycle coverage. |

`npm run check:ex1` through `npm run check:ex6` are the acceptance commands of the first messaging build, with
recorded passes from then. `ex1` launches the real four-harness matrix, including **production Grok MCP**;
`ex5` adds real Codex human-approval wait/queue/close and Grok busy/switch/close checks. `ex6` combines
CLI/launcher/config tests with real native Codex resume/fork/cwd checks.

The [acceptance findings](docs/findings-2026-10-15-acceptance.md) distinguish real TUI proof, native
protocol fixtures, offline tests and earlier failures. No persistent launchd installation or Grok
ask-first result is claimed. Unix socket paths must remain short, particularly on macOS.

For local development (`npm test` needs macOS and tmux):

```sh
npm run build
npm test
npm run demo
```

The demo is **offline**, with a demonstration adapter. It is not live integration evidence. Live
scripts require separate owner authorization for model calls, sessions and native runtime writes;
do not run them as an ordinary unit-test step.

## Further reading

- [`CHANGELOG.md`](CHANGELOG.md): what each version changes.
- [`WORKFLOW.md`](WORKFLOW.md): how a change gets from a goal to the running daemon, and what CI covers.
- [`docs/compatibility.md`](docs/compatibility.md): the verified Codex and Claude Code versions, and what to do when yours is refused.
- [`docs/spawn.md`](docs/spawn.md): spawned Codex workers, their states, events and limits.
- [`docs/owner-api.md`](docs/owner-api.md): versioned app socket contract, cursors/events, explicit owner resolution and audit.
- [`docs/launcher.md`](docs/launcher.md): generated artifacts, exact argv rules and local test limits.
- [`docs/codex-watch.md`](docs/codex-watch.md): how new Codex releases are checked and admitted, and the optional repair.
- [`docs/findings-2026-10-15-remote.md`](docs/findings-2026-10-15-remote.md): Codex top-level identity metadata, remote cwd and folder trust.
- [`docs/findings-2026-10-15-lifecycle.md`](docs/findings-2026-10-15-lifecycle.md): why saved threads/MCP process lifetime alone cannot prove a visible TUI.
- [`docs/design-overview.md`](docs/design-overview.md), [`docs/diagrams/`](docs/diagrams/): revision-4 design background; dated proposal text is not current validation status.
- [`docs/`](docs/), [`research/`](research/), [`spikes/`](spikes/): earlier evidence/reviews and throwaway experiments (not production launchers).
- [`THIRD_PARTY.md`](THIRD_PARTY.md): native Claude peer protocol attribution.

## License

[MIT](LICENSE). The Claude peer protocol helpers are derived from an MIT-licensed project ([notice](THIRD_PARTY.md)).
