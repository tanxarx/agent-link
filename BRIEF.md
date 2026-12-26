# Brief: Reversible setup and one way to reply
**Build**: b-20261226-reversible-setup-and-one-5352
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 2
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
   (superseded by #8, 2026-12-26: the owner accepted that a unit which only refers to agent-link's daemon stops uninstall too, "accept")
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
8. Given an earlier install (a checkout whose LaunchAgent, zsh function, skill links and Codex entry use this state directory, or a running
   daemon of another install or with another Codex server than this setup means), when setup runs from the new package, then it names each with
   the install it belongs to and what to do, and changes none of them. While a LaunchAgent, or on Linux a systemd user unit, is installed that starts
   the daemon on this state directory, or that names agent-link or its daemon and is not in the plain form that agent-link writes, uninstall names it, its
   file and the commands that remove it, exits with 1 and changes nothing, also if it never starts the daemon, like a job that only copies
   `daemon.js`. (replaces #4, 2026-12-26)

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
- Authorized: push and open that pull request with narrow review findings open, each filed as a GitHub issue and listed there; real breaks are fixed
  first, and this is the last round ("1, accept cap").

## Exclusions
- `doctor`, `status` changes, `logs`, `restart`, `test` (step 5), the README rewrite, the Codex keeper, version compatibility, Linux workers.
- Whether spawned workers work: this step only offers the entry that they need.

## Open assumptions
- An existing agent-link link or Codex entry that setup did not make is never taken over, also when it already points to this package.
- uninstall leaves the state directory with the messages, logs and whatever the user put there.

## Decisions
- D1 (2026-12-26, rev 2): owner, "1, accept cap", passed on by the orchestrating session. "1", simplify: uninstall rules a service out only in the plain form
  that agent-link writes (a direct command, one literal state directory, no HOME of its own); anything else that names the daemon stops it, and it
  says which and why; the shell reader goes; only the copies that the plan listed are deleted, and an unreadable one counts as changed; the tests' guard
  follows links. The cost he was told: a hand-edited LaunchAgent or unit has to be removed by its owner first. `--delete-mailbox` stays.
- D2 (2026-12-26, rev 2): owner, "accept": a job that only refers to the daemon stops uninstall (F19). #8 replaces #4: all of #4, with this added.
- D3 (2026-12-26, rev 2): owner, "cap": see the authorization under Constraints.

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
  `exN` check.
- Stopped once with the repair budget spent and F4, F10, F15-F18 open. Resumed 2026-12-26 with one more repair budget, on the orchestrating
  session's direction (its rule: one extension per step; a second spent budget goes to the owner). These are not the owner's words. Blocking
  findings are fixed, not filed. If this budget is spent with blockers open: stop, push nothing, report.
- Direction for F15-F17: decide by what a unit refers to, one small function per service manager with a table of cases as its test, and "cannot
  tell" counts as "would restart" for a unit that mentions agent-link (`src/services.ts`). F4, F10: one comparison for the preview, for the last look under
  the daemon's lock and for the final report. F18: no limit. Also: no test may use Claude's shared socket folder in /tmp (`test/sockets.cjs`).
- Incident, found by `test/sockets.cjs` and ended by it: with `CODEX_HOME` set in the builder's shell, `87e1eda` made one worker test's daemon use the owner's
  real Codex background server. Four full runs (15:49, 15:56, 16:12 and 16:23 on 2026-12-26) each opened one real session there with one model turn
  ("READY", about 21,000 tokens, no tool used). They are in `~/.codex/sessions/2026/12/26` with a working folder under `.build/runtime/sp-…`; nothing was
  deleted. Tests now drop such settings, and refuse any connection to or write in the real agents' folders.
- Stopped again 2026-12-26: the one extra round (one repair, one verification) is spent with F4 and F19-F24 open. Not pushed. This goes to the owner.
  Proposal, which removes code instead of adding cases: (1) uninstall deletes only the copies that its plan listed, and one that cannot be read counts as
  changed (F4, F24); (2) a service is ruled out only in the plain form that agent-link generates (a direct command, one literal state directory, no HOME of
  its own); anything else that names the daemon is "cannot tell", so the shell parser goes (F21, F22); the last systemd setting counts (F20);
  (3) the guard resolves links as `test/guard.mjs` does (F23). F19 is the direction for F15-F17 taken literally (a job that only copies the daemon's file refers to it):
  the owner accepts it, or example 4 has to say so.
- Resumed on D1-D3, last round. Stages: services, copies, guard, checks, full review, sort its findings, Finish, push, pull request, CI, connector.
  Done: services (`src/services.ts`), copies, guard (`test/real.cjs`, `test/codex-home.mjs`). `ex8` replaces `ex4`. All checks pass and are current. During that full run no session file with a working folder in this
  worktree appeared under `~/.codex/sessions` (read only). Then the full review: 12 findings.
- Sorted by the orchestrating session's test (a real break: normal use, ordinary paths and settings, files that agent-link writes, nothing timed).
  Real, fixed: F5 (every uninstall after `--codex-config` deleted setup's copies of `config.toml` without listing them; D1 says that the plan lists them).
  Narrow, filed: F1 (a character reference such as `&#97;` typed into the job by hand; agent-link writes none), F2 (a job in Apple's binary form whose file name
  is not its label), F3 (a `setup.lock` that something else made), F4 (a note typed into `setup.json`), F6 (a link changed back within the removal), F7 (an own
  `codex.backend` that is too long; the launcher refuses it by name), F8 (`AGENT_LINK_SOCKET` in a folder others can read; the daemon refuses it by name), F9 (`mcp_servers`
  written as dotted keys; refused with what to do), F10 (an entry of the user's and no server choice: nothing is added and it says so; which sentence of #7 comes first is
  open), F11 and F12 (gaps of the tests' guards; no user meets them, and no run touched a real folder). No narrow one loses anything with files that agent-link wrote.
  A systemd unit that sets the state directory twice is "not plain", as the orchestrating session listed it; so "the last setting counts" has no case left.

## Earlier finish: incomplete (2026-12-26)
**Outcome**: incomplete
**Candidate**: affc933498fe
**Intent**: 03783856f8f6 (revision 1)
**Run**: `agent-link setup --dry-run`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A new home: checks, plan, yes, and only what it names | pass | `ex1` |
| 2 | What keeps agent-link from working is named, nothing changes | pass | `ex2` |
| 3 | Twice, upgrade, uninstall: only unchanged additions go | check passes; F4 and F10 open | `ex3`, `package` |
| 4 | An earlier install is named and left; a service stops uninstall | check passes; F15, F16 and F17 open | `ex4` |
| 5 | CODEX_HOME, CLAUDE_CONFIG_DIR, relative socket setting | pass | `ex5` |
| 6 | One way to answer per recipient | pass | `ex6` |
| 7 | `--codex-config` and `--approve-tools` | check passes; F18 open | `ex7`, which includes the real Codex 0.180.0 |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| package | pass | 0 | 2026-12-26T10:56:30Z | 15 | 4 | current | `npm run test:package` |
| build | pass | 0 | 2026-12-26T11:01:12Z | 1 | 2 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T10:52:47Z | 6 | 3 | current | `node --test --test-name-pattern=\^setup:\ a\ new\ home\\|\^setup:\ the\ question\\|\^setup:\ Grok\ is\\|\^setup:\ two\ agents\\|\^setup\ and\ uninstall\ do\ only test/setup.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T10:52:53Z | 4 | 3 | current | `node --test --test-name-pattern=\^setup:\ what\ would\ keep\\|\^setup:\ with\ one\ agent test/setup.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T10:52:57Z | 7 | 3 | current | `node --test --test-name-pattern=\^setup\ twice\\|\^uninstall:\ \\|\^the\ manifest\\|\^setup:\ one\ at\ a\ time\\|\^setup\ and\ uninstall\ do\ only\\|\^the\ write\ guard test/setup.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T10:53:04Z | 4 | 3 | current | `node --test --test-name-pattern=\^setup\ from\ a\ new\ package\\|\^setup:\ a\ checkout\ install test/setup.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T10:53:08Z | 3 | 3 | current | `bash -c node\ --test\ --test-name-pattern=\'#54\\|its\ defaults\'\ test/launch.test.mjs\ \&\&\ node\ --test\ --test-name-pattern=\'follow\ CODEX_HOME\'\ test/setup.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T10:53:12Z | 12 | 3 | current | `node --test test/router.test.mjs test/owner-api.test.mjs test/mcp.test.mjs test/stubs.test.mjs test/messaging.test.mjs` |
| ex7 | pass | 0 | 2026-12-26T10:53:23Z | 14 | 3 | current | `bash -c node\ --test\ --test-name-pattern=\"codex-config\"\ test/setup.test.mjs\ \&\&\ PATH=\"\$HOME/.local/bin:\$PATH\"\ node\ scripts/check-codex-entry.mjs` |
| tests | pass | 0 | 2026-12-26T10:53:37Z | 172 | 3 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |

Source: .build/builds/b-20261226-reversible-setup-and-one-5352/checks.log — 10 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: affc933498fe.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/su/build-lane/builds/b-20261226-reversible-setup-and-one-5352/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/setup.test.mjs` (new): setup and uninstall as programs, each on a home of its own, with stand-ins for Codex, Claude, launchctl, systemctl and npm.
- `test/guard.mjs`, `test/setup-home.mjs` (new): every write outside the test's folder is refused and fails the test.
- `test/toml.test.mjs` (new): the TOML reader. `scripts/check-codex-entry.mjs` (new): the entry with the real Codex, no model turn.
- `test/launch.test.mjs`, `test/router.test.mjs`, `test/readme.test.mjs`, `test/packed.mjs`: extended for the homes and the relative socket (#54, #56), the
  request texts, the README's new steps, and both commands from the packed install.

### Intent changes since the brief
none

### Limitations
- Open findings, all blocking by the review's rule, none seen with ordinary paths and nothing else writing at the same moment:
  - F4 (broken-example): a changed copy of `config.toml` that is changed back while uninstall takes the daemon's lock is deleted although the preview said that it stays.
  - F10 (broken-example): a copy that is changed in that same moment stays without being named.
  - F15 (broken-example): a service that runs `agent-linkd` behind another program such as `nice` is not recognised, so uninstall goes on.
  - F16 (regression): a LaunchAgent for another state directory whose path has a `%` counts as this one, so uninstall refuses.
  - F17 (broken-example): a systemd unit with an unquoted `&` in the state directory is not recognised, so uninstall goes on.
  - F18 (broken-example): `--codex-config` refuses a configuration with a bare key of more than 1,000 characters.
- Not tried: setup by a person with the real Claude Code; that Claude Code reads its session list and skills under `CLAUDE_CONFIG_DIR` (from its documentation); Linux (CI has not run).
- Someone who runs `agent-link codex` without setup keeps Grok discovery on, as today.

### Review
**Open blockers**: 6: broken-example F4, F10, F15, F17, F18; regression F16; boundary none
**Non-blocking limitations**: 1: the reviewer read and probed the code in memory and did not run the suite itself
Review: BLOCK — 11 blocking finding(s) (codex, base 047d9a4)
Review verify: BLOCK — 8 unresolved (5 not fixed, 3 new from the fixes; ids: F1, F4, F8, F10, F11, F12, F13, F14; latest fixes a32fd71..6c6c6c8)
Review verify: BLOCK — 6 unresolved (2 not fixed, 4 new from the fixes; ids: F4, F10, F15, F16, F17, F18; latest fixes 6c6c6c8..4fd134d)
Fixed: F1, F8, F9, F13 (a TOML reader decides), F2 (what is on disk counts), F3, F14 (services), F5, F6, F7 (refused before a change), F11 (test guard), F12 (exact undo).

## Earlier finish: incomplete (2026-12-26, second stop)
**Outcome**: incomplete
**Candidate**: a3f841a4fda0
**Intent**: 03783856f8f6 (revision 1)
**Run**: `agent-link setup --dry-run`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A new home: checks, plan, yes, and only what it names | pass | `ex1` |
| 2 | What keeps agent-link from working is named, nothing changes | pass | `ex2` |
| 3 | Twice, upgrade, uninstall: only unchanged additions go | check passes; F4 and F24 open | `ex3`, `package` |
| 4 | An earlier install is named and left; a service stops uninstall | check passes; F19, F20, F21 and F22 open | `ex4` |
| 5 | CODEX_HOME, CLAUDE_CONFIG_DIR, relative socket setting | pass | `ex5` |
| 6 | One way to answer per recipient | pass | `ex6` |
| 7 | `--codex-config` and `--approve-tools` | pass | `ex7`, which includes the real Codex 0.180.0 |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| package | pass | 0 | 2026-12-26T11:22:06Z | 12 | 5 | current | `npm run test:package` |
| build | pass | 0 | 2026-12-26T11:26:22Z | 1 | 3 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T11:18:36Z | 5 | 4 | current | `node --test --test-name-pattern=\^setup:\ a\ new\ home\\|\^setup:\ the\ question\\|\^setup:\ Grok\ is\\|\^setup:\ two\ agents\\|\^setup\ and\ uninstall\ do\ only test/setup.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T11:18:41Z | 4 | 4 | current | `node --test --test-name-pattern=\^setup:\ what\ would\ keep\\|\^setup:\ with\ one\ agent test/setup.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T11:18:45Z | 8 | 4 | current | `node --test --test-name-pattern=\^setup\ twice\\|\^uninstall:\ \\|\^the\ manifest\\|\^setup:\ one\ at\ a\ time\\|\^setup\ and\ uninstall\ do\ only\\|\^the\ write\ guard test/setup.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T11:18:53Z | 3 | 4 | current | `node --test --test-name-pattern=\^setup\ from\ a\ new\ package\\|\^setup:\ a\ checkout\ install\\|\^uninstall:\ --delete\\|\^launchd\\|\^systemd\\|\^shell\ words test/setup.test.mjs test/services.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T11:18:56Z | 3 | 4 | current | `bash -c node\ --test\ --test-name-pattern=\'#54\\|its\ defaults\'\ test/launch.test.mjs\ \&\&\ node\ --test\ --test-name-pattern=\'follow\ CODEX_HOME\'\ test/setup.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T11:18:59Z | 11 | 4 | current | `node --test test/router.test.mjs test/owner-api.test.mjs test/mcp.test.mjs test/stubs.test.mjs test/messaging.test.mjs` |
| ex7 | pass | 0 | 2026-12-26T11:19:10Z | 15 | 4 | current | `bash -c node\ --test\ --test-name-pattern=\"codex-config\"\ test/setup.test.mjs\ \&\&\ PATH=\"\$HOME/.local/bin:\$PATH\"\ node\ scripts/check-codex-entry.mjs` |
| tests | pass | 0 | 2026-12-26T11:19:26Z | 160 | 4 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |

Source: .build/builds/b-20261226-reversible-setup-and-one-5352/checks.log — 10 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: a3f841a4fda0.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/su/build-lane/builds/b-20261226-reversible-setup-and-one-5352/output/<name>.log (outside the working tree, never committed).

### Tests
- As in the earlier finish, and: `test/services.test.mjs` (new), a table per service manager; `test/sockets.cjs` (new), which every test file loads first, with
  its own test in `test/ci.test.mjs`; the reviewer's exact cases for F4, F10 and F15-F18 in `test/setup.test.mjs`, `test/services.test.mjs` and `test/toml.test.mjs`.

### Intent changes since the brief
none

### Limitations
- Open findings:
  - F4 (broken-example): a changed copy of `config.toml` that is changed back during the removal itself, or one that was missing and comes back while uninstall takes the lock, is deleted without having been named.
  - F19 (regression): a LaunchAgent that only copies agent-link's `daemon.js` stops uninstall.
  - F20 (regression): a systemd unit that sets the state directory twice counts for both, so uninstall can refuse for the one that is not used.
  - F21 (broken-example): a LaunchAgent that sets its own HOME and uses `$HOME` in a shell command is read with the wrong state directory, so uninstall goes on.
  - F22 (broken-example): a state directory named in a shell comment of a LaunchAgent is taken for the real one, so uninstall goes on.
  - F23 (boundary): the tests' guard does not see a connection to Claude's shared folder through a symbolic link.
  - F24 (regression): a copy of `config.toml` that cannot be read stops uninstall with an error.
- The incident with the owner's real Codex server (Working notes): four sessions, one model turn each.
- Not tried: setup by a person with the real Claude Code; that Claude Code reads its session list and skills under `CLAUDE_CONFIG_DIR`; Linux (CI has not run).

### Review
**Open blockers**: 7: broken-example F4, F21, F22; regression F19, F20, F24; boundary F23
**Non-blocking limitations**: 1: the reviewer read and probed the code in memory and did not run the suite itself
Review verify: BLOCK — 7 unresolved (1 not fixed, 6 new from the fixes; 3 broken-example, 3 regression, 1 boundary; ids: F4, F19, F20, F21, F22, F23, F24; latest fixes 4fd134d..2561962)
Fixed in this round: F10, F15, F16, F17, F18.

## Earlier finish: incomplete (2026-12-26, before the fix of #66)
**Outcome**: incomplete
**Candidate**: 67f4e0ed6494
**Intent**: 7c08ff488f93 (revision 2)
**Run**: `agent-link setup --dry-run`

By the lane's rule the outcome is `incomplete`, because the reviewer counts 11 findings as blocking. By the owner's cap ("1, accept cap") they are filed as
issues and the pull request is opened with them listed.

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A new home: checks, plan, yes, and only what it names | pass | `ex1` |
| 2 | What keeps agent-link from working is named, nothing changes | check passes; F7 #71, F8 #72 open | `ex2` |
| 3 | Twice, upgrade, uninstall: only unchanged additions go | check passes; F6 #70 open | `ex3`, `package` |
| 4 | An earlier install is named and left | superseded → #8 | owner, 2026-12-26 |
| 5 | CODEX_HOME, CLAUDE_CONFIG_DIR, relative socket setting | pass | `ex5` |
| 6 | One way to answer per recipient | pass | `ex6` |
| 7 | `--codex-config` and `--approve-tools` | check passes; F9 #73, F10 #74 open | `ex7`, which includes the real Codex 0.180.0 |
| 8 | #4, and any unit that is not plain stops uninstall | check passes; F1 #66, F2 #67 open | `ex8` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| package | pass | 0 | 2026-12-26T11:48:16Z | 17 | 7 | current | `npm run test:package` |
| build | pass | 0 | 2026-12-26T11:50:30Z | 3 | 4 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T11:44:25Z | 8 | 6 | current | `node --test --test-name-pattern=\^setup:\ a\ new\ home\\|\^setup:\ the\ question\\|\^setup:\ Grok\ is\\|\^setup:\ two\ agents\\|\^setup\ and\ uninstall\ do\ only test/setup.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T11:44:33Z | 5 | 6 | current | `node --test --test-name-pattern=\^setup:\ what\ would\ keep\\|\^setup:\ with\ one\ agent test/setup.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T11:44:38Z | 11 | 6 | current | `node --test --test-name-pattern=\^setup\ twice\\|\^uninstall:\ \\|\^the\ manifest\\|\^setup:\ one\ at\ a\ time\\|\^setup\ and\ uninstall\ do\ only\\|\^the\ write\ guard test/setup.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T11:18:53Z | 3 | 4 | STALE a3f841a4fda0 | `node --test --test-name-pattern=\^setup\ from\ a\ new\ package\\|\^setup:\ a\ checkout\ install\\|\^uninstall:\ --delete\\|\^launchd\\|\^systemd\\|\^shell\ words test/setup.test.mjs test/services.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T11:44:53Z | 5 | 6 | current | `bash -c node\ --test\ --test-name-pattern=\'#54\\|its\ defaults\'\ test/launch.test.mjs\ \&\&\ node\ --test\ --test-name-pattern=\'follow\ CODEX_HOME\'\ test/setup.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T11:44:57Z | 11 | 6 | current | `node --test test/router.test.mjs test/owner-api.test.mjs test/mcp.test.mjs test/stubs.test.mjs test/messaging.test.mjs` |
| ex7 | pass | 0 | 2026-12-26T11:45:08Z | 18 | 6 | current | `bash -c node\ --test\ --test-name-pattern=\"codex-config\"\ test/setup.test.mjs\ \&\&\ PATH=\"\$HOME/.local/bin:\$PATH\"\ node\ scripts/check-codex-entry.mjs` |
| tests | pass | 0 | 2026-12-26T11:45:27Z | 169 | 6 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| ex8 | pass | 0 | 2026-12-26T11:44:49Z | 3 | 2 | current | `node --test --test-name-pattern=\^setup\ from\ a\ new\ package\\|\^setup:\ a\ checkout\ install\\|\^uninstall:\ --delete\\|\^launchd\\|\^systemd test/setup.test.mjs test/services.test.mjs` |

Source: .build/builds/b-20261226-reversible-setup-and-one-5352/checks.log — 11 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: 67f4e0ed6494.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/su/build-lane/builds/b-20261226-reversible-setup-and-one-5352/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/setup.test.mjs` (new): both commands as programs on homes of their own, with stand-ins for Codex, Claude, launchctl, systemctl and npm. `test/services.test.mjs`,
  `test/toml.test.mjs` (new): the forms of a service, the reading of `config.toml`. `scripts/check-codex-entry.mjs` (new): the entry with the real Codex, no model turn.
- `test/guard.mjs`, `test/sockets.cjs`, `test/codex-home.mjs` (new): no test writes outside its folder or reaches a real Codex or Claude folder; `test/ci.test.mjs` checks that they are loaded.
- `test/launch.test.mjs`, `test/router.test.mjs`, `test/readme.test.mjs`, `test/packed.mjs`: extended for the homes and the relative socket (#54, #56), the request texts, the
  README's new steps, and both commands from the packed install.

### Intent changes since the brief
D1, D2, D3 (see Decisions): the owner's "1, accept cap". #8 replaces #4.

### Limitations
- Open, by the owner's cap, each with an issue: F1 #66, F2 #67, F3 #68, F4 #69, F6 #70, F7 #71, F8 #72, F9 #73, F10 #74, F11 #75, F12 #76. F1 can delete messages, but only for a LaunchAgent that somebody edited by hand with a numeric character reference in its path.
- The incident with the owner's real Codex server (Working notes): four sessions, one model turn each. No such session has appeared since.
- A hand-edited service has to be removed by its owner before uninstall goes on, also one that never starts the daemon.
- Not tried: setup by a person with the real Claude Code; that Claude Code reads its session list and skills under `CLAUDE_CONFIG_DIR`.

### Review
**Open blockers**: 11, filed as issues: broken-example F1, F2, F6, F7, F8, F9, F10; boundary F3, F4, F11, F12; regression none
**Non-blocking limitations**: 1: the reviewer read and probed the code in memory and did not run the suite itself
Review: BLOCK — 12 blocking finding(s) (codex, base 047d9a4)
Review verify: BLOCK — 11 unresolved (11 not fixed, 0 new from the fixes; 7 broken-example, 0 regression, 4 boundary; ids: F1, F2, F3, F4, F6, F7, F8, F9, F10, F11, F12; latest fixes e408ae8..e513df2)
F5 is fixed: the plan of uninstall lists the copies of `config.toml` that it deletes. The full review was due because the intent changed; the earlier rounds are in the earlier finishes.

## Finish
**Outcome**: incomplete
**Candidate**: 2e376982892e
**Intent**: 7c08ff488f93 (revision 2)
**Run**: `agent-link setup --dry-run`

By the lane's rule the outcome is `incomplete`, because ten findings of the review that count as blocking stay open. By the owner's cap ("1, accept cap") they are filed as
issues and the pull request is opened with them listed. F1 (#66) was filed too and is fixed since, on the orchestrating session's direction and after the
Codex connector had raised it: any reference but the five that agent-link writes makes a LaunchAgent "not plain".

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | A new home: checks, plan, yes, and only what it names | pass | `ex1` |
| 2 | What keeps agent-link from working is named, nothing changes | check passes; F7 #71, F8 #72 open | `ex2` |
| 3 | Twice, upgrade, uninstall: only unchanged additions go | check passes; F6 #70 open | `ex3`, `package` |
| 4 | An earlier install is named and left | superseded → #8 | owner, 2026-12-26 |
| 5 | CODEX_HOME, CLAUDE_CONFIG_DIR, relative socket setting | pass | `ex5` |
| 6 | One way to answer per recipient | pass | `ex6` |
| 7 | `--codex-config` and `--approve-tools` | check passes; F9 #73, F10 #74 open | `ex7`, which includes the real Codex 0.180.0 |
| 8 | #4, and any unit that is not plain stops uninstall | check passes; F2 #67 open | `ex8` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| package | pass | 0 | 2026-12-26T12:02:20Z | 16 | 8 | current | `npm run test:package` |
| build | pass | 0 | 2026-12-26T12:12:34Z | 2 | 5 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T11:58:00Z | 6 | 7 | current | `node --test --test-name-pattern=\^setup:\ a\ new\ home\\|\^setup:\ the\ question\\|\^setup:\ Grok\ is\\|\^setup:\ two\ agents\\|\^setup\ and\ uninstall\ do\ only test/setup.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T11:58:06Z | 4 | 7 | current | `node --test --test-name-pattern=\^setup:\ what\ would\ keep\\|\^setup:\ with\ one\ agent test/setup.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T11:58:10Z | 9 | 7 | current | `node --test --test-name-pattern=\^setup\ twice\\|\^uninstall:\ \\|\^the\ manifest\\|\^setup:\ one\ at\ a\ time\\|\^setup\ and\ uninstall\ do\ only\\|\^the\ write\ guard test/setup.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T11:18:53Z | 3 | 4 | STALE a3f841a4fda0 | `node --test --test-name-pattern=\^setup\ from\ a\ new\ package\\|\^setup:\ a\ checkout\ install\\|\^uninstall:\ --delete\\|\^launchd\\|\^systemd\\|\^shell\ words test/setup.test.mjs test/services.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T11:58:22Z | 3 | 7 | current | `bash -c node\ --test\ --test-name-pattern=\'#54\\|its\ defaults\'\ test/launch.test.mjs\ \&\&\ node\ --test\ --test-name-pattern=\'follow\ CODEX_HOME\'\ test/setup.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T11:58:25Z | 11 | 7 | current | `node --test test/router.test.mjs test/owner-api.test.mjs test/mcp.test.mjs test/stubs.test.mjs test/messaging.test.mjs` |
| ex7 | pass | 0 | 2026-12-26T11:58:36Z | 15 | 7 | current | `bash -c node\ --test\ --test-name-pattern=\"codex-config\"\ test/setup.test.mjs\ \&\&\ PATH=\"\$HOME/.local/bin:\$PATH\"\ node\ scripts/check-codex-entry.mjs` |
| tests | pass | 0 | 2026-12-26T12:09:34Z | 162 | 9 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| ex8 | pass | 0 | 2026-12-26T11:58:19Z | 3 | 3 | current | `node --test --test-name-pattern=\^setup\ from\ a\ new\ package\\|\^setup:\ a\ checkout\ install\\|\^uninstall:\ --delete\\|\^launchd\\|\^systemd test/setup.test.mjs test/services.test.mjs` |
| repro66 | FAIL | 1 | 2026-12-26T11:57:52Z | 1 | 1 | STALE a79bcdcaffed | `node --test --test-name-pattern=\^uninstall:\ --delete\\|\^launchd test/setup.test.mjs test/services.test.mjs` |

Source: .build/builds/b-20261226-reversible-setup-and-one-5352/checks.log — 12 check name(s) ran, 0 listed but not run, 2 stale. Current candidate: 2e376982892e.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/su/build-lane/builds/b-20261226-reversible-setup-and-one-5352/output/<name>.log (outside the working tree, never committed).

### Tests
- `test/setup.test.mjs` (new): both commands as programs on homes of their own, with stand-ins for Codex, Claude, launchctl, systemctl and npm. `test/services.test.mjs`,
  `test/toml.test.mjs` (new): the forms of a service, the reading of `config.toml`. `scripts/check-codex-entry.mjs` (new): the entry with the real Codex, no model turn.
- `test/guard.mjs`, `test/sockets.cjs`, `test/codex-home.mjs` (new): no test writes outside its folder or reaches a real Codex or Claude folder; `test/ci.test.mjs` checks that they are loaded.
- `test/launch.test.mjs`, `test/router.test.mjs`, `test/readme.test.mjs`, `test/packed.mjs`: extended for the homes and the relative socket (#54, #56), the request texts, the
  README's new steps, and both commands from the packed install.

### Intent changes since the brief
D1, D2, D3 (see Decisions): the owner's "1, accept cap". #8 replaces #4.

### Limitations
- Open, by the owner's cap, each with an issue: F2 #67, F3 #68, F4 #69, F6 #70, F7 #71, F8 #72, F9 #73, F10 #74, F11 #75, F12 #76. None of them can delete messages.
- The incident with the owner's real Codex server (Working notes): four sessions, one model turn each. No such session has appeared since.
- A hand-edited service has to be removed by its owner before uninstall goes on, also one that never starts the daemon.
- Not tried: setup by a person with the real Claude Code; that Claude Code reads its session list and skills under `CLAUDE_CONFIG_DIR`.

### Review
**Open blockers**: 10, filed as issues: broken-example F2, F6, F7, F8, F9, F10; boundary F3, F4, F11, F12; regression none
**Non-blocking limitations**: 1: the reviewer read and probed the code in memory and did not run the suite itself
Review: BLOCK — 12 blocking finding(s) (codex, base 047d9a4)
Review verify: BLOCK — 11 unresolved (11 not fixed, 0 new from the fixes; 7 broken-example, 0 regression, 4 boundary; ids: F1, F2, F3, F4, F6, F7, F8, F9, F10, F11, F12; latest fixes e408ae8..e513df2)
F5 is fixed: the plan of uninstall lists the copies of `config.toml` that it deletes. The full review was due because the intent changed; the earlier rounds are in the earlier finishes.
F1 is fixed after that verification, with a test that fails without it (`repro66`). The reviewer has not seen this fix; the connector reads it on the pull request.
Two runs of the whole suite before the last one failed in `spawn robust: the daemon goes away after the join` (one also in a keeper test) while another program
used about eight cores; both tests pass alone, and the whole suite passed once that was over.
