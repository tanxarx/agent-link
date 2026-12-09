# Brief: Codex status and stop inside the Codex adapter
**Build**: b-20261209-codex-status-and-stop-in-43e9
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 6 of docs/plan-2026-12-09-hardening.md; the owner asked for the full plan)
**Intent revision**: 1
**Source**: docs/plan-2026-12-09-hardening.md (Build 6)

## Goal
The Codex app-server protocol lives in one file. Workers asks the Codex adapter for a detached snapshot of what a thread
is doing and for "stop this thread", and no longer speaks the protocol or reads the adapter's private state; the kill
report and the `workers` view keep their shapes exactly.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the source, when it is searched, then `src/workers.ts` contains no app-server method names and no reference to `tracks` or `tunnel`, and does not take the backend path. Check: `ex1`.
2. Given a kill whose TUI connection drops midway, when it runs, then it finishes through the backend connection, as today. Check: `ex2`.
3. Given a kill, when the TUI refuses a native call (a native error) versus when its transport fails, then the refusal is reported as that step's error and not retried, while the transport failure falls back to the backend; and a background terminal with no OS pid is still terminated. Check: `ex3`.
4. Given a worker's status, when it is read, then it is a detached snapshot: changing it does not change the adapter, and the adapter's later events do not change it; the kill report and `workers` view keep their keys. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including all of `test/codex-proxy.test.mjs` and the spawn kill and worker-event tests. Check: `tests`.

## Constraints
- Branch `hardening/6-codex-adapter` from `98f8623`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- A move, not a behaviour change. The strict ownership state that decides automatic answers stays separate from the status view (status accepts a missing turn id where forwarding requires a match). Worker lifecycle, tmux ownership and OS process clean-up stay in Workers. The final tunnel disconnect stays at its point in the kill sequence, behind a Codex method. Build 3's rule stays: terminals are listed and terminated when `thread/read` fails.
- No new "worker harness" interface. `test/codex-proxy.test.mjs`'s reach into `tunnels`, `goals`, `steering` is left as it is.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks are not run without the owner's go-ahead.

## Exclusions
- Shared turn attribution for Codex and Grok; declaring the relied-upon surface beside the adapter (deferred).

## Open assumptions
- Q1–Q8 approved by agent-link-61 (2026-12-09). Addition: the `PRODUCTION_RULES` comments that named src/workers.ts now name src/codex.ts (comments only).

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- `codex.status(thread)`: a detached snapshot. `codex.stop(thread)`: `{ via, interrupted, terminals, errors }`, today's `native()` moved as it is. `codex.disconnect(thread)`.
- Workers without a Codex adapter records the same two errors as today. The backend parameter is dropped from Workers.
- Shared decoding: `needsHuman(method)` and `finalAnswer(item)` only. The turn-id precedence and the owned-turn binding stay separate.
- Review F1: a terminal's command is formatted inside the stop's terminal step, so a malformed row is a terminals error, as before. The test passes on the pre-move code too (`ex3-old-same`).
- Verify F2: the stop result is copied one row at a time; the pre-existing `unconfirmed.push(...errors)` spread in the kill is replaced the same way. A stop reporting 200,000 terminals and errors completes.

