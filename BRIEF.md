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
