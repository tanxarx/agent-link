# Brief: Admit Codex 0.175.0
**Build**: b-20261209-admit-codex-0-175-0-ccd6
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "new update came [screenshot: Not Joined — Codex 0.175.0 is outside the tested 0.162.x–0.164.x, 0.165.0, 0.166.0, 0.167.0, 0.167.1, 0.167.2, 0.173.x, 0.174.0 range], make it work for codex"
**Intent revision**: 2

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
5. Given the owner's watcher state holding 0.175.0 at `needs-owner`, when `node dist/codex-watch.js --reset 0.175.0` and one watcher run go, then every step passes, 0.175.0 is in `~/.local/state/agent-link/codex-admitted.json`, and the owner's daemon reports it in `hello.tested.codex`. Check: `ex5`. (added 2026-12-09: implied by the goal — the owner's own 0.175.0 sessions join; authorized by the owner's "keep going")

## Constraints
- The comparison's other rules (protocol surface, relied-upon definitions, methods, new-subcommand classification, hidden subcommands) stay unchanged.
- The watcher's steps and admission rules (`src/codex-watch.ts`) stay as they are.
- Do not touch the owner's running agent-link daemon or its state (`~/.local/state/agent-link`) without the owner's word; checks use isolated state.
- Authorized: `node dist/codex-watch.js --reset 0.175.0` and a watcher run on the owner's state ("keep going", 2026-12-09, answering "Should I run the reset on your watcher state now, and fix F4/F5 with another review?")

## Exclusions
- Grok version approval.
- Adding 0.175.x to the built-in admitted list (`BUILTIN_CODEX`): admission goes through the watcher's evidence.

## Open assumptions
- A release refuses a removed subcommand when `codex <word> --help` exits non-zero and prints `unrecognized subcommand`; a word the release takes as a prompt would print the help and exit 0.
- The launcher keeps `apply`/`a`/`cloud`/`cloud-tasks` as passthrough, since older admitted releases still have them and 0.175.0 refuses them with an error rather than opening a TUI.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 2): owner — "keep going": authorized resetting 0.175.0 and running the watcher on the owner's state; builder added example 5 (admission on the owner's state), implied by the goal. Fresh repair budget for F4, F5.

## Working notes
- Pre-existing, never stage: `docs/suggestions/claude-subagent-codex.md` (untracked). For review, hide it via `.git/info/exclude` (own line), restore after Finish.
- Evidence of the refusal: `~/.local/state/agent-link/codex-watch/runs/0.175.0-2026-12-09T02-39-18-206Z/compare.log` (`subcommands {"removed":["apply","cloud"]}`, `FAIL documented subcommands removed`). 0.175.0 `codex apply|a|cloud|cloud-tasks --help` → `error: unrecognized subcommand`.
- After Finish, making the owner's live session join needs `node dist/codex-watch.js --reset 0.175.0` then a watcher run on the owner's state: outside this directory, so ask the owner.
- Plan: ex1-before-fix → compare rule + stub-binary tests → ex1/ex2 → docs (codex-watch.md, install.ts comment) → ex3 live → ex4 → review.

## Earlier finish: incomplete (2026-12-09)
**Outcome**: incomplete
**Candidate**: d764eeb64b42
**Intent**: f37c3f57c899 (revision 1)
**Run**: `npm run build && node scripts/compare-codex.mjs 0.174.0 0.175.0`  (prints `RESULT: relied-upon surface unchanged`; admitting on the owner's real state is `node dist/codex-watch.js --reset 0.175.0 && node dist/codex-watch.js`, ~1.5 min, not run: owner's state)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Real compare 0.174.0 → 0.175.0 passes; apply, cloud reported refused | pass | `ex1`; fails before (`ex1-before-fix`) |
| 2 | Removed subcommand passes only when passthrough and refused; fails otherwise | pass, with review F4/F5 open | `ex2` (13 tests); the review found two crafted outputs the matcher misreads as a refusal |
| 3 | Real watcher admits 0.175.0 against 0.174.0, every step passing (isolated state) | pass | `ex3` |
| 4 | Full suite passes | pass | `ex4` (96 tests) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1-before-fix | FAIL | 1 | 2026-12-09T08:39:41Z | 1 | 1 | STALE c712773b7f13 | `node scripts/compare-codex.mjs 0.174.0 0.175.0` |
| ex2 | pass | 0 | 2026-12-09T08:49:31Z | 2 | 7 | current | `node --test test/compare-codex.test.mjs` |
| ex1 | pass | 0 | 2026-12-09T08:49:33Z | 1 | 4 | current | `bash -o pipefail -c out=\$\(node\ scripts/compare-codex.mjs\ 0.174.0\ 0.175.0\)\;\ echo\ \"\$out\"\;\ echo\ \"\$out\"\ \\|\ grep\ -q\ \"removed\ passthrough\ subcommand\ apply:\ refused\ by\ 0.175.0\"\ \&\&\ echo\ \"\$out\"\ \\|\ grep\ -q\ \"removed\ passthrough\ subcommand\ cloud:\ refused\ by\ 0.175.0\"\ \&\&\ echo\ \"\$out\"\ \\|\ grep\ -q\ \"RESULT:\ relied-upon\ surface\ unchanged\"` |
| ex4 | pass | 0 | 2026-12-09T08:49:34Z | 80 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ npm\ test` |
| ex3 | pass | 0 | 2026-12-09T08:50:55Z | 66 | 3 | current | `node scripts/watch-e2e.mjs --candidate 0.175.0 --baseline 0.174.0` |

Source: .build/builds/b-20261209-admit-codex-0-175-0-ccd6/checks.log — 5 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: d764eeb64b42.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/build-lane/builds/b-20261209-admit-codex-0-175-0-ccd6/output/<name>.log (outside the working tree, never committed).

### Tests
- Extended `test/compare-codex.test.mjs` with a stub release binary: removed passthrough words refused (pass), taken as a prompt (fail), a removed TUI word (fail), no binary to ask (fail), a signal-killed probe (fail, F1), a refusal on stdout with double quotes (pass, F2), a timed-out probe (fail, F3; mutation-checked).

### Intent changes since the brief
none

### Limitations
- Review findings F4 and F5 (broken-example #2) are unresolved after the repair budget: the refusal matcher joins stderr and stdout, so text split across the two streams can look like a refusal (F4); and `['"]` lets a mismatched quote (`'apply"preview'`) count as refusing `apply` (F5). Both need a release binary that prints crafted output and exits non-zero; Codex 0.175.0 prints `error: unrecognized subcommand 'apply'` on stderr. Fix: test each stream on its own and require matching quotes.
- 0.175.0 is admitted only in the checks' isolated state. The owner's watcher still holds 0.175.0 at `needs-owner` until `node dist/codex-watch.js --reset 0.175.0` and a watcher run (owner's state, not touched by this build).
- The probe asks about documented names only; the removed aliases `a` and `cloud-tasks` were checked by hand (0.175.0 refuses both).

### Review
**Open blockers**: 2 broken-example (F4, F5); 0 regression; 0 boundary
**Non-blocking limitations**: none
Review: BLOCK — 1 blocking finding(s) (F1)
Review verify: BLOCK — F1 fixed (probe must exit with an error code, no signal); new F2 (regression: stdout/double quotes rejected), F3 (timeout counted as refusal)
Review verify: BLOCK — F2 fixed (either stream, either quote), F3 fixed (ETIMEDOUT/spawn error not a refusal); new F4, F5 open

## Finish
**Outcome**: incomplete
**Candidate**: bbfe7c92bc53
**Intent**: 0135713c99de (revision 2)
**Run**: `node dist/cli.js hello`  (`"tested": { "codex": "0.175.0" }`: the owner's daemon admits 0.175.0 sessions now)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Real compare 0.174.0 → 0.175.0 passes; apply, cloud reported refused | pass | `ex1`; fails before (`ex1-before-fix`) |
| 2 | Removed subcommand passes only when passthrough and refused; fails otherwise | pass, with review F3 open | `ex2` (17 tests); the review found one more crafted line the matcher misreads |
| 3 | Real watcher admits 0.175.0 against 0.174.0, every step passing (isolated state) | pass | `ex3` |
| 4 | Full suite passes | pass | `ex4` (100 tests) |
| 5 | Owner's watcher state: reset, run, 0.175.0 admitted, daemon reports it | pass | `ex5`: admitted 2026-12-09T09:06:00Z, all four step logs, `hello.tested.codex` = 0.175.0 |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1-before-fix | FAIL | 1 | 2026-12-09T08:39:41Z | 1 | 1 | STALE c712773b7f13 | `node scripts/compare-codex.mjs 0.174.0 0.175.0` |
| ex2 | pass | 0 | 2026-12-09T09:11:40Z | 4 | 10 | current | `node --test test/compare-codex.test.mjs` |
| ex1 | pass | 0 | 2026-12-09T09:11:43Z | 1 | 7 | current | `bash -o pipefail -c out=\$\(node\ scripts/compare-codex.mjs\ 0.174.0\ 0.175.0\)\;\ echo\ \"\$out\"\;\ echo\ \"\$out\"\ \\|\ grep\ -q\ \"removed\ passthrough\ subcommand\ apply:\ refused\ by\ 0.175.0\"\ \&\&\ echo\ \"\$out\"\ \\|\ grep\ -q\ \"removed\ passthrough\ subcommand\ cloud:\ refused\ by\ 0.175.0\"\ \&\&\ echo\ \"\$out\"\ \\|\ grep\ -q\ \"RESULT:\ relied-upon\ surface\ unchanged\"` |
| ex4 | pass | 0 | 2026-12-09T09:11:44Z | 79 | 7 | current | `bash -o pipefail -c npm\ run\ build\ \&\&\ npm\ test` |
| ex3 | pass | 0 | 2026-12-09T09:13:04Z | 81 | 6 | current | `node scripts/watch-e2e.mjs --candidate 0.175.0 --baseline 0.174.0` |
| owner-api-flake | pass | 0 | 2026-12-09T09:03:20Z | 12 | 3 | STALE 24010f4d2607 | `node --test --test-name-pattern=subscription:\ ordered\ replay test/owner-api.test.mjs` |
| ex5 | pass | 0 | 2026-12-09T09:14:25Z | 0 | 4 | current | `node --input-type=module -e $'\nimport { readFileSync, existsSync } from "node:fs"; import { execFileSync } from "node:child_process"; import assert from "node:assert/strict";\nconst S = process.env.HOME + "/.local/state/agent-link";\nconst w = JSON.parse(readFileSync(S + "/codex-watch.json", "utf8")).versions["0.175.0"];\nassert.equal(w.state, "admitted", w.reason);\nconst a = JSON.parse(readFileSync(S + "/codex-admitted.json", "utf8")).versions.find(v => v.version === "0.175.0");\nassert.ok(a && a.evidence === w.evidence);\nfor (const step of ["compare", "steady", "lifecycle", "resume-fork"]) assert.ok(existsSync(a.evidence + "/" + step + ".log"), step);\nassert.match(readFileSync(a.evidence + "/compare.log", "utf8"), /RESULT: relied-upon surface unchanged/);\nconst hello = JSON.parse(execFileSync(process.execPath, ["dist/cli.js", "hello"], { encoding: "utf8" }));\nassert.equal(hello.tested.codex, "0.175.0");\nconsole.log("OWNER-STATE OK", a.version, a.admitted_at, JSON.stringify(hello.tested));'` |

Source: .build/builds/b-20261209-admit-codex-0-175-0-ccd6/checks.log — 7 check name(s) ran, 0 listed but not run, 2 stale. Current candidate: bbfe7c92bc53.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/build-lane/builds/b-20261209-admit-codex-0-175-0-ccd6/output/<name>.log (outside the working tree, never committed).

### Tests
- Extended `test/compare-codex.test.mjs` (4 → 17 tests here, 10 → 17 overall) with a stub release binary: removed passthrough words refused (pass), taken as a prompt (fail), a removed TUI word (fail), no binary (fail), a signal-killed probe (fail), a timed-out probe (fail), a refusal on stdout / in double quotes / without `error: ` (pass), text split across streams (fail), a mismatched-quote word (fail), a warning that mentions the phrase (fail). Each review-driven test was checked to fail on the code before its fix.

### Intent changes since the brief
- D1 (2026-12-09, rev 2): owner — "keep going": authorized resetting 0.175.0 and running the watcher on the owner's state; builder added example 5 (admission on the owner's state), implied by the goal. Fresh repair budget for F4, F5.

### Limitations
- Review finding F3 (broken-example #2) is unresolved after the second repair budget: a line starting `unrecognized subcommand 'apply', treating it as a prompt` followed by a non-zero exit counts as a refusal, because the matcher stops at the closing quote. Fix: require the quoted word to end the line. Codex 0.175.0 prints `error: unrecognized subcommand 'apply'` alone on its line. Each review round has turned up a new crafted diagnostic (F1–F5, then F1–F3 here), so text matching may never fully close.
- The owner-state admission (ex5) ran its compare with the matcher as of the F4/F5 fix. The final matcher gives the same verdict on 0.175.0 (`ex1`).
- One ex4 run (09:01Z) failed `owner-api` "slow client resync" on a timeout; it passed 3 times alone (`owner-api-flake`) and in every other suite run. It is unrelated to this change, and the timing flake is still there.
- The probe asks only about documented names; the removed aliases `a` and `cloud-tasks` were checked by hand (0.175.0 refuses both).
- The Not Joined session in the screenshot (pid 21272) had exited before admission, so its join was not observed; no Codex session is refused now.

### Review
**Open blockers**: 1 broken-example (F3); 0 regression; 0 boundary
**Non-blocking limitations**: none
Earlier budget (rev 1): Review BLOCK (F1) → verify BLOCK (F1 fixed; F2, F3 new) → verify BLOCK (F2, F3 fixed; F4, F5 new); F4, F5 fixed after "keep going" (per-stream match, matching quotes).
Review: BLOCK — 1 blocking finding(s) (F1: a warning mentioning the phrase counted as a refusal)
Review verify: BLOCK — F1 fixed (refusal only on an `error:` line); new F2 (regression: bare refusal rejected)
Review verify: BLOCK — F2 fixed (line start, `error: ` optional); new F3 open
