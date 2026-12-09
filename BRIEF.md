# Brief: Daemon dispatch, settings and a scheduler step
**Build**: b-20261209-daemon-dispatch-settings-fe9e
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 7 of docs/plan-2026-12-09-hardening.md; the owner asked for the full plan)
**Intent revision**: 2
**Source**: docs/plan-2026-12-09-hardening.md (Build 7)

## Goal
The daemon's request handling is callable functions with explicit dependencies, sender identity included. Its settings
are resolved once at start-up, with today's values as defaults. Its interval body is a step the daemon object exposes,
so a test can start several daemons in one process and drive them without changing the environment or sleeping.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given two state directories, when two daemons start in one process with settings and no `process.env` change, then each answers on its own socket from its own store, and each closes on its own. Check: `ex1`.
2. Given a Grok session with a valid token, when a tool call goes through the production dispatch, then it reaches the right endpoint; a stale generation is refused. Check: `ex2`. (superseded by #6, 2026-12-09: agent-link-61, the plan's author, for the owner — a token cannot present an old generation; the plan's example now says what is tested)
3. Given a daemon driven by its exposed step, when it is paused and a message expires, then the step still expires it, delivers nothing while paused, and drains the notice in the step; requests before start-up completes are refused with `STARTING`. Check: `ex3`.
4. Given the owner-method list, when `hello` answers, then the list is derived from the handlers and equals today's list in today's order. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including `test/mcp.test.mjs`, `test/owner-api.test.mjs` (subscriptions), `test/daemon-queue.test.mjs`, `test/daemon-inbox.test.mjs`, `test/daemon-steer.test.mjs` and `test/cli.test.mjs`, unchanged. Check: `tests`.
6. Given a Grok session, when a tool call with its valid token goes through the production dispatch, then it reaches the right endpoint; a token whose session has left is refused; and after the session rejoins at a new generation, a request still open for the old generation cannot be answered. Check: `ex6`. (replaces #2, 2026-12-09)

## Constraints
- Branch `hardening/7-daemon-dispatch` from `c2434be`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- `subscribe` stays its own streaming path. The STARTING refusal, the close order and independent progress stay: a step starts work as today and never waits for every probe.
- Only the daemon process changes. The CLI, the MCP server, `ensureDaemon`, spawn and codex-watch keep reading the environment through src/paths.ts. Environment variables remain a supported way to configure the daemon; existing tests that set them are unchanged.
- No clock for the whole daemon. No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks are not run without the owner's go-ahead.

## Exclusions
- A clock for the whole daemon (`Date.now()` stays where it is read).

## Open assumptions
- Q1–Q9 approved by agent-link-61 (2026-12-09), with these additions:
  - The daemon object returns its resolved settings (state, socket).
  - Every refusal message and code is kept.
  - Nothing reachable from the daemon calls `stateDir()`/`toolSocket()` at request time.
  - `step()` holds today's full order.
  - The two-daemon test checks a message never crosses stores.
  - The final report lists every branch and PR and every item open for the owner.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — #2 superseded by #6 with the plan's corrected wording (a token cannot present an old generation).

## Working notes
- `startDaemon(settings)`, with `state`, `socket`, `limits`, `tickMs` and `admitted`.
- src/dispatch.ts holds `toolCaller`, `dispatchTool`, `dispatchOwner`, `OWNER_HANDLERS` (whose key order gives `OWNER_METHODS`) and `serve(ready, deps, request)`.
- `daemon.step()` is the interval body.
- `ownerRead` keeps an environment fallback (`admittedFile(stateDir())`), but only for callers that pass no admission path. test/codex-proxy.test.mjs calls it with three arguments and steers it with `AGENT_LINK_STATE`, and it stays unchanged. The daemon always passes the path it resolved at start-up. The `request-paths` check: no `stateDir()`/`toolSocket()` in dispatch, router, workers, adapters or store; in daemon.ts only at start-up; in owner.ts only in that fallback.
- No pre-change run for this build: the old `startDaemon` ignores settings and would open the owner's live state directory. Deliberately not run.
- Review BLOCK (2) fixes:
  - F1: `OWNER_METHODS` is still exported from dist/owner.js (re-exported from dispatch).
  - F2: `tested()` with no path reads `<AGENT_LINK_STATE>/codex-admitted.json` as before.
  - Tested in a child process with its own environment.


## Finish
**Outcome**: ready
**Candidate**: 396da5a16ca9
**Intent**: 83bba7dfccda (revision 2)
**Run**: `cd .build/lanes/hardening && npm run build && node --test test/daemon-settings.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Two daemons in one process on two state directories, no `process.env`; mail never crosses | pass | `ex1` |
| 2 | Grok token reaches its endpoint; stale generation refused | superseded → #6 | agent-link-61 for the owner, 2026-12-09 (D1) |
| 3 | Manual step: expiry while paused, no delivery while paused, notice drained; STARTING before start-up | pass | `ex3` |
| 4 | Owner methods derived from the handler table, today's order | pass | `ex4` |
| 5 | Full suite incl. mcp, owner-api, daemon-queue/inbox/steer, cli, unchanged | pass | `tests` (187/187) |
| 6 | Grok token reaches its endpoint; a left session refused; the old generation's open request cannot be answered | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| baseline | pass | 0 | 2026-12-09T15:05:41Z | 290 | 1 | STALE f6366a40568b | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |
| ex1 | pass | 0 | 2026-12-09T15:24:14Z | 2 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'two\ in\ one\ process\'\ test/daemon-settings.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex6 | pass | 0 | 2026-12-09T15:24:16Z | 1 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'Grok\ token\ reaches\'\ test/daemon-settings.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex3 | pass | 0 | 2026-12-09T15:24:17Z | 1 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'manual\ step\\|STARTING\'\ test/daemon-settings.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| ex4 | pass | 0 | 2026-12-09T15:24:18Z | 1 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ node\ --test\ --test-name-pattern=\'owner\ methods\\|owner\ module\'\ test/daemon-settings.test.mjs\ 2\>\&1\ \\|\ grep\ -E\ \"\^\(not\ \)\?ok\\|error:\\|#\ \(pass\\|fail\)\"` |
| request-paths | pass | 0 | 2026-12-09T15:24:19Z | 0 | 2 | current | `bash -o pipefail -c \!\ grep\ -nE\ \"stateDir\\\(\\\)\\|toolSocket\\\(\\\)\"\ src/dispatch.ts\ src/router.ts\ src/workers.ts\ src/codex.ts\ src/grok.ts\ src/peers.ts\ src/stubs.ts\ src/store.ts\ \&\&\ grep\ -nE\ \"stateDir\\\(\\\)\\|toolSocket\\\(\\\)\"\ src/daemon.ts\ src/owner.ts` |
| tests | pass | 0 | 2026-12-09T15:24:19Z | 293 | 2 | current | `bash -o pipefail -c npm\ run\ build\ \>/dev/null\ \&\&\ npm\ test\ 2\>\&1\ \\|\ grep\ -E\ \'\^not\ ok\\|\^#\ \(tests\\|pass\\|fail\)\'` |
| ex2 | not run | — | — | — | 0 | — | — |

Source: .build/builds/b-20261209-daemon-dispatch-settings-fe9e/checks.log — 7 check name(s) ran, 1 listed but not run, 1 stale. Current candidate: 396da5a16ca9.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/hardening/build-lane/builds/b-20261209-daemon-dispatch-settings-fe9e/output/<name>.log (outside the working tree, never committed).

(`ex2` is superseded by #6 and was never run. `request-paths`: no `stateDir()`/`toolSocket()` in the request-time modules. No pre-change run: the old `startDaemon` would open the owner's live state directory. Baseline at this branch's start: 181/181.)

### Tests
- New `test/daemon-settings.test.mjs`:
  - two daemons, with mail isolated;
  - the Grok production dispatch, (a) to (c);
  - manual steps; the STARTING gate;
  - the method list;
  - the owner module's exports and `tested()` default, checked in a child process.
- Existing tests unchanged, including those that configure the daemon through the environment.

### Intent changes since the brief
- D1 (2026-12-09, rev 2): agent-link-61 (for the owner) — #2 superseded by #6 with the plan's corrected wording.

### Limitations
- An explicit `admitted: null` passed to `ownerRead` by a JavaScript caller now gets the default file, not the environment fallback; `null` is outside the declared contract.
- Live checks not run.

### Review
**Open blockers**: none
**Non-blocking limitations**: the `null` case above
- `Review: BLOCK — 2` (F1 `OWNER_METHODS` no longer exported from owner.js, F2 `tested()` default): fixed in 7371fb0.
- `Review verify: PASS (2 of 2 finding(s) fixed)`
