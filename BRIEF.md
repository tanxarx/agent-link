# Brief: GitHub CI on macOS runners
**Build**: b-20261224-github-ci-on-macos-runne-b3a1
**Format**: 1
**Started**: 2026-12-24 · **Owner's words**: "can we CI pipeline for this" · "as agent link is already public, cant it use github runner already ?" · "yes" (to one workflow that builds and runs the full suite on GitHub's macOS runners, on every PR and on main)
**Intent revision**: 2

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
- D1 (2026-12-24, rev 2): owner — "Yes, that's OK": the two short-lived branches `trial/queue` and `trial/intel`, pushed to measure GitHub's machines and deleted again, were allowed (review finding F1). The owner also authorized merging the PR ("Merge it").

## Working notes
- Split (local seconds): spawn 345, codex-repair 117, all other files 33. `other` takes every file the others do not name.
- First run (four jobs on macos-26): 286 of 287 tests passed; the fourth job got no machine, twice, after 15 minutes each ("not acquired"). No outage on GitHub's status page.
- Trial on a throwaway branch (deleted): macos-26-intel started in 7 s to 5 min; macos-latest took 11 min; macos-15 and macos-15-intel got none in 15 to 20 min. On Intel `other` and `codex-repair` pass in 178 s and 260 s, but Homebrew builds tmux from source there (over 25 min).
- With only spawn on Apple silicon, the run on 102bed1 passed (287 tests), and on e640f3c that job again got no machine. So all jobs run on Intel, and `.github/tmux.sh` builds tmux from the official releases (30 s here).
- On Intel the 150,000-message test failed on the test helper's 5 s wait for the daemon's answer. Measured here: the kill takes 71 s and afterwards the daemon is still busy for up to 2.3 s at a stretch; that machine is 3 to 5 times slower. The wait is 60 s for that job only; what the test asserts is unchanged.

## Finish
**Outcome**: ready with limitations
**Candidate**: cd9cbad82945
**Intent**: 283918c6f458 (revision 2)
**Run**: `gh pr checks 28`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A pushed pull request is built and tested in parallel jobs on GitHub's macOS machines | pass | `ex1` (f9e7cba, four jobs, 13.5 min) |
| 2 | The jobs add up to `npm test`; a new test file runs by itself | pass | `ex2` (287 = 287, none skipped), `ex3` |
| 3 | A failing test or a type error fails the job | pass | `ex3` |
| 4 | Read-only token, no secrets, pinned actions | pass | `ex4` (settings and the jobs' own logs) |
| 5 | `WORKFLOW.md` says what CI covers and what stays on the owner's Mac | pass | `ex5` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex3 | pass | 0 | 2026-12-24T12:09:40Z | 23 | 6 | current | `bash .build/t/ex3.sh` |
| ex5 | pass | 0 | 2026-12-24T12:10:16Z | 0 | 5 | current | `bash .build/t/ex5.sh` |
| tests | pass | 0 | 2026-12-24T12:10:20Z | 280 | 5 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ test/\*.test.mjs\ \>\ .build/t/npm-test.out\;\ r=\$\?\;\ grep\ -E\ \"\^#\ \(tests\\|pass\\|fail\\|skipped\)\\|\^not\ ok\"\ .build/t/npm-test.out\ \\|\ tail\ -12\;\ exit\ \$r` |
| ex2 | pass | 0 | 2026-12-24T12:24:29Z | 11 | 5 | current | `python3 -I .build/t/ex2.py` |
| ex1 | pass | 0 | 2026-12-24T12:24:18Z | 10 | 5 | current | `python3 -I .build/t/ex2.py run` |
| ex4 | pass | 0 | 2026-12-24T12:24:39Z | 11 | 5 | current | `python3 -I .build/t/ex4.py` |

Source: .build/builds/b-20261224-github-ci-on-macos-runne-b3a1/checks.log — 6 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: cd9cbad82945.

### Tests
- No test added. The helper in `test/spawn.test.mjs` can wait longer for the daemon's answer when CI asks for it; the default and the assertions are unchanged.

### Intent changes since the brief
- D1: the owner allowed the two trial branches.

### Limitations
- The first run on `main` happens only after the merge.
- GitHub's machines are Intel, the owner's are Apple silicon. GitHub's Apple silicon machines were too scarce: in three of four runs a job got none. The macOS version is pinned and needs an update when GitHub retires it.
- CI is not a required check, so a red run does not block a merge.

### Review
**Open blockers**: none; F1 (boundary) was settled by the owner (D1)
**Non-blocking limitations**: none beyond the above
Review: BLOCK, 3 findings (codex, base f670ebe). Verify, twice, last on e640f3c..f9e7cba: BLOCK, 1 unresolved (F1); F2 fixed (every pushed commit gets its own full run), F3 fixed (test file names with spaces). No review ran after D1, which changed only this brief.
