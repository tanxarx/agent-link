# Brief: Admit Codex 0.175.0
**Build**: b-20261209-admit-codex-0-175-0-ccd6
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "new update came [screenshot: Not Joined — Codex 0.175.0 is outside the tested 0.162.x–0.164.x, 0.165.0, 0.166.0, 0.167.0, 0.167.1, 0.167.2, 0.173.x, 0.174.0 range], make it work for codex"
**Intent revision**: 1

## Goal
Codex 0.175.0 sessions can join agent-link. The watcher stopped 0.175.0 at `needs-owner` only because the comparison
fails on any removed subcommand, and 0.175.0 removed `apply` and `cloud`, which agent-link only passes through. The
comparison accepts a removed subcommand when agent-link passes it through and the new release refuses it (so the
word can never open an unjoined TUI), and still fails for anything else. The watcher can then qualify and admit
0.175.0 with every live check, as it did 0.174.0.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the installed Codex 0.174.0 and 0.175.0, when `node scripts/compare-codex.mjs 0.174.0 0.175.0` runs, then it exits 0 with `RESULT: relied-upon surface unchanged` and reports `apply` and `cloud` as removed passthrough subcommands that 0.175.0 refuses. Check: `ex1` (fails before the change: `ex1-before-fix`).
2. Given synthetic surfaces, when a subcommand is removed, then the comparison passes only if agent-link passes it through and the new binary refuses it as an unrecognized subcommand; it fails when the new binary accepts the word (it would reach the TUI as a prompt), when the removed subcommand is a TUI one (`resume`/`fork`), and when there is no new binary to ask. Check: `node --test test/compare-codex.test.mjs`.
3. Given an isolated watcher state, when the real watcher runs with 0.175.0 forced as the candidate against 0.174.0, then compare, steady, lifecycle and resume-fork all pass and 0.175.0 is admitted with evidence and an "admitted" notification. Check: `node scripts/watch-e2e.mjs --candidate 0.175.0 --baseline 0.174.0`.
4. Given the change, when the full suite runs, then it passes. Check: `npm run build && npm test`.

## Constraints
- The comparison's other rules (protocol surface, relied-upon definitions, methods, new-subcommand classification, hidden subcommands) stay unchanged.
- The watcher's steps and admission rules (`src/codex-watch.ts`) stay as they are.
- Do not touch the owner's running agent-link daemon or its state (`~/.local/state/agent-link`) without the owner's word; checks use isolated state.

## Exclusions
- Grok version approval.
- Adding 0.175.x to the built-in admitted list (`BUILTIN_CODEX`): admission goes through the watcher's evidence.

## Open assumptions
- A release refuses a removed subcommand when `codex <word> --help` exits non-zero and prints `unrecognized subcommand`; a word the release takes as a prompt would print the help and exit 0.
- The launcher keeps `apply`/`a`/`cloud`/`cloud-tasks` as passthrough, since older admitted releases still have them and 0.175.0 refuses them with an error rather than opening a TUI.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Pre-existing, never stage: `docs/suggestions/claude-subagent-codex.md` (untracked). For review, hide it via `.git/info/exclude` (own line), restore after Finish.
- Evidence of the refusal: `~/.local/state/agent-link/codex-watch/runs/0.175.0-2026-12-09T02-39-18-206Z/compare.log` (`subcommands {"removed":["apply","cloud"]}`, `FAIL documented subcommands removed`). 0.175.0 `codex apply|a|cloud|cloud-tasks --help` → `error: unrecognized subcommand`.
- After Finish, making the owner's live session join needs `node dist/codex-watch.js --reset 0.175.0` then a watcher run on the owner's state: outside this directory, so ask the owner.
- Plan: ex1-before-fix → compare rule + stub-binary tests → ex1/ex2 → docs (codex-watch.md, install.ts comment) → ex3 live → ex4 → review.
