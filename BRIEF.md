# Brief: GitHub CI on macOS runners
**Build**: b-20261224-github-ci-on-macos-runne-b3a1
**Format**: 1
**Started**: 2026-12-24 · **Owner's words**: "can we CI pipeline for this" · "as agent link is already public, cant it use github runner already ?" · "yes" (to one workflow that builds and runs the full suite on GitHub's macOS runners, on every PR and on main)
**Intent revision**: 1

## Goal
Every pull request and every push to `main` builds agent-link and runs its whole test suite on a clean GitHub macOS machine, so a change is tested without the owner's Mac.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given an open pull request, when its branch is pushed, then the workflow builds agent-link and runs the suite in parallel jobs on GitHub-hosted macOS runners, and every job passes on that commit. Check: `ex1`.
2. Given the jobs of one run, when their test counts are added up, then they equal what `npm test` runs locally, with none failed, skipped or cancelled. A test file added later runs without a change to the workflow. Check: `ex2`.
3. Given a failing test or a build error, when a job's own command runs, then it fails. Check: `ex3`.
4. Given that the repository and its logs are public, when the workflow runs, also for a pull request from a fork, then its token can only read the repository, it uses no secret, and every action it uses is pinned to a commit. Check: `ex4`.
5. Given `WORKFLOW.md`, when a reader looks up what evidence a pull request needs, then it says what CI covers and what still runs on the owner's Mac. Check: `ex5`.

## Constraints
- GitHub-hosted standard runners only (free for public repositories). Not the owner's Mac mini.
- No test is skipped, weakened or left out to make CI pass. A time limit that is too tight for the slower machine may be raised for CI only.
- No AI attribution in commits or the PR; no private paths or names.
- Authorized: push `build/ci` and open its PR ("yes" to the proposed plan, and the owner's standing rule for branches other than main).

## Exclusions
- Merging the PR: the owner's word.
- The rehearsal, live checks, independent review and the replay of saved Codex surfaces: they need the owner's logins or data.
- Making CI a required check, and letting the automatic repair wait for it.

## Open assumptions
- The runners' 3 cores and 7 GB are enough for the tests' time limits; the first run shows it.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Split (local seconds): spawn 345, codex-repair 117, all other files 33. `other` takes every file the others do not name.
- First run (four jobs on macos-26): 286 of 287 tests passed; the fourth job got no machine, twice, after 15 minutes each ("not acquired"). No outage on GitHub's status page.
- Trial on a throwaway branch (deleted): macos-26-intel started in 7 s to 5 min; macos-latest took 11 min; macos-15 and macos-15-intel got none in 15 to 20 min. On Intel `other` and `codex-repair` pass in 178 s and 260 s, but Homebrew builds tmux from source there (over 25 min).
- With only spawn on Apple silicon, the run on 102bed1 passed (287 tests), and on e640f3c that job again got no machine. So all jobs run on Intel, and `.github/tmux.sh` builds tmux from the official releases (30 s here).
- On Intel the 150,000-message test failed on the test helper's 5 s wait for the daemon's answer. Measured here: the kill takes 71 s and afterwards the daemon is still busy for up to 2.3 s at a stretch; that machine is 3 to 5 times slower. The wait is 60 s for that job only; what the test asserts is unchanged.
