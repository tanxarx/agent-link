# Brief: Live checks admit what the live install admits
**Build**: b-20261209-live-checks-admit-what-t-30f9
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "fix the check scripts etc / leave grok for now, that we will look into later" (on: "`npm run check:ex5` and `npm run check:ex6` can't pass as written on any Codex release that only the watcher has admitted … `package.json` doesn't set `AGENT_LINK_QUALIFY`, and the code's built-in list stops at 0.173.x")
**Intent revision**: 1

## Goal
The owner can run the live checks (`npm run check:ex5`, `npm run check:ex6`, and the other live scripts that start an isolated daemon with Codex) as written, with no hand-set `AGENT_LINK_QUALIFY`, on any Codex release their live install admits, including one only the watcher admitted (today 0.175.0). When the installed Codex is not admitted at all, the script says so at once instead of waiting out a join timeout.

## Success examples
1. Given Codex 0.175.0 installed, admitted only in the live install's `~/.local/state/agent-link/codex-admitted.json` (not in `BUILTIN_CODEX`), when the owner runs `npm run check:ex6` with no `AGENT_LINK_QUALIFY`, then it exits 0 and `live-codex.mjs --resume-fork` prints `PASS`.
2. Given the same, when the owner runs `npm run check:ex5` with no `AGENT_LINK_QUALIFY`, then its node tests pass and `live-codex.mjs --lifecycle` prints `PASS`; the run then stops in `grok-live.mjs` only on "Grok 1.0.106 not validated" (Grok admission is excluded).
3. Given the installed Codex is admitted neither built in nor by the live install, when a live script that needs Codex to join starts (`live-codex`, `live-peers`, `live-steer`, `live-spawn`, `tui-steady --joins`), then it exits non-zero within seconds, before opening any pane or starting an app-server, with an error naming the version and how to qualify it (`AGENT_LINK_QUALIFY=<version>`).
4. Given `AGENT_LINK_QUALIFY=<v>` is set (the watcher's qualifying run), when a live script prepares its isolated state, then exactly `<v>` is admitted there and nothing from the live install, as before this build.
5. Given any of the above runs, then the live install's state is only read: its `codex-admitted.json` is byte-identical before and after.

## Constraints
- No change to `src/` (admission logic, `BUILTIN_CODEX`, daemon): the live install runs `dist/` from this checkout, and this build must not change what it runs.
- Never write to the owner's live state (`~/.local/state/agent-link`), launchd jobs or the running daemon.
- The watcher's path (`src/codex-watch.ts` setting `AGENT_LINK_QUALIFY`) keeps its behaviour.

## Exclusions
- Grok admission (Grok 1.0.106 vs the tested 1.0.52): owner will look at it later.
- `scripts/live-goal-steer.mjs`: a probe that deliberately admits whatever Codex is installed; unchanged.
- `scripts/live-same-as.mjs`: sets `AGENT_LINK_QUALIFY` itself; unchanged.
- Running `check:ex1` (`live-peers --matrix`) live: it needs Grok, which cannot join here.

## Open assumptions
- "The Codex the panes run" is approximated by `codex --version` from the script's PATH (Superset's wrapper resolves to the same real binary; the watcher's shim is first on PATH). A pane running a different binary still falls back to the old join timeout.
- Copying all of the live install's watcher admissions (not only the installed version) is right: the isolated daemon then admits exactly what the owner's daemon admits.

## Decisions
- none

## Working notes
- Pre-existing work, never stage: `docs/suggestions/claude-subagent-codex.md` (owner's).
- Working in the main checkout on branch `build/check-scripts-admit` (the only Superset workspace whose folder matches; live-codex needs that). `src/` untouched, so the deployed `dist/` stays as built from main 4cf4c8c; no `npm run build` needed.
- Plan: `scripts/live-admit.mjs` (isolatedAdmissions / admitInto / requireAdmitted, built on `dist/admitted.js`); use it in live-codex, live-peers, live-steer, live-spawn, tui-steady (--joins only for the fail-fast); `test/live-admit.test.mjs` for 3–5 with a temp live state and a fake codex bin; live runs for 1, 2 and fail-fast runs for 3.
