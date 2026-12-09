# Brief: Mailbox reads
**Build**: b-20261209-mailbox-reads-1147
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 4 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 1
**Source**: docs/plan-2026-12-09-hardening.md (Build 4)

## Goal
The Store answers each mailbox read its callers need with a query, instead of every caller loading the whole message
history and filtering in JavaScript; the reads on the 300 ms tick use indexes on a large history. The adapters'
hand-written persistence (Grok's token table, the Codex endpoint pid write) becomes Store operations.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given 50,000 delivered messages in the store, when the tick reads its queued messages, then the read uses an index (query plan checked in the test) and its results match today's for the same data. Check: `ex1`.
2. Given a caller with more waiting messages than the limit, when it reads `inbox`, then it returns the same batch and `remaining` as before. Check: `ex2`.
3. Given a Grok token written by the current release, when the daemon restarts with the change, then it still authenticates. Check: `ex3`.
4. Given the new reads, when they run on hand-made data, then arrival-order ties, pair-window edges, generation scoping, busy and in-flight deadlines behave as today, and each read's query plan uses an index on a large history. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including `test/router.test.mjs`, `test/queue.test.mjs`, `test/daemon-queue.test.mjs`, `test/owner-api.test.mjs` and `test/grok.test.mjs`. Check: `tests`.

## Constraints
- Branch `hardening/4-mailbox-reads` from `867466e`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- Reads only: no change to when or how state is written, to transaction boundaries, or to the order of effects. A call site that cannot move without that stays on the old read and is listed.
- The deadline rules are not "select queued": delivered requests still become unanswered, a busy joined target extends the deadline, a submission in flight keeps the answer window. `trace` with no id still returns the whole history. Existing Grok tokens survive a restart. Owner events and cursors still come from the SQL triggers.
- `db` stays public in this build. No fixed wall-clock thresholds in tests. No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.

## Exclusions
- Any change to when or how state is written; closing the handle (both build 5).

## Open assumptions
- Q1–Q10 approved by agent-link-61 (2026-12-09). Details: `sentBetween` with an infinite `until`; unsent notices in rowid order; `ownerResolve` uses `inFlight`; the inbox batch is ordered `created, rowid` with the limit applied after the full filter; a Grok case where the reason text differs but an attempt is pending.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Defaults:
  - Store reads: `queued`, `inboxBatch`, `dueForExpiry`, `counts`, `recentPairCount`, `sentBetween`, `inFlight`, `forTarget`, `queuedCount`, `unsentNotices`, `trace`, `noticesFor`.
  - Grok tokens: `grokToken`, `grokNative`, `saveGrokToken`. Codex pid: `endpointPid`.
  - Indexes: `attempts(message_id, outcome)`, `messages(from_id, to_id, created)`, partial `due(expires_at)` where queued or open request, partial `unsent` on notices.
  - Writes stay for build 5: the inbox attempt insert, the `owner_actions` insert, notice `sent=1`.
- The `unsent` partial index is keyed on `sent` (a constant in it), so its entries are in rowid order and `ORDER BY rowid` uses it without a sort. Keyed on `message_id`, the planner chose a full table scan.
- Review BLOCK (3) fixes:
  - F1: an endpoint writing to itself is counted once.
  - F2: `expire` takes the due read again until it brings nothing new, so a deadline passing during the pass is handled in it, as the whole-history walk did.
  - F3: `owner_actions(message_id)` and `owner_actions(new_message_id)` indexes for `trace`.
  - Review limitation: the plan tests now explain the exact SQL the Store runs (`READS`).
  - `ex4-review-before-fix`: the F1/F2 cases fail with only those fixes reverted.
- Verify BLOCK (F2 not fixed; F4, F5 new, all expiry timing and order), last repair:
  - The re-reading pass is replaced by an exact equivalent of the old walk: `Store.live()` returns the rows the walk can act on (queued or open request, through the `due` partial index), in arrival order with no deadline bound, and the loop keeps its per-row clock check.
  - `ex4-old-walk-same`: the expiry cases pass unchanged on the old whole-history walk.
- One full-suite run failed intermittently in build 3's test "kill: with thread/read failing": a late `turn/started` could restore the turn the test had cleared. The test now waits until the turn is tracked before clearing it (a test-only race; no production change). Seen as `not ok 141` in one `tests` run; it passed in three runs after the fix.


## Finish
**Outcome**: incomplete
**Candidate**: 4ae458879176
**Intent**: 46a01420ed87 (revision 1)
**Run**: `cd .build/lanes/hardening && npm run build && node --test test/store-reads.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Tick's queued read uses an index on 50,000 delivered; same results | pass | `ex1` (plan of the Store's own SQL: `USING INDEX queue`, no sort) |
| 2 | Inbox batch and `remaining` as before | pass | `ex2` |
| 3 | A Grok token written by the current release authenticates | pass | `ex3` |
| 4 | Reads on hand-made data behave as today; each plan uses an index | pass (check); review findings F2, F6 open | `ex4` |
| 5 | Full suite incl. router, queue, daemon-queue, owner-api, grok | pass | `tests` (158/158) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1 | pass | 0 | 2026-12-09T13:45:14Z | 5 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'queued\ messages\ on\ a\ 50\,000\'\ test/store-reads.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex2 | pass | 0 | 2026-12-09T13:45:19Z | 6 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'inbox\ batch\'\ test/store-reads.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ --test-name-pattern=\'\^inbox\'\ test/router.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T13:45:25Z | 5 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'grok\ tokens\'\ test/store-reads.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ test/grok.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex4 | pass | 0 | 2026-12-09T13:45:30Z | 18 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ test/store-reads.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| tests | pass | 0 | 2026-12-09T13:45:48Z | 161 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |
| ex4-review-before-fix | FAIL | 1 | 2026-12-09T13:29:44Z | 1 | 1 | STALE a2667c50ce75 | `bash -o pipefail -c npx\ tsc\ \&\&\ node\ --test\ --test-name-pattern=\'writing\ to\ itself\\|while\ the\ pass\ runs\'\ test/store-reads.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\'` |
| ex4-old-walk-same | pass | 0 | 2026-12-09T13:35:59Z | 2 | 1 | STALE 008fdc954f80 | `bash -o pipefail -c npx\ tsc\ \&\&\ node\ --test\ --test-name-pattern=\'keeps\ the\ whole-history\ order\\|while\ the\ pass\ runs\\|\^expire:\ busy\'\ test/store-reads.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\'` |

Source: .build/builds/b-20261209-mailbox-reads-1147/checks.log — 7 check name(s) ran, 0 listed but not run, 2 stale. Current candidate: 4ae458879176.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-mailbox-reads-1147/output/<name>.log (outside the working tree, never committed).

(`ex4-review-before-fix`: the self-pair and mid-pass expiry cases fail with only those fixes reverted. `ex4-old-walk-same`: the expiry cases pass unchanged on the old whole-history walk. Baseline at this branch's start: 148/148.)

### Tests
- New `test/store-reads.test.mjs`:
  - a 50,000-delivered fixture;
  - each read compared with today's filter over `messages()`;
  - `EXPLAIN QUERY PLAN` on the exact SQL in `READS`;
  - ties, generations, pair-window edges, `sentBetween` with an infinite bound, unsent-notice order, the self pair, trace owner actions;
  - expiry: busy, in-flight and unanswered, plus the order and clock of the walk;
  - a Grok token written with today's SQL.
- `test/grok.test.mjs`: a new case where a pending attempt holds the automatic answer back whatever the reason text says.
- `test/spawn.test.mjs`: build 3's thread/read-failing kill test now waits until the turn is tracked (a test race seen once in a suite run).
- No existing assertion changed.

### Intent changes since the brief
none

### Limitations
- Unresolved after the repair budget (F2 broken-example #4, F6 boundary). Both come from a test clock that advances 1 ms on every `Date.now()` read:
  - The old expiry pass read the clock once per row of the whole history, delivered rows included. The new one reads it only for the rows it can act on (queued or open request).
  - So a deadline that the fake clock crosses only by "reading" skipped rows now falls in the next pass (~300 ms later), not this one. F2 is a request left open for one pass; F6 is a busy-target extension that lands one pass later.
  - Matching it exactly needs a clock read per history row, i.e. reading the whole history again, which is what this build removes. In real time the difference is the time to skip those rows. The order of effects and the per-row clock check on the rows the pass acts on are unchanged (`ex4-old-walk-same`).
- Writes left for build 5 (file:line at this candidate):
  - `src/router.ts:112` (owner_actions insert);
  - `src/router.ts:158` (inbox attempt insert);
  - `src/router.ts:220` (notice `sent=1` in drainNotices);
  - every patch/notice pair in the Router and Workers.
- `trace` with no id stays the whole history; `endpoints()` still loads the (small) endpoints table.
- New indexes are created at start-up on an existing mailbox (once). An older build ignores them on rollback.

### Review
**Open blockers**: 1 broken-example (F2), 1 boundary (F6); 0 regression
**Non-blocking limitations**: none
- `Review: BLOCK — 3` (F1 self pair counted twice, F2 expiry cutoff, F3 trace scan): fixed in fd547b9, plus the plan tests on the Store's own SQL.
- `Review verify: BLOCK — 3` (F2 again; F4, F5 from the re-reading pass): replaced by the live-row walk in 32aabda.
- `Review verify: BLOCK — 2` (F2 with a delivered row between, F6 busy extension): budget spent; see Limitations.
