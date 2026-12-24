# Brief: Codex updates qualify, repair and deploy themselves
**Build**: b-20261223-codex-updates-qualify-re-aba5
**Format**: 1
**Started**: 2026-12-24 · **Owner's words**: "we get a codex update every day almost can we make a routine of this ? so that whenever it comes, the checks are done, if something is wrong, it should get fixed and updated by itself, without my explicit approval"
**Intent revision**: 3

## Goal
A new Codex release needs nothing from the owner. Harmless protocol changes are recognized by rule and go on to the live checks; a release that really breaks something is repaired by a worker, proven by gates the worker cannot bypass, then merged and deployed. The owner is told what happened, and is needed only when the repair cannot be proven.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the saved surfaces of the four releases that stopped for the owner (0.169.0, 0.173.0, 0.178.0, 0.180.0), when each is compared with its baseline, then all four are compatible. A changed, removed or newly required `agentMessage` property, a removed definition reachable from a relied-upon one, a removed server request that attention detection matches, and any added server request still differ. Check: `ex1` (`ex1-before-fix` fails).
2. Given a release that differs, or whose live checks failed three times in a row, when the watcher runs, then it starts one repair for that release, never two at once, records its outcome, and does not repeat a failed repair until the release or the reset changes. Check: `ex2`.
3. Given a repair whose build, tests, live checks and independent review all pass, when it finishes, then its PR is merged at exactly the tested commit, the primary checkout is fast-forwarded, the new `dist/` is live, the release is admitted and the owner is notified. Check: `ex3` (scratch repository, stand-in worker, reviewer and GitHub).
4. Given a repair that touches files outside its allowed set, drops or skips tests, fails any gate, or is blocked by the reviewer, when it finishes, then nothing is merged, deployed or admitted, its worktree is kept, and the owner is told why. Check: `ex4`.
5. Given a deploy, when a Codex session is busy or the primary checkout is not clean on main, then it waits or stops without touching `dist/`; when the restarted daemon does not come back with the earlier sessions, then the previous `dist/` is restored and the owner is told. Check: `ex5`.
6. Given a real Claude worker and a scratch clone with a seeded incompatibility, when a repair runs with publishing off, then the worker fixes it and the gates pass. Check: `ex6`.
7. Given the branch, when the full suite runs, then every test passes. Check: `ex7`.
8. Given the verified branch, when it is pushed, then a PR against `main` is open at the verified commit. Check: `ex8`.

## Constraints
- Follow `WORKFLOW.md`. The worker gets no push, merge, deploy, `gh` or live-state access: a script it cannot edit runs the gates and publishes, from the code on `main`, not from the worker's branch. (D1: the live checks run the repaired code itself with the owner's access.)
- One repair per release, with a time and spend limit. No repair touches Codex itself, owner config or other repositories.
- No AI attribution in commits or PRs. The repository is public: no private paths or session names in automatic PRs.
- Authorized for the finished routine: merging and deploying Codex-release repairs that pass every gate ("fixed and updated by itself, without my explicit approval").
- Authorized for this build: pushing `build/codex-auto` and opening its PR; Codex and Claude turns for the checks.

## Exclusions
- Merging and deploying this build itself: the owner's word, since it turns the routine on.
- Grok releases. Unattended work on anything other than a new Codex release.

## Open assumptions
- Claude (`claude -p`, the owner's login) repairs and Codex reviews, so the author never approves its own work.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-24, rev 2): owner — accepted that the live checks run a repair's code with the owner's own access (Codex, Superset, files) before the merge, once the independent review and the sandboxed suite have passed: real sessions need it, and the same code would be deployed and run as the owner anyway. The worker itself still gets no such access. (Review finding F4.)
- D2 (2026-12-24, rev 3): owner — "merge and deploy with automatic repair off, the issues can be filled separately and done later": this build is merged and deployed with `"codexRepair": false`. Turning repairs on waits for issues #21–#26 and a new decision by the owner. The comparison rules and the quicker retries are live at once.

## Working notes
- Known limit (review finding F14): git cannot make a push depend on a pull request being open. It is asked right before the push and again after; one closed within that push still lands on `main`, as if closed just after the merge, and is not deployed. `gh pr merge` would close this gap but cannot pin `main`, which would let an unproven combination land.
- History (`codex-watch.json`): 18 releases, 13 admitted unattended, 4 stopped at compare (all provably harmless), 1 failed live (0.168.0, superseded by 0.169.0).
- Slices: (1) comparison rules; (2) `src/codex-repair.ts` with injected worker/reviewer/publisher; (3) watcher trigger; (4) deploy with rollback; (5) docs; (6) real rehearsal.
- A deploy must also replace a daemon running outside launchd (seen 2026-12-20): stop the recorded pid, then kickstart.

## Finish
**Outcome**: incomplete
**Candidate**: adf1e201a168
**Intent**: cafa14707233 (revision 3)
**Run**: `gh pr view 20 --web` (merged and deployed with repairs off, per D2 and WORKFLOW.md §6)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | The four releases that stopped for the owner are compatible; seven seeded breakages still differ | pass | `ex1`; all four differed before (`ex1-before-fix`) |
| 2 | One repair per release, never two at once, recorded, not repeated until a reset | pass | `ex2` (29 tests) |
| 3 | A proven repair is merged at the tested commit, deployed, admitted, reported | pass | `ex3` (stand-ins) |
| 4 | A bad repair merges, deploys and admits nothing | pass | `ex4`; a contrived hidden test case is open (#26) |
| 5 | A deploy waits, stops or rolls back | pass | `ex5`; two gaps in its verification are open (#23) |
| 6 | A real worker repairs a seeded release and every gate passes | pass | `ex6` (one round, deployed to the scratch clone) |
| 7 | The full suite passes | pass | `ex7` (287/287) |
| 8 | PR open against main at the verified commit | pass | `ex8` (PR #20) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1-before-fix | FAIL | 1 | 2026-12-23T22:36:33Z | 1 | 1 | STALE 25758398c252 | `node .build/t/ex1.mjs` |
| ex1 | pass | 0 | 2026-12-24T09:23:33Z | 1 | 8 | current | `node .build/t/ex1.mjs` |
| ex2 | pass | 0 | 2026-12-24T09:23:33Z | 8 | 8 | current | `node --test test/codex-watch.test.mjs` |
| ex7 | pass | 0 | 2026-12-24T09:23:21Z | 121 | 8 | current | `bash .build/t/ex7.sh` |
| ex6 | pass | 0 | 2026-12-24T09:41:11Z | 862 | 8 | current | `node .build/t/ex6.mjs` |
| ex5 | pass | 0 | 2026-12-24T09:23:33Z | 10 | 7 | current | `node --test --test-name-pattern=/\^\(deploy\\|exec\):\ / test/codex-repair.test.mjs` |
| ex3 | pass | 0 | 2026-12-24T09:23:33Z | 47 | 7 | current | `node --test --test-name-pattern=/\^repair\(\ rounds\)\?:\ / test/codex-repair.test.mjs` |
| ex4 | pass | 0 | 2026-12-24T09:23:33Z | 56 | 7 | current | `node --test --test-name-pattern=/\^repair\ refused:\ \\|failed\ live\ checks/ test/codex-repair.test.mjs` |
| ex8 | pass | 0 | 2026-12-24T09:23:20Z | 1 | 2 | current | `bash .build/t/ex8.sh` |

Source: .build/builds/b-20261223-codex-updates-qualify-re-aba5/checks.log — 9 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: adf1e201a168.

### Tests
- Added `test/codex-repair.test.mjs` (56) and the watcher's repair tests; extended the comparison tests. Existing tests that spelled out the newest release now read it from `BUILTIN_CODEX`.

### Intent changes since the brief
- D1: live checks run a repair's code with the owner's access. D2: shipped with repairs off.

### Limitations
- Six findings are open, filed as #21–#26. All of them concern the automatic repair, which stays off until they are fixed.
- Not yet done for real: a merge on GitHub and a daemon restart by the routine itself.
- `ex6` failed once on this candidate because the rehearsal script had not created the scratch checkout's live build; the deploy held back, as it should. The script was fixed and the rehearsal passed.

### Review
**Open blockers**: 1 broken-example (F3), 3 boundary (F1, F4, F5), accepted by the owner with repairs off (D2) and filed as #26, #25, #24, #23. Two findings of the GitHub review are filed as #21 and #22.
**Non-blocking limitations**: a pull request closed within the merge push still lands on main, but is not deployed.
Review: BLOCK, 6 findings (codex, base 79209b9). Verify: BLOCK, 4 unresolved (F1, F3, F4, F5), 2 fixed (F2: a forced run leaves a waiting deploy alone; F6: the branch was pushed). An earlier review of this build and its three verifications also blocked; their findings were fixed, except those accepted in D1 and the known limit above.
