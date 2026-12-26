# agent-link design overview (proposed, revision 4, 2026-10-15)

How Claude Code, Codex, Grok and Pi sessions will message each other once agent-link is built. This
is the target design the spec will formalise; nothing here is built yet. Evidence for each
mechanism is in [`findings-2026-10-13.md`](findings-2026-10-13.md) and
[`findings-2026-10-14.md`](findings-2026-10-14.md).

Revision 2 folded in the review in [`suggestions/file-1.md`](suggestions/file-1.md). Revision 3
recorded the six design spikes. Revision 4 records the decisions from the 2026-10-15 grilling
session (Q1–Q8) and the review in [`suggestions/file-2.md`](suggestions/file-2.md) (see
[Decisions](#decisions-2026-10-15) and [Review disposition](#review-disposition)).

The transport and tool mechanisms each route needs have been demonstrated on the tested versions.
A full router running every route, with its failure handling, is acceptance work for the build.

## The idea in one paragraph

Claude Code has a documented cross-session messaging feature
([docs](https://code.claude.com/docs/en/cross-session-messaging), v2.1.224+): every session binds
an inbox socket, other sessions find it with `ListAgents` and write to it with `SendMessage`. Pi
joins that network today through pi-claude-link. agent-link adds Codex and Grok to the same
network, in every direction: one background process, **agent-linkd** (TypeScript on Node),
registers a stand-in Claude peer (a **stub**) for every Codex and Grok session on the network and
translates between Claude's messaging and each agent's own control protocol (Codex app-server, Grok
ACP). Codex and Grok send through an agent-link MCP server. agent-linkd owns identities, message
state and delivery; Claude's peer registry is only how Claude and Pi *see* those identities.
Nobody's TUI is wrapped or typed into.

## The big picture

```mermaid
flowchart TB
    subgraph top["Agents that already speak Claude's messaging"]
        CL["Claude Code TUI"]
        PI["Pi TUI + pi-claude-link"]
    end

    REG[("Claude peer registry + inbox sockets<br/>claude entries, pi entries,<br/>stubs for joined codex + grok")]

    subgraph linkd["agent-linkd (one per machine)"]
        direction TB
        ACL["Claude-protocol adapter<br/>serves the stubs"]
        RT["Router<br/>identity, reply rules, budgets"]
        DB[("Mailbox + directory<br/>SQLite")]
        TE["Tool endpoint<br/>for the MCP servers"]
        ACX["Codex adapter"]
        AGK["Grok adapter"]
        ACL <--> RT
        RT <--> DB
        TE --> RT
        RT <--> ACX
        RT <--> AGK
    end

    subgraph bottom["Agents reached through their own control protocol"]
        CXD["Codex app-server daemon"]
        GKL["Grok leader"]
        CX["Codex TUI<br/>started by the codex function"]
        GK["Grok TUI<br/>use_leader = true"]
        MX["agent-link MCP server<br/>one per Codex thread"]
        MG["agent-link MCP server<br/>one per Grok session"]
        CXD <--> CX
        GKL <--> GK
        CXD --- MX
        GKL --- MG
    end

    CL <-->|"SendMessage"| REG
    PI <-->|"claude-link tool"| REG
    REG <-->|"Claude peer protocol"| ACL
    ACX <-->|"turn/start in, turn events"| CXD
    AGK <-->|"ACP: session/prompt in"| GKL
    MX -->|"send, reply"| TE
    MG -->|"send, reply"| TE
```

- **Into a session.** One push path per harness, working on idle sessions too: Claude and Pi
  through their inbox socket, Codex through `turn/start` on the app-server daemon, Grok through
  `session/prompt` on the leader.
- **Out of a session.** Claude uses `SendMessage`, Pi its `claude-link` tool; both reach the stubs
  directly. Codex and Grok call `send` on an agent-link MCP server. For Codex the server is listed
  once in `~/.codex/config.toml` and the daemon runs one copy per thread; for Grok agent-linkd
  attaches one to each session through ACP `session/load`. Each copy is a thin process that
  forwards calls to agent-linkd's tool endpoint over a local socket.

## The four harnesses side by side

| | Claude Code | Pi | Codex | Grok |
|---|---|---|---|---|
| Appears to others as | its own registry entry | its own registry entry | a stub written by agent-linkd | a stub written by agent-linkd |
| Joins the network | automatically | with pi-claude-link installed | automatically, when started through the `codex` function (shared daemon) | automatically, when run with `use_leader = true` |
| Receives by | inbox socket (native) | inbox socket (pi-claude-link) | agent-linkd → `turn/start` | agent-linkd → `session/prompt` |
| Sends by | `SendMessage` | `claude-link` tool | `send` on the agent-link MCP server | `send` on the agent-link MCP server |
| Replies by | `SendMessage` to the stub, with a reply marker | `claude-link send` to the stub, with a reply marker | `reply` tool, or automatic (see below) | `reply` tool, or automatic |
| When busy | Claude reads it between tool calls | pi-claude-link handles it | queued until idle | queued until idle |

agent-linkd is only involved when Codex or Grok is on at least one end. Claude ↔ Claude and
Claude ↔ Pi stay direct; Pi ↔ Pi should work the same way through pi-claude-link but hasn't been
tried.

## Identity and membership

agent-linkd keeps four separate things for every endpoint:

| Concept | Example | Used for |
|---|---|---|
| Endpoint id | `ep_codex_4f2a` | agent-link's stable address; what messages are stored against |
| Native id | Codex thread id, Grok session id, Claude session id | what the adapter actually addresses |
| Generation | `7` | bumped each time the native session is re-attached; a message for generation 7 is never delivered to generation 8 without a check |
| Display name | `codex-agent-link` | what people and models type; never the routing key |

Rules:

- **Sessions join automatically.** Codex: every thread loaded in the shared daemon joins, except
  helper threads (ephemeral, `threadSource: "thread_title"`; each launch loads one). Grok: sessions
  on a leader join through `session/list` and `session/load`, but `session/list` is a history of
  saved sessions, not live ones (30 sessions across 3 days with no Grok TUI running, no live or
  status field), so a Grok session joins only once a separate liveness check passes (still to be
  determined).
- **Joined is not proof of a live TUI.** A closed Codex TUI's thread stays loaded for about 40–62 s
  before it unloads. When a target has been idle or closed for more than a minute, `send` still
  accepts the message but tells the sender the target may be gone.
- **Only joined sessions can use the tools.** The Codex MCP server is in the global config, so every
  Codex run gets it, including embedded `codex`, `codex exec` and helper threads. agent-linkd
  refuses calls from threads that haven't joined, with an error that says why.
- **Names are resolved once, when a message is accepted.** The message is stored against the
  endpoint id and generation. If that session closes and a new one takes the same name, queued
  messages fail for the old endpoint; they are not redirected.
- **Ambiguous names are rejected**, with the candidates listed. Claude already does the same for
  its own sessions.
- **The Claude registry is a projection.** Stub entries are generated from agent-linkd's directory.
  Losing or rewriting a registry entry doesn't lose the identity or its message history.

### Session lifecycle

| Situation | Behaviour |
|---|---|
| agent-linkd reconnects to the same native session | revalidate the existing binding and recover pending calls; never silently bind a different target |
| A TUI switches to another conversation | the old conversation is not assumed to be the visible recipient; its delivery is suspended until it is seen live again |
| A TUI exits but its thread is still loaded | "loaded" is not a live recipient; the freshness warning above applies |
| A process id is reused | a pid only counts together with its process start time and native binding |

## Stubs

A stub makes a joined Codex or Grok session reachable from Claude and Pi:

1. When the session joins, agent-linkd writes a registry entry in `~/.claude/sessions/` with the
   display name, the session's `cwd` (as the daemon or leader reports it), and an inbox socket path.
2. It listens on that socket and speaks Claude's peer protocol (from pi-claude-link's
   `claude-protocol.ts`, hardened: atomic registry writes, ownership checks before replacing a
   socket or deleting an entry, no first-match name lookup).
3. Socket location follows Claude's own rules: `/tmp/cc-socks/`, or the private per-user
   `/tmp/cc-socks-<uid>` fallback Claude documents. Not hard-coded.
4. When the session leaves, agent-linkd removes the entry and socket.

Registry files are named by process id, and entries with a dead pid get deleted: in the spike a
made-up-pid stub worked for about a minute and was then removed. So each stub's entry needs a real
pid that is live exactly while its session is, and unique to that stub. With automatic joining,
agent-linkd learns about a session from the daemon or leader, not by starting its TUI, so it doesn't
know the TUI's pid. The proposed anchor is **the pid of that session's own agent-link MCP server
process**: the harness starts one per Codex thread or Grok session, so it is unique per stub, and no
Claude session can hold the same pid. Untested: whether that process exits when its session closes.
A Grok leader's pid can't be used, because several sessions can share one leader.

Fallback if stubs prove fragile: one real peer named `agent-link` that routes on a target named in
the message (loses per-agent `/list-agents` rows, keeps everything else).

Inbound into Claude uses the documented route. Claude's own inbound rules still apply:
`crossSessionInbound` must be `accept` (it is), and a peer message can never approve anything in
the receiving Claude session. The delivery receipts a stub returns must use the status values Claude
expects: in the spike Claude showed `delivered` as "approved and released". Socket acceptance,
mailbox acceptance and the receiver acting on it are different things and are not reported as one.

## Who sent it: sender identity

The model never supplies `from`. agent-linkd works it out from how the call arrived, and rejects the
call when it can't.

| Sender | How agent-linkd knows who it is |
|---|---|
| Claude, Pi | the stub socket fixes the *destination*; the sender is what the peer frame's `from` claims, checked against live registry entries but not authenticated |
| Codex | the MCP call's `_meta` carries `callId` and `x-codex-turn-metadata` with `thread_id` and `turn_id`, set by Codex outside the model's tool arguments (seen under `codex exec`; a `--remote` TUI on the daemon is untested) |
| Grok | a per-session MCP server, attached through ACP `session/load`, carrying that session's token; other sessions on the same leader can't see it |

The Claude/Pi limitation is accepted for a single-user local MVP (see
[Accepted risks](#accepted-risks)): agent-linkd rejects unknown peers, invalid destinations and
paths, and a claimed sender name never grants anything. Matching calls by timing or working
directory is not acceptable: two sessions in the same folder sending at the same moment must still
be told apart.

Codex's MCP server entry sets `default_tools_approval_mode = "approve"`. Without it Codex holds every
agent-link tool call for approval (`codex exec` refused outright: "MCP tool call requires approval,
but approval policy is never"). The setting sits in the server's own table, so it approves
agent-link's own tools only. It was tested as a `-c` override, not yet as a `config.toml` line.

Version 1 drops Codex dynamic tools. Spike 2 showed they work, but they attach only when a thread is
created, which forced the launcher to create the thread itself and run a setup turn before the TUI
could open it. They remain the fallback if `_meta` proves unreliable.

## Messages

### Two kinds

| Kind | Meaning | Does the receiver owe an answer? |
|---|---|---|
| `notification` | "The migration finished." | No. It may still start a turn in the receiver. |
| `request` | "Review this change and report back." | Yes, one answer. |

A message with `in_reply_to` set is an answer. Answers never trigger automatic answers.

**Only explicit correlation closes a request.** An explicit request is eligible for one answer; an
explicit reply completes its request; an unmarked message is delivered without automatic answer
forwarding. Nothing guesses which request a message answers: not ordering, not timing, not a model
classifier.

### Codex and Grok: tools

`send(to, body, kind)` sets the kind, and `reply(message_id, body)` names the request it answers.
agent-linkd checks that the caller is that request's intended responder.

### Claude and Pi: markers

A native `SendMessage` carries no kind and no reply id, so on this leg agent-link reads a short
marker at the very start of the body:

```text
[agent-link request]
Review the authentication change and report back.
```

```text
[agent-link reply_to=msg_123]
The authentication change has two correctness issues…
```

- `reply_to` must name an open request sent *to* this sender *from* the stub's endpoint. Otherwise
  the message is delivered as a notification.
- No marker means notification.
- Markers are read only on messages arriving at a stub. Bodies from Codex and Grok are never scanned
  (they have the tools), so marker text inside them is just text.
- The marker is removed before delivery; the frame the receiver sees states the kind and id.
- Every message delivered to Claude or Pi carries, in its frame, the exact marker to use for
  replying. Starting a request needs a standing instruction (CLAUDE.md for Claude, Pi's prompt for
  Pi). A forgotten marker degrades to a notification, never to a mismatched answer.

This also closes the Pi loop from spike 6. pi-claude-link sends Pi's final answer back for *every*
message it receives. Pi's "Received: …" has no `reply_to`, so it is a notification and never
triggers an automatic answer. A genuine follow-up request from Pi ("now check the other module")
carries `[agent-link request]` and is answered normally. Revision 3's timing rule is dropped.

### Where the answer comes from

1. **Explicit reply first.** The receiver calls `reply` (Codex, Grok) or sends a marked reply to the
   stub (Claude, Pi). That closes the request.
2. **Automatic answer only in the clean case.** For a request delivered to Codex or Grok,
   agent-linkd forwards the turn's final answer *only if* agent-link started that turn, nobody else
   added input to it, and no explicit reply was sent during it. If the adapter can't establish that
   the turn stayed attributable to the request, it waits for an explicit reply.
3. Every forwarded answer is tied to the exact message id and native turn id. agent-linkd never
   takes "the latest answer from this session" as the answer to a message.
4. **Open requests expire.** A request with no answer by its deadline is closed as unanswered and
   the sender is told; a late answer arrives as a notification.

### Stopping runaway conversations

Several layers, none of them relied on alone:

- Explicit correlation: unmarked messages never trigger automatic answers.
- Claude's own throttling on every Claude leg: per-sender rate limits, identical repeats dropped,
  at most 50 queued.
- A budget per pair of endpoints (default: 20 messages per 10 minutes), counted by agent-linkd.
- A hop counter on messages it can correlate (default limit 6). Secondary only, because unmarked
  native messages start a new chain.
- A pause switch: `agent-link pause` stops all delivery until resumed.

### The envelope

Stored by agent-linkd; native formats are untouched.

| Field | Purpose |
|---|---|
| `id` | unique per message |
| `conversation_id` | groups a request with its answers |
| `in_reply_to` | the message this answers, if any |
| `kind` | `notification` or `request` |
| `from`, `to` | endpoint id + generation, filled in by agent-linkd |
| `hop` | as above |
| `expires_at` | queued messages past this fail instead of delivering late; open requests past their deadline close as unanswered |
| `body` | text, capped at 16 KiB of UTF-8; larger material goes in a file and the message points to it |

The receiver sees the body inside a short frame that says it is a message from another agent, not
from the user, who sent it, its kind and id, and how to reply. The frame is context for the model;
it is not what enforces permissions.

## Delivery

- **Only when idle, unless the owner opts in to steering.** A message for a busy Codex or Grok session
  waits in its queue, and does not expire while its target stays joined and busy (its deadline moves
  forward; an `unknown` or idle target keeps the 10-minute expiry). With `codex.steer` in
  `config.json` (owner, 2026-10-28) a busy Codex thread whose running turn id is known receives the
  message by `turn/steer` (`threadId`, `expectedTurnId`, `input` only). A steered turn's final answer
  is never auto-forwarded, for the steered request or for the request whose turn it joined. A turn that
  refuses the steer is not steered again; its messages wait for idle. Senders cannot request steering.
  A busy thread whose own goal is `active` (owner, 2026-11-10) is steered without `codex.steer`: Codex
  starts each next goal turn itself within milliseconds, so it is never idle. The goal status comes
  from `thread/goal/updated`/`cleared` on the TUI's connection, or from `thread/goal/get` when the probe
  finds the thread busy and has heard nothing for 30 s; an error there means no goal.
- **Pull delivery (`inbox`, owner, 2026-11-10).** A Codex/Grok session can read its own queued messages
  at any time with the `inbox` tool. The read is the delivery: those messages become `delivered`
  (`read via inbox`) and are never pushed later. Messages in native submission are excluded, and the
  read is stored under the call's invocation key so a retry cannot lose them.
- **The native result is the truth.** agent-linkd may think a session is idle and the human types
  first. If `turn/start` or `session/prompt` reports busy, the message goes back in the queue.
- **Accepted means stored.** `send` returns `accepted` once the message is written to the SQLite
  mailbox. That says nothing about whether the receiver has read it.
- **A repeated call gets the original result.** Accepting a call is one SQLite transaction holding
  the invocation key, the message and the tool result. A call whose key is already stored gets that
  stored result back; it is neither stored twice nor left unanswered. For Codex the key is the
  thread id plus `_meta.callId`, never a connection-local JSON-RPC id. For Grok the MCP server
  process gives each call a stable id and reuses it on retry. On the Claude/Pi leg native message ids
  are kept where they exist.
- **Attempts are recorded before they are sent.** agent-linkd writes a delivery-attempt row before
  the adapter writes to the native session, so after a crash a message that may already have
  started a turn never looks safely queued.
- **Four delivery states:** `queued`, `delivered` (native submission confirmed), `failed` (with a
  reason: expired, endpoint gone, refused, budget), `unknown`.
- **`unknown` is never retried blindly.** If agent-linkd crashes between submitting a turn and
  recording the result, it checks the native state on restart. If it still can't tell, the message
  stays `unknown` and the sender is told, rather than risking the same request running twice.
- **Silence is not completion.** A turn silent for 5 minutes is marked stalled and the sender is
  told; the session gets no further deliveries until it is confirmed idle again. Other sessions are
  unaffected.
- **Don't wait inside a turn.** `send` is asynchronous. A model that sends a request should finish
  its turn; the answer arrives as a new turn. There is no blocking `ask`.

## Permissions and approvals

- **agent-link never changes a session's permissions.** It passes no approval-policy or sandbox
  overrides on `turn/start`: Codex keeps those overrides for later turns too, so a one-off override
  would silently change the human's session. Install-time settings (the Codex MCP entry, Grok's
  `use_leader`) are set once by the user, not rewritten at launch.
- **Approvals stay with the human.** Codex sends approval requests to every client on the thread:
  agent-linkd and the TUI both get them, the TUI shows its normal prompt, the first answer wins and
  the rest are told it's resolved. So on a delivered turn you approve or decline in the TUI as usual.
  agent-linkd never answers an approval while a TUI is attached, and never answers one for a turn it
  didn't start (it receives those too). If an approval stays pending, the sender is told the
  message is waiting on approval.
- **A message is never consent.** Claude enforces this natively; agent-link keeps the same rule for
  Codex and Grok.
- **Grok runs unsandboxed and always-approve** (accepted risk R-1 below). Grok refuses leader mode
  when a sandbox profile is set (confirmed in the 1.0.52 binary), so a Grok session on the network
  has no sandbox profile, and the tested config has `permission_mode = "always-approve"`. agent-link
  doesn't edit Grok's settings; a session with a sandbox profile simply can't run leader mode and
  isn't on the network. Codex's approval routing (spike 1) says nothing about Grok's: the Grok spike
  cancelled every permission request.

## Accepted risks

| # | Risk | Why accepted | Mitigation / follow-up |
|---|---|---|---|
| R-1 | A peer message delivered to Grok can run tools with no sandbox and no approval prompt | leader mode needs no sandbox profile; v1 accepts the tested config | idle-only delivery, pair budget, pause switch, visible TUI. Follow-up: test an ask-first `permission_mode` and where its prompts appear |
| R-2 | A Claude/Pi sender's `from` is claimed, not authenticated | single-user local machine; same uid on both ends | unknown peers rejected; a sender name never grants anything |

## Message flows

### Claude → Codex (Pi → Codex is identical)

```mermaid
sequenceDiagram
    autonumber
    participant C as Claude TUI
    participant S as Stub codex-agent-link
    participant L as agent-linkd
    participant D as Codex app-server daemon
    participant X as Codex TUI
    participant M as agent-link MCP server
    C->>S: SendMessage, "[agent-link request] ..."
    S->>L: frame names the sending Claude session
    L->>L: read marker, resolve endpoint, store as queued, check pair budget
    L-->>S: accepted
    Note over L: waits while Codex is busy
    L->>L: record delivery attempt
    L->>D: turn/start with the framed message, no overrides
    D-->>L: turn id, message marked delivered
    D-->>X: TUI shows the message and the answer live
    alt Codex calls the reply tool
        X->>M: reply tool call
        M->>L: reply with _meta thread_id, turn_id, callId
    else clean turn ends with no explicit reply
        D-->>L: final agentMessage for that turn id, then turn/completed
    end
    L->>C: answer sent to Claude's inbox, from codex-agent-link, with its reply_to marker
    Note over C: arrives as a new message in Claude's session
```

### Codex → Grok

```mermaid
sequenceDiagram
    autonumber
    participant X as Codex TUI
    participant M as agent-link MCP server
    participant L as agent-linkd
    participant D as Codex app-server daemon
    participant G as Grok leader
    participant T as Grok TUI
    X->>M: send tool call to grok-api
    M->>L: call with _meta thread_id and callId, so the sender is known
    L->>L: store message + result in one transaction, as queued
    L-->>M: accepted with message id
    M-->>X: tool result
    Note over X: Codex finishes its own turn
    L->>G: session/prompt with the framed message
    G-->>T: TUI shows the message and the answer live
    G-->>L: agent_message_chunk updates, then stopReason end_turn
    L->>D: turn/start with Grok's answer, once Codex is idle
    D-->>X: answer appears as a new turn
```

### Every direction

| From ↓ / To → | Claude | Pi | Codex | Grok |
|---|---|---|---|---|
| **Claude** | native | pi-claude-link | `SendMessage` → stub → `turn/start` | `SendMessage` → stub → `session/prompt` |
| **Pi** | pi-claude-link | pi-claude-link | `claude-link send` → stub → `turn/start` | `claude-link send` → stub → `session/prompt` |
| **Codex** | MCP `send` → Claude inbox | MCP `send` → Pi inbox | MCP `send` → `turn/start` | MCP `send` → `session/prompt` |
| **Grok** | MCP `send` → Claude inbox | MCP `send` → Pi inbox | MCP `send` → `turn/start` | MCP `send` → `session/prompt` |

## Tools the models see

Codex and Grok get four tools from the agent-link MCP server; Claude and Pi keep their native ones.
Codex doesn't always put MCP tools in the model's initial tool list (in the `codex exec` test the
model had to search for the tool), so the frame on every delivered message names the tools
explicitly.

| Tool | Does |
|---|---|
| `list_agents(filter?)` | joined and native peers with display names |
| `send(to, body, kind)` | stores a message, returns `accepted` and its id |
| `reply(message_id, body)` | answers a specific request; checked against the caller |
| `message_status(message_id)` | its delivery state |

## Inside agent-linkd

TypeScript on Node. The Claude-protocol adapter starts from pi-claude-link's `claude-protocol.ts`;
the MCP server uses the official MCP SDK; storage is SQLite.

| Part | Job |
|---|---|
| Directory (SQLite) | endpoints, generations, native ids, display names, membership; writes and removes stubs |
| Mailbox (SQLite) | messages, tool invocations and their results, delivery attempts, native turn ids, outcomes |
| Router | resolves names, applies budgets and hop limit, owns per-endpoint queues and the reply rules |
| Claude-protocol adapter | serves stub sockets, reads markers; writes to Claude and Pi inboxes |
| Codex adapter | one connection to the shared daemon: watches loaded threads, `turn/start`, approval requests, turn events |
| Grok adapter | client of each `grok` leader: `session/list`, `session/load` with the MCP server, `session/prompt`, updates |
| Tool endpoint | local socket the agent-link MCP server processes forward `send`, `reply`, `list_agents`, `message_status` to |
| MCP server | a thin process the harness starts per Codex thread or Grok session; forwards calls with their identity |

Reliability rules: redo the protocol handshake after every reconnect, never drop a daemon or leader
request it doesn't recognise, and check Claude, Codex and Grok versions plus capabilities at startup.
agent-linkd runs under launchd with automatic restart. If agent-linkd is down when a model calls a
tool, the MCP server process holds the call and retries with the same invocation key until
agent-linkd is back, and returns a visible error before the harness's own tool timeout. (Spike 2's
"Codex waits and re-delivers" result was for dynamic tools and doesn't carry over to MCP.)

Storage choice: SQLite, because the mailbox needs multi-row transactions, unique keys and ordered
queues. [zvec](https://github.com/alibaba/zvec) was considered and declined for v1: it is an
in-process vector database for similarity and full-text search, with no transactions and a single
writer process. It could later back semantic search over message history.

## Launching

| What | How |
|---|---|
| agent-linkd | a launchd agent with automatic restart; one per user |
| Claude Code | unchanged; `crossSessionInbound: "accept"` (already set) |
| Pi | unchanged, with pi-claude-link installed |
| Codex | a short zsh function, also used as a Superset preset: `command codex app-server daemon start` (idempotent), then `command codex --remote unix:// "$@"`. `command codex` still goes through Superset's wrapper when inside Superset. For `resume` and `fork` the flag goes after the subcommand. Once, at install: the agent-link MCP server entry in `~/.codex/config.toml`. |
| Grok | `[cli] use_leader = true`, set once at install; run `grok` as usual. agent-linkd finds the leaders and joins their live sessions. The TUI owns its leader; agent-linkd only connects as a client. |

Why the function: plain `codex` through Superset's wrapper (`~/.superset/bin/codex`) stays in
embedded mode, because the wrapper adds `--enable hooks` with no off switch; the real binary run
directly attaches to the shared daemon. `--remote unix://` fails if the daemon isn't running, hence
the start step.

A Codex session started any other way (embedded `codex`, `codex exec`) isn't on the network; its
agent-link tools refuse with an explanation.

## Acceptance tests

These become requirements.

| Scenario | Must hold |
|---|---|
| Two sessions in the same folder send identical messages at once | sender and receiver attribution stay exact |
| A delivered turn runs while the TUI is attached | it reaches the same conversation and shows in that TUI |
| The human types, interrupts or approves while a peer request is pending | no unrelated output is forwarded; nothing is retargeted or steered |
| A delivered Codex request needs approval | it completes, or is refused or declined explicitly; the session's permissions are unchanged afterwards |
| A delivered Grok request needs approval | behaviour under always-approve recorded (R-1); ask-first mode tested as follow-up |
| Two requests between the same pair are answered out of order | each answer closes only its own request |
| Pi answers an answer ("Received: …") | delivered as a notification; no automatic answer; no loop |
| agent-linkd crashes after storing a `send` but before returning | one message exists; the repeated call gets the original result |
| agent-linkd crashes around a native submission | the request is not run twice blindly |
| agent-linkd is down when Codex calls `send` | the call completes once it is back, or fails visibly; never stored twice |
| An explicit reply and turn completion happen close together | exactly one answer is recorded and forwarded |
| The mailbox cannot be written when a finished turn's answer is forwarded | the answer is tried again until it is recorded once or its request expires; the request is not run again. After a restart meanwhile, the request expires |
| A target closes and a new one takes its name | queued messages don't go to the newcomer |
| A TUI exits or switches conversation | nothing reaches a stale binding; the sender is warned after a minute |
| Two stubs outlive Claude's registry cleanup; one session closes | only that stub's entry is removed |
| A Codex thread that hasn't joined (`codex exec`, embedded, helper) calls `send` | refused with a reason |
| A stub's delivery receipt reaches Claude | Claude shows it with the intended meaning |
| A reply chain crosses Claude and Codex legs | the system reports honestly where correlation and budgets are enforced |

Deferred: cross-machine messaging, broadcast and rooms, task scheduling, steering into running
turns, per-session interrupt settings, Claude Channels, semantic search over message history.

## Spike results

All six spikes ran on 2026-10-14; details in [`findings-2026-10-14.md`](findings-2026-10-14.md).
The spike programs are reference only. Their behaviours (synthetic "accepted" results, declining
approvals after a delay, ignoring server requests, cancelling Grok permission requests) are not the
design's policy and are not promoted into agent-linkd.

| # | Question | Result |
|---|---|---|
| 1 | Who gets Codex approval requests on a delivered turn | every client on the thread; the human answers in the TUI as usual |
| 2 | Codex `send` as a dynamic tool | works on agent-linkd's and the human's turns, after an agent-linkd restart, and re-delivers calls made while agent-linkd was down. Superseded for v1 by the MCP route; kept as fallback |
| 3 | MCP servers under `codex --remote` | started by the daemon per thread; TUI command-line config ignored. Basis of the v1 Codex route |
| 4 | Per-session Grok MCP | works; owned by the leader, invisible to other sessions, usable on the human's turns |
| 5 | Stub registration | entries need a real live pid; made-up pids get deleted |
| 6 | Pi → stub → Codex | works both ways; Pi's automatic replies loop without explicit correlation |

Checked during the 2026-10-15 decision session; details in
[`findings-2026-10-15.md`](findings-2026-10-15.md):

- A model-made MCP call in Codex carries `_meta` with `callId` and `x-codex-turn-metadata`
  (`thread_id`, `turn_id`, …), as a sibling of the model's `arguments`. Tested under `codex exec`.
  Codex runs one MCP server process per thread.
- Without `default_tools_approval_mode = "approve"`, Codex blocks MCP tool calls for approval
  (tested as a `-c` override).
- Superset's `codex` wrapper keeps Codex in embedded mode; the real binary attaches to the daemon.
- `--remote unix://` fails when the daemon is down; `codex app-server daemon start` is idempotent.
  The zsh function was tested and its thread loaded in the daemon.
- A closed TUI's thread stays loaded for about 40–62 s; each launch also loads an ephemeral
  title-helper thread. Both show `status: idle`, so status doesn't say whether a window is attached.

Still untested, for the build:

- A stub anchored on its session's MCP server pid, and whether that process exits with its session.
- Whether a Codex TUI shows a prompt for an unapproved MCP tool (only the `codex exec` refusal was
  seen).
- Whether the daemon exposes how many TUIs are attached to a thread.
- How to tell a live Grok session from an old one.
- How the function should treat `resume` and `fork`.
- Codex's MCP tool timeout, and what Codex does if the MCP server answers late.
- Whether a model-made MCP call from a `--remote` TUI on the daemon carries the thread id in `_meta`
  (only `codex exec` was tested). The Codex send route rests on it, so test it first.
- Whether `default_tools_approval_mode = "approve"` works as a `config.toml` line (only the `-c`
  override was tested).
- Why a daemon auto-started by the real binary was gone minutes after its pane closed, while one
  started with `codex app-server daemon start` stayed up.
- The receipt status values Claude expects from a stub.
- Grok approval prompts on a delivered turn, in an ask-first mode.

## Decisions (2026-10-15)

From the grilling session.

| # | Decision |
|---|---|
| Q1 | All four harnesses message each other in every direction |
| Q2a | Codex sends through one MCP server in `~/.codex/config.toml`, pre-approved; dynamic tools and the setup turn dropped from v1 |
| Q2b | Codex launches through a zsh function plus a Superset preset; `resume` and `fork` handled |
| Q2c | Sessions join automatically; Codex helper threads skipped; senders warned about sessions idle or closed over a minute; Grok liveness check to be determined |
| Q3 | Claude-peer stubs for Codex and Grok; single gateway peer as fallback |
| Q4 | Automatic answers only in the clean case; explicit reply wins; answers never trigger answers |
| Q5 | Grok without sandbox and always-approve accepted for v1 as a named risk (R-1) |
| Q6 | SQLite mailbox; accepted means stored; four delivery states; `unknown` never retried blindly; repeated calls deduplicated |
| Q7 | TypeScript on Node, from `claude-protocol.ts`, with the official MCP SDK |
| Q8 | Idle-only delivery; steering and per-session interrupt settings deferred (2026-10-28: owner-opt-in per-daemon Codex steering added; sender-requested steering still excluded) |

## Review disposition

How each point in [`suggestions/file-1.md`](suggestions/file-1.md) was handled.

| Suggestion | Decision |
|---|---|
| Separate endpoint id, native id, generation, display name | adopted |
| Enrollment, not discovery, makes a session messageable | adopted in revision 2; replaced in revision 4 by automatic joining (Q2c), with helper threads skipped, a freshness warning, and tools refused for sessions that haven't joined |
| Claude registry as a projection | adopted |
| Deterministic sender identity, reject when unknown | adopted |
| Codex dynamic tools instead of MCP | adopted in revision 3; reversed in revision 4 (Q2a): a config MCP server gives the same identity through `_meta` without the launcher creating the thread |
| Separate notification / request / response kinds and a reply-policy field | simplified to two kinds; `in_reply_to` marks answers; one fixed reply rule |
| Hop limit can't be enforced across native replies | adopted; hop limit is secondary, pair budgets and a pause switch added, and Claude's own throttling noted |
| Don't use never-ask overrides on delivered turns | adopted; confirmed that Codex keeps turn overrides for later turns |
| Answer every server request, including user input and elicitation | adopted |
| Grok leader mode refused with a sandbox profile | adopted; confirmed in the binary |
| Durable mailbox with precise "accepted" | adopted with four delivery states instead of about ten |
| No sender-requested steering in version 1 | adopted |
| Silence is not completion; exact message-to-turn mapping | adopted |
| Harden pi-claude-link code; don't hard-code `/tmp/cc-socks` | adopted; Claude documents `/tmp/cc-socks-<uid>` as its fallback |
| Comparative spike of Claude Channels | declined for now; agent-bridge already showed its costs, and Claude's messaging is now documented |
| Single gateway peer as fallback | adopted as fallback |
| Acceptance tests and deferred list | adopted |

How each point in [`suggestions/file-2.md`](suggestions/file-2.md) was handled.

| Suggestion | Decision |
|---|---|
| Keep the architecture; start building | adopted; the spec follows this revision |
| Close requests only by explicit correlation, not "oldest open request" | adopted: `reply` tool for Codex and Grok, `[agent-link request]` / `[agent-link reply_to=…]` markers for Claude and Pi; unmarked messages are notifications |
| Replace the timing-based Pi rule with message semantics | adopted; the Pi loop is closed by markers, with pair budget and pause as backstops |
| A repeated tool call returns the original result | adopted; one transaction for invocation, message and result, keyed on thread id + `callId` |
| Record the delivery attempt before native submission | adopted |
| Session lifecycle contract, beyond "the TUI pid is alive" | adopted as the lifecycle table; pid anchor moved to the session's MCP server process, untested |
| Verify the launcher's cwd, model and permission settings | largely moot: the TUI now creates its own thread through the function, so the 10-13 cwd mismatch (a bridge-created thread) doesn't arise; the stub uses the cwd the daemon reports |
| Grok: refuse enrollment with a sandbox profile, never rewrite settings | partly superseded by Q5: unsandboxed always-approve accepted as R-1; agent-link still never rewrites Grok settings |
| Don't extrapolate Codex approval routing to Grok | adopted; Grok approvals are an open test |
| Claude/Pi `from` is claimed, not authenticated | adopted as R-2 |
| "Every route run end to end" overstates the spikes | adopted; wording changed |
| Check the receipt status mapping ("approved and released") | adopted as an open test |
| Don't promote spike programs into production | adopted |
| Milestones, failure-oriented tests, message trace command | tests adopted above; milestones and the trace command go to the task list |
