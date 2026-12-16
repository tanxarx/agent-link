# Brief: Pane session ids on GitHub
**Build**: b-20261216-pane-session-ids-on-gith-f6ef
**Format**: 1
**Started**: 2026-12-16 · **Owner's words**: "ok yes do the fixes" — answering: "Bring it to GitHub the normal way: a branch from origin/main with the pane-session work merged in (49f3d00 already shows how it combines with PR #15's launcher changes), optionally the one-line F3 fix, tests and live checks, then a PR. After you merge, a redeploy brings the pane reporter back and stops the 'missing pane-session.js' warnings."
**Intent revision**: 1

## Goal
The Paradev pane session-id work (branch `build/codex-pane-session`, merged only into a local `main` on 2026-12-14 and live until today's redeploy from GitHub `main`) reaches GitHub through a PR, combined with PR #15 the way the local 49f3d00 did and with its open review finding F3 fixed. Once the owner merges and redeploys, Paradev Codex panes report their own session ids again and the "missing pane-session.js" warning stops, with the launcher `~/.zshrc` already sources.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given this branch (from `origin/main` c95af4c, with `build/codex-pane-session` merged in), when `npm run build && npm test` runs, then every test passes, including the pane-session reporter and launcher tests, PR #15's daemon-env tests and PR #16's version-gate tests. Check: `ex1`.
2. Given the merged tree, when it is compared with 49f3d00 (the pane-session work plus the local version of PR #15, which the owner ran live), then every file in `src/`, `test/` and `scripts/` equals 49f3d00's, except the files `main` changed since (PRs #16 and #17) and the F3 fix; and the `agent-link-codex.zsh` this build renders for the main checkout is byte-identical to the launcher `~/.zshrc` sources (`.build/install/paradev-pane-session-20261214/agent-link-codex.zsh`), so no owner config changes. Check: `ex2`.
3. Given a reconnection whose replayed events include an older `left` event (lower `generation`) for a thread that has since rejoined this pane, when the reporter applies the snapshot and the replay, then it sends no SessionStart for the previous thread and the pane ends on its current thread (review F3 of the earlier build). Check: a reporter test that fails before the fix (`ex3-before-fix`) and passes after (`ex3`).
4. Given the owner's running agent-link daemon and Codex panes, when this build's reporter runs read-only for an existing Codex pane's shell (with a recording stand-in for notify.sh), then it reports exactly that pane's current thread id as `agent-link endpoints` shows it, and the daemon, app-server and TUIs are untouched (same pids). Check: `ex4` (the earlier build's live check).
5. Given the verified branch, when it is pushed and a PR is opened against `main`, then the PR is open with base `main` and head equal to the verified commit, and its body carries the summary, before-and-after evidence and merge danger. Check: `ex5`.

## Constraints
- Follow `WORKFLOW.md`: this worktree (`.build/ps`, branch `build/pane-session` from `origin/main`); the primary checkout and its `dist/` are not touched.
- Do not kill or restart the owner's agent-link daemon, Codex app-server or TUIs; live checks only read.
- agent-link never edits owner config (`~/.zshrc`, `~/.codex`, Paradev hooks).
- Authorized: push `build/pane-session` to origin and open a PR against `main` ("ok yes do the fixes", answering "… tests and live checks, then a PR").

## Exclusions
- Merging the PR and redeploying the primary checkout's `dist/`: the owner's word, then `WORKFLOW.md` §6.
- The worker-kickoff WIP (`wip/worker-kickoff-generation`) and other unmerged branches.
- Changes to the pane-session behavior beyond F3.

## Open assumptions
- 49f3d00's resolution of PR #15 in `src/install.ts` and `test/install.test.mjs` is the right combination: the owner ran it live from 02:15 today until the redeploy.
- Paradev binds a SessionStart sent outside a Codex hook (no launchId) as the pane's resumable id (carried over from the earlier build; it was live, but not verified with a new pane there either).

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Previous brief on `origin/main` (b-20261209-live-checks-admit…, ready with limitations) is already archived, identical, at the main checkout's `.build/builds/b-20261209-live-checks-admit-what-t-30f9/BRIEF.md`; removed from this branch.
- Earlier pane build: brief and evidence at `.build/w/.build/builds/b-20261214-codex-panes-report-their-7b3e/`. Its F1/F2 were deployment steps (done locally 2026-12-14); F3 was the one open code finding, with the suggested fix "in keep(), ignore a row whose generation is lower than the stored row's".
- PR #15 vs 49f3d00: 9 of 11 files make the same change; `src/install.ts` and `test/install.test.mjs` differ because 49f3d00 applies #15's launcher change to the pane-session launcher (unset session and pane identity for daemon start and restart).
- Plan: merge f07ac78 → resolve conflicts from 49f3d00 → ex2 tree comparison → ex1 → F3 test (before) → fix → ex3 → ex4 live → review → push + PR (ex5).
- Review BLOCK F1 [boundary]: the ex2, ex4 and ex5 checks wrote scratch files to /tmp and the session scratchpad. Repaired: all three now keep scratch under this worktree's `.build/` (`.build/ps-ex2-launcher.zsh`, `.build/ps-ex4/`, `.build/ps-ex5.json`) and were re-run (ex2, ex4, ex5 pass, current). No code changed.

## Finish
**Outcome**: ready with limitations
**Candidate**: 2bb33c7af277
**Intent**: 06ebec3a83dd (revision 1)
**Run**: `gh pr view 18 --web` (review, then merge; deploy per WORKFLOW.md §6)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Full suite passes on the merged branch (pane, #15, #16 tests) | pass | `ex1` (217/217) |
| 2 | Tree equals the live 49f3d00 except main's later changes and F3; rendered launcher == the one ~/.zshrc sources | pass | `ex2` |
| 3 | Older generation replayed behind a reconnection never re-sends the previous thread (F3) | pass | `ex3`; fails before the fix (`ex3-before-fix`: thread-b, thread-a, thread-b) |
| 4 | Live, read-only: reporter sends each real pane's own thread id; processes untouched | pass | `ex4` (12 pane shells, all match `agent-link endpoints`; pids unchanged) |
| 5 | PR open against main at the verified commit, with summary, evidence, merge danger | pass | `ex5` (PR #18 at f2f4037) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex2 | pass | 0 | 2026-12-16T06:23:09Z | 1 | 3 | current | `/private/tmp/claude-501/s/571461619608/scratchpad/ps-ex2.sh /Users/tanujsharma/Projects/agent-link/.build/ps` |
| ex3-before-fix | FAIL | 1 | 2026-12-16T06:15:08Z | 3 | 1 | STALE c9c005a974ab | `node --test --test-name-pattern=older\ generation\ replayed test/install.test.mjs` |
| ex3 | pass | 0 | 2026-12-16T06:21:25Z | 15 | 2 | current | `node --test --test-name-pattern=older\ generation\ replayed\\|slow\ notification\\|busy/idle\\|subagent\ thread test/install.test.mjs` |
| ex4 | pass | 0 | 2026-12-16T06:23:09Z | 18 | 2 | current | `/private/tmp/claude-501/s/571461619608/scratchpad/ps-ex4.sh /Users/tanujsharma/Projects/agent-link/.build/ps` |
| ex1 | pass | 0 | 2026-12-16T06:16:24Z | 294 | 1 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| ex5 | pass | 0 | 2026-12-16T06:24:25Z | 1 | 3 | current | `/private/tmp/claude-501/s/571461619608/scratchpad/ps-ex5.sh /Users/tanujsharma/Projects/agent-link/.build/ps` |

Source: .build/builds/b-20261216-pane-session-ids-on-gith-f6ef/checks.log — 6 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: 2bb33c7af277.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/ps/build-lane/builds/b-20261216-pane-session-ids-on-gith-f6ef/output/<name>.log (outside the working tree, never committed).

### Tests
- Added to `test/install.test.mjs`: "an older generation replayed behind a reconnection never re-sends the previous thread" (F3), which fails on the code before the fix. Everything else is the earlier pane build's coverage plus PRs #15 and #16, unchanged.

### Intent changes since the brief
- none

### Limitations
- Merge and deploy are yours (WORKFLOW.md §6). Until the deploy, Paradev Codex panes keep printing the "pane-session.js is missing" warning and report no session id.
- Carried over from the earlier build, still unverified: Paradev binding a SessionStart sent outside a Codex hook (no launchId) as the pane's resumable id. It was live from 2026-12-14, but no pane has been resumed through it.
- The Codex connector reviewed e87f154 (👍, no findings); the PR head f2f4037 adds only lane commits (BRIEF.md), no code.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (Paradev resume binding unverified with a new pane)
`Review: BLOCK` → F1 [boundary] the ex2, ex4 and ex5 checks wrote scratch to /tmp and the session scratchpad: fixed by keeping all check scratch under this worktree's `.build/`, checks re-run. `Review verify: PASS (1 of 1 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes e87f154..f2f4037)`.
