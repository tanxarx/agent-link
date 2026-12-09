# Brief: Process identity for destructive decisions
**Build**: b-20261209-process-identity-for-des-d445
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 1 of docs/plan-2026-12-09-hardening.md)
**Intent revision**: 1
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
3. Given a process tree being stopped, when a pid's identity changes between TERM and KILL, then that pid is not sent KILL and is reported as not confirmed (*unknown*), not as stopped. Check: `ex3`.
4. Given the observation, when it is asked about a live matching process, a reused pid, a gone pid, a failed `ps`, an unparseable start and a missing expected start, then it answers same, different, absent, unknown, unknown and unknown (absent if the pid is gone); and the lock and the lease reaper act on each answer as the plan says, including a failed self-start capture and an old worker row with a null start. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including `test/cli.test.mjs` (clean restart) and the two abandon tests in `test/spawn.test.mjs`. Check: `tests` (`npm run build && npm test`).

## Constraints
- Work only in this worktree with its own `dist/`; never build in the main checkout, never touch the owner's live daemon or state (`~/.local/state/agent-link`, `~/.codex`, `~/.grok`, `~/.claude/sessions`), no `launchctl`.
- Existing start-time strings in `daemon.json` and the workers table stay readable (same `ps -o lstart=` UTC format, string comparison).
- The peers registry's local-time comparison (`src/peers.ts`) and Grok's registry and socket evidence keep their own rules.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks (`check:ex1/5/6`, `scripts/live-*`, `scripts/tui-steady.mjs`) are not run without the owner's go-ahead.

## Exclusions
- Moving the lsof socket-pair parsers together; the peers registry identity; a general cross-platform process module.
- `worker.bind`'s pid_start capture (build 3).

## Open assumptions
- EPERM from the presence check means "not absent"; the start is still read with `ps` (ps reads other users' processes), so EPERM + matching/different start gives same/different, and a failed read gives unknown.
- The start read keeps using `ps` from PATH (as `processStart` does today; launchd's PATH has /bin); the tree snapshot keeps `/bin/ps`.
- A *different* identity before TERM or KILL is reported as not confirmed (*unknown*), per example 3.
- An old `daemon.json` with no `start` is treated as an expected start of null (absent → recover, otherwise unknown) rather than "invalid".
- The retryable lock error exits 1 (launchd KeepAlive retries); its message says to try again.
- A persistent *unknown* at the lease reaper is reported once per worker as a daemon log line after 5 consecutive unknown checks.
- The kill's TUI stop (`workers.ts` `pid_start` check) also moves to the observation: unknown is left alone and reported unconfirmed.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Worktree `.build/lanes/hardening`, branch `hardening/1-process-identity` from main `1876450`. The owner's untracked
  `docs/suggestions/claude-subagent-codex.md` is in the main checkout only; not here.
- Questions Q1–Q8 sent to agent-link-61 (reviewer) with defaults; the Open assumptions are those defaults.
- Plan: `src/identity.ts` (observe/observeAll/readStart over an injectable probe) → lock → reserve + lease reaper → stopTrees + kill report → tests.
