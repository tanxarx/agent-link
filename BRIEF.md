# Brief: Mailbox writes and one expiry pass
**Build**: b-20261209-mailbox-writes-and-one-e-aed7
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 5 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 2
**Source**: docs/plan-2026-12-09-hardening.md (Build 5)

## Goal
Every mailbox lifecycle transition is a single Store transaction that happens whole or not at all, including the native
submission's thrown-error path. The daemon runs one expiry pass per step. The database handle is private to the Store,
and no SQL remains outside `src/store.ts`.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given a native submission that throws, when its outcome is recorded, then the attempt is `unknown`, the message `unknown` and there is one notice, or none of the three; a failure part-way through cannot leave a mix. Check: `ex1`.
2. Given mail accepted for a worker while its kill is running, when the kill's second pass runs, then that mail is failed with a notice. Check: `ex2`.
3. Given the change, when `src/` compiles, then the handle is private (unreachable at run time) and there is no SQL outside `src/store.ts` in `src/` and no `store.db` in `test/`. Check: `ex3`.
4. Given each compound write (begin and finish a submission, fail with notice, unanswered with notice, inbox read with receipts and result, owner resolve or resend with audit, notice sent with its service message, the kill's mailbox close with the worker state), when a statement inside it fails, then none of its effects remain. Check: `ex4`.
5. Given the daemon step, when it runs, then expiry runs once per step, still runs while paused, notices raised in a step are drained in that step, a direct `Router.tick()` still expires, and other endpoints keep progressing while one probe is withheld. Check: `ex5`.
6. Given the change, when the full suite runs, then it passes, including `test/crash.test.mjs`, the router, owner-api, daemon-queue and spawn kill tests the plan names. Check: `tests`.

## Constraints
- Branch `hardening/5-mailbox-writes` from `db0aefe`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- Acceptance, reply closure and invocation de-duplication stay in one transaction. The Router keeps budgets, identity, reply eligibility, busy-target decisions and fencing.
- Message state, request state and attempt outcome stay three separate things; a pending attempt makes the message `unknown`; "pending" is not a message state.
- Transactions are never nested: a Store transition called inside an open transaction joins it, and `BEGIN IMMEDIATE` is issued only by the outermost one.
- The kill keeps both passes, sharing one Store operation; the first still returns the dropped ids for the report.
- No general SQL escape hatch. No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.

## Exclusions
- A separate Mailbox class; clock injection (pass `now` where a test needs it).

## Open assumptions
- Q1–Q9 approved by agent-link-61 (2026-12-09), with these details:
  - Nested frames are SAVEPOINTs, released on success and rolled back on a throw; `BEGIN IMMEDIATE`/COMMIT/ROLLBACK only at depth 0. An async body is refused.
  - Each transition keeps today's statement order (the owner event stream follows it).
  - `finishSubmission` on a non-pending attempt writes nothing and returns false.
  - The Store takes deadlines (`now + ttl` computed by the Router), not the ttl.
  - `closeMailbox` takes the notice texts from Workers.
  - Test handles that write set `busy_timeout`.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — `beginAttempt`/`endAttempt` renamed to `beginSubmission`/`finishSubmission` (no wrappers). test/router.test.mjs:86 and test/owner-api.test.mjs:105-106 change the call names only. Both build the same rows as before: `finishSubmission` with an empty message change writes only the attempt, as `endAttempt` did.

## Working notes
- Composition: `Store.transaction` joins an open transaction (a depth counter); every transition is one `transaction`; the Router's acceptance and inbox transactions call Store writes inside them.
- Transitions: `beginSubmission`, `finishSubmission` (all result branches and the thrown error), `failMessage`, `expireRequest`, `extendDeadline`, `recordInboxRead`, `recordOwnerAction`, `markNoticeSent`, `closeMailbox`.
- Daemon step: `expire()`, then `drainNotices()`, then `tick({ expire: false })`. A direct `tick()` expires.
- Handle: ES private `#db`. Tests use Store reads, or a separate `DatabaseSync` on the same file.
- A defect found by the forced-failure test, from before this build: the Router's `void job.finally(...)` became an unhandled rejection when a delivery job failed. Node treats that as fatal, so a failed write in the thrown-error path would crash the daemon. Now `.catch(() => {})` on that bookkeeping copy; the failure still reaches `tick()`'s caller.
- Review BLOCK (5) fixes:
  - F1: the daemon step is expire, start delivery (its synchronous part runs), then drain, so notices raised synchronously by delivery go out in the same step.
  - F2: an `async` function is refused before it runs; a plain function returning a promise still has its synchronous writes rolled back.
  - F3: an empty notice reason is still a notice (`!== undefined`).
  - F4: the dropped ids are appended one by one, not spread as arguments.
  - F5: `READS` is frozen.
  - agent-link-61's rollback guard: a failing ROLLBACK is attached to the body's error as `rollbackError`, never put in its place.
- Verify BLOCK (F1, F2 not fixed; F6–F8 new), last repair:
  - F1/F6: the daemon step is expire, drain, start delivery, drain again, with the delivery promise's handler attached before the second drain (F7). Expiry's service messages are delivered in the step; notices delivery raises synchronously are drained in it. A delivery that resolves later raises its notice for the next step, as before this build. Draining it in its own step would mean waiting for delivery, which breaks "other endpoints keep progressing while one probe is withheld".
  - F8: a body error that cannot carry the rollback message is thrown unchanged, and the rollback message is logged.
  - F2: a plain function that returns another function's promise is refused and its synchronous writes rolled back, but the Store cannot stop code that keeps running after the body returned. Recorded as a limitation.


## Finish
**Outcome**: incomplete
**Candidate**: 1196ff0d18af
**Intent**: 1b3594428654 (revision 2)
**Run**: `cd .build/lanes/hardening && npm run build && node --test test/store-writes.test.mjs test/crash.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A submission that throws: attempt, message and notice all `unknown`, or none | pass | `ex1` (fails before the change: `ex1-before-fix`, which left a mix) |
| 2 | Mail accepted during a kill is failed by the second pass | pass | `ex2` (also a 150,000-message backlog) |
| 3 | Handle private at run time; no SQL outside `src/store.ts`; no `store.db` in test/ or scripts/ | pass | `ex3` |
| 4 | Each compound write whole or absent when a statement inside it fails | pass | `ex4` (a trigger fails the last statement of every transition) |
| 5 | One expiry pass per step; still while paused; notices drained in the step; direct tick expires; progress with a withheld probe | pass (check); review findings F1, F9 open | `ex5` |
| 6 | Full suite incl. crash, router, owner-api, daemon-queue, spawn kill tests | pass | `tests` (175/175) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| baseline | pass | 0 | 2026-12-09T13:53:36Z | 162 | 1 | STALE 4ae458879176 | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |
| ex1-before-fix | FAIL | 1 | 2026-12-09T14:04:00Z | 1 | 1 | STALE 3578dbf1fe24 | `bash -o pipefail -c node\ --test\ --test-name-pattern=\'submission:\ one\ that\ throws\'\ test/store-writes.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^ok\\|#\ \(pass\\|fail\)\\|actual\\|expected\'\ \\|\ head\ -8` |
| ex1 | pass | 0 | 2026-12-09T14:23:00Z | 1 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'submission:\ one\ that\ throws\\|each\ compound\ write\\|empty\ reason\'\ test/store-writes.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ test/crash.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex2 | pass | 0 | 2026-12-09T14:23:01Z | 124 | 4 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'accepted\ for\ the\ worker\ while\\|150\,000\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T14:25:05Z | 1 | 4 | current | `bash -o pipefail -c \!\ grep\ -rnE\ \"node:sqlite\\|DatabaseSync\\|\\.prepare\\\(\\|\\.db\\b\"\ src\ \\|\ grep\ -v\ \"\^src/store.ts\"\ \&\&\ \!\ grep\ -rnE\ \"store\\.db\\b\"\ test\ scripts\ \&\&\ echo\ \"no\ SQL\ outside\ src/store.ts\;\ no\ store.db\ in\ test/\ or\ scripts/\"\ \&\&\ npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\"unreachable\\|cannot\ be\ replaced\"\ test/store-writes.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\"` |
| ex4 | pass | 0 | 2026-12-09T14:25:06Z | 1 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ test/store-writes.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex5 | pass | 0 | 2026-12-09T14:25:07Z | 5 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'daemon\ step\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ --test-name-pattern=\'direct\ tick\ expires\\|daemon\ step\ order\'\ test/store-writes.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ test/daemon-queue.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| tests | pass | 0 | 2026-12-09T14:25:12Z | 288 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |

Source: .build/builds/b-20261209-mailbox-writes-and-one-e-aed7/checks.log — 8 check name(s) ran, 0 listed but not run, 2 stale. Current candidate: 1196ff0d18af.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-mailbox-writes-and-one-e-aed7/output/<name>.log (outside the working tree, never committed).

(Baseline at this branch's start: 158/158.)

### Tests
- New `test/store-writes.test.mjs`:
  - savepoint frames; refused async bodies; the private handle; frozen `READS`;
  - every compound transition with a failing last statement;
  - the thrown-submission path; empty-reason refusals; rollback-error preservation (including a frozen error);
  - expiry while paused or by a direct tick; the step order.
- New `test/sqlite.mjs`: a test's own connection to the database file, with `busy_timeout` set for writes.
- `test/spawn.test.mjs`: mail during a kill; a 150,000-message kill; the daemon step order; no unhandled rejection from a failing drain.
- Every former `store.db` use is now a Store read or the test's own connection; no assertion changed.
- `beginAttempt`/`endAttempt` were renamed (D1).

### Intent changes since the brief
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — `beginAttempt`/`endAttempt` renamed to `beginSubmission`/`finishSubmission`; two tests change call names only and build the same rows.

### Limitations
- Unresolved after the repair budget:
  - F1 (#5): a delivery that resolves after the step's synchronous part (an immediate native refusal still awaits the adapter) raises its notice for the next step, as before this build. Draining it in its own step would mean the step waits for delivery, which breaks "other endpoints keep progressing while one probe is withheld". Notices from expiry, and from delivery's synchronous failures, are drained in their step.
  - F2 (boundary): a plain function that calls an async one and returns its promise is refused, and its synchronous writes are rolled back. But its continuation after `await` runs outside any transaction, and the Store cannot stop code that keeps running. An `async` function is refused before it runs.
  - F9 (regression against an intermediate fix, not against this build's base): a notice write that fails persistently throws in the first drain and stops that step's delivery. The daemon at `db0aefe` had the same order (expire, drain, then tick), so this is the pre-build behaviour.
- Found and fixed in the thrown-error path, from before this build: the Router's `void job.finally(...)` became an unhandled (fatal) rejection when a delivery job failed.
- Live checks not run.

### Review
**Open blockers**: 1 broken-example (F1), 1 boundary (F2), 1 regression (F9)
**Non-blocking limitations**: the F7 test is timing-based; the production handler order establishes the fix
- `Review: BLOCK — 5` (F1 drain before delivery, F2 async continuation, F3 empty notice, F4 argument spread, F5 writable READS): fixed in c32aa35, with agent-link-61's rollback guard.
- `Review verify: BLOCK — 5` (F1, F2 again; F6 expiry notice a step late, F7 unhandled rejection, F8 frozen error): F6–F8 fixed in f683653, with the step as expire, drain, deliver, drain.
- `Review verify: BLOCK — 3` (F1, F2, F9): budget spent; see Limitations.
