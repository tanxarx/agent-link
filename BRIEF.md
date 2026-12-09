# Brief: Codex status and stop inside the Codex adapter
**Build**: b-20261209-codex-status-and-stop-in-43e9
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 6 of docs/plan-2026-12-09-hardening.md; the owner asked for the full plan)
**Intent revision**: 1
**Source**: docs/plan-2026-12-09-hardening.md (Build 6)

## Goal
The Codex app-server protocol lives in one file. Workers asks the Codex adapter for a detached snapshot of what a thread
is doing and for "stop this thread", and no longer speaks the protocol or reads the adapter's private state; the kill
report and the `workers` view keep their shapes exactly.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the source, when it is searched, then `src/workers.ts` contains no app-server method names and no reference to `tracks` or `tunnel`, and does not take the backend path. Check: `ex1`.
2. Given a kill whose TUI connection drops midway, when it runs, then it finishes through the backend connection, as today. Check: `ex2`.
3. Given a kill, when the TUI refuses a native call (a native error) versus when its transport fails, then the refusal is reported as that step's error and not retried, while the transport failure falls back to the backend; and a background terminal with no OS pid is still terminated. Check: `ex3`.
4. Given a worker's status, when it is read, then it is a detached snapshot: changing it does not change the adapter, and the adapter's later events do not change it; the kill report and `workers` view keep their keys. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including all of `test/codex-proxy.test.mjs` and the spawn kill and worker-event tests. Check: `tests`.

## Constraints
- Branch `hardening/6-codex-adapter` from `98f8623`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- A move, not a behaviour change. The strict ownership state that decides automatic answers stays separate from the status view (status accepts a missing turn id where forwarding requires a match). Worker lifecycle, tmux ownership and OS process clean-up stay in Workers. The final tunnel disconnect stays at its point in the kill sequence, behind a Codex method. Build 3's rule stays: terminals are listed and terminated when `thread/read` fails.
- No new "worker harness" interface. `test/codex-proxy.test.mjs`'s reach into `tunnels`, `goals`, `steering` is left as it is.
- No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks are not run without the owner's go-ahead.

## Exclusions
- Shared turn attribution for Codex and Grok; declaring the relied-upon surface beside the adapter (deferred).

## Open assumptions
- Q1–Q8 approved by agent-link-61 (2026-12-09). Addition: the `PRODUCTION_RULES` comments that named src/workers.ts now name src/codex.ts (comments only).

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- `codex.status(thread)`: a detached snapshot. `codex.stop(thread)`: `{ via, interrupted, terminals, errors }`, today's `native()` moved as it is. `codex.disconnect(thread)`.
- Workers without a Codex adapter records the same two errors as today. The backend parameter is dropped from Workers.
- Shared decoding: `needsHuman(method)` and `finalAnswer(item)` only. The turn-id precedence and the owned-turn binding stay separate.
- Review F1: a terminal's command is formatted inside the stop's terminal step, so a malformed row is a terminals error, as before. The test passes on the pre-move code too (`ex3-old-same`).
- Verify F2: the stop result is copied one row at a time; the pre-existing `unconfirmed.push(...errors)` spread in the kill is replaced the same way. A stop reporting 200,000 terminals and errors completes.


## Finish
**Outcome**: ready
**Candidate**: f6366a40568b
**Intent**: 2af637f8cbb3 (revision 1)
**Run**: `cd .build/lanes/hardening && npm run build && node --test --test-name-pattern='mid-kill|native refusal|no OS pid|detached snapshot' test/spawn.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | `src/workers.ts` has no app-server methods, `tracks`, `tunnel` or backend path | pass | `ex1` |
| 2 | A kill whose TUI connection drops midway finishes through the backend | pass | `ex2` (also passes on the pre-move code: `ex3-old-same`) |
| 3 | Native refusal vs transport failure; terminal with no OS pid | pass | `ex3` (also passes on the pre-move code), plus a malformed row and a 200,000-row stop |
| 4 | Detached status snapshot; kill report and view keep their keys | pass | `ex4` |
| 5 | Full suite incl. codex-proxy and the spawn kill and event tests | pass | `tests` (181/181) |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| baseline | pass | 0 | 2026-12-09T14:33:35Z | 274 | 1 | STALE 1196ff0d18af | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |
| ex3-old-same | pass | 0 | 2026-12-09T14:51:28Z | 7 | 2 | STALE d16e4ae09fbb | `bash -o pipefail -c node\ --test\ --test-name-pattern=\'mid-kill\\|native\ refusal\ on\ the\ TUI\\|no\ OS\ pid\\|malformed\ command\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \'\^\(not\ \)\?ok\\|#\ \(pass\\|fail\)\'` |
| ex1 | pass | 0 | 2026-12-09T14:57:50Z | 0 | 3 | current | `bash -o pipefail -c \!\ grep\ -nE\ \"\'\(thread\\|turn\\|item\\|serverRequest\)/\\|\\binitialize\\b\\|\\.tracks\\b\\|\\btunnel\\b\\|\\.backend\\b\\|\\bRPC\\b\\|NativeError\\|readonly\ backend\"\ src/workers.ts\ \&\&\ echo\ \"src/workers.ts:\ no\ app-server\ methods\,\ tracks\,\ tunnel\ or\ backend\ path\"\ \&\&\ \!\ grep\ -n\ \"workers\ =\ new\ Workers\(.\*backend\"\ src/daemon.ts` |
| ex2 | pass | 0 | 2026-12-09T14:57:50Z | 4 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'mid-kill\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T14:57:54Z | 8 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'native\ refusal\ on\ the\ TUI\\|no\ OS\ pid\\|thread/read\ failing\\|malformed\ command\\|200\,000\ terminals\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex4 | pass | 0 | 2026-12-09T14:58:02Z | 5 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'detached\ snapshot\\|mid-kill\'\ test/spawn.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| tests | pass | 0 | 2026-12-09T14:58:07Z | 295 | 3 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |

Source: .build/builds/b-20261209-codex-status-and-stop-in-43e9/checks.log — 7 check name(s) ran, 0 listed but not run, 2 stale. Current candidate: f6366a40568b.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-codex-status-and-stop-in-43e9/output/<name>.log (outside the working tree, never committed).

(Baseline at this branch's start: 175/175.)

### Tests
- `test/spawn.test.mjs` (new cases):
  - a TUI drop mid-kill finishes through the backend;
  - a native refusal is not retried; a terminal with no OS pid is still terminated;
  - a malformed terminal row; a 200,000-row stop;
  - a detached snapshot; the kill report and view key lists.
- The fake app-server got the `interruptRefuse`, `terminalNoPid` and `terminalCommand` knobs.
- The existing codex-proxy tests are unchanged, including their reach into `tunnels`, `goals` and `steering`.

### Intent changes since the brief
none

### Limitations
- The large-list test stubs `Codex.stop()`; it exercises the `Workers.kill()` path where the finding was.
- Live checks not run.

### Review
**Open blockers**: none
**Non-blocking limitations**: none
- `Review: BLOCK — 1` (F1: command formatting outside the terminal step's error handling): fixed in 63cd89f.
- `Review verify: BLOCK — 1` (F2: argument spread of the stop result): fixed in 36b6b44, together with the kill's pre-existing `unconfirmed` spread.
- `Review verify: PASS (2 of 2 finding(s) fixed)`
