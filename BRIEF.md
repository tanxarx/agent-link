# Brief: Mailbox writes and one expiry pass
**Build**: b-20261209-mailbox-writes-and-one-e-aed7
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 5 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 1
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
- Q1–Q9 sent to agent-link-61 with defaults (2026-12-09); see Working notes.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Composition: `Store.transaction` joins an open transaction (a depth counter); every transition is one `transaction`; the Router's acceptance and inbox transactions call Store writes inside them.
- Transitions: `beginSubmission`, `finishSubmission` (all result branches and the thrown error), `failMessage`, `expireRequest`, `extendDeadline`, `recordInboxRead`, `recordOwnerAction`, `markNoticeSent`, `closeMailbox`.
- Daemon step: `expire()`, then `drainNotices()`, then `tick({ expire: false })`. A direct `tick()` expires.
- Handle: ES private `#db`. Tests use Store reads, or a separate `DatabaseSync` on the same file.
