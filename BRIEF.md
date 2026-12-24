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
