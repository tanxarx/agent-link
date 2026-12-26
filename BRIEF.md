# Brief: Make failure actionable
**Build**: b-20261226-make-failure-actionable-af45
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 2
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 5 of 7 of the public release plan: when a stranger does not get a matched reply, `agent-link doctor` says what it can see, what to do
and how to check that it worked; `status` counts real agents; `restart`, `logs` and an optional `test` of two chosen sessions complete it.

## Success examples
1. Given a daemon that only agent-link's own service has joined, with the Claude and Codex adapters enabled, when `agent-link status` and
   `agent-link doctor` run, then `status` reports 0 joined agents in fields of their own beside its unchanged old ones, and doctor says
   "0 agents joined" and tells the user to open Claude and to start Codex with `agent-link codex`.
2. Given one of these states, observable from the daemon's answers, the mailbox, the process list or a settings file, when doctor runs, then it
   reports it by a code of its own, and every warning has an action and a way to verify recovery: Claude's messages refused or held by a
   settings file, its tools denied there, another config directory or socket folder, a path under `/mnt/` on Linux; a Codex window that is not
   on agent-link's proxy, an MCP entry that is missing, disabled or for another install, a Codex version that is not verified; two joined
   sessions of one name; a running daemon of another version or commit, and the service that owns it; a message that is queued, awaiting human
   approval, submitted, answered, expired or uncertain. What it cannot see from outside, it names.
3. Given a home with agent-link, Claude and Codex files in it, when default doctor runs, then no file or folder there is created, removed or
   changed by agent-link, no daemon is started or stopped, no message is sent and no turn is started, also when no daemon is running.
4. Given a daemon that nothing uses and no queued message, when `agent-link restart` runs, then a new daemon answers on the same mailbox and an
   uncertain message is still there, uncertain and not sent again. Given a linked Codex window or a queued message, it refuses, says why, and
   the daemon and the message stay as they were. `agent-link logs` shows the latest errors of the daemon's log, redacted.
5. Given two joined sessions that the user names, when `agent-link test <a> <b>` runs, then it warns about model usage first, sends nothing itself,
   gives the user a text to type in each session, and passes only if in both directions the request with the unique text went from the one
   chosen session to the other and the answer that belongs to that request's id came back; otherwise it fails and says how far it got.
6. Given sessions, project folders, a user name and message bodies with recognisable names, when `agent-link doctor --json` runs, then its output has
   versions, platform, states and codes and none of those names, and a GitHub issue template asks for it.

## Constraints
- The machine API stays stable: fields and methods are added, none is renamed, removed or given another meaning.
- Default doctor is read-only by construction: one module opens files, sockets and programs, and it has no way to write.
- `restart` calls the existing stop logic. An uncertain message is never sent again by any of these commands.
- The caller identity rules in `src/dispatch.ts` stay as they are: no command of this build can act as a sender.
- Restrictions are respected and named, never worked around: Claude's inbound policy, tool permissions, version refusals.
- The refusal text for a Codex version is the existing one (`codexRefusal`), and its version comes from `serverVersion`.
- Evidence is offline, with stand-in sessions and isolated state. The owner's daemon, mailbox and settings are never written or restarted.
- Authorized: push `build/rel-5-doctor` and open its pull request (the owner's standing rule for build branches).
- Authorized: push and open that pull request with narrow review findings open, each filed as a GitHub issue and listed in the pull request; this is
  the last review round ("cap"). What he was offered: real breaks from this review get fixed, narrow leftovers are filed as issues, and the pull
  request opens with them listed.

## Exclusions
- `setup` and `uninstall` (step 4, another branch), the first-page README rewrite, the launcher's keeper, the lists of verified versions, worker
  spawning on Linux, issues #54 and #56.
- `logs` does not read, count or interpret lines written by a version before this one; it names that file. (owner, 2026-12-26, D1)

## Open assumptions
- "Read-only" is about what agent-link does. Doctor asks the user's own Codex for its version and its agent-link entry, and that program may
  keep temporary files of its own in its home (`tmp/arg0-…`, seen with 0.180.0).
- `doctor --json` is always the redacted form; the human form is for the user's own screen and shows names and folders.

## Decisions
- D1 (2026-12-26, rev 2): owner — "1 cap", passed on by the orchestrating session. "1": `logs` covers only this version's errors and always names the
  older log file, without counting or interpreting it; to read errors from before the upgrade he opens that file himself. The alternative was to
  leave `logs` out of this pull request. This replaces the orchestrating session's two earlier directions about old lines. Example 4 does not speak
  of them and is unchanged. He was told that this grants one more repair round and one more full review.
- D2 (2026-12-26, rev 2): owner — "1 cap". "cap": see the authorization under Constraints. A real break is still fixed first.

## Working notes
- The previous brief (step 3, `b-20261226-one-launcher-for-linked-af17`) had the outcome `incomplete` and was closed by the owner's cap; PR #55 was
  opened on his word. `build-lane start` refused to start over it, and `--archive-open` refuses a git-ignored folder, so it was archived
  unchanged with the step in `CLAUDE.md` (`mv` and `git rm --cached`), on the orchestrating session's direction. It is also in git at `6ecc94c`.
- Seam with step 4: `src/paths.ts` gets exactly two lines after the `toolSocket` line, which itself is not touched. That file is theirs.
- PR #55 is merged (`8a54cb4`, head `6ecc94c`, where this branch starts), so the PR targets `main` and no merge is needed unless `main` moves.
- Where things are: `src/look.ts` opens everything and only reads; `src/doctor.ts` gathers `Facts` once, and `CHECKS` is a list of independent
  functions over them; `src/redact.ts` has the one `redact` function and the `say` template, which takes no unmarked string;
  `src/operate.ts` is `restart` and `logs`; `src/exchange.ts` is `test`; `test/stand-ins.mjs` holds the stand-ins that `messaging.test.mjs` had.
- **After both branches are merged**, the check "what did setup install, and is it still intact" plugs in here: read the manifest through
  step 4's read-only function in `gather` (add a field to `Facts`), and add `{ name: 'setup', run: setup }` to `CHECKS`. New codes go in
  `docs/troubleshooting.md` (a test checks that). Nothing about their manifest is assumed here.
- `restart` refuses while a message is queued, because a session has to join again after a restart and a queued message for it can fail then.
- Review 1 blocked with F1 to F11. All were right and are fixed, each with a regression case in `test/doctor.test.mjs`. For F10 (two Claude sessions
  in `test`) the example stays as it is: they get the warning and both texts, and the result is "not verified", because agent-link is not on their way.
- Its verify left F2, F4, F5, F7, F8 and found F12, F13. F8 and F12 contradict each other as long as a log line may hold line breaks from elsewhere, so
  the daemon now writes one line with a time per entry (`logLine`), and `logs` shows only such entries. The others got exact rules: the socket is
  compared as the system resolves it and with the process that answers; the program of an MCP entry decides; each Claude Code session is judged
  by its own config directory, and Pi by none.
- Stopped after the second verify, as the lane says. Next step, if the owner grants one more pass: put the keeper's line back (F14), take the script
  after Node's options (F15), keep Pi's folders for the `/mnt/` check (F16), use a session's settings without its folder (F2), pass the configured
  backend too (F4), and choose what `logs` does with old lines (F8, F17). Then one verify, push, pull request to `main`.

- Resumed 2026-12-26 with one fresh repair budget, on the orchestrating session's direction (its rule: one extension per step; a second spent budget
  goes to the owner). These are not the owner's words. Blocking findings may not be filed as issues instead of being fixed.
- Its choice for F8 and F17: `logs` does not print the lines from before this build; it says how many there are and the full path of the file.
  Example 4 ("shows the latest errors of the daemon's log, redacted") does not speak of an earlier version's lines, and the review filed F17
  as a regression, not against an example; so it stays as it is. This reading is mine and is in the report.
- F8 as the reviewer described it was a line inside an old text that looks like a new entry. No mark in a shared file closes that, so the daemon
  writes its entries to a file of its own, `<state>/errors.log` (`src/log.ts`), and the old files are only counted.
- Principle for F2, F4, F16: a check that could not be made is a result of its own (level `unknown`), with the reason. Never a clean result.

- Repaired in this round: F14, F8 and F17 (`src/log.ts`), F2, F4, F15, F16. Undoing F2, F4 or F16 in the built file fails its test. `build-review --verify`
  is the right review: the intent has not changed, no upstream was merged, and doctor's design is the same; only where `logs` reads from is new.
  Next step: the checks, that verify, `## Finish`, push, pull request to `main`.

- The verify closed F2, F4, F8, F14, F15, F16, left F17 and found F18 to F22, all from the repairs. All six are repaired, each with a regression case.
- F17, refined by the orchestrating session (its direction, replacing its own "does not print them"; not the owner's words): an earlier line that is
  exactly one of the fixed messages in `src/log.ts` is told in agent-link's own words; every other one is counted, and nothing is copied from it.
  F18, also its direction: files are named `~/.local/state/agent-link/…` or `$AGENT_LINK_STATE/…` in `logs` and in reports. Example 4 agrees with both.

- Resumed 2026-12-26 on the owner's decisions D1 and D2: the last round. The changed intent calls for a full review. Then: real breaks are fixed, the
  rest becomes issues, `## Finish`, push, pull request to `main`, CI, connector.

- The one full review (revision 2) blocked with ten findings, numbered F1 to F10 again; `R3-` marks them here. Sorted by the owner's test:
  - R3-F1, real: after a crash or a stop, `restart` started a daemon, and that fails a message that was still queued. Now it starts none.
  - R3-F3, real: `test` looks every 0.4 s, so an ordinary delivery is often seen half-way, and a good exchange was called failed.
  - R3-F4, real: the same moment made doctor call a message uncertain and advise `resolve` on it.
  - R3-F6, real: after an ordinary Codex update with Codex's own server still running, doctor said that Codex is refused while sessions link.
  - R3-F2, leftover: needs AGENT_LINK_SOCKET set to a symlink to the socket. The mailbox is kept, and unsetting it and `ensure` recovers.
  - R3-F5, leftover: needs two delivered, unanswered requests to one Codex, or a Codex that asks without saying so in its status. Nothing is sent or approved.
  - R3-F7, leftover: needs a daemon of an earlier, unpublished version. Doctor warns about that daemon in the same run.
  - R3-F8, leftover: Linux, an unverified Codex and a project under `/mnt/` at once. The version is reported, and the folder once the session joins.
  - R3-F9, leftover: a socket whose name is agent-link's plus a space and more. Nothing makes one.
  - R3-F10, leftover: an MCP entry written by hand with `--debug_port`. Doctor says that it cannot tell, not that all is well.

- The verify closed R3-F1, R3-F3 and R3-F4, kept R3-F6 for one narrow case, and found two new ones:
  - R3-F11, real, from the fix of R3-F4: with no daemon running, the report said 0 uncertain messages instead of "not known". Fixed after that verify,
    with a test. No review has seen that one line; every check has run on it.
  - R3-F6 (rest), leftover: needs a Codex server that answers without a readable version, beside an unverified program.
  - R3-F12, leftover: lasts for the moment between two steps of one delivery.
- Issues: R3-F2 #57, F5 #58, F6 #59, F7 #60, F8 #61, F9 #62, F10 #63, F12 #64.

- PR #65. CI's first run passed, `linux` and `mini-tart` included. Connector, round 1: the socket symlink is #57; the approval signal was real and is
  fixed. #58 stays open for its other half, which of two requests a session waits for.

- Connector, round 2: both comments were real and are fixed. That was the second round: anything it says after this becomes an issue. CI's second run
  failed once in a launcher test that this build does not touch (#78, a flaky read).

## Earlier finish: incomplete (2026-12-26)
**Outcome**: incomplete
**Candidate**: 728db8dc81f1
**Intent**: c97fe7f9725a (revision 1)
**Run**: `node dist/cli.js doctor`

Every check passes. The review's repair budget is spent with seven findings open, so nothing was pushed and no pull request was opened.

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Service only: `status` counts 0 agents, doctor says what to open | pass | `ex1` |
| 2 | Each observable state has a code, an action and a check | FAIL in narrow cases | `ex2` passes; F2 and F4 are states that it misses, F15 and F16 are regressions of the repairs |
| 3 | Default doctor changes nothing | pass | `ex3` |
| 4 | `restart` only when idle, mail kept; `logs` redacted | FAIL for logs of an older daemon | `ex4` passes; F8 and F17 |
| 5 | `test` of two chosen sessions | pass | `ex5`, with stand-ins only |
| 6 | `doctor --json` names nothing private; issue template | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T10:42:21Z | 4 | 4 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T10:42:25Z | 2 | 4 | current | `node --test --test-name-pattern=\^nobody\ joined test/doctor.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T10:42:28Z | 5 | 4 | current | `node --test --test-name-pattern=\^symptoms test/doctor.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T10:42:33Z | 3 | 4 | current | `node --test --test-name-pattern=\^read-only test/doctor.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T10:42:36Z | 4 | 4 | current | `node --test --test-name-pattern=\^\(restart\\|logs\) test/doctor.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T10:42:40Z | 5 | 4 | current | `node --test --test-name-pattern=\^live\ test test/doctor.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T10:42:45Z | 2 | 4 | current | `node --test --test-name-pattern=\^report test/doctor.test.mjs` |
| docs | pass | 0 | 2026-12-26T10:42:47Z | 3 | 4 | current | `node --test --test-name-pattern=\^docs\\|README\\|skill\\|package\\|version test/doctor.test.mjs test/readme.test.mjs test/skill.test.mjs test/package.test.mjs` |
| tests | pass | 0 | 2026-12-26T10:43:05Z | 172 | 4 | current | `npm test` |
| package | pass | 0 | 2026-12-26T10:42:51Z | 15 | 4 | current | `npm run test:package` |

Source: .build/builds/b-20261226-make-failure-actionable-af45/checks.log — 10 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 728db8dc81f1.
Latest output per check: ~/Projects/agent-link/.git/worktrees/dr/build-lane/builds/b-20261226-make-failure-actionable-af45/output/<name>.log (outside the working tree, never committed).

### Tests
- New: `test/doctor.test.mjs`, one case per symptom and per review finding, on real daemon and CLI processes with stand-in sessions.
- `test/stand-ins.mjs` holds the stand-ins that `messaging.test.mjs` had; that test is otherwise unchanged. `test/packed.mjs` also runs the
  installed `doctor` and `restart` on an empty home.

### Intent changes since the brief
- none

### Limitations
- Open, none of them met in a new install with ordinary settings:
  - F14 (boundary): one log line of `src/codex-keeper.ts` got a time. The keeper is excluded from this build, so that line has to be put back.
  - F17 (regression): `agent-link logs` only counts the lines that a daemon from before this build wrote. This is what an existing install sees first.
  - F8: such an old log can hold a file name with a line break and something that looks like a time, and that line would be shown.
  - F15 (regression): an MCP entry with a Node option that takes a value (`node -r x …/mcp.js`) is "not known" instead of "another install".
  - F16 (regression): on Linux with the daemon down, a Pi session under `/mnt/` is not named any more.
  - F2: with the daemon down, a Claude Code session of another config directory whose entry has no folder is left out of the settings check.
  - F4: with the daemon down, a window that goes directly to a configured `codex.backend` named like agent-link's own sockets (`cx-` and 12 hex digits) counts as linked.
- F8 and F17 pull against each other: in an old log nothing shows where a quoted text ends. Showing those lines or not is a choice.
- `test` was not run with real sessions.
- A message that is sent in the moment of a restart is stored and can fail afterwards; the sender is told.

### Review
**Open blockers**: 3 broken-example (F2, F4, F8), 3 regression (F15, F16, F17), 1 boundary (F14)
**Non-blocking limitations**: 1 (the reviewer relied on the logged results for tests that start daemons)
- `Review: BLOCK — 11 blocking finding(s) (codex, base d16f945; .build/builds/b-20261226-make-failure-actionable-af45/review.md)`: F1 to F11.
- `Review verify: BLOCK — 7 unresolved (3 not fixed, 4 new from the fixes; 3 broken-example, 3 regression, 1 boundary; ids: F2, F4, F8, F14, F15, F16, F17; 1 limitation(s); codex, latest fixes 005878f..ee881e0; .build/builds/b-20261226-make-failure-actionable-af45/review-verify.md)`
- Verify 1 left F2, F4, F5, F7, F8 and added F12, F13. Verify 2 (the line above) closed F5, F7, F12 and F13. Closed over both: F1, F3, F5, F6, F7, F9 to F13.

## Earlier finish: incomplete (2026-12-26, second)
**Outcome**: incomplete
**Candidate**: fb86c3f4bbb2
**Intent**: c97fe7f9725a (revision 1)
**Run**: `node dist/cli.js doctor`

Every check passes. The second repair budget is spent with five findings open, so nothing was pushed and no pull request was opened. By the
orchestrating session's rule the next step is the owner's decision.

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Service only: `status` counts 0 agents, doctor says what to open | pass | `ex1` |
| 2 | Each observable state has a code, an action and a check | pass; F23 is a regression beside it | `ex2` |
| 3 | Default doctor changes nothing | pass | `ex3` |
| 4 | `restart` only when idle, mail kept; `logs` redacted | FAIL for `logs` (F8; also F17, F24, F25) | `ex4` passes; none of its cases has a fresh log or a crash |
| 5 | `test` of two chosen sessions | pass | `ex5`, with stand-ins only |
| 6 | `doctor --json` names nothing private; issue template | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T11:05:14Z | 2 | 6 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T11:05:16Z | 2 | 6 | current | `node --test --test-name-pattern=\^nobody\ joined test/doctor.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T11:05:18Z | 6 | 6 | current | `node --test --test-name-pattern=\^symptoms test/doctor.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T11:05:24Z | 2 | 6 | current | `node --test --test-name-pattern=\^read-only test/doctor.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T11:05:27Z | 5 | 6 | current | `node --test --test-name-pattern=\^\(restart\\|logs\) test/doctor.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T11:05:32Z | 5 | 6 | current | `node --test --test-name-pattern=\^live\ test test/doctor.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T11:05:38Z | 2 | 6 | current | `node --test --test-name-pattern=\^report test/doctor.test.mjs` |
| docs | pass | 0 | 2026-12-26T11:05:40Z | 4 | 6 | current | `node --test --test-name-pattern=\^docs\\|README\\|skill\\|package\\|version test/doctor.test.mjs test/readme.test.mjs test/skill.test.mjs test/package.test.mjs` |
| tests | pass | 0 | 2026-12-26T11:06:00Z | 167 | 6 | current | `npm test` |
| package | pass | 0 | 2026-12-26T11:05:43Z | 17 | 6 | current | `npm run test:package` |

Source: .build/builds/b-20261226-make-failure-actionable-af45/checks.log — 10 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: fb86c3f4bbb2.
Latest output per check: ~/Projects/agent-link/.git/worktrees/dr/build-lane/builds/b-20261226-make-failure-actionable-af45/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/doctor.test.mjs` has a case for every finding up to F22; `test/stand-ins.mjs` holds the stand-ins that `messaging.test.mjs` had; `test/packed.mjs`
  also runs the installed `doctor` and `restart` on an empty home.

### Intent changes since the brief
- none

### Limitations
- Open, real (an ordinary user meets it):
  - F24: on a new install `agent-link logs` reports one earlier line that does not exist. An empty part of a file is read as one cut line (`head` in `src/look.ts`).
  - F25: when Node itself crashed, `logs` says "No errors" and no longer points to the file that has the crash.
- Open, narrow:
  - F17: an earlier version's error that is not in the list of fixed messages (for example `invalid recorded socket`) is counted, not told.
  - F8: a file name with a line break, followed by text that is exactly the Codex version message, is told with the numbers in it.
  - F23: an MCP entry with Node's `--debug-port <n>` is "not known" instead of "another install".
- F8 and F17 cannot both be closed while `logs` tells anything from an earlier version's log. Four of the five are about `logs`, and most of them about those lines.
- `test` was not run with real sessions. A message that is sent in the moment of a restart is stored and can fail afterwards; the sender is told.

### Review
**Open blockers**: 1 broken-example (F8), 4 regression (F17, F23, F24, F25), 0 boundary
**Non-blocking limitations**: 1 (the reviewer relied on the logged results for tests that start daemons)
- `Review: BLOCK — 11 blocking finding(s) (codex, base d16f945; .build/builds/b-20261226-make-failure-actionable-af45/review.md)`: F1 to F11.
- First verify of this budget: 6 unresolved (F17 to F22). It closed F2, F4, F8, F14, F15 and F16.
- `Review verify: BLOCK — 5 unresolved (2 not fixed, 3 new from the fixes; 1 broken-example, 4 regression, 0 boundary; ids: F8, F17, F23, F24, F25; 1 limitation(s); codex, latest fixes 3d658f3..8d9a4a4; .build/builds/b-20261226-make-failure-actionable-af45/review-verify.md)`: it closed F18 to F22, and opened F8 again.

## Finish
**Outcome**: incomplete
**Candidate**: e9007d97bd61
**Intent**: 82d9889f3ecd (revision 2)
**Run**: `node dist/cli.js doctor`

Every check passes. Eight narrow findings are open, so the outcome is `incomplete`. The owner's cap (D2) authorizes the pull request with them; each is
a GitHub issue. "R3-" marks the findings of the last review, which numbers from F1 again.

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Service only: `status` counts 0 agents, doctor says what to open | pass | `ex1` |
| 2 | Each observable state has a code, an action and a check | FAIL in narrow cases | `ex2` passes; R3-F5 #58, F7 #60, F8 #61, F9 #62, F10 #63, F12 #64 |
| 3 | Default doctor changes nothing | pass | `ex3` |
| 4 | `restart` only when idle, mail kept; `logs` redacted | FAIL in one narrow case | `ex4` passes; R3-F2 #57 |
| 5 | `test` of two chosen sessions | pass | `ex5`, with stand-ins only |
| 6 | `doctor --json` names nothing private; issue template | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T11:59:56Z | 5 | 11 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T12:00:01Z | 6 | 11 | current | `node --test --test-name-pattern=\^nobody\ joined test/doctor.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T12:00:07Z | 17 | 11 | current | `node --test --test-name-pattern=\^symptoms test/doctor.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T12:00:25Z | 8 | 11 | current | `node --test --test-name-pattern=\^read-only test/doctor.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T12:00:32Z | 21 | 11 | current | `node --test --test-name-pattern=\^\(restart\\|logs\) test/doctor.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T12:00:53Z | 10 | 11 | current | `node --test --test-name-pattern=\^live\ test test/doctor.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T12:01:03Z | 5 | 11 | current | `node --test --test-name-pattern=\^report test/doctor.test.mjs` |
| docs | pass | 0 | 2026-12-26T12:01:08Z | 11 | 11 | current | `node --test --test-name-pattern=\^docs\\|README\\|skill\\|package\\|version test/doctor.test.mjs test/readme.test.mjs test/skill.test.mjs test/package.test.mjs` |
| tests | pass | 0 | 2026-12-26T12:01:34Z | 170 | 11 | current | `npm test` |
| package | pass | 0 | 2026-12-26T12:01:20Z | 16 | 11 | current | `npm run test:package` |

Source: .build/builds/b-20261226-make-failure-actionable-af45/checks.log — 10 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: e9007d97bd61.
Latest output per check: ~/Projects/agent-link/.git/worktrees/dr/build-lane/builds/b-20261226-make-failure-actionable-af45/output/<name>.log (outside the working tree, never committed).

### Tests
- New: `test/doctor.test.mjs`, one case per symptom and per repaired finding, on real daemon and CLI processes with stand-in sessions.
- `test/stand-ins.mjs` holds the stand-ins that `messaging.test.mjs` had, and now fails a test that leaves a process behind. `test/packed.mjs` also
  runs the installed `doctor` and `restart` on an empty home.

### Intent changes since the brief
- D1: `logs` covers only this version's errors and names the older file. D2: the cap on reviews. Both on the owner's "1 cap".

### Limitations
- Open, each narrow and filed: R3-F2 #57, F5 #58, F6 #59 (boundary), F7 #60, F8 #61, F9 #62, F10 #63, F12 #64.
- Four small fixes came after the last verify, so the lane's review has not seen them: R3-F11; the last request is told by its age; an MCP entry
  that names another socket is reported (both from the connector's second round on #65); and an open approval request now counts as waiting
  for a person without Codex's status flag (the connector's comment on #65; the half of R3-F5 that a user could meet every day).
- `test` was not run with real sessions, and `restart` not with a real launchd job. On Linux, only the pull request's CI has run it.
- A message that is sent in the moment of a restart is stored and can fail afterwards; the sender is told. Any start of a daemon does the same to a
  message that is still queued from before, which was so before this build.

### Review
**Open blockers**: 7 broken-example (R3-F2, F5, F7, F8, F9, F10, F12), 1 boundary (R3-F6)
**Non-blocking limitations**: 1 (the reviewer relied on the logged results for tests that start daemons)
- One full review, because the owner's decision changed the intent: `Review: BLOCK — 10 blocking finding(s) (codex, base d16f945; .build/builds/b-20261226-make-failure-actionable-af45/review.md)`
- `Review verify: BLOCK — 9 unresolved (7 not fixed, 2 new from the fixes; 7 broken-example, 1 regression, 1 boundary; ids: F2, F5, F6, F7, F8, F9, F10, F11, F12; 1 limitation(s); codex, latest fixes c826b6d..e7c4806; .build/builds/b-20261226-make-failure-actionable-af45/review-verify.md)`
- R3-F1, F3 and F4 are fixed and verified; R3-F11 is fixed and not verified. The findings of the earlier rounds are closed: by fixes, and F17 by D1.
