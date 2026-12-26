# Owner socket API v1

The app is a client of `<state>/tools.sock` (`AGENT_LINK_SOCKET` overrides it; its folder may have at most 93 bytes on macOS and 97 on Linux). It must not
open `mail.sqlite`. The socket and state directory remain private to the local user. This is
**not an authentication boundary between that user's processes**: anything able to connect can
use owner controls. None of these controls grants consent inside a harness.

Each request is one JSON object and newline. Ordinary requests receive one line and close:

```json
{"result": {"api": 1}}
```

Errors instead have a stable code and explanatory text:

```json
{"error":{"code":"STARTING","message":"daemon is starting"}}
```

Do not match message text. Codes include `STARTING`, `UNKNOWN_METHOD`, `UNKNOWN_MESSAGE`,
`UNKNOWN_ENDPOINT`, `INVALID_JSON`, `INVALID_ARGUMENT`, `INVALID_CURSOR`, `INVALID_STATE`,
`IN_FLIGHT`, `DUPLICATE_CONFIRMATION_REQUIRED`, `STALE_ENDPOINT`, `PAIR_BUDGET`, `BIND_REFUSED`, `SPAWNER_UNKNOWN` and `INTERNAL`.
Missing/refused sockets are OS transport errors (e.g. ENOENT/ECONNREFUSED), not a daemon reply.
Requests are capped at 128 KiB and must arrive within 10 seconds. Existing list/trace/status,
pause/resume and MCP tool requests retain their successful result shapes; **error envelopes are
now structured**. The packaged `call()` helper handles both old strings and new error objects
and exposes the wire code as `error.code`.

## Read-only calls

| Request | Result |
|---|---|
| `{"method":"hello"}` | `{api:1, version, build:{commit,modified,release,install,process,service}, seq, methods, limits:{ttl,hop,pair,window,body_max}, tested:{codex,grok}, events, pid}` |
| `{"method":"endpoints","include_left":true}` | Endpoint rows, including departed identities. Defaults to joined only. |
| `{"method":"candidates"}` | Current diagnostic rows `{harness,pid,cwd,native?,code,reason,since,observed?,supported?,suggested?}`. Never joins or loads a candidate on demand. |
| `{"method":"messages","after_seq":0,"limit":100,"conversation":"conv_..."}` | `{messages:[...],seq,more}`. Conversation is optional. |
| `{"method":"trace","id":"msg_..."}` | Message, attempts, notices, and `owner_actions` involving that original or resent message. |

Times and TTL/window limits are milliseconds; body_max is UTF-8 bytes. Tested versions come
from the daemon, not an assurance about later versions. `tested` is one pattern per harness: for Codex the newest admitted
release. Older ones are admitted too ([Compatibility](compatibility.md)).
`methods` lists owner calls, not authenticated MCP tools; `owner.send` is deliberately absent.

### Endpoints and diagnostics

Endpoint rows retain stable ids, generations and names after departure. Added fields:

- `left_at`: departure time; null while joined or when a legacy departure time is unknown.
- `activity`: `idle`, `busy`, or `unknown`, mapped from native registry/protocol state, **not**
  inferred from `seen`. Codex attachment without a status is unknown until a native event/probe
  supplies one. Inspection itself never submits turns or polls the model.
- `subagent`: true for a Codex subagent thread (Codex sets `parentThreadId` or `source.subAgent` on it),
  false otherwise and for every other harness. A subagent thread opened in a TUI still joins as a peer.
  Mailboxes whose endpoint event triggers predate a column have them rebuilt on open, so endpoint
  events carry every column.
- `pid`: verified native peer/TUI process, or null when unavailable. On macOS the Codex proxy
  uses `lsof` to match the accepted Unix socket's kernel address to its connected peer. Node
  does not expose LOCAL_PEERPID; lookup failure, ambiguity or other platforms yield null.

Candidates describe the latest discovery pass, are bounded to 1,000 per discovery source, and
are not durable membership. `since` is the first continuous observation of the same refusal in
this daemon run. A short native peer scan miss may coexist with a previously verified endpoint
retained by the existing discovery grace period. Candidates do not invent missing evidence.
Examples of codes:

- Claude/Pi: `SOCKET_OUTSIDE_ALLOWED_DIR`, `UNSAFE_SOCKET`, `UNSAFE_REGISTRY`,
  `INVALID_REGISTRY`, `PROCESS_GONE`, `START_TIME_MISMATCH`, `SOCKET_UNREACHABLE`,
  `INVALID_OR_STALE_ENTRY`.
- Grok: `HOME_SCREEN`, `AMBIGUOUS_TUI`, `NO_UNIQUE_LEADER` (wrong/unconfigured leader,
  closed or nonresident), `START_TIME_MISMATCH`, `CWD_MISMATCH`, `UNTESTED_VERSION`,
  `LEADER_UNAVAILABLE`, `LOAD_FAILED`, `INVALID_REGISTRY`, `PROCESS_GONE`.
  `SANDBOX_PROFILE` is reported **only if the native leader explicitly reports that refusal**;
  an absent leader cannot establish that a sandbox profile caused it. Permissions are unchanged.
- Codex: `UNTESTED_VERSION` has three more fields: `observed` (the version that was refused, or null), `supported` (every version
  this daemon admits; `0.162.x` means any patch) and `suggested` (a verified version to use instead). Its `reason` is the
  text for the user, with how to recover. `INELIGIBLE_THREAD` (uninitialized or id-less) for refused threads observed through
  the proxy. Codex's ephemeral title-helper threads are ignored: they never appear as candidates, never replace
  the tunnel's reason for the visible thread and never unbind it.
  Direct-upstream TUIs are not visible to this proxy and cannot be exhaustively enumerated.

### Message cursors

Every message creation/change receives a durable, globally ordered `updated_seq`. This includes
startup recovery, state/reason changes and request closure. Numbers may have gaps because
endpoint/attempt/notice/pause events use the same sequence. Changes are **latest rows**, not
all historical transitions; the stream is the transition log.

Start with `after_seq:0`. Upsert rows by id. While `more:true`, keep requesting with the returned
`seq`. Then persist that `seq` for subsequent polls. `limit` defaults to 100, accepts 1–1,000, and
responses also have an approximately 1 MiB row budget, so a page may be shorter than `limit`.
Never advance to an arbitrary maximum yourself. Each page and its cursor are read synchronously
from the daemon's single database connection. A row changed during pagination can reappear,
but cannot be skipped by advancing to the returned cursor. Cursors survive restart/migration.
Use separate cursors per conversation filter; reset to zero when changing the filter.
Attempt/notice records are streamed separately and available through trace; adding a notice
alone does not rewrite its parent message. A cursor from a different/new mailbox may produce
`INVALID_CURSOR`; refresh rather than retrying forever.

## Workers (spawned Codex TUIs)

Used by `agent-link spawn|kill|workers|escalations` ([spawned workers](spawn.md)). tmux and process
signals stay on the CLI side; the daemon keeps the records, the app-server side and the events.

| Request | Result |
|---|---|
| `{"method":"workers","all":false,"name":"w1"}` | Worker views (live ones unless `all`). |
| `{"method":"escalations"}` | Open approval/user-input requests across live workers, with `waiting_ms` and `attach`. |
| `{"method":"worker.reserve","name","cwd","scope","request_id","orchestrator"\|"ancestors","hang_minutes","worktree","codex_bin","tmux_bin","spawner_pid"}` | `{existing, worker, kickoff}`. Errors: `NAME_TAKEN`, `MAX_WORKERS`, `SCOPE_INVALID`, `SCOPE_NOT_FOUND`, `SCOPE_UNSAFE`, `SPAWNER_UNKNOWN`. macOS only for now: elsewhere a reserved worker can never be bound, and `agent-link spawn` refuses before it reserves one. |
| `{"method":"worker.bind","id","endpoint_id"}` | Pins the worker's name on that joined Codex endpoint, after the daemon checks it: the pane process is still the one recorded (`pane_pid` + `pane_start`), the endpoint's pid is that process or its descendant in a fresh process table, and it is the only joined Codex endpoint there. The same endpoint again on a `starting` or `ready` worker is acknowledged unchanged. Errors: `BIND_REFUSED` (pane start unknown, pane gone or replaced, not in the pane, ambiguous, no pid yet, already bound to another endpoint, being killed), `INVALID_STATE`, `NAME_TAKEN`. |
| `{"method":"worker.update","id",...}` | tmux/pane/worktree fields. When `pane_pid` is first reported or changes, the daemon reads that process's start into `pane_start` (never set by callers; a repeat with the same pid keeps it). |
| `{"method":"worker.kill","id","state":"killed"\|"failed","reason"}` | The whole kill, run by the daemon (fence, drop, native interrupt and terminals, process trees, tmux session, endpoint). Returns the report with `unconfirmed[]`. Allow it a long client timeout. |

`status` counts the joined agents in `agents` (`{joined, claude, codex, pi, grok}`, without agent-link's own service) and names the enabled
kinds in `adapters`. `endpoints` still counts that service, and `readiness` still only means that an adapter is enabled. `claude` says where
the daemon looks for Claude Code (`{registry, socket_dirs}`), and `codex_waiting` lists the endpoints whose turn waits for a person, as Codex
last said it. `hello.build` is the code the daemon was started from: `commit` is null when it cannot be told, `service` is launchd's
name for its job, or null.

`status` also reports `codex_backend` and `managed_backend`, `codex_linked` (connected Codex terminals), and `codex_servers`: the Codex servers that agent-link owns, as
`{version, home, pid, linked}` (`linked`: connected terminals).

`{"method":"daemon.usage"}` returns `{"using": [...]}`: what stopping the daemon would cut off now, one line of text each (linked sessions,
Codex windows, running turns, and servers that do not answer). It changes nothing.

`{"method":"daemon.stop","force":false}` is `agent-link stop` (with `"mail":true`, as `agent-link restart` asks, queued messages count as in use): `using` lists what is in use. If it is empty, or with `force`, the daemon
and its Codex servers (`servers`: how many) end; otherwise nothing is stopped. `kept` names servers that could not be ended, because their keeper had been killed.

`{"method":"codex.serve","bin","version","home","env","pid"}` is for `agent-link codex`: it starts or reuses the owned server for that
Codex program, version and `CODEX_HOME`, and returns `{proxy}`. `pid` is the launcher, which
becomes the Codex window. `env` stays in memory. Errors: `UNTESTED_VERSION`,
`CODEX_SERVER_FAILED` (it did not start, or did not answer and was ended), `CODEX_SERVER_ENDING` (the one from before a daemon restart is finishing a turn), `CODEX_SERVER_MISMATCH`,
`WINDOW_UNKNOWN`, `CODEX_WINDOW_UNSAVED`, `STOPPING`, `CODEX_DISABLED`.

## Subscribe

```json
{"method":"subscribe","after_seq":123}
```

This switches the connection into a dedicated long-lived mode: **one event per line, without a
result wrapper**, no 10-second response timeout, no further requests on the connection.

```json
{"seq":124,"type":"message.created","data":{"id":"msg_...","updated_seq":124,"body":"..."}}
{"seq":125,"type":"paused","data":{"key":"paused","value":"true"}}
```

Types: `endpoint.joined`, `endpoint.left`, `endpoint.changed`, `message.created`,
`message.changed`, `attempt`, `notice`, `paused`, `resync`. Endpoint/message data is a row
snapshot at that transition (joined is boolean); attempts/notices have their row fields;
paused data uses the existing stored `key`/string `value`. The example snapshots above are
abbreviated. Events are ordered, including replay. Store the last applied seq, not the latest
number merely received. Reconnect with it; id/seq upserts tolerate repeated application.

The last 10,000 events are retained; pruning runs on the daemon tick. A subscriber with a cursor
outside that history (including one ahead of the mailbox) receives **one `resync` event and is
disconnected**. A slow subscriber also gets one resync and disconnect rather than an unbounded
queue. The daemon reads at most 256 events per pump, sends roughly 64 KiB per pump, and caps
writable buffering at 128 KiB. A peer that never reads cannot be guaranteed to receive even the
resync; the socket is forcibly closed after one second. No event queue is kept per subscriber.
Daemon shutdown closes subscriptions.

For a race-safe initial snapshot or resync:

1. Read `hello.seq` as baseline **before** loading endpoint/message snapshots.
2. Load endpoints with include_left and page messages from zero.
3. Subscribe from that baseline; apply replay in order, then live events. Some snapshot rows
   can be seen again; replay converges to current state. Do not instead use the last mailbox
   page's cursor for this stream: an endpoint could have changed while snapshots loaded.
4. If the baseline already fell out of history during loading, repeat the snapshot procedure.

## Explicit owner resolution

```json
{"method":"resolve","id":"msg_...","action":"done"}
{"method":"resolve","id":"msg_...","action":"drop"}
{"method":"resolve","id":"msg_...","action":"resend","confirm_duplicate":true}
```

Only `unknown` or `failed` messages qualify. A durable pending submission attempt blocks all
three actions with `IN_FLIGHT`; wait for native acknowledgement/failure/restart recovery.
Queued, delivered or already-resolved messages are not eligible.

- **done**: final `state:"resolved"`, with reason that the owner confirmed arrival, not the daemon.
  It never claims delivered or acted upon. Any open request becomes unanswered, preventing an
  automatic answer after owner closure.
- **drop**: `state:"failed"`, reason `dropped by owner`. A status notice is queued to the original
  sender when its exact generation is still joined; departed senders retain the durable notice
  for owner inspection. No delivery-notice loops are introduced.
- **resend**: requires literal boolean `confirm_duplicate:true`. The original may have arrived.
  A **new** message id and conversation is queued, with `resent_from` pointing to the original,
  and its native frame explicitly says it was resent by the owner and may duplicate work.
  Original state is untouched. Both original endpoint generations must still be joined; the
  normal body/pair/hop/TTL limits apply. Replies are not replayed as request closures. Repeated
  confirmed resends are separate actions, not automatic or idempotent retries.

Result: `{action,message,resent?,audit_id}`. Every successful mutation and its audit row commit
atomically. `owner_actions` records id, original message, action/time, previous state, duplicate
confirmation and the new message id where applicable. Rejected calls have no effects/audit row.
Read the audit through trace; no SQL access is exposed. Pause still gates delivery of resends.

## CLI and safe local demo

```sh
node dist/cli.js hello
node dist/cli.js endpoints --include-left
node dist/cli.js candidates
node dist/cli.js messages '{"after_seq":0,"limit":100}'
node dist/cli.js subscribe 123
node dist/cli.js resolve msg_REPLACE done
node dist/cli.js resolve msg_REPLACE resend --confirm-duplicate
npm run demo:owner
```

The demo uses a fresh in-repository state directory with **all native discovery disabled**;
it neither messages live sessions nor modifies user configuration. Real usage needs an
owner-managed restart of the daemon on the new build. The archived four-harness live evidence
predates this API extension; this build validates local socket/storage and native protocol fixtures,
not new paid/model runs.

`owner.send` is deferred pending the owner's frame-policy decision. Recommended future wording:
“from the owner, via agent-link”, while retaining “not consent”; local socket access cannot
verify that a human authored a message. No scoped pause, config writes or send-permission API is
included here.

## Embedding

`startDaemon(settings)` (dist/daemon.js) starts a daemon in the current process. Each setting is resolved once, at
start-up; the environment is only a default.

| Setting | Default |
|---|---|
| `state` | `AGENT_LINK_STATE`, else `~/.local/state/agent-link` |
| `socket` | `<state>/tools.sock` when `state` is given; else `AGENT_LINK_SOCKET`, else `<state>/tools.sock` |
| `limits` | `{ pair: 20, window: 600000, hop: 6, ttl: 600000 }`, merged with what is given |
| `tickMs` | `300`, plus delivery on acceptance (below); `false` runs no interval |
| `admitted` | `<state>/codex-admitted.json`, the file `hello.tested.codex` reports from |

When `tickMs` is not given, a message to a Codex or Grok recipient that is idle and has no older queued message also
starts delivery as soon as it is accepted, without waiting for the interval. Everything else waits for the interval: busy
recipients, messages behind older queued mail, and Claude and Pi recipients. Giving `tickMs`, a number (even `300`) or
`false`, turns this off.

The returned object has `step()`: one scheduler step, the interval's body. A step starts discovery and delivery without
waiting for them, runs one expiry pass, and drains notices before and after delivery starts. It is a no-op once the
daemon is closing. The object also has `settings` (the resolved values), `store`, `router`, `workers` and `close()`.
Several daemons can run in one process on different state directories. Request handling is in dist/dispatch.js:
`dispatchTool`, `dispatchOwner` and `serve`. The CLI, the MCP server and the launcher keep reading
`AGENT_LINK_STATE` / `AGENT_LINK_SOCKET`.
