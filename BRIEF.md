# Brief: Release v0.3.0
**Build**: b-20261224-release-v0-3-0-6ecd
**Format**: 1
**Started**: 2026-12-25 · **Owner's words**: "okay once in main, then ensure readme is updated and also do a github release as well"
**Intent revision**: 2

## Goal
The README says what agent-link does today, and v0.3.0 is on GitHub with notes on everything since v0.2.0.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the README, when a reader follows its links and looks for the tests, CI, the watcher, the settings and how changes are made, then every link works for someone who only has the repository, and what it says matches the code. Check: `ex1`.
2. Given a watcher installed without a repair setting, or with an unreadable config, when a release breaks something, then no repair starts and the owner is told; only `"codexRepair": true` starts one. Check: `ex2` (fails before the change).
3. Given the version, when it is read from the package, the lock file, the MCP server and the Grok client, then it is 0.3.0 everywhere. Check: `ex3`.
4. Given the change, when the full suite runs locally and on GitHub, then every test passes. Check: `ex4`.
5. Given `main` is green, when the release is published, then v0.3.0 is the latest release, its tag is that commit of `main`, and its notes name the requirements and known limits. Check: `ex5`.

## Constraints
- No AI attribution; no private paths or session names in the README, the notes or the PR.
- The owner's setting stays as it is: repairs off.
- Authorized: push `build/v030` and open its PR (standing rule); create the GitHub release v0.3.0 ("do a github release as well").

## Exclusions
- Merging the PR and deploying to the owner's machine: the owner's word.
- Fixing #21 to #27. Choosing a license. Publishing to npm (the package is private).

## Open assumptions
- Minor version: new features, nothing removed.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-25, rev 2): owner — "Merge and release", "Yes, install it": the PR is merged when CI and the review pass, v0.3.0 is published once `main` is green, and it is then installed on the owner's machine. The owner was told that repairs are now off by default.

## Working notes
- Repairs were on by default, also with a missing or broken config. With seven open issues about them, a public release should not start them by itself.
- CI on b2fe22d failed in the owner API's slow-client test: it paused for a fixed 0.7 s, and the daemon closes such a client 1 s after giving up on it. With a stall of 0.6 to 0.9 s added, the old test fails 6 of 6 times with GitHub's error, and the corrected one passes 6 of 6. agent-link itself is unchanged.

## Earlier finish: ready with limitations (2026-12-25)
**Outcome**: ready with limitations
**Candidate**: 56e3a768a356
**Intent**: 02a72ebb4232 (revision 2)
**Run**: `gh release view v0.3.0`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | README links work and its statements match the code | pass | `ex1` |
| 2 | A repair starts only when the owner turned it on | pass | `ex2`; its first run showed the old code starting one without a setting |
| 3 | 0.3.0 everywhere | pass | `ex3` |
| 4 | The suite passes locally and on GitHub | pass | `ex4`, `tests` (288 = 288) |
| 5 | v0.3.0 is published from a green `main` | unverified | happens after the merge; the owner authorized it (D1) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex3 | pass | 0 | 2026-12-24T20:59:00Z | 1 | 3 | current | `bash .build/t/ex3.sh` |
| ex1 | pass | 0 | 2026-12-24T20:58:46Z | 1 | 3 | current | `python3 -I .build/t/ex1.py` |
| ex2 | pass | 0 | 2026-12-24T20:59:07Z | 3 | 4 | current | `bash .build/t/ex2.sh` |
| tests | pass | 0 | 2026-12-24T20:59:02Z | 287 | 1 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ test/\*.test.mjs\ \>\ .build/t/npm-test.out\;\ r=\$\?\;\ grep\ -E\ \"\^#\ \(tests\\|pass\\|fail\\|skipped\)\\|\^not\ ok\"\ .build/t/npm-test.out\ \\|\ tail\ -12\;\ exit\ \$r` |
| ex4 | pass | 0 | 2026-12-24T21:13:40Z | 10 | 1 | current | `python3 -I .build/t/ex4.py run` |
| ex5 | not run | — | — | — | 0 | — | — |

Source: .build/builds/b-20261224-release-v0-3-0-6ecd/checks.log — 5 check name(s) ran, 1 listed but not run, 0 stale. Current candidate: 56e3a768a356.

### Tests
- Added one: the watcher program itself starts a repair only for `"codexRepair": true`, not for a missing, `false`, broken, `null` or text setting.

### Intent changes since the brief
- D1: the owner authorized the merge, the release and the install.

### Limitations
- Example 5 cannot be checked in the commit that it releases.

### Review
**Open blockers**: none
**Non-blocking limitations**: none
Review: BLOCK, 2 findings (codex, base 2947d78). Verify: PASS (2 of 2 fixed: F1, a config of just `null` no longer stops the watcher from telling the owner; F2, the README and the watcher docs say which release a new one is compared with)

## Finish
**Outcome**: incomplete
**Candidate**: 302b26055eba
**Intent**: 02a72ebb4232 (revision 2)
**Run**: `gh release view v0.3.0`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | README links work and its statements match the code | pass | `ex1` |
| 2 | A repair starts only when the owner turned it on | pass | `ex2`; its first run showed the old code starting one without a setting |
| 3 | 0.3.0 everywhere | pass | `ex3` |
| 4 | The suite passes locally and on GitHub | unverified | `tests` passes here (288); on GitHub it passed before the last test fix (`ex4`, 6c13f49). CI on this very commit decides, and is a condition of the merge |
| 5 | v0.3.0 is published from a green `main` | unverified | happens after the merge; the owner authorized it (D1) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex3 | pass | 0 | 2026-12-24T21:21:29Z | 0 | 4 | current | `bash .build/t/ex3.sh` |
| ex1 | pass | 0 | 2026-12-24T21:21:29Z | 0 | 4 | current | `python3 -I .build/t/ex1.py` |
| ex2 | pass | 0 | 2026-12-24T21:21:29Z | 2 | 5 | current | `bash .build/t/ex2.sh` |
| tests | pass | 0 | 2026-12-24T21:21:31Z | 289 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ test/\*.test.mjs\ \>\ .build/t/npm-test.out\;\ r=\$\?\;\ grep\ -E\ \"\^#\ \(tests\\|pass\\|fail\\|skipped\)\\|\^not\ ok\"\ .build/t/npm-test.out\ \\|\ tail\ -12\;\ exit\ \$r` |
| ex4 | pass | 0 | 2026-12-24T21:13:40Z | 10 | 1 | STALE 56e3a768a356 | `python3 -I .build/t/ex4.py run` |
| ex5 | not run | — | — | — | 0 | — | — |

Source: .build/builds/b-20261224-release-v0-3-0-6ecd/checks.log — 5 check name(s) ran, 1 listed but not run, 1 stale. Current candidate: 302b26055eba.

### Tests
- Added one: the watcher program itself starts a repair only for `"codexRepair": true`, not for a missing, `false`, broken, `null` or text setting.
- Corrected one: the owner API's slow client reads again when the daemon gives up on it, not after a fixed 0.7 s.

### Intent changes since the brief
- D1: the owner authorized the merge, the release and the install.

### Limitations
- Examples 4 and 5 can only be completed by this commit's own CI run and by the release: see the pull request's checks and the release page.
- The corrected slow-client test has no time limit of its own: if the daemon stopped giving up on such clients, it would hang instead of failing.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (the missing time limit above)
Review: PASS (codex, base 2947d78, on c4c3980). An earlier review of this build found 2 blocking points, both fixed and verified.
