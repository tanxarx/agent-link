# Brief: Retry a failed forward of a replaced answer
**Build**: b-20261226-retry-a-failed-forward-o-1e0f
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 2

## Goal
Fix GitHub issue #36. When the Codex or Grok adapter cannot forward a finished turn's automatic answer at the moment the
next delivery replaces that turn's record, the answer is kept and tried again until it is forwarded or can no longer be
attributed to its request, instead of being dropped.

## Success examples
1. Given a Codex session that finished a request while the next message was waiting, when forwarding that answer fails (the lookup or the store write), then the next message is still delivered, and once the store works again the sender has exactly one reply correlated to the original request, without that request being submitted to the session a second time.
2. The same for a Grok session.
3. Given forwarding keeps failing, when the flush runs again and again and the session finishes its next request as well, then no flush throws, each failed answer is logged once and not on every flush, and after the failure ends each request has its own answer and no other.
4. Given a kept answer whose request was answered explicitly, has expired, or whose session left or rejoined as a new generation, when the flush runs, then that answer is not forwarded, and a kept answer that can never be read is dropped once its request must have expired.
5. Given the daemon restarts while an answer is still waiting to be forwarded, when it runs again, then the request is not submitted again, nothing is forwarded for it, and its sender gets the expiry notice. (superseded by #6, 2026-12-26: the owner chose to reword it, "okay reword example 5": whether the notice reaches the sender follows the existing rules, and its loss at startup becomes its own issue)
6. Given the daemon restarts while an answer is still waiting to be forwarded, when it runs again, then the request is not submitted again, nothing is forwarded for it, and it closes as unanswered with an expiry notice recorded; sending that notice follows the existing rules. (replaces #5, 2026-12-26)

## Constraints
- Keep the change small and inside the forwarding path (`deliver` and `flush` in `src/codex.ts` and `src/grok.ts`, plus what they call to forward): another branch stack changes other parts of `src/codex.ts`.
- No model turns, no live Codex or Grok sessions, and nothing written to the owner's live install or state.
- No schema change: the older code must still read the database.
- Authorized: push this branch and open the pull request against `main` (the owner's standing rule for build branches).

## Exclusions
- Keeping an unforwarded answer across a daemon restart: it would need the store write that just failed.
- Merging, deploying, tagging, releasing.

## Open assumptions
- A sender is better served by the answer a little late than by an immediate "automatic answer not forwarded" notice when the reason is a storage error. Refusals by the router's own rules (pair budget, sender gone) keep that notice and are not retried.

## Decisions
- D1 (2026-12-26, rev 2): owner — "okay reword example 5": example 5 is superseded by #6, which promises a recorded expiry notice and not its delivery. The notice lost at startup is filed as its own issue; `src/daemon.ts` stays as it is.

## Working notes
- Review base is the commit that adds this brief. The earlier brief (router clock, #34) had a Finish without an Outcome line.
- Both adapters: one `flushOwned`/`flushTurn` that never throws and says `done`, `waiting` or `failed`. `deliver` moves a record whose forward failed to `unforwarded`; `flush` (every daemon step, 300 ms) tries it again until an attempt does not fail or the request must have expired: one `ttl` after a finished turn's first failure once `deliver` has returned (the answer window starts then), whether or not the turn was replaced.
- `Router.completed` turned every error into an "automatic answer not forwarded" notice, storage errors included, so a failed write lost the answer without throwing. It now rethrows SQLite errors only. `flush` therefore has to catch: an error in the deferred flush was an uncaught exception, which ends the daemon.
- Failing runs before the fix: the first run of ex1 to ex5 in the log.
- Review: BLOCK, F1 F2 F3. F1 (deadline passing inside the reply's transaction) fixed in `Router.completed`/`send`. F3 (`contaminate` changed outside the forwarding path) reverted; so a human's next input while a failed, not yet replaced answer waits for the next flush still drops that answer.
- F2 (example 5 promised delivery of the expiry notice after a restart): settled by D1. A full review follows, because the intent changed.
- Second full review (the intent changed): BLOCK, F1: only replaced records had that cutoff. Now every finished turn has it.
- Issues filed: #44 (notice drained at startup), #45 (human input before the retry of an unreplaced Codex answer).
- Verify: F1 fixed, new F2: the cutoff started before the delivery was acknowledged. It now counts only from after `deliver` has returned.

## Finish
**Outcome**: ready with limitations
**Candidate**: 589b062756ea
**Intent**: 5b9067a60e0a (revision 2)
**Run**: `npm run build && node --test test/codex-answer.test.mjs test/grok-answer.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Codex: a forward that fails while the turn is replaced ends in exactly one reply; nothing runs twice; the next message is delivered | pass | `ex1` |
| 2 | The same for Grok | pass | `ex2` |
| 3 | Lasting failure: no flush throws, one log line per answer, each request gets its own answer | pass | `ex3` |
| 4 | Answered, expired, left or unreadable: not forwarded, and dropped | pass | `ex4` |
| 5 | Restart, with the notice reaching the sender | superseded → #6 | owner, 2026-12-26 |
| 6 | Restart: not submitted again, nothing forwarded, closed as unanswered with a recorded notice | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1 | pass | 0 | 2026-12-26T03:09:55Z | 1 | 9 | current | `node --test --test-name-pattern=failed\ forward:\ a\ Codex test/codex-answer.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T03:10:04Z | 0 | 5 | current | `node --test --test-name-pattern=failed\ forward:\ a\ Grok test/grok-answer.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T03:10:04Z | 1 | 5 | current | `node --test --test-name-pattern=lasting\ failure test/codex-answer.test.mjs test/grok-answer.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T03:10:05Z | 0 | 7 | current | `node --test --test-name-pattern=kept\ answer\ dropped\\|whose\ deadline\ passes\ while test/codex-answer.test.mjs test/grok-answer.test.mjs test/router.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T02:53:41Z | 0 | 3 | STALE 0bac6cefbea1 | `node --test --test-name-pattern=restart: test/codex-answer.test.mjs test/grok-answer.test.mjs` |
| tests | pass | 0 | 2026-12-26T03:10:06Z | 158 | 5 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| f1 | pass | 0 | 2026-12-26T02:53:22Z | 0 | 2 | STALE 0bac6cefbea1 | `node --test --test-name-pattern=whose\ deadline\ passes test/router.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T03:10:05Z | 0 | 3 | current | `node --test --test-name-pattern=restart: test/codex-answer.test.mjs test/grok-answer.test.mjs` |

Source: .build/builds/b-20261226-retry-a-failed-forward-o-1e0f/checks.log — 8 check name(s) ran, 0 listed but not run, 2 stale. Current candidate: 589b062756ea.
`ex5` and `f1` are earlier names, now covered by `ex6` and `ex4`. ex1 to ex5 each have a failing run on the code before the fix.

### Tests
- `test/codex-answer.test.mjs`, `test/grok-answer.test.mjs`: the failure test of #35 now expects the answer to arrive; added a refused store write, a lasting failure, the ends of a kept answer, an unreadable answer and a restart. Codex also has a failure before the delivery is acknowledged; a Grok turn cannot finish before that.
- `test/router.test.mjs`: added an automatic answer whose deadline passes inside the reply's transaction.
- `test/sqlite.mjs`: a helper that makes the real database refuse answers.

### Intent changes since the brief
- D1 (2026-12-26, rev 2): owner — "okay reword example 5": #5 superseded by #6.

### Limitations
- A Codex forward that fails before any new delivery replaced the turn is still dropped if the human types before the next flush (#45).
- An expiry notice drained at startup may not reach its sender (#44, unchanged from `main`).
- Kept answers live in memory only: a daemon restart drops them.
- Only SQLite errors count as storage failures inside `Router.completed`; any other error there still ends in the "automatic answer not forwarded" notice.
- Tested with stand-in sessions and a real SQLite file. No live Codex or Grok session was used.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (the review used in-memory SQLite and simulated sessions)
- First full review: BLOCK, 3 findings: F1 fixed (an answer whose deadline passed while it was recorded), F2 settled by D1, F3 reverted (a change outside the forwarding path).
- Second full review, needed because the intent changed: BLOCK, 1 finding: F1 fixed (an unreplaced answer had no cutoff).
- Review verify: BLOCK, F1 fixed, 1 new: F2 fixed (the cutoff started before the delivery was acknowledged).
- Review verify: PASS (2 of 2 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes 108fd14..bf628fd)
