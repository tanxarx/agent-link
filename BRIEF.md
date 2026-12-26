# Brief: Reversible setup and one way to reply
**Build**: b-20261226-reversible-setup-and-one-5352
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 4 of 7 of the public release plan: a stranger prepares agent-link with `agent-link setup`, removes it with `agent-link uninstall`
without losing settings or messages, and each agent that receives a request is told the one way to answer that works for it.

## Success examples
1. Given a home with Codex and Claude Code on PATH and no agent-link yet, when `agent-link setup` runs, then it prints what it checked and
   a plan before it changes anything, and applies the plan only after a yes (typed, or `--yes`); `--dry-run` applies nothing. What it leaves
   behind is: agent-link's state directory with `setup.json` (what it made), a link to the packaged instructions named `agent-link` in
   Claude's `skills` folder and in `~/.agents/skills`, the missing parent folders of these, and `config.json` with Grok off, unless that file
   exists or this state directory's mailbox shows that a Grok session has joined before. No file that was there changes, except by #7.
2. Given something that keeps agent-link from working (a state directory that is not private, a socket path that is too long, a
   `config.json` that is not JSON, neither agent on PATH), when setup runs, then it names it with what to do, exits with 1 and changes nothing.
3. Given a home with unrelated Codex configuration, a user's own `agent-link` skill or Codex entry, and stored messages, when setup runs
   twice, then from an upgraded or moved package, then `agent-link uninstall`, then the second run reports nothing to change; the upgrade
   changes only what setup had made and nobody changed since; uninstall previews, then removes only that, and names what it leaves because
   it changed. Every file that was there before setup has its earlier content, and the messages are still stored, unless `--delete-mailbox`
   was given, which deletes the mailbox.
4. Given an earlier install (a checkout whose LaunchAgent, zsh function, skill links and Codex entry use this state directory, or a running
   daemon of another install or with another Codex server than this setup means), when setup runs from the new package, then it names each with
   the install it belongs to and what to do, and changes none of them. While a LaunchAgent, or on Linux a systemd user
   unit, is installed that starts the daemon on this state directory, uninstall names it, its file and the commands that remove it, exits with 1
   and changes nothing.
5. Given `CODEX_HOME` or `CLAUDE_CONFIG_DIR`, when the daemon starts or setup runs, then the default Codex background socket, Claude's session
   list, Claude's instructions and the block of #7 are under those folders; paths set in agent-link's `config.json` still win. A relative
   `AGENT_LINK_SOCKET` means the folder of the command that reads it first: agent-link's tools reach the daemon from a program in another
   folder, `agent-link stop` stops it, and one whose full path is too long is refused with that reason (#54, #56).
6. Given a request, when it is delivered to Codex or Grok, then its text names only the MCP `reply` action as the way to answer; when it is
   delivered to Claude Code or Pi, only their native message to the sender, with the marker to start it with. Neither text shows endpoint ids or
   generations. The markers that agent-link accepts, its MCP tools and its owner API stay as they are.
7. Given `setup --codex-config`, when Codex has no agent-link entry, then the plan also adds one marked block to Codex's `config.toml`, after a
   backup in the state directory: the command, its argument and its environment, and no approval; the plan says that spawned workers then stop
   for approval. With `--approve-tools` as well, the block approves agent-link's own tools in advance, and the plan says what that allows. If
   Codex has an entry already, none is added. If the user's own `config.json` does not say which Codex server to use, setup explains that,
   exits with 1 and changes nothing. Uninstall takes the block out if it is unchanged, and leaves the rest of the file as it is.

## Constraints
- Setup and uninstall change or remove only what the manifest says agent-link wrote and what is still identical to that. Everything else is left
  alone and reported. The code that enforces this is in one small module.
- The limit accepted for step 3 holds here too: a program of the same user that changes a file within the instant between the last look
  and the change is not excluded.
- Never: overwrite a user's file, add a second TOML entry, approve tools unless `--approve-tools` was typed, make Claude accept messages, or call `launchctl`.
- The owner's home, daemon, LaunchAgents and configuration are never written or restarted; tests use homes under the worktree and fail on a write
  outside them. No live model turns.
- Works on macOS and Ubuntu.
- Authorized: push `build/rel-4-setup` and open its pull request (the owner's standing rule for build branches).

## Exclusions
- `doctor`, `status` changes, `logs`, `restart`, `test` (step 5), the README rewrite, the Codex keeper, version compatibility, Linux workers.
- Whether spawned workers work: this step only offers the entry that they need.

## Open assumptions
- An existing agent-link link or Codex entry that setup did not make is never taken over, also when it already points to this package.
- uninstall leaves the state directory with the messages, logs and whatever the user put there.

## Decisions
- none

## Working notes
- The previous brief (`b-20261226-one-launcher-for-linked-af17`, step 3) has the outcome `incomplete` and was closed by the owner's cap. It was
  archived unchanged with the step in `CLAUDE.md`, on the orchestrating session's direction, because `build-lane start --archive-open` refuses a
  git-ignored archive folder. It is also in git at `6ecc94c`.
- Design: `src/owned.ts` (manifest + the only code that creates, replaces or removes), `src/setup.ts` (checks, plan, apply), `src/found.ts`
  (what another install left), `src/uninstall.ts`. `readManifest(stateDir)` is for step 5; shape in `docs/setup.md`.
- Seam with step 5: the two lines in `src/paths.ts` byte for byte; the `toolSocket` line stays untouched (a change there conflicts), so the
  setting is made absolute above it. New commands are own `else if` branches; help lines are printed after the chain.
- Checked with the real Codex 0.180 in an isolated home: it reads a linked skill in `~/.agents/skills`, whatever `CODEX_HOME` says.
- PR #55 is merged (`8a54cb4`), and `main` holds nothing that this branch lacks: the pull request targets `main`, without a merge first.
- Found with the real Codex: `codex mcp add` puts a new table before a comment at the end of the file, so the block has no closing line; and a
  lone `[mcp_servers.agent-link.tools.…]` table keeps Codex from starting, so the block stays when a setting for the entry stands beside it.
- Done: paths and homes, setup, uninstall, the manifest, request texts, instructions, README, `docs/setup.md`, packed test. Each example has its
  `exN` check. Next: `build-review`, repairs, Finish, push, pull request, CI and the connector.
