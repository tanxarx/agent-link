# How agent-link works

agent-link connects **visible** Claude Code, Codex, Pi and Grok sessions on one computer. A Node daemon owns a durable SQLite mailbox and
translates between the messaging of Claude Code and Pi, the Codex app-server and the Grok leader. It does not wrap the sessions or type into them, and changes
none of their approval or trust settings. Claude Code and Pi reach each other directly, without it.

## Trust

This is a local bridge for one user, not a sandbox and not a secure boundary between agents. The identity of a Claude Code or Pi sender is what
its own message claims, checked against the live registry and process. That is not cryptographic authentication. Any program that runs as your
user can use the daemon's socket. [What counts as a vulnerability](https://github.com/tanxarx/agent-link/blob/main/SECURITY.md).

A delivered message normally starts a turn in the session that receives it, which uses that agent's account. A Claude Code session that
[bypasses permission prompts](https://code.claude.com/docs/en/cross-session-messaging#control-inbound-messages) may hold an
incoming message until you approve it. agent-link does not change either setting.

## How a session joins

### Codex

The daemon sits between the terminal and the Codex app-server as a proxy. It sees which thread is on screen and sends peer turns
on that same native client. A Codex that is connected to the app-server directly, `exec` or a helper thread is not a joined
sender or recipient. No permission, sandbox or approval option is added or removed, and Codex's own **folder-trust prompt** is
for you to answer, never agent-link. Exact rules and limits: [launcher](launcher.md). Evidence:
[findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-26-owned-codex-server.md).

### Claude Code and Pi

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

Grok joins through its leader: [Pi and Grok](optional-agents.md).

## Tools and identity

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

## What delivery means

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

## Files in the state directory

`~/.local/state/agent-link`, or `AGENT_LINK_STATE`, is private to you (mode 0700). It holds the messages (`mail.sqlite`, not encrypted), your
[settings](configuration.md) (`config.json`), what [setup](setup.md) made (`setup.json`), logs, the record of the running daemon (`daemon.json`) and its
sockets (`tools.sock`, `codex.sock` and others).

Messages stay until you delete the mailbox: `agent-link uninstall --delete-mailbox`.

A restart can remove only
exact recorded socket inodes belonging to a proven-dead daemon. Unknown/replaced sockets are not
blindly unlinked: inspect ownership and ensure no daemon is running before manual intervention.
Do not delete the mailbox to clear a socket error.
