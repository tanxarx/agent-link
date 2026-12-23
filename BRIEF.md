# Brief: Admit Codex 0.180.0
**Build**: b-20261223-admit-codex-0-180-0-8da9
**Format**: 1
**Started**: 2026-12-24 · **Owner's words**: "see why agent link is not working , there is a codex new version, that could be an issue"; then "go head", answering: "1. Run the live checks on 0.180.0 … 2. If they pass, save 0.180.0 as the new comparison baseline and add it to codex-admitted.json … 3. Open a PR with the built-in entry and a findings doc … 4. Stop PID 2754 so launchd can take over … Should I go ahead with 1–3, and do you want 4 done now or when your Codex sessions are idle?"
**Intent revision**: 1

## Goal
Codex 0.180.0 sessions join agent-link again. The watcher stopped the release on one optional field (`agentMessage.fileEnvironment`) that agent-link never reads; it is admitted by hand, exactly, on comparison and live evidence, live on this Mac and in a PR.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the shipped gate with no `AGENT_LINK_QUALIFY`, when a real 0.180.0 TUI opens on the owner's app-server through this branch's proxy, then its thread joins and stays on one tunnel. Before the change the same check is refused. Check: `ex1` (`ex1-before-fix` fails).
2. Given isolated 0.180.0 app-servers and real TUIs, when the lifecycle and resume/fork live checks run with the shipped gate, then both pass. Check: `ex2`.
3. Given 0.179.0 and 0.180.0, when their surfaces are compared, then the only failure is the `agentMessage` variant, whose only change is an added optional `fileEnvironment`, and no code in `src/` or `scripts/` refers to that field. Check: `ex3`.
4. Given the change, when `npm run build && npm test` runs, then every test passes, 0.180.0 is admitted, and 0.180.1 and 0.179.0 are still refused without a watcher admission. Check: `ex4`.
5. Given examples 1-4 pass, when 0.180.0's surface and admission are saved to the live state, then the running daemon joins the owner's open 0.180.0 sessions without a restart and `candidates` lists no 0.180.0 refusal. Check: `ex5`.
6. Given the verified branch, when it is pushed, then a PR against `main` is open at the verified commit with summary, evidence and merge danger. Check: `ex6`.

## Constraints
- Follow `WORKFLOW.md`; the comparison rules stay strict (`src/codex-compare.ts` and `scripts/compare-codex.mjs` unchanged).
- No AI attribution in commits or the PR.
- Authorized: live checks that spend Codex turns; writing `codex-surface/0.180.0/` and the 0.180.0 entry of `codex-admitted.json` in `~/.local/state/agent-link`; pushing `build/codex-0180` and opening its PR ("go head", items 1-3).

## Exclusions
- Merging the PR and deploying `dist/`: the owner's word.
- Handing the daemon (pid 2754) back to launchd: an operational step outside this code change, done only while the owner's Codex sessions are idle.
- Fixing the start race that let a daemon run outside launchd.

## Open assumptions
- none

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Precedent: docs/findings-2026-12-16-codex-0178.md, commits 3f7bcb7 and 5d3ac52.
- Test fixtures used 0.179/0.180 as "admitted nowhere"; they move to releases that stay unadmitted.

## Finish
**Outcome**: ready
**Candidate**: 25758398c252
**Intent**: a30c056fa0e1 (revision 1)
**Run**: `gh pr view 19 --web` (review, then merge; deploy per WORKFLOW.md §6)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A real 0.180.0 TUI joins through this branch's proxy, one tunnel, shipped gate | pass | `ex1`; refused before the change (`ex1-before-fix`) |
| 2 | Lifecycle and resume/fork live checks pass on isolated 0.180.0 app-servers | pass | `ex2` (both `PASS`) |
| 3 | The only difference is an added optional `agentMessage.fileEnvironment`, unused here | pass | `ex3` |
| 4 | Build and full suite pass; 0.180.0 admitted, 0.180.1 and 0.179.0 refused | pass | `ex4` (217/217, run in five parallel parts) |
| 5 | The running daemon joins the refused sessions without a restart | pass | `ex5` (3 sessions) |
| 6 | PR open against main at the verified commit, with summary, evidence, merge danger | pass | `ex6` (PR #19 at a0f479b) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1-before-fix | FAIL | 1 | 2026-12-23T22:20:06Z | 0 | 1 | STALE 2bb33c7af277 | `env -u AGENT_LINK_QUALIFY node scripts/tui-steady.mjs --joins` |
| ex3 | pass | 0 | 2026-12-23T22:26:09Z | 1 | 2 | current | `node .build/t/ex3.mjs` |
| ex4 | pass | 0 | 2026-12-23T22:26:49Z | 113 | 2 | current | `bash .build/t/ex4.sh` |
| ex1 | pass | 0 | 2026-12-23T22:26:09Z | 13 | 1 | current | `env -u AGENT_LINK_QUALIFY node scripts/tui-steady.mjs --joins` |
| ex2 | pass | 0 | 2026-12-23T22:26:09Z | 25 | 1 | current | `bash .build/t/ex2.sh` |
| ex5 | pass | 0 | 2026-12-23T22:29:05Z | 2 | 1 | current | `node .build/t/ex5.mjs` |
| ex6 | pass | 0 | 2026-12-23T22:29:33Z | 1 | 1 | current | `bash .build/t/ex6.sh` |

Source: .build/builds/b-20261223-admit-codex-0-180-0-8da9/checks.log — 7 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: 25758398c252.

### Tests
- Extended the version-gate test (0.180.0 joins; 0.180.1 and 0.181.0 refused). Moved "admitted nowhere" fixtures to 0.190.0 and 0.999.0. Updated the reported tested release.

### Intent changes since the brief
none

### Limitations
- The running daemon admits 0.180.0 through `codex-admitted.json`; the built-in entry applies after merge and deploy.

### Review
**Open blockers**: none
**Non-blocking limitations**: none that matter to the owner
Review: PASS (codex, base 1af9ad0; .build/builds/b-20261223-admit-codex-0-180-0-8da9/review.md)
