# Brief: Process identity 1b — drop legacy-layout matching
**Build**: b-20261209-process-identity-1b-drop-b16e
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: (relayed by agent-link-61, the plan's author guiding these builds for the owner) "do a short build 1b before build 2, and in it remove the legacy-layout matching instead of hardening it" — items F2 (delete the legacy path), F4 (lock message from the record alone), F12 (no year-literal fake mismatch), F11 (record as open for the owner).
**Intent revision**: 1
**Source**: build 1 finish (`.build/builds/b-20261209-process-identity-for-des-d445/BRIEF.md`), review findings F2, F4, F11, F12

## Goal
Build 1's process observation keeps only positive evidence: a recorded start that is not a valid C-layout start is a
record with no baseline (pid gone → *absent*, pid live → *unknown*), with no locale heuristic. The daemon lock's
refusal message is decided from the record alone, and no test depends on the current year.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given a recorded start that is not a valid C-layout start (a de_DE "Mi.  9 Dez. …" text written by the previous release, or garbage), when its pid is live, then the observation is *unknown* at every caller: the lock refuses, names the pid and the file and leaves lock and sockets untouched; the lease reaper leaves the worker; a kill does not stop that TUI by its recorded identity and reports it unconfirmed. When its pid is gone, the observation is *absent* (lock recovers, lease reaps). Check: `ex1`.
2. Given a daemon record, when the recorded daemon cannot be confirmed, then the message is decided from the record alone: a valid C-layout start says "try again"; a missing or invalid start says the record has no usable start time and names the pid and the file; the recorded pid's start is read once (no reread). Check: `ex2`.
3. Given the source, when it is searched, then there is no legacy-layout path: the `Probe` has only `presence` and `starts`, and `legacyStart` / `legacyMatch` appear nowhere in `src/` or `test/`. Check: `ex3`.
4. Given the change, when the full suite runs, then it passes, including build 1's caller-locale tests (en_GB / de_DE reads pinned to C; a de_DE spawn + kill confirmed), and no test fakes a mismatch by replacing a literal year. Check: `tests` and `ex4`.

## Constraints
- Same branch as build 1 (`hardening/1-process-identity`, PR #5); worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- Build 1's accepted behaviour stays: the observation, lock ordering, lease re-read, `stopTrees` with the recorded root, the pinned `ps` environment (TZ=UTC, LC_ALL=C) and `spawner_unknown`.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks (`check:ex1/5/6`, `scripts/live-*`, `scripts/tui-steady.mjs`) are not run without the owner's go-ahead.

## Exclusions
- Matching a recorded start written in another locale layout (removed; such a record has no baseline, D1).
- F11 (the daemon exiting between the spawn CLI's status call and `ensureDaemon()` while `ps` fails loses the JSON refusal): code left as it is; open for the owner, recommended as a documented limit.
- A direct `worker.reserve` without `spawner_pid` makes a row with no lease (pre-existing; noted, out of scope).
- Everything else in builds 2–7.

## Open assumptions
- Start records on this Mac are C-layout (daemon.json is rewritten at each daemon start; worker leases are short-lived), so dropping legacy matching costs at most an *unknown* for a record written by the previous release under a non-C locale.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 1): agent-link-61 (for the owner) — a recorded start that is not a valid C-layout start is a record with no baseline, like a missing start; the legacy-layout heuristic (source of F2) is removed rather than hardened.

## Working notes
- Build 1 finished `incomplete` at 05128fa with F2, F4, F11, F12 open; agent-link-61 accepted the core and asked for this 1b.
- F12's year literal lives only in the legacy-layout test, which this build deletes; `ex4` checks no test substitutes a literal year.
- Next: delete legacy code and tests → lock message → new tests → checks → review → report to agent-link-61, then build 2 on `hardening/2-comparator-watcher`.

## Finish
**Outcome**: ready with limitations
**Candidate**: 998514ceaca6
**Intent**: f6ffb1272fc7 (revision 1)
**Run**: `cd .build/lanes/hardening && npm run build && node --test test/identity.test.mjs test/lock-daemon.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A non-C or garbage start on record: live pid unknown at lock, lease and kill; gone pid absent | pass | `ex1` |
| 2 | Lock message from the record alone; the recorded pid read once | pass | `ex2` |
| 3 | No legacy-layout path; `Probe` = presence, starts | pass | `ex3` |
| 4 | Full suite incl. build 1's locale tests; no literal-year substitution | pass | `tests` (116/116), `ex4` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex1 | pass | 0 | 2026-12-09T12:05:43Z | 7 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'has\ no\ baseline\\|\^lock:\'\ test/identity.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ --test-name-pattern=\'non-C\ layout\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| ex2 | pass | 0 | 2026-12-09T12:05:50Z | 16 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'\^lock:\'\ test/identity.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ test/lock-daemon.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|expected\\|actual\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T12:06:07Z | 1 | 4 | current | `bash -o pipefail -c \!\ grep\ -rnE\ \"legacyStart\\|legacyMatch\"\ src\ test\ \&\&\ members=\$\(sed\ -n\ \"/\^export\ type\ Probe/\,/\^\}\;/p\"\ src/identity.ts\ \\|\ grep\ -oE\ \"\^\ \ \[a-zA-Z\]+\\\?\?\\\(\"\ \\|\ tr\ -d\ \"\ \(\"\ \\|\ sort\ \\|\ tr\ \"\\n\"\ \"\ \"\)\ \&\&\ echo\ \"Probe\ members:\ \$members\"\ \&\&\ test\ \"\$members\"\ =\ \"presence\ starts\ \"` |
| ex4 | pass | 0 | 2026-12-09T12:06:07Z | 2 | 3 | current | `bash -o pipefail -c \!\ grep\ -rnE\ \"replace\\\(/\(19\\|20\)\[0-9\]\{2\}/\"\ test\ \&\&\ echo\ \"no\ test\ substitutes\ a\ literal\ year\"\ \&\&\ npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\"any\ locale\"\ test/identity.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\"\ \&\&\ node\ --test\ --test-name-pattern=\"non-C\ locale\"\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\"` |
| tests | pass | 0 | 2026-12-09T12:06:09Z | 128 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |

Source: .build/builds/b-20261209-process-identity-1b-drop-b16e/checks.log — 5 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 998514ceaca6.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-process-identity-1b-drop-b16e/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/identity.test.mjs`: the legacy-layout tests are removed; the observation gets a no-baseline case for non-C and garbage starts. The lock test gets cases for: no usable start (missing, garbage, de_DE), each refused with one read; a valid start with a failed read ("try again", one read); a gone non-C record recovered; and an own-pid record (a different start recovers, a missing or garbage start is refused, our own start is already running, all with one self read).
- `test/spawn.test.mjs`: a lease and a kill with a de_DE start on record. The lease is unknown while the pid is live and reaped once it is gone. The kill reports the TUI unconfirmed, and the pane stop ends it.

### Intent changes since the brief
- D1 (2026-12-09, rev 1): agent-link-61 (for the owner) — a recorded start that is not a valid C-layout start is a record with no baseline; the legacy heuristic is removed.

### Limitations
- F11 from build 1 is open for the owner (agent-link-61 recommends accepting it as a documented limit). If the daemon exits between the spawn CLI's status call and `ensureDaemon()` while `ps` fails, the JSON refusal is lost and the CLI prints `Codex proxy unavailable` on stderr.
- A record from the previous release written under a non-C locale now reads as having no baseline. Such a live daemon makes a new start refuse until the owner removes `daemon.json`; such a live TUI is left to the pane stop and reported unconfirmed.
- Out of scope, noted: a direct `worker.reserve` without `spawner_pid` makes a row with no lease.
- Live checks were not run.

### Review
**Open blockers**: none
**Non-blocking limitations**: F11 (above), awaiting the owner
- `Review: BLOCK — 1 blocking finding(s)` (base 27f0b75). F1: a stale record holding this daemon's own pid was read twice; it is now judged from the one self read (9dd190b).
- `Review verify: BLOCK — 1 unresolved (F2)`. F2: that fix also recovered an own-pid record that had no usable start; such a record is now refused (bcf0695).
- `Review verify: PASS (2 of 2 finding(s) fixed …)`
