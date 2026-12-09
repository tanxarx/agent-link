# Brief: Daemon dispatch, settings and a scheduler step
**Build**: b-20261209-daemon-dispatch-settings-fe9e
**Format**: 1
**Started**: 2026-12-09 · **Owner's words**: "this is the agent @agent-link-ca who will do the task" … "it will do the full code and build, give it the full task, and guide it till completion." (relayed by agent-link-61: implement build 7 of docs/plan-2026-12-09-hardening.md; the owner asked for the full plan)
**Intent revision**: 1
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
2. Given a Grok session with a valid token, when a tool call goes through the production dispatch, then it reaches the right endpoint; a stale generation is refused. Check: `ex2`.
3. Given a daemon driven by its exposed step, when it is paused and a message expires, then the step still expires it, delivers nothing while paused, and drains the notice in the step; requests before start-up completes are refused with `STARTING`. Check: `ex3`.
4. Given the owner-method list, when `hello` answers, then the list is derived from the handlers and equals today's list in today's order. Check: `ex4`.
5. Given the change, when the full suite runs, then it passes, including `test/mcp.test.mjs`, `test/owner-api.test.mjs` (subscriptions), `test/daemon-queue.test.mjs`, `test/daemon-inbox.test.mjs`, `test/daemon-steer.test.mjs` and `test/cli.test.mjs`, unchanged. Check: `tests`.

## Constraints
- Branch `hardening/7-daemon-dispatch` from `c2434be`; worktree `.build/lanes/hardening` with its own `dist/`. Never build in the main checkout; never touch the owner's live daemon or state; no `launchctl`.
- `subscribe` stays its own streaming path. The STARTING refusal, the close order and independent progress stay: a step starts work as today and never waits for every probe.
- Only the daemon process changes. The CLI, the MCP server, `ensureDaemon`, spawn and codex-watch keep reading the environment through src/paths.ts. Environment variables remain a supported way to configure the daemon; existing tests that set them are unchanged.
- No clock for the whole daemon. No test-only production switches. Nothing under `.build/` is committed. No Co-Authored-By trailer.
- Live checks are not run without the owner's go-ahead.

## Exclusions
- A clock for the whole daemon (`Date.now()` stays where it is read).

## Open assumptions
- Q1–Q9 sent to agent-link-61 with defaults (2026-12-09), including what "stale generation" means for Grok (Q6); see Working notes.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- `startDaemon(settings)`, with `state`, `socket`, `limits`, `tickMs` and `admitted`.
- src/dispatch.ts holds `toolCaller`, `dispatchTool`, `dispatchOwner`, `OWNER_HANDLERS` (whose key order gives `OWNER_METHODS`) and `serve(ready, deps, request)`.
- `daemon.step()` is the interval body.
