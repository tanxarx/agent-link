# Brief: Worker ownership and clean-up
**Build**: b-20261209-worker-ownership-and-cle-dda5
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 3 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 3
**Source**: docs/plan-2026-12-09-hardening.md (Build 3)

## Goal
The worker lifecycle acts only on associations it has checked. The spawn CLI's fallback kills a tmux session only if
it carries this worker's tag. `worker.bind` is validated by the daemon against the pane's recorded identity and a fresh
process tree. A kill still terminates background terminals when `thread/read` fails.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the daemon is stopped after a worker joins and a same-named untagged session replaces the worker's, when the CLI falls back to its own clean-up, then it leaves that session alone and says so. Check: `ex1`.
2. Given `worker.bind` naming an endpoint whose pid is outside the pane's process tree, when it is called, then it is refused and the worker stays unbound. Check: `ex2`.
3. Given `thread/read` failing during a kill, when the kill runs, then the listed background terminals are still terminated and the report carries both outcomes. Check: `ex3`.
4. Given a reserved worker with a recorded pane, when `worker.bind` is called with the pane root, a child, missing pane identity, while a kill is running, as an identical retry, or to retarget a starting worker, then the root and the child bind, a missing identity and a running kill refuse, the retry is acknowledged without changing `joined_ms`, and the retarget is refused; and the fallback with its own tagged session still stops it. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, keeping the tests the plan names (main's lines 122, 339, 351, 363, 403, 471, 490, 503). Check: `tests`.
6. Given a worker whose bind reply was lost, when the CLI binds the same endpoint again after a fast kickoff made the worker `ready`, then the bind is acknowledged unchanged (a different endpoint is refused; `failed`, `killed` and `exited` stay `INVALID_STATE`); and a repeated pane report with the same pid keeps the recorded pane start. Check: `ex6`. (added 2026-12-09: agent-link-61's answers to Q1 and Q2 — a lost reply must not turn a healthy spawn into `join_timeout`, and a re-read could record a reused pid as the baseline)

## Constraints
- Branch `hardening/3-worker-ownership` from `4de8224`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- Must keep working: the session and tag are recorded before tmux creates the session; request-id idempotency; the exact `READY <name>` acknowledgement; the daemon-loss fallback; clean-up of records from before tagging.
- Use build 1's process observation for the pane identity.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks (`check:ex1`, `check:ex6`, `scripts/live-*`) are not run without the owner's go-ahead.

## Exclusions
- The spawn handshake rewrite; replacing `worker.update` with explicit operations.

- The CLI fallback assumes the tmux server on the recorded socket is not restarted, and the socket not moved, while it runs; a missing socket means the server exited and the session is gone, as today (review F1, F3; agent-link-61, 2026-12-09).

## Open assumptions
- Open decision (recommended option): a spawn with no recorded pane start (e.g. in flight across a daemon upgrade) is refused at bind and fails with `join_timeout`. The owner can choose the alternative (a one-off tmux lookup of the tagged session and pane).
- Q1–Q9 approved by agent-link-61 (2026-12-09) with the Q1/Q2 corrections in #6; `BIND_REFUSED` and `pane_start` documented in docs/owner-api.md and docs/spawn.md.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — added #6: identical bind acknowledged on `starting` or `ready`; pane start read only when the pid is first reported or changes.
- D2 (2026-12-09, rev 3): agent-link-61 (for the owner) — Exclusions: the CLI fallback assumes no tmux server restart or socket move while it runs (review F1, F3); no second tagging scheme or server-side conditional kill.

## Working notes
- Defaults:
  - `pane_start` column, written by the daemon on `worker.update` with a `pane_pid`.
  - Bind checks are synchronous, in this order: state; kill wins; idempotent or retarget; endpoint; pid; pane `same`; endpoint in the fresh pane tree; exactly one qualifying endpoint. New refusals use the code `BIND_REFUSED`.
  - The CLI loop is unchanged; its join_timeout message carries the last bind refusal.
  - `stopLocally` checks the tag, stops the pane tree, re-checks the tag, then kills the session; an untagged or uninspectable session is left alone and reported.
  - `native()` carries on to the terminals after `thread/read` fails.
- Review BLOCK (3) fixes:
  - F1: the CLI fallback resolves the session to its tmux id once; both tag reads and the kill target the id. Tested with a tmux wrapper that swaps in a replacement at the re-check.
  - F2: bind judges the pane's recorded start in the same snapshot its tree comes from.
  - F3: "gone" only when tmux says so (no session or server, socket missing or refused); anything else is reported and left alone.
- Verify BLOCK (F1, F3 not fixed; F4 new). F4 fixed: after the id-targeted steps the fallback checks the name; a session holding it is reported as left alone. F1 and F3 are recorded as exclusions (D2), per agent-link-61. The race test keeps a second session so the server does not exit.
- Second full review BLOCK (4) fixes, all as agreed with agent-link-61:
  - F1: the tag is compared exactly (only tmux's newline removed).
  - F2 (regression): the fallback finds the session from its recorded pane first, then by name.
  - F3: `pane_pid` is normalised to a positive integer or null, `INVALID_ARGUMENT` otherwise.
  - F4: the CLI reads the pane's start once after `new-session` and passes it as the recorded root to `stopTrees`.
- Verify BLOCK (F5, F6 new), last repair:
  - F5: the fallback's candidates are the pane's session and then the named session; it acts on the one carrying the exact tag.
  - F6: `pane_pid` accepts only a number or a digit string (or null).


## Finish
**Outcome**: ready with limitations
**Candidate**: f13c33635711
**Intent**: dcffe6d6ea90 (revision 3)
**Run**: `cd .build/lanes/hardening && npm run build && node --test --test-name-pattern='^bind:|spawn robust|thread/read failing' test/spawn.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Daemon gone, same-named untagged replacement: the CLI leaves it and says so | pass | `ex1`; also covers the replacement at the re-check, an unreachable socket, a lookalike tag, a renamed session and a moved pane. Fails before: `ex1-before-fix` |
| 2 | Bind to an endpoint outside the pane's tree is refused; the worker stays unbound | pass | `ex2`, including a pane whose start no longer matches. Fails before: `ex2-before-fix` |
| 3 | `thread/read` failing during a kill: terminals still terminated, both outcomes reported | pass | `ex3` (fails before: `ex3-before-fix`) |
| 4 | Bind root/child/missing identity/kill race/identical retry/retarget; own tagged session fallback | pass | `ex4` |
| 5 | Full suite, keeping the plan's named tests | pass | `tests` (148/148) |
| 6 | Identical bind on a `ready` worker acknowledged; a repeat pane report keeps the start | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1-before-fix | FAIL | 1 | 2026-12-09T12:44:43Z | 8 | 1 | STALE b7978385b973 | `bash -o pipefail -c npx\ tsc\ \&\&\ node\ --test\ --test-name-pattern=\'replaced\ by\ a\ same-named\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\'` |
| ex2-before-fix | FAIL | 1 | 2026-12-09T12:44:50Z | 1 | 1 | STALE 7fd06a37aaeb | `bash -o pipefail -c npx\ tsc\ \&\&\ node\ --test\ --test-name-pattern=\'\^bind:\ the\ pane\ root\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\'` |
| ex3-before-fix | FAIL | 1 | 2026-12-09T12:44:51Z | 3 | 1 | STALE 0eccd5f9bd39 | `bash -o pipefail -c npx\ tsc\ \&\&\ node\ --test\ --test-name-pattern=\'thread/read\ failing\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\'` |
| ex1 | pass | 0 | 2026-12-09T13:08:50Z | 34 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'replaced\ by\ a\ same-named\\|never\ killed\\|socket\ unreachable\\|lookalike\\|renamed\\|moved\ out\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex2 | pass | 0 | 2026-12-09T13:09:24Z | 2 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'\^bind:\ the\ pane\ root\\|start\ no\ longer\ matches\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T13:09:26Z | 2 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'thread/read\ failing\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex4 | pass | 0 | 2026-12-09T13:09:29Z | 9 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'\^bind:\\|daemon\ goes\ away\ after\ the\ join\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex6 | pass | 0 | 2026-12-09T13:09:37Z | 1 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'\^bind:\ an\ identical\ retry\\|\^bind:\ the\ pane\ start\ is\ read\ once\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| tests | pass | 0 | 2026-12-09T13:09:38Z | 161 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |

Source: .build/builds/b-20261209-worker-ownership-and-cle-dda5/checks.log — 9 check name(s) ran, 0 listed but not run, 3 stale. Current candidate: f13c33635711.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-worker-ownership-and-cle-dda5/output/<name>.log (outside the working tree, never committed).

(The `*-before-fix` runs revert only the piece under test, and FAIL as intended. Baseline at this branch's start: 137/137.)

### Tests
- Extended `test/spawn.test.mjs`:
  - bind cases: root, child, outsider, missing start, gone pane, a start that no longer matches, ambiguous, a kill that started first, identical retries (starting and ready), retarget, `INVALID_STATE`;
  - the pane start read once, with `pane_pid` normalisation;
  - the CLI fallback: a replaced, swapped-at-re-check, unreachable, lookalike-tagged, renamed or moved-pane session;
  - a kill with `thread/read` failing.
- The fake app-server got a `readFail` knob. No existing assertion changed; the eight tests the plan names are kept.

### Intent changes since the brief
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — added #6: identical bind acknowledged on `starting` or `ready`; pane start read only when the pid is first reported or changes.
- D2 (2026-12-09, rev 3): agent-link-61 (for the owner) — Exclusions: the CLI fallback assumes no tmux server restart or socket move while it runs (review F1, F3 of the first review); no second tagging scheme or server-side conditional kill.

### Limitations
- Recorded exclusion (D2): the CLI fallback assumes the tmux server on the recorded socket is not restarted, and the socket not moved, while it runs. A missing socket means the server exited and the session is gone.
- Open decision kept as recommended: a spawn with no recorded pane start (e.g. in flight across a daemon upgrade) is refused at bind and ends as `join_timeout`, whose reason names the last refusal.
- Out of scope, noted: the daemon's own kill (`Workers.owns`) still compares the tag after `trim()`; only the CLI fallback's comparison was made exact here.
- Live checks not run (owner go-ahead needed): `check:ex1`, `check:ex6`, `scripts/live-spawn.mjs`.

### Review
**Open blockers**: none
**Non-blocking limitations**: the final verify was by inspection plus the recorded check logs
- `Review: BLOCK — 3` (F1 name-targeted kill, F2 bind snapshot gap, F3 inaccessible socket read as gone): fixed in e193f5a.
- `Review verify: BLOCK — 3` (F1 and F3 again, both after a server restart or a socket move; F4 a replacement not reported). F4 fixed; F1 and F3 recorded as exclusions (D2), which required a full review.
- `Review: BLOCK — 4` (second full review: F1 trimmed tag, F2 renamed session, F3 string pid, F4 fallback stop without a recorded start): fixed in bef4431.
- `Review verify: BLOCK — 2` (F5 moved pane, F6 malformed pid): fixed in b0e4239.
- `Review verify: PASS (6 of 6 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary)`
