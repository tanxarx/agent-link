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
[Validation](#validation) for what is tested now. What changed: [releases](https://github.com/tanxarx/agent-link/releases).

## Prerequisites

- Node **>=22.13** and npm. Node 22 may print an experimental SQLite warning.
- The native discovery used here was observed on macOS (`ps`, `lsof`, Unix sockets); the optional
  persistent service template is macOS launchd-specific.
- Codex **0.162.x–0.164.x**, **0.173.x**, **0.178.0** or **0.180.0**, or a release that the optional
  [Codex watcher](docs/codex-watch.md) admitted on your machine (`<state>/codex-admitted.json`). Any other release is
  refused, by the app-server's version (`thread.cliVersion`): its sessions work as usual but do not join. The
  evidence for the built-in releases is in [`docs/`](docs/) (`findings-*`).
- Grok **1.0.52**; other releases are refused in the same way.
- For spawned workers: `tmux`.
- Claude Code with its native cross-session messaging enabled and accepting inbound messages;
  Pi with **[pi-claude-link](https://github.com/alonw0/pi-claude-link) already installed/enabled**.
  Their native messaging tools/extension, registry entries and inbox sockets must work first.
  agent-link does not install these prerequisites or replace their permissions.

This is a **local single-user MVP**, not an authenticated multi-user network. Claude/Pi sender
identity is claimed by the native peer frame and checked against live registry/process bindings;
that is not cryptographic authentication.

## Build and choose state

From the checkout:

```sh
npm ci
npm run build
export AGENT_LINK_STATE="$PWD/.build/runtime/manual"
```

Use the **same absolute state path** in every terminal, daemon and generated configuration.
The default without this variable is `~/.local/state/agent-link`. Running the daemon creates runtime
state and, with peer discovery enabled, native peer registry/socket stubs; generating templates
alone does not start it. All runtime/configuration installation steps below are owner actions.

## Generate and explicitly install templates

```sh
node dist/cli.js templates .build/install
```

This generates checkout-, Node-binary- and state-specific files, **not installed configuration**.
It never overwrites an existing output file (use a fresh output directory to regenerate). Regenerate
if the checkout or Node path changes. Review [`docs/launcher.md`](docs/launcher.md) and each file
before installing; merge existing TOML sections rather than duplicating them.

| Generated file | Owner's explicit action |
|---|---|
| `codex-mcp.toml` | Merge into `~/.codex/config.toml`. It runs `dist/mcp.js` with the chosen state and pre-approves only this server's `send`, `reply`, `list_agents`, `message_status`, `inbox` tools. Apply it before starting the shared Codex app-server; an already-running server may need an owner-managed restart. |
| `grok-config.toml` | Merge `[cli] use_leader = true` into `~/.grok/config.toml`. Review the Grok risk below first; the template does not remove a sandbox profile or change `permission_mode`. |
| `agent-link-codex.zsh` | Source the reviewed file in an interactive zsh; optionally add its absolute `source` path to your own `~/.zshrc`. It defines `agent_link_codex`, `codex` and [`agent_link_codex_restart`](docs/launcher.md#restart-the-shared-codex-daemon). |
| `superset-preset.json` | Optionally create a Superset split-pane script running `agent_link_codex`, as described in `docs/launcher.md`. The shell must source the launcher first. |
| `local.agent-link.daemon.plist` | Optionally install/load the service yourself, instead of running the foreground daemon. Create the chosen state directory with mode 0700 **before** loading: launchd opens its logs first. |
| `local.agent-link.codex-watch.plist` | Optionally install/load the Codex watcher ([`docs/codex-watch.md`](docs/codex-watch.md)): when Codex updates, and every 3 hours, it compares the new release with an admitted one and runs live checks in Superset. It admits the release if both pass, and notifies you otherwise. |

For example, after review, the optional launchd installation is an owner-run operation:

```sh
mkdir -p -m 700 "$AGENT_LINK_STATE" "$HOME/Library/LaunchAgents"
cp .build/install/local.agent-link.daemon.plist "$HOME/Library/LaunchAgents/"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.agent-link.daemon.plist"
```

The service uses the absolute paths rendered at generation time and logs to
`<state>/agentlinkd.log`. **agent-link never automatically edits** Codex/Grok config, shell startup
files, LaunchAgents or Superset settings. Do not start a second daemon against the same state.

## Manual daemon and operator CLI

For a foreground daemon (without launchd):

```sh
node dist/daemon.js
```

In a second terminal, export the same `AGENT_LINK_STATE` and run:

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
Stop a foreground daemon with Ctrl-C (SIGINT), or manage the installed service via launchd.

State includes `mail.sqlite`, `daemon.json`, `tools.sock` and `codex.sock`. Restart can remove only
exact recorded socket inodes belonging to a proven-dead daemon. Unknown/replaced sockets are not
blindly unlinked: inspect ownership and ensure no daemon is running before manual intervention.
Do not delete the mailbox to clear a socket error.

## Join visible sessions

### Codex: use the native proxy launcher

After merging the MCP configuration and building, in an interactive **zsh**:

```sh
source .build/install/agent-link-codex.zsh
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
node dist/cli.js spawn codex --name w1 --cwd ~/Projects/app --scope app-refactor --json   # tmux al-w1, joined as w1, READY
node dist/cli.js workers --json        # activity, waiting on human, pending messages
node dist/cli.js kill w1 --json        # interrupt + stop its commands in the app-server, TUI, pane
```

Scope text comes only from owner files in `~/.config/agent-link/scopes/` (or `scopes` in
`config.json`). Failures are named (`trust_prompt` with its path, `update_menu`, `version_refused`,
`join_timeout`, `ready_timeout`) and leave nothing running. The spawning Claude session gets short
pushed events. See [spawned workers](docs/spawn.md).

### The `agent-link` skill for agents

[`skills/agent-link/SKILL.md`](skills/agent-link/SKILL.md) tells any session how to use the network:
finding peers, request and reply conventions per harness, what delivery states mean, how to treat a
received peer message, and how to report a session that has not joined. It is the one source for these
rules for agents; this README stays the owner's reference. Install it by linking the folder, so it
follows this checkout (owner action):

```sh
ln -s "$PWD/skills/agent-link" ~/.claude/skills/agent-link    # Claude Code
ln -s ~/.claude/skills/agent-link ~/.agents/skills/agent-link # Codex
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
daemon startup, so restart deliberately after changes. Minimal example to disable unused paths:

```json
{
  "codex": { "backend": "/absolute/path/to/app-server-control.sock" },
  "peers": false,
  "grok": false
}
```

Supported optional fields (omit a block for defaults; set it to `false` to disable):

| Block | Fields/defaults |
|---|---|
| `codex` | `backend`: `~/.codex/app-server-control/app-server-control.sock`; `steer`: `false` (owner opt-in: deliver into a busy thread's running turn with `turn/steer`; a thread attached mid-turn is steerable from its next turn) |
| `peers` | `registry`: `~/.claude/sessions`; `socketDir`: private owned native socket directory (auto-selects from the platform temp `cc-socks`, `/tmp/cc-socks`, `/tmp/cc-socks-<uid>` candidates) |
| `grok` | `binary`: `grok`; `leaderSockets`: array, default `["~/.grok/leader.sock"]`; `registry`: `~/.grok/active_sessions.json`; `node`: running Node binary; `stallMs`: 300000, `submitMs`: 15000, `interactionMs`: 10000 |
| `scopes` | A folder path, not a block: the owner's scope files for spawned workers; default `~/.config/agent-link/scopes` |
| `codexRepair` | `true` lets the Codex watcher repair, merge and deploy agent-link by itself when a Codex release breaks it; default off. Experimental: read [Repair](docs/codex-watch.md#repair) first. The watcher reads it, not the daemon |

The `~` paths above describe defaults, **not JSON tilde expansion**; use absolute paths in your
configuration. Grok's MCP script/socket are supplied by the daemon, not configurable fields.

`AGENT_LINK_STATE` chooses the state directory. `AGENT_LINK_SOCKET` optionally overrides the
owner-control/MCP socket (default `<state>/tools.sock`); keep it consistent across clients and
daemon, with a private owned parent directory. Generated templates capture the state path, not a
custom socket override. `AGENT_LINK_GROK_TOKEN` is adapter-managed, not an owner-assigned identity.

## Validation

`npm test` runs the whole suite offline (about five minutes): mailbox and router, the Codex proxy, stubs, launcher, spawned
workers in a real tmux, the watcher and its repair, crash recovery. [CI](.github/workflows/ci.yml) runs the same on every pull
request and every push to `main`, on GitHub's Intel Macs. Neither uses a real Codex, Claude, Pi or Grok: the live scripts do,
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

For local development:

```sh
npm run build
npm test          # needs macOS and tmux
npm run demo
```

The demo is **offline**, with a demonstration adapter. It is not live integration evidence. Live
scripts require separate owner authorization for model calls, sessions and native runtime writes;
do not run them as an ordinary unit-test step.

## Further reading

- [`WORKFLOW.md`](WORKFLOW.md): how a change gets from a goal to the running daemon, and what CI covers.
- [`docs/spawn.md`](docs/spawn.md): spawned Codex workers, their states, events and limits.
- [`docs/owner-api.md`](docs/owner-api.md): versioned app socket contract, cursors/events, explicit owner resolution and audit.
- [`docs/launcher.md`](docs/launcher.md): generated artifacts, exact argv rules and local test limits.
- [`docs/codex-watch.md`](docs/codex-watch.md): how new Codex releases are checked and admitted, and the optional repair.
- [`docs/findings-2026-10-15-remote.md`](docs/findings-2026-10-15-remote.md): Codex top-level identity metadata, remote cwd and folder trust.
- [`docs/findings-2026-10-15-lifecycle.md`](docs/findings-2026-10-15-lifecycle.md): why saved threads/MCP process lifetime alone cannot prove a visible TUI.
- [`docs/design-overview.md`](docs/design-overview.md), [`docs/diagrams/`](docs/diagrams/): revision-4 design background; dated proposal text is not current validation status.
- [`docs/`](docs/), [`research/`](research/), [`spikes/`](spikes/): earlier evidence/reviews and throwaway experiments (not production launchers).
- [`THIRD_PARTY.md`](THIRD_PARTY.md): native Claude peer protocol attribution.
