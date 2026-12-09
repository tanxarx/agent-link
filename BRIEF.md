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
- 2026-12-10 resume (owner: "check the comment on the PR 12"): Codex connector P2 on scripts/tui-steady.mjs:25 — tui-steady --joins checks the standalone CLI's release, but its TUI runs --remote against the owner's app-server and the proxy admits the backend-reported thread.cliVersion; a split install (standalone unadmitted, backend admitted) is wrongly refused. Fix: tui-steady checks the backend's release from its initialize userAgent. With no backend there is no release to name, so that case reports the missing app-server (review F2's ordering no longer applies: its version was the wrong one). Example 3's text is unchanged.
- Pre-existing work, never stage: `docs/suggestions/claude-subagent-codex.md` (owner's).
- Working in the main checkout on branch `build/check-scripts-admit` (the only Superset workspace whose folder matches; live-codex needs that). `src/` untouched, so the deployed `dist/` stays as built from main 4cf4c8c; no `npm run build` needed.
- Plan: `scripts/live-admit.mjs` (isolatedAdmissions / admitInto / requireAdmitted, built on `dist/admitted.js`); use it in live-codex, live-peers, live-steer, live-spawn, tui-steady (--joins only for the fail-fast); `test/live-admit.test.mjs` for 3–5 with a temp live state and a fake codex bin; live runs for 1, 2 and fail-fast runs for 3.

## Earlier finish: ready with limitations (2026-12-09)
**Outcome**: ready with limitations
**Candidate**: 588f0cc10a64
**Intent**: 3d8ed94a6ca2 (revision 1)
**Run**: `npm run check:ex6`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | `npm run check:ex6` as written, Codex 0.175.0 admitted only by the live install | pass | `ex1`: resume/fork PASS, no AGENT_LINK_QUALIFY |
| 2 | `npm run check:ex5` as written: node tests + Codex lifecycle PASS, stops only on Grok 1.0.106 | pass | `ex2`: 14/14, lifecycle PASS, grok-ex5.json "Grok 1.0.106 not validated" |
| 3 | Unadmitted Codex: live scripts stop at once, naming version + AGENT_LINK_QUALIFY | pass | `ex3` (live-codex ×2, live-peers, live-steer, live-spawn with a fake codex: only `--version` ran, no socket/log), `ex3-tui` (tui-steady --joins, with and without an app-server, < 2 s) |
| 4 | AGENT_LINK_QUALIFY admits exactly that release, as before | pass | `ex4`: unit tests incl. standalone CLI on another release (never asked); tui-steady qualifying run reaches the backend check, no refusal |
| 5 | Live state only read | pass | `ex5`: live codex-admitted.json byte-identical after the ex1/ex2 runs; unit tests compare the fixture's live file |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| unit-admit | pass | 0 | 2026-12-09T17:10:57Z | 1 | 3 | current | `node --test test/live-admit.test.mjs` |
| ex3 | pass | 0 | 2026-12-09T17:10:56Z | 0 | 3 | current | `node --test --test-name-pattern=admitted\ nowhere test/live-admit.test.mjs` |
| ex4 | pass | 0 | 2026-12-09T17:10:57Z | 0 | 3 | current | `bash -c node\ --test\ --test-name-pattern=\"AGENT_LINK_QUALIFY\ admits\ only\\|qualifying\ run\ is\ not\ checked\"\ test/live-admit.test.mjs\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/u\ 2\>\&1\ \\|\\|\ \{\ cat\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/u\;\ exit\ 1\;\ \}\;\ grep\ -E\ \"\^ok\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/u\;\ AGENT_LINK_QUALIFY=0.999.0\ AGENT_LINK_STATE=/private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz\ AGENT_LINK_CODEX_BACKEND=/nonexistent/app-server.sock\ node\ scripts/tui-steady.mjs\ --joins\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/q\ 2\>\&1\;\ rc=\$\?\;\ grep\ -m1\ -E\ \"Error\\|no\ running\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/q\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ grep\ -q\ \"no\ running\ Codex\ app-server\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/q\ \&\&\ \!\ grep\ -q\ \"not\ admitted\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/q` |
| ex3-tui | pass | 0 | 2026-12-09T17:10:57Z | 1 | 4 | current | `bash -c unset\ AGENT_LINK_QUALIFY\;\ before=\$\(ls\ .build/t\ 2\>/dev/null\)\;\ for\ be\ in\ \"\"\ /nonexistent/app-server.sock\;\ do\ s=\$\(date\ +%s\)\;\ AGENT_LINK_CODEX_BACKEND=\$\{be:-\$HOME/.codex/app-server-control/app-server-control.sock\}\ AGENT_LINK_STATE=/private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz\ node\ scripts/tui-steady.mjs\ --joins\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/out\ 2\>\&1\;\ rc=\$\?\;\ e=\$\(\(\ \$\(date\ +%s\)\ -\ s\ \)\)\;\ grep\ -m1\ \"\^Error\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/out\;\ echo\ \"backend=\$\{be:-default\}\ rc=\$rc\ after\ \$\{e\}s\"\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ \[\ \$e\ -lt\ 15\ \]\ \&\&\ grep\ -q\ \"Codex\ 0\\.175\\.0\ is\ not\ admitted\ .\*AGENT_LINK_QUALIFY=0\\.175\\.0\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/out\ \\|\\|\ exit\ 1\;\ done\;\ \[\ \"\$\(ls\ .build/t\ 2\>/dev/null\)\"\ =\ \"\$before\"\ \]` |
| tests | pass | 0 | 2026-12-09T17:10:58Z | 308 | 3 | current | `npm test` |
| ex1 | pass | 0 | 2026-12-09T17:16:07Z | 23 | 3 | current | `bash -o pipefail -c unset\ AGENT_LINK_QUALIFY\;\ npm\ run\ check:ex6\ 2\>\&1\ \\|\ tee\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex1.out\;\ grep\ -q\ \"\^PASS\ \"\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex1.out` |
| ex2 | pass | 0 | 2026-12-09T17:16:30Z | 161 | 3 | current | `bash -c unset\ AGENT_LINK_QUALIFY\;\ npm\ run\ check:ex5\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex2.out\ 2\>\&1\;\ rc=\$\?\;\ cat\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex2.out\;\ echo\ \"check:ex5\ exit=\$rc\"\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ grep\ -q\ \"\^#\ fail\ 0\"\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex2.out\ \&\&\ \!\ grep\ -q\ \"\^not\ ok\"\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex2.out\ \&\&\ grep\ -q\ \"\^PASS\ \{\\\"contract\\\":\\\"Real\ native\ approval\"\ /private/tmp/claude-501/s/910966572019/scratchpad/d-ex2.out\ \&\&\ grep\ -q\ \"Grok\ \[0-9.\]\*\ not\ validated\;\ native\ joining\ refused\"\ .build/live/grok-ex5.json\ \&\&\ grep\ -q\ \"timed\ out\ waiting\ for\ D\ joined\"\ .build/live/grok-ex5.json` |
| ex5 | pass | 0 | 2026-12-09T17:19:11Z | 1 | 3 | current | `bash -c cmp\ /private/tmp/claude-501/s/910966572019/scratchpad/live-admitted-before.json\ ~/.local/state/agent-link/codex-admitted.json\ \&\&\ echo\ \"live\ codex-admitted.json\ byte-identical\ after\ the\ runs\"\ \&\&\ node\ --test\ --test-name-pattern=\"exactly\ the\ live\ install\\|admits\ only\ the\ qualifying\"\ test/live-admit.test.mjs\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/v\ 2\>\&1\ \&\&\ grep\ -E\ \"\^ok\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-Q9hz/v` |
| f4-repro | pass | 0 | 2026-12-09T17:10:55Z | 1 | 3 | current | `env AGENT_LINK_QUALIFY=0.175.0 node --test test/live-admit.test.mjs` |

Source: .build/builds/b-20261209-live-checks-admit-what-t-30f9/checks.log — 9 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 588f0cc10a64.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/build-lane/builds/b-20261209-live-checks-admit-what-t-30f9/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/live-admit.test.mjs` (10 tests): the helper's three admission cases, the qualifying run not checked against the standalone CLI (review F1), the refusal message, and each live script refusing before it starts anything. No existing test covered the live scripts' setup.
- Reused `npm test` (197/197) and the live checks themselves for examples 1–2.

### Intent changes since the brief
none

### Limitations
- Live scripts leak their isolated `codex app-server`: they start `codex`, which on this PATH is Superset's wrapper (~/.paradev/bin/codex); the wrapper runs the real binary as a child instead of exec, so killing the wrapper leaves the app-server orphaned. Pre-existing (not from this build); 10 orphans from today's runs were stopped by hand. Worth its own fix (spawn the real binary, or kill the process group).
- The positive (live) path of live-peers, live-steer, live-spawn and tui-steady --joins was not run; they share the helper with live-codex, whose live runs pass, and their refusal path is tested.
- Open assumption kept: the fail-fast check reads `codex --version` from the script's PATH; a pane running another binary still falls back to the join timeout.
- `check:ex5` still exits 1 on this Mac because of Grok 1.0.106 (excluded).
- Review-verify's note that the full-suite and live results predated 3187be1 is out of date: every check above was re-run on the final candidate (all `current`).

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (review-verify: supplied full-suite/live results predated 3187be1; since re-run, all current)
Review: BLOCK — 3 blocking finding(s) (codex, base 3314fde)
- F1 [boundary]: a qualifying run is no longer checked against the standalone CLI (`requireAdmitted` returns the qualifying release).
- F2 [broken-example #3]: tui-steady checks admission before the backend assertion.
- F3 [boundary]: test fixtures moved under `.build/runtime/`.
Review verify: BLOCK — 1 unresolved (F4, new from the fixes: the built-in admission test inherited a shell AGENT_LINK_QUALIFY)
- F4 [regression]: the test passes an explicit env (`f4-repro` failed 9/10 with AGENT_LINK_QUALIFY=0.175.0 before, 10/10 after).
Review verify: PASS (4 of 4 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes 69e00d6..3187be1)

## Finish
**Outcome**: ready with limitations
**Candidate**: ede2201af264
**Intent**: 3d8ed94a6ca2 (revision 1)
**Run**: `npm run check:ex6`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | `npm run check:ex6` as written, Codex 0.175.0 admitted only by the live install | pass | `ex1`: resume/fork PASS, no AGENT_LINK_QUALIFY |
| 2 | `npm run check:ex5` as written: node tests + Codex lifecycle PASS, stops only on Grok 1.0.106 | pass | `ex2`: 14/14, lifecycle PASS, grok-ex5.json "Grok 1.0.106 not validated" |
| 3 | Unadmitted Codex: live scripts stop at once, naming version + AGENT_LINK_QUALIFY | pass | `ex3` (fake codex: live-codex ×2, live-peers, live-steer, live-spawn ran only `--version`; fake backends: tui-steady refuses an unadmitted backend release, prerelease kept whole), `ex3-tui` (real backend 0.175.0 refused in 0 s; no backend: the missing app-server plus the version and qualify hint) |
| 4 | AGENT_LINK_QUALIFY admits exactly that release, as before | pass | `ex4`: unit tests (standalone CLI never asked, backend never probed) + tui-steady qualifying run reaches the backend check with no refusal |
| 5 | Live state only read | pass | `ex5`: live codex-admitted.json byte-identical after the ex1/ex2 runs; fixture comparisons in unit tests |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| unit-admit | pass | 0 | 2026-12-09T20:14:45Z | 1 | 7 | current | `node --test test/live-admit.test.mjs` |
| ex3 | pass | 0 | 2026-12-09T20:14:45Z | 1 | 5 | current | `node --test --test-name-pattern=admitted\ nowhere\\|backend.s\ release\\|prerelease test/live-admit.test.mjs` |
| ex4 | pass | 0 | 2026-12-09T20:14:46Z | 0 | 5 | current | `bash -c node\ --test\ --test-name-pattern=\"AGENT_LINK_QUALIFY\ admits\ only\\|qualifying\ run\ is\ not\ checked\\|qualifying\ run\ does\ not\ probe\"\ test/live-admit.test.mjs\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/u\ 2\>\&1\ \\|\\|\ \{\ cat\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/u\;\ exit\ 1\;\ \}\;\ grep\ -E\ \"\^ok\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/u\;\ AGENT_LINK_QUALIFY=0.999.0\ AGENT_LINK_STATE=/private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX\ AGENT_LINK_CODEX_BACKEND=/nonexistent/app-server.sock\ node\ scripts/tui-steady.mjs\ --joins\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/q\ 2\>\&1\;\ rc=\$\?\;\ grep\ -m1\ -E\ \"Error\\|no\ running\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/q\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ grep\ -q\ \"no\ running\ Codex\ app-server\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/q\ \&\&\ \!\ grep\ -q\ \"not\ admitted\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/q` |
| ex3-tui | pass | 0 | 2026-12-09T20:14:46Z | 0 | 6 | current | `bash -c unset\ AGENT_LINK_QUALIFY\;\ before=\$\(ls\ .build/t\ 2\>/dev/null\)\;\ s=\$\(date\ +%s\)\;\ AGENT_LINK_STATE=/private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX\ node\ scripts/tui-steady.mjs\ --joins\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/out\ 2\>\&1\;\ rc=\$\?\;\ e=\$\(\(\ \$\(date\ +%s\)\ -\ s\ \)\)\;\ grep\ -m1\ \"\^Error\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/out\;\ echo\ \"real\ backend\ rc=\$rc\ after\ \$\{e\}s\"\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ \[\ \$e\ -lt\ 15\ \]\ \&\&\ grep\ -q\ \"Codex\ 0\\.175\\.0\ is\ not\ admitted\ .\*AGENT_LINK_QUALIFY=0\\.175\\.0\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/out\ \\|\\|\ exit\ 1\;\ AGENT_LINK_CODEX_BACKEND=/nonexistent/app-server.sock\ AGENT_LINK_STATE=/private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX\ node\ scripts/tui-steady.mjs\ --joins\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/out2\ 2\>\&1\;\ rc=\$\?\;\ grep\ -m1\ \"no\ running\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/out2\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ grep\ -q\ \"no\ running\ Codex\ app-server.\*Codex\ 0\\.175\\.0\ is\ not\ admitted\ .\*AGENT_LINK_QUALIFY=0\\.175\\.0\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/out2\ \&\&\ \[\ \"\$\(ls\ .build/t\ 2\>/dev/null\)\"\ =\ \"\$before\"\ \]` |
| tests | pass | 0 | 2026-12-09T20:14:47Z | 306 | 5 | current | `npm test` |
| ex1 | pass | 0 | 2026-12-09T20:19:54Z | 22 | 5 | current | `bash -o pipefail -c unset\ AGENT_LINK_QUALIFY\;\ npm\ run\ check:ex6\ 2\>\&1\ \\|\ tee\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex1.out\;\ grep\ -q\ \"\^PASS\ \"\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex1.out` |
| ex2 | pass | 0 | 2026-12-09T20:20:16Z | 160 | 5 | current | `bash -c unset\ AGENT_LINK_QUALIFY\;\ npm\ run\ check:ex5\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex2.out\ 2\>\&1\;\ rc=\$\?\;\ cat\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex2.out\;\ echo\ \"check:ex5\ exit=\$rc\"\;\ \[\ \$rc\ -ne\ 0\ \]\ \&\&\ grep\ -q\ \"\^#\ fail\ 0\"\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex2.out\ \&\&\ \!\ grep\ -q\ \"\^not\ ok\"\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex2.out\ \&\&\ grep\ -q\ \"\^PASS\ \{\\\"contract\\\":\\\"Real\ native\ approval\"\ /private/tmp/claude-501/s/910966572019/scratchpad/g-ex2.out\ \&\&\ grep\ -q\ \"Grok\ \[0-9.\]\*\ not\ validated\;\ native\ joining\ refused\"\ .build/live/grok-ex5.json\ \&\&\ grep\ -q\ \"timed\ out\ waiting\ for\ D\ joined\"\ .build/live/grok-ex5.json` |
| ex5 | pass | 0 | 2026-12-09T20:22:56Z | 0 | 5 | current | `bash -c cmp\ /private/tmp/claude-501/s/910966572019/scratchpad/live-admitted-before.json\ ~/.local/state/agent-link/codex-admitted.json\ \&\&\ echo\ \"live\ codex-admitted.json\ byte-identical\ after\ the\ runs\"\ \&\&\ node\ --test\ --test-name-pattern=\"exactly\ the\ live\ install\\|admits\ only\ the\ qualifying\"\ test/live-admit.test.mjs\ \>\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/v\ 2\>\&1\ \&\&\ grep\ -E\ \"\^ok\"\ /private/tmp/claude-501/s/910966572019/scratchpad/ts-5cMX/v` |
| f4-repro | pass | 0 | 2026-12-09T20:14:44Z | 0 | 5 | current | `env AGENT_LINK_QUALIFY=0.175.0 node --test test/live-admit.test.mjs` |

Source: .build/builds/b-20261209-live-checks-admit-what-t-30f9/checks.log — 9 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: ede2201af264.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/build-lane/builds/b-20261209-live-checks-admit-what-t-30f9/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/live-admit.test.mjs` (14 tests): admission cases, qualifying runs (no standalone check, no backend probe), refusal message, each live script refusing before it starts anything, and tui-steady checked against a fake backend's release (PR #12 review), prerelease included.
- Reused `npm test` (201/201) and the live checks themselves for examples 1–2.

### Intent changes since the brief
none

### Limitations
- Live scripts leak their isolated `codex app-server` when `codex` on PATH is Superset's wrapper (it runs the real binary as a child, not exec). Pre-existing; every orphan from these runs was killed by hand. Worth its own fix.
- The positive (live) path of live-peers, live-steer, live-spawn and tui-steady --joins was not run; their refusal path is tested and they share the helper with live-codex, whose live runs pass.
- Open assumption kept for the scripts that start their own app-server: the early check reads `codex --version` from PATH; a pane on another binary still falls back to the join timeout. tui-steady now checks the backend's own release.
- `check:ex5` still exits 1 on this Mac because of Grok 1.0.106 (excluded).
- The review's note that the full-suite and live results predated 967cf88 is out of date: every check above ran on the final candidate (all `current`).

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (verify had only the earlier full-suite/live results; since re-run, all current)
Earlier review (2026-12-09): BLOCK F1–F3, verify BLOCK F4, verify PASS (see Earlier finish).
PR #12 review (Codex connector, P2 on scripts/tui-steady.mjs:25): tui-steady now checks the backend's release from its initialize userAgent.
Review verify: BLOCK — 3 unresolved (F2 reopened, F5, F6; latest fixes 3187be1..ed00d8b)
- F5 [boundary]: a qualifying run skips the backend probe (`requireBackendAdmitted`).
- F6 [broken-example #3]: the userAgent parser keeps the whole release token (0.175.0-alpha.1).
- F2 [broken-example #3]: with no backend, the error also names the standalone release and AGENT_LINK_QUALIFY.
Review verify: PASS (6 of 6 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes ed00d8b..967cf88)
