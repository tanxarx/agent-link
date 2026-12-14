# Brief: Codex panes report their own session id
**Build**: b-20261214-codex-panes-report-their-7b3e
**Format**: 1
**Started**: 2026-12-14 · **Owner's words**: "Codex panes report their own session id to Paradev (peer request from the "Paradev session resumption after restart" session): the generated launcher starts the shared app-server without the pane's identity and reports the thread id from the pane itself, so Codex panes resume after a crash or restart." (relayed by that session for Tanuj: in Paradev, Codex hooks run inside the shared `codex app-server`, which inherited the first pane's SUPERSET_TERMINAL_ID, so every Codex session's SessionStart/Stop/SessionEnd lands on that pane and most Codex bindings have no resumable id)
**Intent revision**: 1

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

## Constraints
- Do not kill or restart the running Codex app-server (pid 8142), the agent-link daemon or any Codex TUI: the owner's live sessions use them. Live checks only read.
- agent-link never edits user config (`~/.zshrc`, `~/.codex`, Paradev's hooks or wrapper). Do not overwrite `.build/install/validated/agent-link-codex.zsh`.
- Work in this worktree: the main checkout holds another session's uncommitted edits and its `dist/` is the live install, so neither is touched.
- The reporter stays cheap: no per-poll process spawns of `agent-link list` (0.26 s CPU each); event-driven or in-process work only.
- No permission, approval or sandbox option is added to or removed from any Codex call.

## Exclusions
- Forwarding agent-link idle/busy activity as Start/Stop events: proposed in the report, not built.
- Restarting the existing app-server so it drops the first pane's identity: owner action after switching launchers.
- Any change to Paradev (notify.sh, its codex wrapper, host).
- Pushing or opening a PR: not asked for.

## Open assumptions
- Paradev's host binds the `session_id` of a SessionStart sent by notify.sh outside a Codex hook (no `launchId`) as the pane's resumable id, as the requesting session states. Not verifiable here without a new Paradev pane.
- The forwarded call sets `SUPERSET_HOOK_HARNESS=codex`, exactly as the native Codex hook config does, so notify.sh applies its usual agent checks.
- `PARADEV_TERMINAL_ID`/`PARADEV_HOME_DIR` count as the pane identity when the SUPERSET_ ones are unset, as notify.sh itself does.
- A Codex process already running under this shell when the launcher starts (a suspended job) is not this launch's: its endpoints are excluded.

## Decisions
- none

## Working notes
- Pre-existing work, never stage: the main checkout's uncommitted `docs/spawn.md`, `skills/agent-link/SKILL.md`, `src/router.ts`, `src/workers.ts`, `test/router.test.mjs`, `test/spawn.test.mjs`, `docs/suggestions/claude-subagent-codex.md` (another session's, 2026-12-13). This worktree (`.claude/worktrees/codex-pane-session`, branch `build/codex-pane-session` from 247fc42) does not carry them.
- Facts found: the Codex proxy unbinds (endpoint leaves) and joins a new endpoint when a tunnel's thread changes; the pid is filled in after join by an lsof lookup (`endpoint.changed`). Endpoint rows changing emit `endpoint.*` events on the owner `subscribe` stream. Paradev's wrapper runs the real binary as a child and, with pane identity, reports SessionEnd when even `codex app-server daemon start` exits; dropping the identity for that call also stops that.
- Worktree moved (2026-12-14) from `.claude/worktrees/codex-pane-session` to `.build/w` (git-ignored in the main checkout): from the longer path, other test files' unix sockets under `<checkout>/.build/runtime/…` exceeded macOS's 104-byte limit (111) and `npm test` hung; from `.build/w` they fit. Not caused by this change.
- Deliverable launchers in `/Users/tanujsharma/Projects/agent-link/.build/install/paradev-pane-session-20261214/`: `agent-link-codex.zsh` (rendered for the main checkout's `dist/`; its reporter needs `dist/pane-session.js` there, i.e. this branch merged and `npm run build` in main; until then it warns and only the identity-free daemon start applies) and `agent-link-codex.trial.zsh` (identical except `session=` points at this worktree's built reporter, so it works now; `ensure` still runs from main's dist, so no daemon is ever started from the worktree). Review F1: building main's `dist/` is outside this build's constraints, hence the trial file.
- Plan: `src/pane-session.ts` (dist/pane-session.js): subscribe to the owner socket, on start and on each Codex endpoint event read `endpoints`, match by pid ancestry (`ps -axo pid=,ppid=`, cached per endpoint), run notify.sh on a new id, exit when the shell is gone or on SIGTERM. Launcher: Paradev mode = terminal id + executable notify.sh; `env -u` for daemon start; start the reporter `&!` with output to /dev/null; `always` block kills it after Codex returns.
