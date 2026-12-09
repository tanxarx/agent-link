# Brief: Comparator and watcher verdicts
**Build**: b-20261209-comparator-and-watcher-v-96ce
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 2 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 1
**Source**: docs/plan-2026-12-09-hardening.md (Build 2)

## Goal
A Codex release that drops a definition agent-link relies on is reported as a difference naming it, which waits for
the owner, instead of crashing the comparison. The watcher admits a release only on a complete *compatible* verdict
for that candidate and a complete surface it has saved; anything less retries.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given an old surface with `Thread` and a new one without it, when the comparison runs, then it ends "differs" naming `Thread` (exit 1, a *different* verdict), and the watcher records `needs-owner`. Check: `ex1`.
2. Given a comparator that exits 0 without a verdict, or with a verdict but no usable surface, when the watcher runs, then it records `retrying` and admits nothing. Check: `ex2`.
3. Given well-formed saved surfaces, when the new one lacks a relied-upon ordinary definition, a special union (`ThreadItem`, `UserInput`) or `ThreadReadResponse`, then the comparison is a completed difference naming it; a missing binary, an unreadable snapshot or an unparseable file is an *incomplete* check (exit 2). Check: `ex3`.
4. Given the comparison rules as a pure function, when it runs on hand-written fixtures and rules (not the production list), then it decides compatible / different as the script does, including the refusal-probe rules from the 0.175.0 work. Check: `ex4`.
5. Given the watcher, when the verdict is missing, malformed, for another candidate, disagrees with the exit code, or the comparison times out, then it retries; when the comparator prints more than 64 KB, the surface is still saved from the verdict; and one test runs the real comparator as a supervised child and admits. Check: `ex5`.
6. Given the change, when the full suite runs, then it passes, keeping `test/codex-watch.test.mjs` lines 55 and 129 and the existing compare-codex cases. Check: `tests`.

## Constraints
- Branch `hardening/2-comparator-watcher` from build 1's tip `ea95084`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon, watcher state (`~/.local/state/agent-link`), `~/.codex`; no `launchctl`.
- The script keeps its human output and exit codes (0 unchanged, 1 differs, 2 incomplete). A real difference waits for the owner; a crash or timeout retries; the refusal-probe rules from the 0.175.0 work stay.
- Binary and schema collection stays in the supervised subprocess, with its timeout and kill escalation.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks (`check:ex5`, `check:ex6`, `scripts/live-*`, `scripts/tui-steady.mjs`, `scripts/watch-e2e.mjs`) are not run without the owner's go-ahead.

## Exclusions
- Importing the comparison directly into the watcher.
- Declaring the relied-upon surface once beside the adapter code (build 6).

## Open assumptions
- Pending agent-link-61's answers to Q1–Q10 (sent 2026-12-09); defaults recorded in Working notes.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Defaults sent: rules in `src/codex-compare.ts` (`compareSurfaces(before, after, probes, rules)`, `PRODUCTION_RULES`); collection + probes stay in the script; `--verdict <file>` (default `.build/schema-cmp/<old>-<new>.verdict.json`), written atomically last; watcher passes `<runDir>/compare-verdict.json`, checks file + baseline/candidate + exit-code agreement, copies the surface into `<runDir>/surface` at once and verifies it; `Options.timeouts`; test 129's fake comparator writes a verdict (asked, Q6).
