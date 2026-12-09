# Brief: Fix the Codex live checks
**Build**: b-20261203-fix-codex-live-checks-7aa0
**Format**: 1
**Started**: 2026-12-03 · **Owner's words**: "okay, can you do the "Fix the live checks"" — referring to: "Fix the live checks so they work with Codex's new behavior: sessions that open their conversation only on the first message, and agents that read their own inbox while waiting on you. Until that's done, the watcher can't approve the next Codex release by itself." Earlier option B wording the owner saw: "give each session a first message, and don't count an agent reading its own inbox as agent-link pushing into a busy session".
**Intent revision**: 3

## Goal
The Codex live checks (`scripts/tui-steady.mjs --joins`, `scripts/live-codex.mjs --lifecycle` and `--resume-fork`) pass again on today's Codex, so the watcher can approve the next Codex release by itself. Sessions get a first message so their thread opens, and an agent reading its own inbox while busy is not counted as agent-link pushing into a busy session; agent-link pushing into a busy session still fails the check.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given Codex 0.173.0, when `node scripts/live-codex.mjs --resume-fork` runs with 0.173.0 first on PATH, then it passes: the first TUI joins, the correlated answer is delivered, the closed TUI leaves, `codex resume <thread>` (given a first message) re-binds the same endpoint at a higher generation, and `codex fork <thread>` (given a first message) joins as a new thread. Check: `ex1` (fails before the change: `ex1-before-fix`).
2. Given Codex 0.173.0, when `node scripts/live-codex.mjs --lifecycle` runs, then it passes: native approval waits on the human; while the recipient is busy agent-link makes no delivery attempt into its thread (no attempt with a native turn); the queued request is either still queued and fails when the TUI closes, or was read by the recipient itself through `inbox`; and closing the TUI revokes its binding without an automatic answer. Check: `ex2` (fails before the change: `ex2-before-fix`).
3. Given the owner's running 0.173.0 Codex daemon, when `node scripts/tui-steady.mjs --joins` runs, then the TUI (given a short first message, read-only sandbox, no approvals) joins through a fresh proxy, stays on one tunnel with no reconnect screens, and the test thread it created is archived on the daemon afterward, so it does not stay in the owner's Codex history. Check: `ex3` (fails before the change: `ex3-before-fix`).
4. Given the busy-session judgment, when it sees a delivery attempt with a native turn into the busy recipient, then the check fails; when it sees no attempt, or only the recipient's own `inbox` read, it passes. Check: `node --test test/live-judge.test.mjs`.
5. Given an isolated watcher state, when the real watcher runs with 0.173.0 forced as the candidate (baseline 0.173.0, so the comparison is unchanged), then compare, steady, lifecycle and resume-fork all pass and 0.173.0 is admitted with evidence and an "admitted" notification. Check: `node scripts/watch-e2e.mjs --candidate 0.173.0 --baseline 0.173.0`.
6. Given the change, when the full suite runs, then it passes, and the same live scripts also pass on the admitted 0.167.2. Check: `npm run build && npm test`, and `ex6` running lifecycle and resume/fork on 0.167.2.
7. Given an untrusted new or changed hook in the owner's `~/.codex/hooks.json` (today: `PermissionRequest`, added 2026-12-01), when the live checks run, then they get past Codex's "Hooks need review" dialog (isolated app-servers run with hooks off; the steady check answers the dialog with Esc), and the owner's hook trust (`[hooks.state]` in `~/.codex/config.toml`) is unchanged afterwards. Check: `ex7` (the steady check records `hooksDialog: true`, and a hash of `[hooks.state]` is equal before and after). (added 2026-12-03: found while building — the dialog, not lazy thread start, is what stops idle and resumed TUIs; implied by the goal that the checks pass on today's machine)

## Constraints
- `scripts/compare-codex.mjs` and its rules stay unchanged.
- The watcher's steps and admission rules (`src/codex-watch.ts`) stay as they are; only the live scripts change.
- Do not touch the owner's running agent-link daemon. The steady check may run one short read-only turn on the owner's Codex daemon (as the watcher's live checks already run real turns) and must archive the thread it created.

- Authorized: push the finished build to origin ("yes push it", 2026-12-03).
## Exclusions
- Grok version approval.
- Changing how agent-link delivers to busy sessions (only the checks change).

## Open assumptions
- Archiving (not deleting) the steady check's test thread is enough to keep it out of the owner's Codex history; it can still be found under archived threads.
- A first message is sent by passing a prompt on the TUI command line (`codex [resume|fork] … "<prompt>"`).

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-03, rev 2): builder — added example 7 (get past the untrusted-hook dialog without changing the owner's hook trust), implied by the goal; found that the dialog, not lazy thread start, blocks idle/resumed TUIs.
- D2 (2026-12-03, rev 3): owner — "yes push it", answering the paused question whose recommended option was "accept example 7": example 7 accepted (resolves review F1); pushing to origin authorized.

## Working notes
### Resolved 2026-12-03: owner decision on example 7 (review F1) — accepted, D2
`Review verify: BLOCK — 1 unresolved … ids: F1`; F2 verified fixed. All examples 1–7 pass and are current.
Decision needed: does the owner accept example 7 (the live checks get past Codex's "Hooks need review" dialog without changing the owner's hook trust)?
Options: (A, recommended) accept #7 → record D2 (owner), commit, rerun `build-review --verify`, Finish; (B) withdraw #7 → supersede it on the owner's word (the hooks handling stays in the scripts, since #1–#3 need it), then verify and Finish.
Next step: apply the owner's answer as D2. → Applied 2026-12-03: D2 (owner accepted #7, authorized push). Full review next (intent changed).
- Review 1 dispositions:
  - F1 (example 7 added by the builder): kept, not superseded or weakened. The lane allows appending an example the goal implies, with date and reason, recorded under Decisions (D1). #7 only adds a requirement (the checks must get past the hooks dialog without changing the owner's hook trust), which the goal ("the live checks pass again on today's Codex") already demands on this machine. If the reviewer still requires the owner's word, ask the owner to accept #7.
  - F2 (refused test thread never archived): fixed. `tui-steady.mjs` now collects every thread id it sees (joined or refused) during the run, and archives those, instead of reading refusals after the disconnect cleared them.
- Pre-existing, never stage: `docs/suggestions/claude-subagent-codex.md` (untracked). For checks and review, hide it via `.git/info/exclude` (on its own line; backup at `.build/t/exclude.orig`), restore after Finish.
- Evidence of the failures: `.build/builds/b-20261203-codex-0169-0173-approval-6758/` (ex8 log), `docs/findings-2026-12-03-codex-0169-0173.md`.
- FINDING 2026-12-03: idle TUIs do open their thread at once (tap: Esc on the dialog → `thread/start` within 40 ms). What stopped them, and the resumed TUI, is "Hooks need review": `PermissionRequest:0:0` in `~/.codex/hooks.json` (modified Dec 1) has no `trusted_hash` in `[hooks.state]`. `-c features.hooks=false` works for an isolated app-server, but not over `--remote` to the owner's daemon (hooks come from the server). The findings doc of the previous build says "lazy thread start": correct it in this build.
- Plan: before-fix runs → resume/fork prompts → lifecycle busy judgment (pure function in `scripts/live-judge.mjs` + test) → steady --joins prompt + archive → watch-e2e args → 0.167.2 control → docs (findings) → review.

## Finish
**Outcome**: ready with limitations
**Candidate**: ace3dd7e7697
**Intent**: cd4783290703 (revision 3)
**Run**: `npm run build && node scripts/watch-e2e.mjs --candidate 0.173.0 --baseline 0.173.0`  (the real watcher qualifies and admits 0.173.0 in an isolated state, ~2 min)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Live resume/fork passes on 0.173.0 | pass | `ex1`; fails before (`ex1-before-fix`) |
| 2 | Live lifecycle passes on 0.173.0; no push into the busy recipient | pass | `ex2` (path `inbox`); fails before (`ex2-before-fix`) |
| 3 | Steady --joins on the owner's 0.173.0 daemon joins and archives its test thread | pass | `ex3`; fails before (`ex3-before-fix`) |
| 4 | Busy-session judgment: push fails, none or own inbox read passes | pass | `ex4` (4 tests) |
| 5 | Real watcher admits 0.173.0 with every step passing | pass | `ex5` |
| 6 | Full suite passes; live lifecycle and resume/fork pass on 0.167.2 | pass | `ex6` (85 tests + both live scripts on 0.167.2) |
| 7 | Checks get past the untrusted-hook dialog; hook trust unchanged | pass (owner accepted 2026-12-03: "yes push it") | `ex7`: `hooksDialog: true`, `[hooks.state]` hash equal before and after |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex3-before-fix | FAIL | 1 | 2026-12-03T05:47:17Z | 12 | 1 | STALE ec96d5472819 | `node scripts/tui-steady.mjs --joins` |
| ex1-before-fix | FAIL | 1 | 2026-12-03T05:47:30Z | 140 | 1 | STALE ec96d5472819 | `node scripts/live-codex.mjs --resume-fork` |
| ex2-before-fix | FAIL | 1 | 2026-12-03T05:49:50Z | 47 | 1 | STALE ec96d5472819 | `node scripts/live-codex.mjs --lifecycle` |
| ex4 | pass | 0 | 2026-12-03T06:20:21Z | 0 | 4 | current | `node --test test/live-judge.test.mjs` |
| ex1 | pass | 0 | 2026-12-03T06:20:21Z | 27 | 6 | current | `env PATH=/Users/tanujsharma/.codex/packages/standalone/releases/0.173.0-aarch64-apple-darwin/bin:/Users/tanujsharma/.paradev/bin:/Users/tanujsharma/.qlty/bin:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.grok/bin:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.nvm/versions/node/v22.22.1/bin:/Users/tanujsharma/.pyenv/shims:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.cargo/bin:/Users/tanujsharma/.pyenv/shims:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/System/Cryptexes/App/usr/bin:/usr/bin:/bin:/usr/sbin:/sbin:/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/local/bin:/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/bin:/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/appleinternal/bin:/pkg/env/global/bin:/Library/Apple/usr/bin:/Library/TeX/texbin:/Applications/Little\ Snitch.app/Contents/Components:/opt/homebrew/bin:/Users/tanujsharma/.qlty/bin:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.grok/bin:/Users/tanujsharma/.nvm/versions/node/v22.22.1/bin:/Users/tanujsharma/.pyenv/shims:/opt/homebrew/sbin:/usr/local/sbin:/Users/tanujsharma/.unity/bin:/Users/tanujsharma/.docker/bin:/Applications/Obsidian.app/Contents/MacOS:/Users/tanujsharma/.lmstudio/bin:/Users/tanujsharma/.docker/bin:/Users/tanujsharma/.local/bin:/Applications/Obsidian.app/Contents/MacOS:/Users/tanujsharma/.lmstudio/bin node scripts/live-codex.mjs --resume-fork` |
| ex2 | pass | 0 | 2026-12-03T06:20:49Z | 48 | 4 | current | `env PATH=/Users/tanujsharma/.codex/packages/standalone/releases/0.173.0-aarch64-apple-darwin/bin:/Users/tanujsharma/.paradev/bin:/Users/tanujsharma/.qlty/bin:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.grok/bin:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.nvm/versions/node/v22.22.1/bin:/Users/tanujsharma/.pyenv/shims:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.cargo/bin:/Users/tanujsharma/.pyenv/shims:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/System/Cryptexes/App/usr/bin:/usr/bin:/bin:/usr/sbin:/sbin:/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/local/bin:/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/bin:/var/run/com.apple.security.cryptexd/codex.system/bootstrap/usr/appleinternal/bin:/pkg/env/global/bin:/Library/Apple/usr/bin:/Library/TeX/texbin:/Applications/Little\ Snitch.app/Contents/Components:/opt/homebrew/bin:/Users/tanujsharma/.qlty/bin:/Users/tanujsharma/.local/bin:/Users/tanujsharma/.grok/bin:/Users/tanujsharma/.nvm/versions/node/v22.22.1/bin:/Users/tanujsharma/.pyenv/shims:/opt/homebrew/sbin:/usr/local/sbin:/Users/tanujsharma/.unity/bin:/Users/tanujsharma/.docker/bin:/Applications/Obsidian.app/Contents/MacOS:/Users/tanujsharma/.lmstudio/bin:/Users/tanujsharma/.docker/bin:/Users/tanujsharma/.local/bin:/Applications/Obsidian.app/Contents/MacOS:/Users/tanujsharma/.lmstudio/bin node scripts/live-codex.mjs --lifecycle` |
| ex3 | pass | 0 | 2026-12-03T06:21:36Z | 13 | 5 | current | `node scripts/tui-steady.mjs --joins` |
| ex5 | pass | 0 | 2026-12-03T06:22:02Z | 82 | 4 | current | `node scripts/watch-e2e.mjs --candidate 0.173.0 --baseline 0.173.0` |
| ex6 | pass | 0 | 2026-12-03T06:17:50Z | 151 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ npm\ test\ 2\>\&1\ \\|\ tail\ -4\ \&\&\ PATH=/Users/tanujsharma/.codex/packages/standalone/releases/0.167.2-aarch64-apple-darwin/bin:\$PATH\ AGENT_LINK_QUALIFY=0.167.2\ node\ scripts/live-codex.mjs\ --lifecycle\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(PASS\\|FAIL\)\ \'\ \&\&\ PATH=/Users/tanujsharma/.codex/packages/standalone/releases/0.167.2-aarch64-apple-darwin/bin:\$PATH\ AGENT_LINK_QUALIFY=0.167.2\ node\ scripts/live-codex.mjs\ --resume-fork\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(PASS\\|FAIL\)\ \'\ \\|\ grep\ \'\^PASS\'\ \>/dev/null\ \&\&\ echo\ BOTH-PASS-0.167.2` |
| ex7 | pass | 0 | 2026-12-03T06:21:49Z | 13 | 3 | current | `bash -o pipefail -c before=\$\(sed\ -n\ \"/\^\\\[hooks.state\\\]/\,\\\$p\"\ \$HOME/.codex/config.toml\ \\|\ shasum\)\ \&\&\ node\ scripts/tui-steady.mjs\ --joins\ 2\>\&1\ \\|\ tee\ /dev/stderr\ \\|\ grep\ \'\"hooksDialog\":true\'\ \>/dev/null\ \&\&\ after=\$\(sed\ -n\ \"/\^\\\[hooks.state\\\]/\,\\\$p\"\ \$HOME/.codex/config.toml\ \\|\ shasum\)\ \&\&\ echo\ \"hooks.state\ \$before\ /\ \$after\"\ \&\&\ \[\ \"\$before\"\ =\ \"\$after\"\ \]` |
| steady-probe | pass | 0 | 2026-12-03T06:09:59Z | 12 | 8 | STALE 874558a1c74f | `node scripts/tui-steady.mjs --joins` |

Source: .build/builds/b-20261203-fix-codex-live-checks-7aa0/checks.log — 11 check name(s) ran, 0 listed but not run, 4 stale. Current candidate: ace3dd7e7697.
Latest output per check: .build/builds/b-20261203-fix-codex-live-checks-7aa0/output/<name>.log (not committed).

### Tests
- Added `test/live-judge.test.mjs` with `scripts/live-judge.mjs`: a push into a busy recipient (any non-`inbox` attempt) fails; no attempt or the recipient's own inbox read passes.
- Changed live scripts (`live-codex.mjs`, `tui-steady.mjs`, `watch-e2e.mjs`); they are their own evidence (ex1–ex3, ex5–ex7).

### Intent changes since the brief
- D1 (2026-12-03, rev 2): builder — added example 7, implied by the goal; found that Codex's "Hooks need review" dialog, not lazy thread start, blocks idle/resumed TUIs.
- D2 (2026-12-03, rev 3): owner — "yes push it": example 7 accepted (resolves review F1); pushing to origin authorized.

### Limitations
- The owner's own Codex windows still stop on "Hooks need review" until the `PermissionRequest` hook in `~/.codex/hooks.json` is trusted or removed; that is the owner's choice and was not touched.
- Each steady run makes one short read-only model turn on the owner's Codex daemon; its thread is archived, not deleted.
- `tui-steady.mjs`'s archive exchange has no timeout, so a daemon that drops the connection mid-archive could hang a standalone run (the watcher's 2-minute step timeout still ends it).
- The F2 fix (archiving a refused test thread) is verified by code reading; no live run produced a refusal.

### Review
**Open blockers**: none
**Non-blocking limitations**: 2 — live checks assessed from saved evidence; archive exchange has no timeout.
- Review 1: `Review: BLOCK — 2 blocking finding(s)` — F1 (example 7 added by the builder) resolved by the owner's acceptance (D2); F2 (refused test thread never archived) fixed by archiving every thread seen during the run.
- `Review verify: BLOCK — 1 unresolved … ids: F1` (F2 verified fixed).
- Review 2 (required because D2 changed the intent): `Review: PASS (codex, base c32a19f; .build/builds/b-20261203-fix-codex-live-checks-7aa0/review.md)`
