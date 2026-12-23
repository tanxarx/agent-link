# Findings: admitting Codex 0.180.0 by hand (2026-12-24)

Codex updated the managed app-server daemon and the standalone CLI to 0.180.0. The watcher stopped it at `compare` with
`needs-owner` on 23 December, 02:24 UTC (`<state>/codex-watch/runs/0.180.0-2026-12-23T02-24-01-581Z`), so every new
Codex session was refused as "Codex 0.180.0 is outside the tested … range" (`agent-link candidates`:
`UNTESTED_VERSION`). 0.180.0 is now admitted by hand, exactly (`BUILTIN_CODEX` in `src/admitted.ts`): a later 0.180
patch still goes through the watcher. `src/codex-compare.ts` and `scripts/compare-codex.mjs` are unchanged.

## What changed in the protocol

`node scripts/compare-codex.mjs 0.179.0 0.180.0` fails on one line only (check `ex3`):

```
FAIL ThreadItem agentMessage variant changed
```

The variant gains one optional property, `fileEnvironment` (`MessageFileEnvironment` or null, default null: "File
location captured with this message"). Its other properties and its required set (`id`, `text`, `type`) are identical.
agent-link reads `type`, `phase` and `text` from an `agentMessage`; `git grep` finds no `fileEnvironment` in `src/` or
`scripts/`. This is the same kind of change as `moderation` in 0.169.0
([findings](findings-2026-12-03-codex-0169-0173.md)).

Everything else agent-link relies on is unchanged or additive:

| Area | 0.179.0 → 0.180.0 |
|---|---|
| Relied-upon definitions | unchanged, except a changed description in `Thread` and the unused `ThreadItem` variant `functionCallOutput` |
| `ThreadReadResponse.thread`, `InitializeParams`/`InitializeResponse` | unchanged |
| Client requests | added `account/organizationMessages/dismiss`; none removed |
| Definitions | seven added, none removed |
| Notifications, server requests | unchanged (so attention detection is unaffected) |
| Launcher subcommands | unchanged |

The comparison rule stays strict on purpose, as for 0.173 and 0.178: any change to the `agentMessage` variant stops
the watcher and asks the owner, even an added optional property. `codex-watch.js --reset 0.180.0` alone would stop at
the same line again.

## Live evidence

The live checks the watcher runs pass on 0.180.0 with the shipped gate (no `AGENT_LINK_QUALIFY` override):

| Check | Result |
|---|---|
| `scripts/tui-steady.mjs --joins` on the owner's 0.180.0 app-server, through an isolated proxy from this change | the TUI's thread joins, on one tunnel for 12 s, with no reconnect screens; the test thread is archived |
| `scripts/live-codex.mjs --lifecycle`, isolated 0.180.0 app-server, real TUIs | pass: the first TUI joins, the request is accepted, a real native approval waits with no consent supplied, the busy TUI is never pushed another request, closing the TUI revokes its binding |
| `scripts/live-codex.mjs --resume-fork`, isolated 0.180.0 app-server, real TUIs | pass: join, request, correlated answer to the sending TUI, native `codex resume` and `codex fork` re-bind, closed TUIs leave |

Before the change the same steady check refuses at once: `Codex 0.180.0 is not admitted` (`ex1-before-fix`).

## Baseline and the running daemon

As for 0.178.0, the admission also saves the 0.180.0 surface to `<state>/codex-surface/0.180.0/`, so the watcher
compares the next release against 0.180.0, and lists 0.180.0 in `<state>/codex-admitted.json` with this document as
its evidence. The running daemon re-reads that file within about 2 s; the built-in entry applies once `dist/` is
rebuilt and the daemon restarts.
