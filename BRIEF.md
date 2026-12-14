# Brief: Codex panes report their own session id
**Build**: b-20261214-codex-panes-report-their-7b3e
**Format**: 1
**Started**: 2026-12-14 · **Owner's words**: "Codex panes report their own session id to Paradev (peer request from the "Paradev session resumption after restart" session): the generated launcher starts the shared app-server without the pane's identity and reports the thread id from the pane itself, so Codex panes resume after a crash or restart." (relayed by that session for Tanuj: in Paradev, Codex hooks run inside the shared `codex app-server`, which inherited the first pane's SUPERSET_TERMINAL_ID, so every Codex session's SessionStart/Stop/SessionEnd lands on that pane and most Codex bindings have no resumable id)
**Intent revision**: 3

## Goal
In a Paradev pane, the generated Codex launcher (`agent-link-codex.zsh` from `src/install.ts`) starts the shared app-server without the pane's identity, so shared-server hooks no longer report against the wrong pane, and reports the pane's own Codex thread id to Paradev (SessionStart with `session_id`) each time it changes, so Paradev can resume every Codex pane after a crash or restart. Outside Paradev the launcher behaves as today.

## Success examples
1. Given a Paradev pane (`SUPERSET_TERMINAL_ID` set, `$SUPERSET_HOME_DIR/hooks/notify.sh` executable), when the launcher starts Codex, then `codex app-server daemon start` runs with none of SUPERSET_/PARADEV_ TERMINAL_ID, TAB_ID, PANE_ID, WORKSPACE_ID in its environment, while `ensure` and the TUI's `codex` still see the pane's own values.
2. Given that pane, when agent-link has a joined Codex endpoint whose pid descends from the launching shell, then notify.sh runs in the pane's environment with `{"hook_event_name":"SessionStart","session_id":"<thread id>"}`; when that pane's thread id changes (`/new`, `/resume`) it runs again with the new id, and an unchanged id is not re-sent. Codex endpoints of other panes (pid not a descendant), departed endpoints (`left_at` set) and non-Codex endpoints are never reported.
3. Given that pane, when Codex exits (normally, with an error, or the launch is ended by a signal), then the background reporter stops within a few seconds, leaves no process behind, and never writes to the terminal.
4. Given no Paradev pane (`SUPERSET_TERMINAL_ID` unset, or notify.sh missing or not executable), when the launcher runs, then the daemon start, `ensure` and TUI calls get the same argv and pane variables as before this build, and no reporter starts.
5. Given Paradev's resume relaunch `codex --dangerously-bypass-approvals-and-sandbox --dangerously-bypass-hook-trust resume <id>`, when the launcher runs it, then `--remote unix://<proxy>` and `-C "$PWD"` go after `resume`, both bypass flags stay where they were, and the session stays on agent-link.
6. Given the owner's running agent-link daemon and Codex panes, when the reporter is run read-only against it for an existing Codex pane's shell (with a recording stand-in for notify.sh), then it reports exactly that pane's current thread id as `agent-link list` shows it, and the app-server, daemon and TUIs are untouched (same pids before and after).
7. Given the finished build, when the new launcher is generated, then it lands in a fresh directory whose path is reported, and `.build/install/validated/agent-link-codex.zsh` in the main checkout is byte-identical before and after.
8. (added 2026-12-14, D1) Given a Paradev pane, when this pane's matched Codex endpoint's activity goes idle → busy, then notify.sh gets `{"hook_event_name":"Start"}`, and busy → idle gives `{"hook_event_name":"Stop","session_id":"<thread id>"}` (same call, `SUPERSET_HOOK_HARNESS=codex`); a repeated state sends nothing, and activity of an endpoint that is not this pane's is never reported.
9. (added 2026-12-14, D1) Given a reconnection whose `endpoints` snapshot overlaps events replayed behind it (an activity update of thread A and an A → B switch), when the reporter applies them, then notify.sh gets exactly one SessionStart per real thread change (B once) and the pane ends on the current thread; a departed thread is never re-sent.
10. (added 2026-12-14, D1) Given a Codex subagent thread (Codex marks it with `parentThreadId` or `source.subAgent`) opened in this pane's TUI, when agent-link binds it, then the reporter does not report it as the pane's session, and the pane's main thread stays the reported one.

## Constraints
- Do not kill or restart the running Codex app-server (pid 8142), the agent-link daemon or any Codex TUI: the owner's live sessions use them. Live checks only read.
- agent-link never edits user config (`~/.zshrc`, `~/.codex`, Paradev's hooks or wrapper). Do not overwrite `.build/install/validated/agent-link-codex.zsh`.
- Work in this worktree: the main checkout holds another session's uncommitted edits and its `dist/` is the live install, so neither is touched.
- The reporter stays cheap: no per-poll process spawns of `agent-link list` (0.26 s CPU each); event-driven or in-process work only.
- No permission, approval or sandbox option is added to or removed from any Codex call.

## Exclusions
- (Moved into scope by D1: busy/idle forwarding is example 8.)
- Exact Start/Stop across a reconnection to agent-link (D2): right after the reporter reconnects, an older busy/idle replayed behind the snapshot may produce a duplicate or briefly stale Start/Stop; the next live change corrects it. Thread ids (SessionStart) stay exact (example 9).
- Restarting the existing app-server so it drops the first pane's identity: owner action after switching launchers.
- Any change to Paradev (notify.sh, its codex wrapper, host).
- Pushing or opening a PR: not asked for.

## Open assumptions
- Paradev's host binds the `session_id` of a SessionStart sent by notify.sh outside a Codex hook (no `launchId`) as the pane's resumable id, as the requesting session states. Not verifiable here without a new Paradev pane.
- The forwarded call sets `SUPERSET_HOOK_HARNESS=codex`, exactly as the native Codex hook config does, so notify.sh applies its usual agent checks.
- `PARADEV_TERMINAL_ID`/`PARADEV_HOME_DIR` count as the pane identity when the SUPERSET_ ones are unset, as notify.sh itself does.
- A Codex process already running under this shell when the launcher starts (a suspended job) is not this launch's: its endpoints are excluded.

## Decisions
- D1 (2026-12-14, rev 2): owner (relayed by the "Paradev session resumption after restart" session) — fix review F4 with the eager snapshot and rows keyed by endpoint id (example 9); build busy/idle forwarding as Start/Stop (example 8, removed from Exclusions); report only a pane's main thread if agent-link can tell subagent threads apart (example 10; Codex 0.177.4's Thread has `parentThreadId` and `source.subAgent`, so it can); leave F1 as it is (no merge, push or build in main; regenerate the trial launcher if it changes).
- D2 (2026-12-14, rev 3): owner ("yeah let it be simple", after asking why so much was needed) — no reconnection settling for activity: the reporter as of 5c140f3 (eager snapshot, rows per endpoint, no second hello or replay window). Duplicate or briefly stale Start/Stop right after a reconnection is accepted (Exclusions); the review's activity-replay findings (rev 2 F2, verify F4) are covered by this exclusion.

## Working notes
- Pre-existing work, never stage: the main checkout's uncommitted `docs/spawn.md`, `skills/agent-link/SKILL.md`, `src/router.ts`, `src/workers.ts`, `test/router.test.mjs`, `test/spawn.test.mjs`, `docs/suggestions/claude-subagent-codex.md` (another session's, 2026-12-13). This worktree (`.claude/worktrees/codex-pane-session`, branch `build/codex-pane-session` from 247fc42) does not carry them.
- Facts found: the Codex proxy unbinds (endpoint leaves) and joins a new endpoint when a tunnel's thread changes; the pid is filled in after join by an lsof lookup (`endpoint.changed`). Endpoint rows changing emit `endpoint.*` events on the owner `subscribe` stream. Paradev's wrapper runs the real binary as a child and, with pane identity, reports SessionEnd when even `codex app-server daemon start` exits; dropping the identity for that call also stops that.
- Worktree moved (2026-12-14) from `.claude/worktrees/codex-pane-session` to `.build/w` (git-ignored in the main checkout): from the longer path, other test files' unix sockets under `<checkout>/.build/runtime/…` exceeded macOS's 104-byte limit (111) and `npm test` hung; from `.build/w` they fit. Not caused by this change.
- Deliverable launchers in `/Users/tanujsharma/Projects/agent-link/.build/install/paradev-pane-session-20261214/`: `agent-link-codex.zsh` (rendered for the main checkout's `dist/`; its reporter needs `dist/pane-session.js` there, i.e. this branch merged and `npm run build` in main; until then it warns and only the identity-free daemon start applies) and `agent-link-codex.trial.zsh` (identical except `session=` points at this worktree's built reporter, so it works now; `ensure` still runs from main's dist, so no daemon is ever started from the worktree). Review F1: building main's `dist/` is outside this build's constraints, hence the trial file.
- Resume 2026-12-14 (D1): fresh repair budget. Subagent plan: additive `subagent` column on endpoints (store migration like left_at/activity/pid), set by the proxy's bind() from `parentThreadId`/`source.subAgent`, exposed as boolean by `endpoints`, raw 0/1 in events; the reporter ignores subagent rows (the pane keeps its last main thread). Peer behaviour of agent-link unchanged. Activity: per matched thread, the first state seen is the baseline (no event), later busy/idle transitions send Start/Stop; `unknown` neither sends nor resets. Paradev side (peer read notifications.ts:90-189): launchId optional, agentSessionId stored from agent.sessionId; not verified live.
- Plan: `src/pane-session.ts` (dist/pane-session.js): subscribe to the owner socket, on start and on each Codex endpoint event read `endpoints`, match by pid ancestry (`ps -axo pid=,ppid=`, cached per endpoint), run notify.sh on a new id, exit when the shell is gone or on SIGTERM. Launcher: Paradev mode = terminal id + executable notify.sh; `env -u` for daemon start; start the reporter `&!` with output to /dev/null; `always` block kills it after Codex returns.

## Earlier finish: incomplete (2026-12-14)
**Outcome**: incomplete
**Candidate**: 15371940e3f2
**Intent**: 6c069ff5075c (revision 1)
**Run**: `source /Users/tanujsharma/Projects/agent-link/.build/install/paradev-pane-session-20261214/agent-link-codex.trial.zsh` in a new Paradev pane, then `codex`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Daemon start runs without the 8 pane-identity vars; ensure and TUI keep them | pass | `ex1` |
| 2 | Pane reports its own thread id on start and each change; never other panes', departed or non-Codex | FAIL (review F1, F4 open) | `ex2` passes, but review F4: when a reconnection snapshot overlaps replayed events, a departed thread can be re-sent (A → B → A → B) before it settles on the current one; F1: the main-checkout launcher has no reporter until this branch is merged and built there |
| 3 | Reporter stops with Codex (normal, error, signal), leaves nothing, never writes to the terminal | pass | `ex3` (F3 fixed and verified) |
| 4 | Outside Paradev: unchanged calls, no reporter | pass | `ex4` |
| 5 | Paradev resume relaunch keeps --remote/-C after `resume` | pass | `ex5` |
| 6 | Live, read-only: reporter sends the real pane's thread id; live processes untouched | pass | `ex6` (shells 7960 and 3316; app-server 8142, daemon 1446 and both TUIs unchanged) |
| 7 | Launcher generated into a fresh directory; validated launcher byte-identical | pass | `ex7` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-14T05:42:27Z | 1 | 3 | current | `npx tsc` |
| install-tests | pass | 0 | 2026-12-14T05:46:51Z | 22 | 10 | current | `node --test test/install.test.mjs` |
| mutations | pass | 0 | 2026-12-14T05:48:02Z | 242 | 5 | current | `/private/tmp/claude-501/s/358679376262/scratchpad/mutate.sh /Users/tanujsharma/Projects/agent-link/.build/w` |
| ex6 | pass | 0 | 2026-12-14T05:52:05Z | 3 | 4 | current | `/private/tmp/claude-501/s/358679376262/scratchpad/ex6.sh /Users/tanujsharma/Projects/agent-link/.build/w 7960 3316` |
| ex7 | pass | 0 | 2026-12-14T05:52:07Z | 0 | 6 | current | `/private/tmp/claude-501/s/358679376262/scratchpad/ex7.sh /Users/tanujsharma/Projects/agent-link/.build/w` |
| tests | pass | 0 | 2026-12-14T05:42:28Z | 263 | 3 | current | `npm test` |
| ex1 | pass | 0 | 2026-12-14T05:47:13Z | 4 | 3 | current | `node --test --test-name-pattern=shared\ daemon\ starts\ without\ the\ pane\ identity\\|without\ the\ reporter test/install.test.mjs` |
| ex2 | pass | 0 | 2026-12-14T05:47:17Z | 18 | 3 | current | `node --test --test-name-pattern=shared\ daemon\ starts\ without\ the\ pane\ identity\\|skips\ earlier\ jobs\\|slow\ notification test/install.test.mjs` |
| ex3 | pass | 0 | 2026-12-14T05:47:35Z | 18 | 3 | current | `node --test --test-name-pattern=shared\ daemon\ starts\ without\ the\ pane\ identity\\|reporter\ stops\ when\ the\ launching\ shell\ dies\\|slow\ notification test/install.test.mjs` |
| ex4 | pass | 0 | 2026-12-14T05:47:53Z | 4 | 3 | current | `node --test --test-name-pattern=outside\ a\ Paradev\ pane\\|TUI\ launches\ attach\\|failed\ daemon\ start test/install.test.mjs` |
| ex5 | pass | 0 | 2026-12-14T05:47:57Z | 5 | 3 | current | `node --test --test-name-pattern=TUI\ launches\ attach\\|shared\ daemon\ starts\ without\ the\ pane\ identity test/install.test.mjs` |

Source: .build/builds/b-20261214-codex-panes-report-their-7b3e/checks.log — 11 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 15371940e3f2.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/codex-pane-session/build-lane/builds/b-20261214-codex-panes-report-their-7b3e/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/install.test.mjs` extended: fixture codex records pane vars and can hold as a TUI with a grandchild process; stand-in owner socket (hello, endpoints, subscribe with per-row events, resync, replay backlog); recording notify.sh with an adjustable delay. New tests: Paradev pane end to end, shell death and earlier jobs, slow notifications/resync/replay, missing reporter warning, non-Paradev variants; Paradev resume relaunch added to the argv table.
- `mutations`: 14 mutations (incl. the reviewed and first-verified reporters) all fail the tests.
- Full suite reused: 210/210.

### Intent changes since the brief
none

### Limitations
- F4 (regression, open): rows are kept per Codex pid since a1dc1d8; a replayed older row for the same pid then replaces the newer snapshot row and is re-sent. Suggested fix: keep the eager snapshot from a1dc1d8 (it is what fixed F2) but key rows by endpoint id again, as in ad64b20; drop the replay-overlap test's expectation of re-sending.
- F1 (broken-example #2, open): `agent-link-codex.zsh` (for the main checkout) has a reporter only once this branch is merged and `npm run build` runs in main; until then it warns on stderr and only the identity-free daemon start applies. `agent-link-codex.trial.zsh` uses this worktree's built reporter and works now (`ensure` still from main). Building main's `dist/` was out of bounds: it holds another session's uncommitted edits and is the live install.
- The existing app-server (pid 8142) keeps the first pane's identity until it restarts; restarting it is the owner's call.
- Paradev binding a SessionStart sent outside a Codex hook (no launchId) is unverified: no new Paradev pane was started.
- Trade-off: Codex's native Stop/SessionEnd no longer reach Paradev from a pane. Proposal, not built: the reporter already sees each endpoint's `activity` (busy/idle) and could send Start/Stop for this pane's thread.
- Each reporter holds one owner `subscribe` connection, one per Codex pane.
- A Codex subagent thread opened in the TUI would rebind the pane's endpoint and could be reported as the pane's session.

### Review
**Open blockers**: 2. broken-example: F1; regression: F4
**Non-blocking limitations**: 1 (Paradev host acceptance unverified)
Review: BLOCK — 3 blocking finding(s) (codex, base 39d5822)
Review verify: BLOCK — 2 unresolved (F1, F2) at ad64b20: F3 fixed (notify.sh in its own process group, ended by stop()).
Review verify: BLOCK — 2 unresolved (1 not fixed, 1 new from the fixes; ids: F1, F4), latest fixes ad64b20..eb4fe11: F2 fixed (snapshot read before subscribing, applied in order), F3 still fixed; F4 new from the pid-keyed rows.

## Finish
**Outcome**: blocked
**Candidate**: 404097f520a0
**Intent**: fdd24bccbba6 (revision 3)
**Run**: `source /Users/tanujsharma/Projects/agent-link/.build/install/paradev-pane-session-20261214/agent-link-codex.trial.zsh` in a new Paradev pane, then `codex`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Daemon start runs without the pane identity; ensure and TUI keep it | pass | `ex1` |
| 2 | Pane reports its own thread id on start and each change; never other panes' | pass in code (`ex2`, `ex6` live); FAIL as delivered (review F1) | the final launcher (main checkout) has no reporter until this branch is merged and built there; the trial launcher has it |
| 3 | Reporter stops with Codex, leaves nothing, never writes to the terminal | pass | `ex3` |
| 4 | Outside Paradev: unchanged, no reporter | pass | `ex4` |
| 5 | Paradev resume relaunch stays on agent-link | pass | `ex5` |
| 6 | Live read-only: reporter sends each real pane's thread id; live processes untouched | pass | `ex6` (shells 7441, 3316, 46479; app-servers, daemon, shells and TUIs unchanged) |
| 7 | Launchers in a fresh directory; validated launcher byte-identical | pass | `ex7` |
| 8 | Busy/idle sent as Start/Stop on transitions only, this pane only | pass (live transitions; duplicates right after a reconnection accepted, D2) | `ex8` |
| 9 | Overlapping snapshot and replay: one SessionStart per real change | FAIL (review F3) | `ex9` passes for the single-pane overlap; the review found a cross-pane case (thread B reopened from another pane during the reconnection) that briefly re-sends A |
| 10 | Subagent thread never reported as the pane's session | pass with the new daemon (`ex10`); FAIL with the trial launcher (review F2) | the trial launcher still uses main's running daemon, which does not flag subagents |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-14T07:18:05Z | 1 | 7 | current | `npx tsc` |
| install-tests | pass | 0 | 2026-12-14T07:22:39Z | 24 | 18 | current | `node --test test/install.test.mjs` |
| mutations | pass | 0 | 2026-12-14T07:30:34Z | 418 | 12 | current | `/private/tmp/claude-501/s/358679376262/scratchpad/mutate.sh /Users/tanujsharma/Projects/agent-link/.build/w` |
| ex6 | pass | 0 | 2026-12-14T07:29:53Z | 5 | 8 | current | `/private/tmp/claude-501/s/358679376262/scratchpad/ex6.sh /Users/tanujsharma/Projects/agent-link/.build/w` |
| ex7 | pass | 0 | 2026-12-14T07:29:57Z | 0 | 9 | current | `/private/tmp/claude-501/s/358679376262/scratchpad/ex7.sh /Users/tanujsharma/Projects/agent-link/.build/w` |
| tests | pass | 0 | 2026-12-14T07:18:06Z | 272 | 7 | current | `npm test` |
| ex1 | pass | 0 | 2026-12-14T07:23:03Z | 4 | 7 | current | `node --test --test-name-pattern=shared\ daemon\ starts\ without\ the\ pane\ identity\\|without\ the\ reporter test/install.test.mjs` |
| ex2 | pass | 0 | 2026-12-14T07:23:07Z | 17 | 6 | current | `node --test --test-name-pattern=shared\ daemon\ starts\ without\ the\ pane\ identity\\|skips\ earlier\ jobs\\|slow\ notification test/install.test.mjs` |
| ex3 | pass | 0 | 2026-12-14T07:23:24Z | 18 | 6 | current | `node --test --test-name-pattern=shared\ daemon\ starts\ without\ the\ pane\ identity\\|reporter\ stops\ when\ the\ launching\ shell\ dies\\|slow\ notification test/install.test.mjs` |
| ex4 | pass | 0 | 2026-12-14T07:23:42Z | 4 | 6 | current | `node --test --test-name-pattern=outside\ a\ Paradev\ pane\\|TUI\ launches\ attach\\|failed\ daemon\ start test/install.test.mjs` |
| ex5 | pass | 0 | 2026-12-14T07:23:46Z | 5 | 6 | current | `node --test --test-name-pattern=TUI\ launches\ attach\\|shared\ daemon\ starts\ without\ the\ pane\ identity test/install.test.mjs` |
| store-proxy | pass | 0 | 2026-12-14T06:11:47Z | 1 | 1 | STALE 6e4cf13b2340 | `node --test --test-name-pattern=subagent\\|cursor:\ migration test/codex-proxy.test.mjs test/owner-api.test.mjs` |
| ex8 | pass | 0 | 2026-12-14T07:23:51Z | 2 | 3 | current | `node --test --test-name-pattern=busy/idle\ transitions test/install.test.mjs` |
| ex9 | pass | 0 | 2026-12-14T07:23:53Z | 10 | 3 | current | `node --test --test-name-pattern=slow\ notification test/install.test.mjs` |
| ex10 | pass | 0 | 2026-12-14T07:24:03Z | 1 | 3 | current | `node --test --test-name-pattern=subagent\\|cursor:\ migration test/install.test.mjs test/codex-proxy.test.mjs test/owner-api.test.mjs` |

Source: .build/builds/b-20261214-codex-panes-report-their-7b3e/checks.log — 15 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: 404097f520a0.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/codex-pane-session/build-lane/builds/b-20261214-codex-panes-report-their-7b3e/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/install.test.mjs`: Paradev pane tests (identity, own thread, earlier jobs, shell death, slow notifications, resync and snapshot/replay overlap, Start/Stop transitions, subagent rows, missing reporter, non-Paradev variants), Paradev resume relaunch argv case.
- `test/codex-proxy.test.mjs`: subagent threads join flagged; main, forked and older-release threads do not.
- `test/owner-api.test.mjs`: an old mailbox's endpoint triggers are rebuilt so events carry `subagent`.
- `mutations`: 19 code mutations and the reporters at ba3a47f, ad64b20 and a1dc1d8 all fail the tests. Full suite 213/213.

### Intent changes since the brief
- D1 (2026-12-14, rev 2): owner — fix F4 with the eager snapshot and rows per endpoint (example 9); build busy/idle forwarding (example 8); report only a pane's main thread (example 10); leave F1 as it is.
- D2 (2026-12-14, rev 3): owner ("yeah let it be simple") — no reconnection settling for activity; duplicate or briefly stale Start/Stop right after a reconnection accepted.

### Limitations
- F1 (owner action): the final launcher needs `dist/pane-session.js` in the main checkout: merge this branch and run `npm run build` there. Until then it warns and only the identity-free daemon start applies; the trial launcher works now.
- F2 (owner action): the subagent flag lives in the daemon (src/codex.ts, src/store.ts), so example 10 holds only once the main checkout's daemon runs this code (merge, build, daemon restart). With the trial launcher a subagent thread opened in the TUI can still be reported.
- F3 (open, not repaired per D2's "keep it simple"): during a reconnection, an older `left` event for a thread that was open elsewhere and has since rejoined this pane deletes the newer snapshot row, so the previous thread is re-sent once before the pane ends on the right one. One-line fix: in `keep()`, ignore a row whose `generation` is lower than the stored row's.
- The running app-server (8142) keeps the first pane's identity until it is restarted.
- Paradev binding a SessionStart without launchId: unverified live (the requesting session read the host code and expects it to bind).
- Worktree lives at `.build/w`: from a longer path, `npm test` hangs on macOS's 104-byte socket path limit.

### Review
**Open blockers**: 3. broken-example: F1 (#2), F2 (#10), F3 (#9). F1 and F2 need the owner's merge, build and daemon restart; F3 has a one-line fix not applied.
**Non-blocking limitations**: 3 (Paradev host acceptance unverified; app-server keeps its original identity; activity duplicates after reconnection, accepted under D2)
Review: BLOCK — 3 blocking finding(s) (codex, base 39d5822), revision 3 full review after D2. Earlier rounds this build: revision 1 BLOCK → verify (F3 fixed) → verify (F2 fixed, F4 new); revision 2 BLOCK → verify (F2 fixed, F4 new) → owner simplified (D2).
