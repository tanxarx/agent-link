# Findings: admitting Codex 0.178.0 by hand (2026-12-16)

Codex updated the managed app-server daemon to 0.178.0 on 15 December (22:43 UTC), then the standalone CLI. The
watcher stopped 0.178.0 at `compare` with `needs-owner`
(`<state>/codex-watch/runs/0.178.0-2026-12-15T22-45-04-627Z`), so every new Codex session was refused as
"Codex 0.178.0 is outside the tested … range" (`agent-link candidates`: `UNTESTED_VERSION`). 0.178.0 is now admitted
by hand, exactly (`BUILTIN_CODEX` in `src/admitted.ts`): a later 0.178 patch still goes through the watcher.
`src/codex-compare.ts` and `scripts/compare-codex.mjs` are unchanged.

## What changed in the protocol

`node scripts/compare-codex.mjs 0.177.4 0.178.0` fails on one line only (check `ex3`):

```
FAIL definitions removed: ThreadItemEntry,ThreadTurnsListTurn
```

Both are renames. 0.178.0's `ThreadListEntry` is 0.177.4's `ThreadItemEntry`, and `ThreadListTurn` is
`ThreadTurnsListTurn`, except that their items now point at a new `ThreadListItem` instead of `ThreadItem` (and one
description is shorter). In both releases they are referenced only by `ThreadItemsListResponse`,
`ThreadItemsReadResponse` and `ThreadTurnsListResponse`, the replies to `thread/items/list`, `thread/items/read` and
`thread/turns/list`. agent-link calls none of these methods: `git grep` finds none of those names or methods in
`src/` or `scripts/`.

Everything agent-link relies on is unchanged or additive:

| Area | 0.177.4 → 0.178.0 |
|---|---|
| Relied-upon definitions (`Thread`, `ThreadItem` with `agentMessage`, `Turn*`, `UserInput`, …) | unchanged, except two compatible additions: `ThreadResumeResponse` gains optional `itemsRevision`; a description changed in `TurnStartParams` |
| `ThreadReadResponse.thread`, `InitializeParams`/`InitializeResponse` | unchanged |
| Client requests | added `thread/images/read`, `accountSession/add`; none removed |
| Notifications, server requests | unchanged (so attention detection is unaffected) |
| Launcher subcommands | unchanged |

The comparison rule stays strict on purpose, as for 0.173: any removed definition still stops the watcher and asks
the owner, even an unused one.

## Live evidence

Every live check the watcher runs passes on 0.178.0 with the shipped gate (no `AGENT_LINK_QUALIFY` override):

| Check | Result |
|---|---|
| `scripts/tui-steady.mjs --joins` on the owner's 0.178.0 daemon, through an isolated proxy from this change | the TUI's thread joins (no refusal), one tunnel for 12 s, prompt shown, no reconnect screens; the test thread is archived |
| `scripts/live-codex.mjs --lifecycle`, isolated 0.178.0 app-server, real TUIs | pass: first TUI joins, request accepted, real native approval waits with no consent supplied, the busy TUI is never pushed another request, closing the TUI revokes its binding |
| `scripts/live-codex.mjs --resume-fork`, isolated 0.178.0 app-server, real TUIs | pass: join, request, correlated answer to the sending TUI, native `codex resume` and `codex fork` re-bind, closed TUIs leave |

Before the change the same steady check refuses at once: `Codex 0.178.0 is not admitted` (`ex1-before-fix`).

The live scripts now open their TUIs in `~/Projects`, a folder Codex already trusts (`live-codex.mjs --resume-fork`
already did), instead of the working directory. Run from a new checkout, such as a lane worktree, a TUI otherwise
stops on Codex's "Trust this folder?" dialog and never opens its thread; answering it would save a trust decision in
the owner's Codex config. A per-run `-c projects=…` trust override does not help: over `--remote` the TUI takes its
config from the app-server. `tui-steady.mjs` now fails with "TUI stopped on the folder-trust dialog" if the dialog
appears anyway, instead of only "the TUI thread did not join". `live-codex.mjs` also accepts the Superset workspace
that contains its checkout, so it runs from a lane worktree under `.build/`.

## Baseline for the next release

Admitting 0.178.0 includes saving its surface (the comparator's snapshot, all seven files) to
`<state>/codex-surface/0.178.0/`, so the watcher compares the next release (0.178.1,
0.179.0) against 0.178.0, not 0.177.4 (check `ex5`, on a copy of the state).

## How the running daemon picks it up

The daemon reads `BUILTIN_CODEX` from `dist/` when it starts, so the built-in entry applies only after `dist/` is
rebuilt and the daemon restarts. Until then, the admission also lists 0.178.0 in `<state>/codex-admitted.json`, with
this document as its evidence. The running daemon re-reads that file within about 2 s and joins open sessions it had
refused for 0.178.0 without reconnecting. The same entry stops the installed watcher from logging "waiting for the
owner" every hour.
