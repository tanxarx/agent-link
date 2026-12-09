# Brief: Process identity for destructive decisions
**Build**: b-20261209-process-identity-for-des-d445
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 1 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 4
**Source**: docs/plan-2026-12-09-hardening.md (Build 1)

## Goal
A failed or inconclusive `ps` never leads agent-link to act destructively. One process observation answers *same*,
*different*, *absent* or *unknown* against a recorded identity (pid + start time). Daemon lock recovery, the spawn
lease reaper, `worker.reserve` and `stopTrees` act only on positive evidence and report *unknown* separately.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given a running daemon, when a second daemon starts with `ps` made to fail, then it exits with a retryable error and the first daemon's lock file and sockets are still there (and the first daemon still answers). Check: `ex1`.
2. Given a spawning worker whose spawn CLI is alive, when `ps` is made to fail, then the worker is not reaped; once the spawn CLI is verifiably gone (ESRCH), it is reaped. Check: `ex2`.
3. Given a process tree being stopped, when a pid's identity changes between TERM and KILL, then that pid is not sent KILL and is reported as not confirmed (*unknown*), not as stopped. Check: `ex3`. (superseded by #6, 2026-12-09: agent-link-61, the plan's author guiding this build for the owner, corrected the plan — a positively different pid means the captured process is gone and counts as stopped; only an unreadable identity is not confirmed)
4. Given the observation, when it is asked about a live matching process, a reused pid, a gone pid, a failed `ps`, an unparseable start and a missing expected start, then it answers same, different, absent, unknown, unknown and unknown (absent if the pid is gone); and the lock and the lease reaper act on each answer as the plan says, including a failed self-start capture and an old worker row with a null start. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including `test/cli.test.mjs` (clean restart) and the two abandon tests in `test/spawn.test.mjs`. Check: `tests` (`npm run build && npm test`).
6. Given a process tree being stopped, when a pid's identity changes between TERM and KILL, then it is not sent KILL; it is reported as stopped when the pid verifiably belongs to another process now (the captured process is gone), and as not confirmed (*unknown*) when its identity cannot be read. Check: `ex6`. (replaces #3, 2026-12-09)
7. Given a daemon or caller whose locale prints `ps` start times differently (en_GB "Wed  9 Dec …", de_DE "Mi.  9 Dez. …"), when it reads its own start, a spawner's start or a process tree, and records and later checks a worker TUI's start, then every read gives the same C-layout start: the daemon starts, spawns are reserved, trees are stopped, and a worker spawned and killed under de_DE is stopped and confirmed. Check: `ex7` (fails before the fix: `ex7-before-fix`, `ex7-bind-before-fix`). (added 2026-12-09: agent-link-61's review found the locale regression; implied by the goal — a working `ps` must not be read as unknown)
8. Given a spawner whose start cannot be read, when `agent-link spawn codex --json` runs, then it prints JSON with `state: spawner_unknown` and `code: SPAWNER_UNKNOWN` like the other pre-launch refusals, exits 1, and nothing is reserved or launched. Check: `ex8` (fails before the fix: `ex8-before-fix`). (added 2026-12-09: agent-link-61's review; the spawn command's contract is a named state as JSON)

## Constraints
- Work only in this worktree with its own `dist/`; never build in the main checkout, never touch the owner's live daemon or state (`~/.local/state/agent-link`, `~/.codex`, `~/.grok`, `~/.claude/sessions`), no `launchctl`.
- Existing start-time strings in `daemon.json` and the workers table stay readable (same `ps -o lstart=` UTC format, string comparison).
- The peers registry's local-time comparison (`src/peers.ts`) and Grok's registry and socket evidence keep their own rules.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks (`check:ex1/5/6`, `scripts/live-*`, `scripts/tui-steady.mjs`) are not run without the owner's go-ahead.

## Exclusions
- Moving the lsof socket-pair parsers together; the peers registry identity; a general cross-platform process module.
- The `worker.bind` redesign (build 3). Its `pid_start` capture alone moves to the C-layout read in this build (D3).

## Open assumptions
- EPERM from the presence check means "not absent"; the start is still read with `ps` (ps reads other users' processes), so EPERM + matching/different start gives same/different, and a failed read gives unknown.
- The start read keeps using `ps` from PATH (as `processStart` does today; launchd's PATH has /bin); the tree snapshot keeps `/bin/ps`. Both run with TZ=UTC and LC_ALL=C. A start on record in another layout (the previous release under a non-C locale) is still compared as that release did — `ps` in the caller's locale, TZ=UTC — so a match is *same*; a mismatch is *unknown* (reuse cannot be told from layout) until the pid is absent (review F5).
- `worker.bind`'s pid_start capture moves from `processStart` (caller locale) to the same C-layout read, a one-call change; otherwise kill's TUI check would be unknown under a non-C locale (`ex7-bind-before-fix`). The bind redesign stays in build 3. `src/peers.ts` `processStart` is untouched.
- A *different* identity before TERM or KILL is not signalled and counts as stopped (#6); only *unknown* is reported unconfirmed.
- Behaviour change (agreed with agent-link-61): when the `ps` tree snapshot fails, `stopTrees` reports every live root as *unknown* instead of throwing. Start times are captured in the same `ps` snapshot as the pid/ppid table.
- An old `daemon.json` with no `start` is treated as an expected start of null: absent → recover; a live pid → refused with a message that names the pid and the file and says the record has no start time (retrying cannot resolve it). "Try again" is only for a baseline whose read failed.
- The retryable lock error exits 1 (launchd KeepAlive retries); its message says to try again.
- A persistent *unknown* at the lease reaper is reported once per worker as a daemon log line after 5 consecutive unknown checks.
- The kill's TUI stop (`workers.ts` `pid_start` check) also moves to the observation: unknown is left alone and reported unconfirmed.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 2): agent-link-61 (plan author, for the owner) — example 3 superseded by #6: a reused pid counts as stopped, only an unreadable identity is unconfirmed (plan corrected to match).
- D2 (2026-12-09, rev 3): builder — added #7 (locale) and #8 (spawner_unknown CLI state) from agent-link-61's review of 2abfaaa.
- D3 (2026-12-09, rev 4): builder — Exclusions amended: `worker.bind`'s `pid_start` capture moves to the C-layout read here (review F6); without it kill's TUI check is unknown under a non-C locale (`ex7-bind-before-fix`). The bind redesign stays in build 3.

## Working notes
- Worktree `.build/lanes/hardening`, branch `hardening/1-process-identity` from main `1876450`. The owner's untracked
  `docs/suggestions/claude-subagent-codex.md` is in the main checkout only; not here.
- Q1–Q8 answered by agent-link-61: defaults stand except Q3 (different → stopped) and Q5 (no-start message). Also: stopLocally's printed clean-up carries unknown pids; docs/spawn.md lists the new kill report fields.
- Baseline on the untouched tree: `baseline` check, 100/100 pass.
- Review BLOCK (codex, 8 findings) fixes: F1 any `ps` failure gives no starts; F2 a start must be a real moment (date exists, weekday matches); F3 kill passes the TUI's recorded identity to `stopTrees` (`options.recorded`), so a replacement at its pid is never signalled; F4 the spawn CLI's own ancestry read failing prints `spawner_unknown` (tested under `ulimit -u 1`); F5 legacy-layout starts matched as before; F6 D3; F7 new tests keep state under `.build/runtime`; F8 the daemon test pins `AGENT_LINK_SOCKET`.
- Second full review (intent changed by D3) BLOCK, 7 findings, fixed: F1 starts compared as UTC moments, not text; F2 a legacy match needs `ps` in the caller's locale to print exactly the record and that text to carry the C read's time and year; F3 `threadProcesses` reads ancestry inside its best-effort guard; F4 only a record with no start at all gets the manual message; F5 the spawn CLI checks its ancestry and its own start before starting or asking a daemon; F6 the persistent-unknown report is once per worker; F7 test teardown signals through the ChildProcess only. Review limitation noted: a direct `worker.reserve` without `spawner_pid` makes a lease-less row (pre-existing; the CLI always sends it).
- Verify BLOCK (F2 not fixed; F8–F10 new), last repair: F2/F8 a legacy record matches only if `ps` in the caller's locale prints it exactly and its numbers carry the C read's year, h-m-s in order and day (works for de, en_GB, fr, ko, ja, zh layouts); F9 the CLI's own-start pre-check runs only when no daemon answers, so a replayed request id reaches the daemon; F10 "try again" only when a read failed (the pid's C read, or a legacy read), otherwise the owner message quotes the unusable start.
- Plan: `src/identity.ts` (observe/observeAll/readStart over an injectable probe) → lock → reserve + lease reaper → stopTrees + kill report → tests.
