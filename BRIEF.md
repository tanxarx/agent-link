# Brief: Comparator and watcher verdicts
**Build**: b-20261209-comparator-and-watcher-v-96ce
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 2 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 3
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
- agent-link-61 approved Q1–Q10 (2026-12-09) with additions: keep the source-file comments beside the names in `PRODUCTION_RULES`; the since-release groups (kill / waiting-on-human, goal) also end as a named difference when present before and changed or removed, and no rule reads a property of a possibly missing definition; the script removes any verdict at its target path at start; the watcher uses the verdict's `surface`, never the printed SURFACE line; the real-comparator watcher test takes only the `compare` step from `defaultSteps` (steady, lifecycle, resume-fork open real TUIs and never run from the suite); all 17 existing compare-codex cases pass with no assertion changed.
- Admission requires a surface in `watchOnce` itself (option (a), asked 2026-12-09); the fixture's stub compare returns a small complete surface.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — `test/codex-watch.test.mjs:129`'s fake comparator also writes a *different* verdict to its `--verdict` path (assertions unchanged), and a new case asserts the same output with no verdict retries: the comparator–watcher contract is what this build changes.
- D2 (2026-12-09, rev 3): agent-link-61 (for the owner) — admission requires a complete saved surface in `watchOnce` itself (option (a)); the fixture's stub compare step in `test/codex-watch.test.mjs` returns a small complete surface (assertions at 33, 55, 72 unchanged), and a new case asserts passing steps without a surface end `retrying`.

## Working notes
- Defaults sent: rules in `src/codex-compare.ts` (`compareSurfaces(before, after, probes, rules)`, `PRODUCTION_RULES`); collection + probes stay in the script; `--verdict <file>` (default `.build/schema-cmp/<old>-<new>.verdict.json`), written atomically last; watcher passes `<runDir>/compare-verdict.json`, checks file + baseline/candidate + exit-code agreement, copies the surface into `<runDir>/surface` at once and verifies it; `Options.timeouts`; test 129's fake comparator writes a verdict (asked, Q6).
- Review BLOCK (5) fixes:
  - F1: a compatible verdict needs an empty failures list.
  - F2: one pure `parseSurface` + `SURFACE_FILES` in `src/codex-compare.ts`, used by the script's collection and the watcher's surface check (per agent-link-61). The D2 fixture's surface now has valid shapes.
  - F3: a failed save's cleanup cannot throw, so the run ends `retrying`.
  - F4: surface copies write file contents, never links.
  - F5: `scripts/watch-e2e.mjs --differs` now asserts `compare.log` is the only step log and the verdict is `different` (approved; a live script, edited and not run).
- Verify BLOCK (F2 not fixed, F6 new) fixes:
  - F6: the script's unreadable message keeps the filesystem cause and path.
  - F2: option (a) per agent-link-61. `parseSurface` checks the rules' union names with the same `variants()` helper. The watcher imports the union names, never the comparison.
  - Agreed limit: anything else only the rules decide (property shapes, method contents) is not re-checked by the watcher; it is an exclusion, recorded rather than coded.


## Finish
**Outcome**: incomplete
**Candidate**: dd940c07777f
**Intent**: 340942454f42 (revision 3)
**Run**: `cd .build/lanes/hardening && npm run build && node --test test/codex-compare.test.mjs test/compare-codex.test.mjs test/codex-watch.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | No `Thread`: comparison differs naming it; watcher records needs-owner | pass | `ex1` (fails before the change: `ex1-before-fix`) |
| 2 | Exit 0 without a verdict, or with no usable surface: retrying, nothing admitted | pass | `ex2` (fails before the change: `ex2-before-fix`, which admitted) |
| 3 | Removed relied-upon definitions, union, `ThreadReadResponse` differ; unreadable inputs are incomplete | pass | `ex3` |
| 4 | Pure rules on hand-written fixtures and rules | pass | `ex4` |
| 5 | Watcher: missing, malformed, foreign or contradicted verdicts and timeouts retry; >64 KB output; real comparator as supervised child | pass | `ex5` |
| 6 | Full suite, keeping watcher tests 55 and 129 and the 17 comparator cases | pass (check); review finding F7 open | `tests` (137/137) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| baseline | pass | 0 | 2026-12-09T12:11:01Z | 128 | 1 | STALE 998514ceaca6 | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |
| ex1-before-fix | FAIL | 1 | 2026-12-09T12:19:39Z | 0 | 1 | STALE caf76c86ddbb | `bash -o pipefail -c node\ --test\ --test-name-pattern=\'removing\ a\ relied-upon\'\ test/compare-codex.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\'` |
| ex2-before-fix | FAIL | 1 | 2026-12-09T12:19:39Z | 1 | 1 | STALE b9396c36005d | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\;\ node\ --test\ --test-name-pattern=\'exit\ 0\ without\ a\ verdict\'\ test/codex-watch.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\'` |
| ex1 | pass | 0 | 2026-12-09T12:32:49Z | 2 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'removing\ a\ relied-upon\'\ test/compare-codex.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ --test-name-pattern=\'without\ Thread\'\ test/codex-watch.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| ex2 | pass | 0 | 2026-12-09T12:32:51Z | 1 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'exit\ 0\ without\ a\ verdict\\|yield\ no\ surface\'\ test/codex-watch.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T12:32:52Z | 5 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'removing\ a\\|unreadable\,\ malformed\\|since-release\\|left\ at\ the\ target\\|writes\ a\ compatible\ verdict\\|generator\ did\ not\ write\'\ test/compare-codex.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| ex4 | pass | 0 | 2026-12-09T12:32:57Z | 7 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ \!\ grep\ -n\ \'PRODUCTION_RULES\'\ test/codex-compare.test.mjs\ \&\&\ node\ --test\ test/codex-compare.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ test/compare-codex.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| ex5 | pass | 0 | 2026-12-09T12:33:05Z | 8 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ test/codex-watch.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^not\ ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| tests | pass | 0 | 2026-12-09T12:33:12Z | 126 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |

Source: .build/builds/b-20261209-comparator-and-watcher-v-96ce/checks.log — 9 check name(s) ran, 0 listed but not run, 3 stale. Current candidate: dd940c07777f.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-comparator-and-watcher-v-96ce/output/<name>.log (outside the working tree, never committed).

(`ex1-before-fix` and `ex2-before-fix` ran on the code before the change and FAIL, as intended. `baseline`: 116/116 on the untouched tree at this branch's start.)

### Tests
- New `test/codex-compare.test.mjs`: the rules and `parseSurface` on hand-written surfaces and rules (never `PRODUCTION_RULES`).
- Extended `test/compare-codex.test.mjs`:
  - the three removals, plus the since-release and goal removals;
  - incomplete inputs;
  - a stale verdict removed at start;
  - a generator that omits a file.

  The 17 existing cases pass unchanged.
- Extended `test/codex-watch.test.mjs`:
  - verdict edge cases, including a timeout;
  - more than 64 KB of output;
  - no surface, a save failure, and copies that are not links;
  - the real comparator as a supervised child running only the `compare` step.

  Existing assertions are unchanged; the stub changes are recorded in D1 and D2.
- Edited `scripts/watch-e2e.mjs --differs` (F5, approved); it is a live check and was not run.

### Intent changes since the brief
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — test 129's fake comparator writes a verdict; a case asserts that the same output with no verdict retries.
- D2 (2026-12-09, rev 3): agent-link-61 (for the owner) — admission requires a complete saved surface in `watchOnce`; the fixture stub returns one; a case asserts that passing steps without a surface retry.

### Limitations
- Unresolved after the repair budget: F7 (regression). For a candidate surface that is broken in two ways at once (a relied-upon definition missing *and* a rule union malformed), the script now stops at the union problem during collection. It no longer also prints the `SURFACE` line and the `FAIL … absent` lines it printed before. Both revisions exit 2 with an *incomplete* verdict, and the watcher's decision is the same.
- Agreed exclusion: the watcher does not re-check anything else that only the comparison rules decide (property shapes, method contents); it relies on the comparator's verdict for those.
- Live checks not run (owner go-ahead needed): `check:ex5`, `check:ex6`, `scripts/watch-e2e.mjs` (including the edited `--differs` assertion).

### Review
**Open blockers**: 1 regression (F7); 0 broken-example; 0 boundary
**Non-blocking limitations**: the F5 edit to the live script was verified by inspection only
- `Review: BLOCK — 5 blocking finding(s)`: F1–F5 fixed in 8b07fea. F5 and the F2 approach were approved by agent-link-61.
- `Review verify: BLOCK — 2 unresolved (F2, F6)`: F6 fixed in ea892e2; F2 fixed via option (a) in c079cd3.
- `Review verify: BLOCK — 1 unresolved (F7)`: repair budget spent.
