# Brief: Steady CI on slow machines
**Build**: b-20261224-steady-ci-on-slow-machin-8fae
**Format**: 1
**Started**: 2026-12-24 · **Owner's words**: "yes" (to CI on GitHub's macOS runners), "Merge it"; this repairs its first run on `main`
**Intent revision**: 1

## Goal
CI goes red for a wrong result, not because GitHub's machine was slow or one setup step hung.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given a machine slow enough that a session joins 3 seconds late, when the proxy test for large messages waits for it, then the test passes; on the code before this change it fails. Check: `ex1`.
2. Given a condition that never comes true, when a test waits for it, then the test still fails, within 15 seconds. Check: `ex2`.
3. Given that the tmux build hangs, when CI runs it, then it is stopped and tried once more within 10 minutes; once built, later runs take it from a cache. Check: `ex3`.
4. Given the pull request, when CI runs, then every job passes and the tests add up to `npm test`. Check: `ex4`.

## Constraints
- No assertion is changed, no test skipped. Only waits for something to happen get longer.
- The token stays read-only, no secrets, actions pinned to commits.
- No AI attribution; no private paths or names.
- Authorized: push `build/ci-steady` and open its PR (the owner's standing rule for branches other than main).

## Exclusions
- Merging: the owner's word. Making the 150,000-message kill itself faster.

## Open assumptions
- The stuck tmux step left no log, so what hung is unknown; the time limit and retry cover it whatever it was.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- First run on `main` (3eace8b): `other` failed, codex-proxy's `until` gave up after about 1 s; `spawn-queue` hung in the tmux step until the job's 25 min were over. The same code passed twice on the pull request.
