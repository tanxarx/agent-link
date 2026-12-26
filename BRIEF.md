# Brief: Retry a failed forward of a replaced answer
**Build**: b-20261226-retry-a-failed-forward-o-1e0f
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 1

## Goal
Fix GitHub issue #36. When the Codex or Grok adapter cannot forward a finished turn's automatic answer at the moment the
next delivery replaces that turn's record, the answer is kept and tried again until it is forwarded or can no longer be
attributed to its request, instead of being dropped.

## Success examples
1. Given a Codex session that finished a request while the next message was waiting, when forwarding that answer fails (the lookup or the store write), then the next message is still delivered, and once the store works again the sender has exactly one reply correlated to the original request, without that request being submitted to the session a second time.
2. The same for a Grok session.
3. Given forwarding keeps failing, when the flush runs again and again and the session finishes its next request as well, then no flush throws, each failed answer is logged once and not on every flush, and after the failure ends each request has its own answer and no other.
4. Given a kept answer whose request was answered explicitly, has expired, or whose session left or rejoined as a new generation, when the flush runs, then that answer is not forwarded, and a kept answer that can never be read is dropped once its request must have expired.
5. Given the daemon restarts while an answer is still waiting to be forwarded, when it runs again, then the request is not submitted again, nothing is forwarded for it, and its sender gets the expiry notice.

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
- none

## Working notes
- Review base is the commit that adds this brief. The earlier brief (router clock, #34) had a Finish without an Outcome line.
- Both adapters: one `flushOwned`/`flushTurn` that never throws and says `done`, `waiting` or `failed`. `deliver` moves a record whose forward failed to `unforwarded`; `flush` (every daemon step, 300 ms) tries it again until an attempt does not fail or the request must have expired (one `ttl` after the replacement).
- `Router.completed` turned every error into an "automatic answer not forwarded" notice, storage errors included, so a failed write lost the answer without throwing. It now rethrows SQLite errors only. `flush` therefore has to catch: an error in the deferred flush was an uncaught exception, which ends the daemon.
- Failing runs before the fix: the first run of ex1 to ex5 in the log.
- Review: BLOCK, F1 F2 F3. F1 (deadline passing inside the reply's transaction) fixed in `Router.completed`/`send`. F3 (`contaminate` changed outside the forwarding path) reverted; so a human's next input while a failed, not yet replaced answer waits for the next flush still drops that answer.
- **Paused on F2, decision needed.** Example 5 says that after a restart the sender "gets the expiry notice". The daemon starts with every endpoint left, and its first step expires and drains notices before discovery has rejoined anyone: a request that expires then has its notice marked sent with no message to the sender. Reproduced on this branch; `src/daemon.ts` and `drainNotices` are unchanged from `main`. Also, a Codex or Grok sender always rejoins as a new generation, and notices are never sent to a new generation, so example 5 as worded cannot hold for those senders under the existing rule.
  - Option 1 (recommended): supersede example 5 with "the request is not submitted again, nothing is forwarded for it, and it closes as unanswered with an expiry notice recorded; sending that notice follows the existing rules", and file the startup drain as its own issue.
  - Option 2: widen the constraint to `src/daemon.ts` and hold notices until the first discovery pass has ended. That fixes Claude and Pi senders only, so example 5 still needs new wording.
  - Next step after the answer: record it under Decisions, bump the intent revision, rerun the checks, then a full `build-review` (a verify is refused once the intent changed), Finish, push, PR.
