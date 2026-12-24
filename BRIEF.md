# Brief: Codex updates qualify, repair and deploy themselves
**Build**: b-20261223-codex-updates-qualify-re-aba5
**Format**: 1
**Started**: 2026-12-24 · **Owner's words**: "we get a codex update every day almost can we make a routine of this ? so that whenever it comes, the checks are done, if something is wrong, it should get fixed and updated by itself, without my explicit approval"
**Intent revision**: 2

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

## Working notes
- Known limit (review finding F14): git cannot make a push depend on a pull request being open. It is asked right before the push and again after; one closed within that push still lands on `main`, as if closed just after the merge, and is not deployed. `gh pr merge` would close this gap but cannot pin `main`, which would let an unproven combination land.
- History (`codex-watch.json`): 18 releases, 13 admitted unattended, 4 stopped at compare (all provably harmless), 1 failed live (0.168.0, superseded by 0.169.0).
- Slices: (1) comparison rules; (2) `src/codex-repair.ts` with injected worker/reviewer/publisher; (3) watcher trigger; (4) deploy with rollback; (5) docs; (6) real rehearsal.
- A deploy must also replace a daemon running outside launchd (seen 2026-12-20): stop the recorded pid, then kickstart.
