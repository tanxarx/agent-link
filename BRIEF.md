# Brief: Light backlog test
**Build**: b-20261224-light-backlog-test-901c
**Format**: 1
**Started**: 2026-12-25 · **Owner's words**: "if CI fails or some issue comes up, then look on it"
**Intent revision**: 1

## Goal
CI no longer fails or takes a quarter of an hour because of one test that stores 150,000 messages, and that test still catches the bug it was written for.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given a worker with 2,000 queued messages and a mailbox that reports 150,000 more ids, when it is killed, then the kill succeeds and its report lists every id, in under 30 seconds here. Check: `ex1`.
2. Given the original bug put back (the ids passed as arguments), when the test runs, then it fails. Check: `ex2`.
3. Given a daemon that never gives up on a client that stopped reading, when the owner API's slow-client test runs, then it fails within a minute instead of hanging. Check: `ex3`.
4. Given the pull request, when CI runs, then all jobs pass, together they run what `npm test` runs, and no job's tests take longer than 10 minutes. Check: `ex4`.

## Constraints
- agent-link itself does not change. What the lighter test no longer covers is said openly.
- No AI attribution; no private paths or names.
- Authorized: push `build/ci-light` and open its PR (standing rule).

## Exclusions
- Merging: the owner's word. Making a very large backlog faster to drop: its own issue.

## Open assumptions
- None.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- On c64b649 the 150,000-message test failed after 21 minutes: the daemon, busy sending notices for all of them, did not answer within 60 s. The run before it hit the job's 25 minutes. Earlier runs took 9 to 13 minutes.
- The bug it guards (c32aa35): `report.dropped.push(...ids)` overflows the stack at that length. It depends on the length of the list, not on stored messages.

## Finish
**Outcome**: ready
**Candidate**: 987a248a68f0
**Intent**: f1b0036b85a6 (revision 1)
**Run**: `gh pr checks 32` (read each job's result; the exit code also accepts a job cancelled for time)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A kill with 2,000 stored messages and 150,000 more ids succeeds and lists them all | pass | `ex1` (2 s on its own) |
| 2 | The original bug, put back, is caught | pass | `ex2` (`Maximum call stack size exceeded`) |
| 3 | The slow-client test fails instead of hanging | pass | `ex3` |
| 4 | CI passes, adds up to `npm test`, no job over 10 minutes | pass | `ex4` (288 = 288; the longest took 4.5 min) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1 | pass | 0 | 2026-12-24T22:23:07Z | 28 | 2 | current | `bash .build/t/ex1.sh` |
| ex2 | pass | 0 | 2026-12-24T22:23:07Z | 30 | 2 | current | `bash .build/t/ex2.sh` |
| ex3 | pass | 0 | 2026-12-24T22:23:07Z | 38 | 2 | current | `bash .build/t/ex3.sh` |
| tests | pass | 0 | 2026-12-24T22:56:57Z | 185 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ test/\*.test.mjs\ \>\ .build/t/npm-test.out\;\ r=\$\?\;\ grep\ -E\ \"\^#\ \(tests\\|pass\\|fail\\|skipped\\|duration\)\\|\^not\ ok\"\ .build/t/npm-test.out\ \\|\ tail\ -12\;\ exit\ \$r` |
| ex4 | pass | 0 | 2026-12-24T23:00:02Z | 8 | 1 | current | `python3 -I .build/t/ex4.py` |

Source: .build/builds/b-20261224-light-backlog-test-901c/checks.log — 5 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 987a248a68f0.

### Tests
- One test made light (`test/spawn.test.mjs`), one given a time limit (`test/owner-api.test.mjs`).

### Intent changes since the brief
none

### Limitations
- No test takes 150,000 stored messages through the daemon any more. That it is slow with so many is issue #31.
- A first local run failed 2 of 288 tests, timeouts in unchanged tests, while other work loaded the machine to about 700. On the quiet machine all pass.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (the 150,000 reported ids are counted, not compared one by one)
Review: PASS (codex, base aa21fc1)
