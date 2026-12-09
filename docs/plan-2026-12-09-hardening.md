# agent-link hardening plan (2026-12-09)

Seven builds, in order, at `main` `1876450`. Builds 1 to 5 fix behaviour that can go wrong today; builds 6 and 7
move code to where it belongs and make it testable. The plan can stop after build 5 without leaving anything
half-done.

Where this came from: an architecture review of `src/`, `test/` and `scripts/` (seven candidates), an outside
review that narrowed it, and two rounds with a Codex peer session that checked both against the source and added
four findings. Every claim below was confirmed by reading the cited lines. Nothing was run: no build, no tests,
no live checks.

Each build is one `/build` brief. Tests import `dist/`, so every check is `npm run build && npm test` (or the
named test file), run through `build-check`.

## What is in and what is out

| Review candidate | Decision | Where |
|---|---|---|
| 1. Mailbox lifecycle behind the Store | Do, in two builds | Builds 4, 5 |
| 2. Codex protocol out of Workers | Do narrowly | Build 6 (one fix pulled forward into build 3) |
| 3. Shared turn attribution for Codex and Grok | Defer | See "Deferred" |
| 4. Collapse the spawn handshake | Defer the rewrite; do two hardenings | Build 3 |
| 5. Process identity | Do narrowly: destructive callers only | Build 1 |
| 6. Request handling and settings out of `startDaemon()` | Do narrowly | Build 7 |
| 7. Codex surface check as a module | Do narrowly: structured verdict, subprocess kept | Build 2 |

Six defects found along the way, all inside the builds above:

| Defect | Where it is | Build |
|---|---|---|
| A failed `ps` is treated as "process gone": daemon lock recovery removes the old daemon's sockets, the lease reaper kills a live spawn | `src/peers.ts:11`, `src/lock.ts:15`, `src/workers.ts:367` | 1 |
| `stopTrees` sends KILL seconds after TERM to the same pid list without re-checking identity | `src/procs.ts:64-72` | 1 |
| A relied-upon definition missing from a new Codex release throws a `TypeError`; the watcher retries instead of asking the owner | `scripts/compare-codex.mjs:64`, `:75`, `:103-105`; `src/codex-watch.ts:79-85` | 2 |
| The watcher admits on exit 0 alone, and admits without saving a surface when the `SURFACE` line is missing or cut from the 64 KB output tail | `src/codex-watch.ts:66`, `:81`, `:162-168` | 2 |
| The spawn CLI's fallback clean-up kills the tmux session by name even when its own pane check failed | `src/spawn.ts:64-68` | 3 |
| Worker kill skips background-terminal clean-up when `thread/read` fails | `src/workers.ts:273-275` | 3 |

## Build 1: process identity for destructive decisions

**Why.** `processStart()` returns `undefined` both when the process does not exist and when `ps` could not be
run. Two callers then act destructively on "not the same": `acquireLock()` unlinks the recorded sockets of a
daemon that may still be alive, and the lease reaper kills a spawn whose CLI may still be running.

**Change.**
- One process observation that returns one of four answers against an expected identity (pid + start time):
  *same*, *different*, *absent*, *unknown*. *Absent* needs positive evidence (`ESRCH` from a presence check);
  `EPERM`, a failed `ps`, an unparseable start or a missing expected start are *unknown*. A live pid alone never
  proves it is the recorded process.
- Daemon lock (`src/lock.ts`): establish this daemon's own start before touching a stale record (today
  `lock.ts:24` asserts it non-null). *Same* means already running. *Unknown* stops start-up with a retryable
  message and leaves the old lock, sockets and database untouched. Only *absent* or *different* allows the
  existing inode-checked recovery. Never write an ownership record with a missing start.
- Spawn lease (`src/workers.ts:363-370`): *same* and *unknown* leave the worker alone; *unknown* retries on a
  later tick and reports once if it persists. *Absent* or *different* reaps, after a fresh read confirms the
  same lease and a still-eligible worker state.
- `worker.reserve` refuses a new reservation whose spawner start cannot be established (today
  `workers.ts:127` stores a pid with a null start). An old row with a pid and a null start can still be found
  *absent*; a live pid with no baseline is *unknown*, never back-filled.
- `stopTrees` (`src/procs.ts`): capture the identity of each root and descendant, re-check before TERM and
  again before KILL, and report *unknown* separately from *stopped*.

**Must keep working.** Existing start-time strings in `daemon.json` and the workers table stay readable. The
peers registry's local-time comparison (`src/peers.ts:16-21`) and Grok's registry and socket evidence
(`src/grok.ts:71-91`) keep their own rules.

**Success examples.**
- With `ps` made to fail, a second daemon start exits with a retryable error; the first daemon's lock file and
  sockets are still there.
- With `ps` made to fail, a spawning worker is not reaped; once the spawn CLI is verifiably gone it is.
- A pid whose identity changes between TERM and KILL is not sent KILL. It is reported as stopped when the pid
  verifiably belongs to another process now (the captured process is gone), and as not confirmed when its
  identity cannot be read.

**Checks.** Unit cases for same / different / absent / unknown at both consumers, failed self-start capture and
an old row with a missing start. Keep `test/cli.test.mjs` (clean restart) and the two abandon tests in
`test/spawn.test.mjs` (lines 313 and 471).

**Out of scope.** Moving the lsof socket-pair parsers together, the peers registry identity, a general
cross-platform process module.

## Build 2: comparator and watcher verdicts

**Why.** A release that drops a definition agent-link relies on is exactly what the comparison exists to
report, and today it crashes instead. Separately, the watcher trusts exit 0 without a complete result.

**Change.**
- A well-formed new surface missing a relied-upon ordinary definition, a special union (`ThreadItem`,
  `UserInput`) or `ThreadReadResponse` yields a completed difference that names it. A missing binary, an
  unreadable snapshot or an unparseable file stays an incomplete check.
- Pull the comparison rules into a pure function over collected schemas, help text and probe results. Binary
  and schema collection stays separate, in the supervised subprocess, with its timeout and kill escalation.
- The script keeps its human output and exit codes, and also writes a machine-readable verdict that
  distinguishes *compatible*, *different* and *incomplete*. The watcher reads that verdict from a file or a
  bounded channel, not from the 64 KB stdout tail.
- The watcher admits only with a complete *compatible* verdict for this candidate and a complete surface it
  can save. Anything less goes to retry.

**Must keep working.** A real difference waits for the owner; a crash or timeout retries; the refusal-probe
rules from the 0.175.0 work.

**Success examples.**
- Old surface has `Thread`, new one does not: the comparison ends "differs" naming `Thread`, and the watcher
  records `needs-owner`.
- The comparator exits 0 without a verdict, or with a verdict but no usable surface: the watcher records
  `retrying` and admits nothing.

**Checks.** Extend the saved-surface cases in `test/compare-codex.test.mjs` with the three removals. Test the
pure rules against hand-written fixtures that do not import the production list of relied-upon names. Keep
`test/codex-watch.test.mjs` lines 55 and 129, add malformed and missing verdict, timeout, and snapshot saved
despite verbose output. Keep one test that runs the real comparator as a supervised child.

**Out of scope.** Importing the comparison directly into the watcher; declaring the relied-upon surface once
beside the adapter code (wait for build 6).

## Build 3: worker ownership and clean-up

**Why.** Three places where the worker lifecycle acts on an association it has not checked.

**Change.**
- CLI fallback (`src/spawn.ts` `stopLocally`): take the worker id, verify the `AGENT_LINK_WORKER` tag on the
  recorded tmux socket immediately before `kill-session`, and leave a session that does not carry it. If the
  session cannot be inspected, report it as unconfirmed.
- `worker.bind` (`src/workers.ts:132`): today it trusts the CLI's process-tree match. The daemon records the
  pane process's start identity when the pane is reported, and bind then requires: that identity still
  matches, the endpoint's pid is the pane process or its descendant in a fresh snapshot, and exactly one
  endpoint qualifies. A concurrent kill wins. An identical retry is acknowledged without changing
  `joined_ms`. Retargeting a starting worker is refused. An endpoint with no pid yet is not an error: Codex
  fills it in asynchronously (`src/codex.ts:148-154`), so the CLI keeps polling.
- Worker kill (`src/workers.ts` `native`): when `thread/read` fails, keep the interrupt error in the report
  and still list and terminate background terminals, which need only the thread id.

**Must keep working.** The session and tag are recorded before tmux creates the session
(`src/spawn.ts:139-141`). Request-id idempotency, the exact `READY <name>` acknowledgement, the daemon-loss
fallback, and clean-up of records from before tagging.

**Success examples.**
- The daemon is stopped after a worker joins and a same-named untagged session replaces the worker's: the CLI
  leaves that session alone and says so.
- `worker.bind` naming an endpoint whose pid is outside the pane's process tree is refused and the worker
  stays unbound.
- With `thread/read` failing during a kill, the listed background terminals are still terminated and the
  report carries both outcomes.

**Checks.** In `test/spawn.test.mjs`: bind with pane root, with a child, with an unrelated pid, with missing
identity, racing a kill, identical retry, refused retarget; fallback with its own tagged session and with a
replacement. Keep lines 122, 339, 351, 363, 403, 471, 490 and 503.

**Open decision.** A spawn that was already in flight when the daemon was upgraded has no recorded pane start.
Recommended: refuse the bind and let that one spawn fail with `join_timeout`; the alternative is a one-off
tmux lookup of the tagged session and pane.

**Out of scope.** The handshake rewrite; replacing `worker.update` with explicit operations.

## Build 4: mailbox reads

**Why.** Twelve call sites load every message ever stored and filter in JavaScript, several of them on the
300 ms tick, and the table is never pruned. Thirteen call sites outside the Store run their own SQL.

**Change.** The Store (same class, same name) gains the reads its callers need, each as a query:
- queued messages in arrival order (`created`, then rowid);
- a caller's live inbox rows for its endpoint and generation, with a bounded batch and a correct remaining
  count;
- messages due for expiry (queued, or with an open request);
- counts of queued and unknown messages;
- recent two-way message count for a sender and target pair;
- whether a worker sent its orchestrator a message inside a time window;
- whether a message has a submission in flight, as a typed answer (replacing the reason-string match at
  `src/grok.ts:432`);
- unsent notices; one message's trace with attempts, notices and owner actions on either side of a resend.

It also gains the persistence the adapters do by hand today: Grok's per-session token table
(`src/grok.ts:118-126`, `:267-272`) and the Codex endpoint pid write (`src/codex.ts:154`). Callers move to
these reads. Add indexes where the query plan on a large history needs them; the existing index covers only
`(state, created)`.

**Must keep working.** The deadline rules are not "select queued": delivered requests still become
unanswered, a busy joined target extends the deadline, a submission in flight keeps the answer window
(`src/router.ts:187-202`, `:273-276`). `trace` with no id still returns the whole history. Existing Grok
tokens survive a restart. Owner events and cursors still come from the SQL triggers.

**Success examples.**
- With 50,000 delivered messages in the store, the tick's queued-message read uses an index (query plan
  checked in the test), and its results match today's for the same data.
- `inbox` returns the same batch and `remaining` as before for a caller with more waiting messages than the
  limit.
- A Grok token written by the current release still authenticates after the change.

**Checks.** `test/router.test.mjs` (all), `test/queue.test.mjs`, `test/daemon-queue.test.mjs`,
`test/owner-api.test.mjs`, `test/grok.test.mjs`. New: arrival-order ties, pair-window edges, generation
scoping, busy and in-flight deadlines, query plans. No fixed wall-clock thresholds.

**Out of scope.** Any change to when or how state is written; closing the handle.

## Build 5: mailbox writes and one expiry pass

**Why.** Lifecycle transitions are spelled out by each caller, and one of them is not atomic: when a native
submission throws, the attempt, the message and the notice are written as three separate statements
(`src/router.ts:284-287`).

**Change.**
- The Store gains the transitions as single transactions: begin a submission only from queued; finish a
  specific pending attempt together with the message state, deadline and any notice, including the
  thrown-error path; mark failed or unanswered with its notice; record an inbox read with its delivery
  receipts and replayable result; record an owner resolve or resend with its audit row; mark a notice sent
  together with the service message it produces.
- Message state, request state and attempt outcome stay three separate things. A pending attempt makes the
  message `unknown`; "pending" is not a message state.
- One expiry pass per daemon step instead of two (`src/daemon.ts:142` and `src/router.ts:233`).
- Worker kill keeps both passes: the first, before native clean-up, returns the dropped ids for the report;
  the second, after it, handles mail accepted meanwhile and open requests together with the worker state
  change. They share one Store operation.
- `db` becomes private once the last outside caller has moved. Tests that build an old schema use their own
  database handle. No general SQL escape hatch.

**Must keep working.** Acceptance, reply closure and invocation de-duplication in one transaction
(`src/router.ts:46-82`). The Router keeps budgets, identity, reply eligibility, busy-target decisions and
fencing. Expiry still runs while paused; notices raised in a step are drained in that step; a direct
`Router.tick()` call still expires. Other endpoints keep making progress while one probe is withheld.
Transactions are not nested (`BEGIN IMMEDIATE`, `src/store.ts:123-126`).

**Success examples.**
- A submission that throws leaves the attempt `unknown`, the message `unknown` and one notice, or none of the
  three; a kill between them cannot leave a mix.
- Mail accepted for a worker while its kill is running is failed with a notice by the second pass.
- `src/` compiles with the handle private and no SQL outside `src/store.ts`.

**Checks.** `test/crash.test.mjs`; `test/router.test.mjs` lines 46, 80, 96, 121, 134, 169, 185, 240;
`test/owner-api.test.mjs` lines 70 and 150; `test/daemon-queue.test.mjs:22`; the kill tests in
`test/spawn.test.mjs` (216, 373). New: a failed compound write leaves no partial transition.

**Out of scope.** A separate Mailbox class; clock injection (pass `now` to the deadline query where a test
needs it).

---

**Stopping point.** After build 5 every defect in the table above is fixed and the mailbox is atomic and
private. Builds 6 and 7 are independent of each other and of anything later.

## Build 6: Codex status and stop inside the Codex adapter

**Why.** `src/workers.ts:252-291` speaks the app-server protocol itself and reads the adapter's private
`tracks` and `tunnel()` state, so a Codex protocol change lands in two files.

**Change.** The Codex adapter gives Workers a detached snapshot of what a thread is doing and one "stop this
thread" operation (interrupt, background terminals, fallback connection to the backend when the TUI
connection is gone) that returns a structured result with partial failures. The final tunnel disconnect stays
at its current point in the kill sequence, behind a Codex method. Event decoding is shared only where the two
readers mean the same thing.

**Must keep working.** The strict ownership state that decides automatic answers stays separate from the
looser status view: status accepts a missing turn id where forwarding requires a match
(`src/codex.ts:225-233`, `:243-254`). Worker lifecycle, tmux ownership and OS process clean-up stay in
Workers. The worker CLI's kill report keeps its shape. No new "worker harness" interface: only Codex workers
exist.

**Success examples.**
- `src/workers.ts` contains no app-server method names and no reference to `tracks` or `tunnel`.
- A kill whose TUI connection drops midway finishes through the backend connection, as today.

**Checks.** All of `test/codex-proxy.test.mjs`; the kill and worker-event tests in `test/spawn.test.mjs`
(216, 267, 390, 403, 442, 453). New: native refusal versus transport failure, a terminal with no OS pid.

## Build 7: daemon dispatch, settings and a scheduler step

**Why.** `startDaemon()` takes no arguments and holds request handling, including sender identity, in a
closure. Seven test files change `process.env` to start one, and the Grok token path through the real
dispatch has no deterministic test.

**Change.** Tool dispatch and owner dispatch become callable functions with explicit dependencies, with
harness-derived sender identity beside tool dispatch. Start-up resolves its settings once (paths, Router
limits, tick interval), including the path `hello` uses for the admission file (`src/owner.ts:13`), with
today's values as defaults. The interval body becomes a callable step. The advertised owner-method list is
derived from the handlers where practical.

**Must keep working.** `subscribe` stays its own streaming path. The starting gate, the close order, and
independent progress: a step starts work as today and does not wait for every probe before the next step.

**Success examples.**
- Two daemons start in one process on two state directories without touching `process.env`.
- A Grok tool call with a valid token reaches the right endpoint through the production dispatch. A token whose
  session has left is refused, and after a session rejoins at a new generation a request still open for the old
  generation cannot be answered.

**Checks.** `test/mcp.test.mjs`, `test/owner-api.test.mjs` (99 for subscriptions),
`test/daemon-queue.test.mjs:22`, `test/daemon-inbox.test.mjs`, `test/daemon-steer.test.mjs`,
`test/cli.test.mjs`. New: pause and expiry through the manual step, `STARTING` refusals.

**Out of scope.** A clock for the whole daemon: `Date.now()` is called throughout the Router, the adapters
and the subscription pump, and a step function does not control those.

## Deferred

| Item | Why not now | Look again when |
|---|---|---|
| Shared turn attribution (candidate 3) | `Router.completed()` already is the shared final gate. The adapters gather its evidence differently: Codex waits for steers in flight, Grok matches its echoed prompt and drops text before a tool call. | A third harness needs automatic answers, or the duplication still hurts after builds 5 and 6. |
| Spawn handshake rewrite (candidate 4) | Recording the session before creating it, and the CLI's fallback, must survive any redesign; build 3 covers the real risk. | A concrete transition needs an explicit operation in place of `worker.update`. |
| Rest of process identity (candidate 5) | The two lsof parsers and the registry start-time checks answer different questions. | A Linux port, or a third copy appears. |
| Relied-upon surface declared once (candidate 7) | It needs the Codex protocol in one module first. | After build 6. |

## Notes for whoever runs these

- One brief per build; do not merge builds 4 and 5. The write build is the crash-sensitive one and should be
  reviewable on its own.
- Builds 1, 2 and 3 are independent of each other. Build 3's bind check uses build 1's observation, so build 1
  goes first. Builds 4 and 5 are ordered. Builds 6 and 7 can go in either order.
- The live checks (`scripts/live-*.mjs`, `scripts/tui-steady.mjs`) need real Codex and Grok sessions and were
  not part of this review. Builds 2, 3 and 6 change code those checks exercise; run `check:ex5` and
  `check:ex6` before calling them done.
