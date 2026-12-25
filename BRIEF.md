# Brief: Source install for a stranger
**Build**: b-20261225-source-install-for-a-str-e6cd
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things. Have a license which says people can use it, kind of giving them a free product."
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 1 of 7 of the public release plan: another Mac user can follow today's source instructions with plain Terminal, a
different checkout location, no Superset and no other agent installed, and both agents' instructions work there too.

## Success examples
1. Given an empty home folder, a checkout in another folder (with a space in its name), a plain interactive zsh, and no
   Superset, tmux, launchd job, Grok or Pi, when the README's first-setup commands run in order as written, then the
   launcher starts the daemon itself on the default `~/.local/state/agent-link`, Codex opens through that daemon's proxy
   in the user's project folder, and `status`, `list` and `candidates` answer from the checkout.
2. Given the README's configuration examples, when a daemon reads them, then Claude discovery and Codex stay on, Grok is
   off, and no example contains a placeholder socket. The state directory override appears only as an advanced option.
3. Given the README's one-shell launcher example, when it is followed, then `codex` is redefined in that shell only, the
   original stays reachable, and the text says so. A reader can tell that only the Codex MCP configuration and the
   launcher are required, and that a foreground daemon, launchd and Superset are optional.   (verify: inspect)
4. Given the README's Claude-first request, when agent-link receives that text, then it is stored as a request that is owed
   a reply, while the same text without its `[agent-link request]` prefix is only a notification.
5. Given the agent-link skill on a computer with any checkout location and state path and no other skill, when an agent
   follows it, then it finds the CLI (linked skill, or a copied skill with an installed command) and can start, watch and
   stop a worker with the documented CLI. The text names no `~/Projects/agent-link`, "this Mac", fixed state path or
   `codex-workers`, and a test keeps it so.
6. Given a home with neither skill directory, when the README's skill install commands run, then both agents have the
   skill. Given a home with a user's own `agent-link` skill, then that skill is left exactly as it was.

## Constraints
- The owner's live install keeps working: its zsh launcher, launchd jobs, state directory, linked skill and maintainer scripts.
- Never write to the primary checkout, `~/.local/state/agent-link`, LaunchAgents, `~/.zshrc`, or the real agent homes.
- Permission defaults, approvals and Claude's inbound policy are not changed or bypassed.
- Honest claims: "macOS preview", "WSL2 verification pending", and no command shown that does not work at merge time.
- Authorized: push `build/rel-1-source` and open its pull request (the owner's standing rule for build branches).

## Exclusions
- npm packaging, license and version changes (step 2), `agent-link codex` (step 3), `setup` and `uninstall` (step 4),
  `doctor` (step 5), the full first-page rewrite, and moving documents around.
- Merging, deploying, tagging, publishing.

## Open assumptions
- A stranger's Codex and Claude Code are already installed and signed in, and use their default home folders.
- The offline walkthrough stands in a recording `codex` for the real one. Real sessions on a second Mac are not tested here.

## Decisions
- none

## Working notes
- The previous brief (router clock) was merged as #34. Its Finish has no `**Outcome**` line, so `build-lane start` read it
  as unfinished; it was archived unaltered by the `mv` plus `git rm --cached` rule in CLAUDE.md.
- Real Codex 0.180.0 in an empty home: `app-server daemon start` installs its own daemon from the CLI and starts. It also
  leaves an updater process that outlives `daemon stop` (matters for step 3's cleanup).
- `ln -s` onto an existing skill folder nests a link inside it, so the skill install must test for one first.
- An interactive zsh does not accept trailing `# comments`, so pasteable README blocks must not contain them.
- Resumed 2026-12-26 with a fresh repair budget on the direction of the orchestrating session, acting on the owner's original
  instruction. The owner has not replied since that instruction. If this budget is also spent with blockers open: stop and report.
- F2, F6 and F7 all come from shell that the reader pastes into their own shell. Direction: replace a snippet with a plain
  sentence where one will do; where a command is needed, let the CLI resolve the paths. So: the Codex entry is pasted by hand,
  `agent-link stop` ends the daemon that the state directory's own record names (same pid and start time, or nothing), and
  the skill links are two plain lines. The intent is unchanged.

## Earlier finish: incomplete (2026-12-26)
**Outcome**: incomplete
**Candidate**: 34fc80a490ea
**Intent**: 0a009fdc2b04 (revision 1)
**Run**: `node --test test/readme.test.mjs test/skill.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | First setup as pasted, empty home, nothing else installed | pass | `ex1`, with a recording `codex`; `real-codex` for the build and configuration steps |
| 2 | Settings keep Claude and Codex on; override is advanced | pass | `ex2` |
| 3 | One-shell launcher; required and optional are clear | pass (inspected) | `ex3` captured it. The setup opens with the two required things and what is not needed, says in bold that loading the file redefines `codex` in that shell, gives the way back, and the file table marks two rows Required and four Optional |
| 4 | Claude-first request is owed a reply | pass | `ex4` |
| 5 | Skill works from any checkout, state and skill set | pass | `ex5`; the worker commands themselves run in `tests` (spawn suite) |
| 6 | Skill install links both, keeps an existing skill | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-25T21:11:01Z | 2 | 3 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-25T21:11:03Z | 2 | 3 | current | `node --test --test-name-pattern=README\ first\ setup test/readme.test.mjs` |
| ex2 | pass | 0 | 2026-12-25T21:11:05Z | 1 | 3 | current | `node --test --test-name-pattern=README\ settings\\|README\ first\ setup:\ the\ pasted test/readme.test.mjs` |
| ex3 | pass | 0 | 2026-12-25T21:11:06Z | 1 | 3 | current | `bash -o pipefail -c node\ --test\ --test-name-pattern=\'README\ launcher\\|README:\ shell\ blocks\'\ test/readme.test.mjs\ \&\&\ sed\ -n\ \'/\^##\ First\ setup\ on\ macOS/\,/\^###\ First\ messages/p\;/\^\\|\ Generated\ file/\,/\^\$/p\'\ README.md` |
| ex4 | pass | 0 | 2026-12-25T21:11:07Z | 0 | 3 | current | `node --test --test-name-pattern=README\ Claude-first test/readme.test.mjs` |
| ex5 | pass | 0 | 2026-12-25T21:11:07Z | 1 | 3 | current | `node --test --test-name-pattern=agent-link\ skill test/skill.test.mjs` |
| ex6 | pass | 0 | 2026-12-25T21:11:08Z | 0 | 3 | current | `node --test --test-name-pattern=README\ skill\ install test/readme.test.mjs` |
| real-codex | pass | 0 | 2026-12-25T21:11:08Z | 3 | 3 | current | `/bin/bash -euo pipefail -c $'\nw=$PWD; h=$w/.build/t/cc/home; run() { env -i HOME="$h" TERM=dumb PATH="$h/bin:$(dirname "$(command -v node)"):/usr/bin:/bin" "$@"; }\ngit clone -q "$w" "$h/agent link" && cd "$h/agent link"\nrun npm ci --no-audit --no-fund >/dev/null 2>&1 && run npm run build >/dev/null\nsetup() { run node --input-type=module -e "\nimport { blocks, section } from \\"$w/test/docs.mjs\\";\nprocess.stdout.write(blocks(section(\\"README.md\\", \\"## First setup on macOS\\")).slice(1, 3).join(\\"\\"))" \| run /bin/zsh -f -i -s 2>&1; }\nsetup \| tail -4\nrun codex mcp list \| tee mcp.txt; grep -q "^agent-link .*agent link/dist/mcp.js.*enabled" mcp.txt\ncp "$h/.codex/config.toml" before.toml; setup \| grep "duplicate key"; cmp before.toml "$h/.codex/config.toml"'` |
| tests | pass | 0 | 2026-12-25T21:11:11Z | 151 | 3 | current | `npm test` |

Source: .build/builds/b-20261225-source-install-for-a-str-e6cd/checks.log — 9 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 34fc80a490ea.
Latest output per check: ~/Projects/agent-link/.git/worktrees/rel/build-lane/builds/b-20261225-source-install-for-a-str-e6cd/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/readme.test.mjs`: pastes the README's commands into an interactive zsh with an empty home. No existing test read the README.
- Extended `test/skill.test.mjs`: no maintainer paths, the CLI is found from any checkout, every command named exists.
- Added `test/docs.mjs`, the helper both use to read sections and code blocks.

### Intent changes since the brief
none

### Limitations
- **Open blocker F2**: the stop command misses the daemon when the state override is an absolute path that is not in its simplest form (`missing/../`).
- **Open blocker F6**: the stop command with `AGENT_LINK_SOCKET` set to text that starts with `-` could select and end unrelated processes.
- **Open blocker F7**: if the shell already has a read-only variable named `trial`, step 3's cleanup removes the folder it names.
- No real Claude or Codex session exchanged a message in this build, and nobody followed the steps on a second Mac.
- The setup needs a Codex version from the built-in list. On the day of this build the newest published release, 0.180.0, is on it.

### Review
**Open blockers**: 3 boundary (F2, F6, F7)
**Non-blocking limitations**: none open; the test cleanup note from the first verify was fixed
- `Review: BLOCK — 3 blocking finding(s)` (F1, F2, F3)
- `Review verify: BLOCK — 3 unresolved (1 not fixed, 2 new from the fixes; 0 broken-example, 0 regression, 3 boundary; ids: F2, F4, F5; 2 limitation(s))`. F1: Codex checks a trial copy before the file changes. F3: test homes stay in the checkout.
- `Review verify: BLOCK — 3 unresolved (1 not fixed, 2 new from the fixes; 0 broken-example, 0 regression, 3 boundary; ids: F2, F6, F7; 1 limitation(s))`. F4: the trial folder is new each time. F5: each step runs only after the one before it worked.

## Finish
**Outcome**: ready with limitations
**Candidate**: 76f11b214a85
**Intent**: 0a009fdc2b04 (revision 1)
**Run**: `node --test test/readme.test.mjs test/skill.test.mjs test/cli.test.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | First setup as pasted, empty home, nothing else installed | pass | `ex1`, with a recording `codex`; `real-codex` for the clone, build and configuration steps |
| 2 | Settings keep Claude and Codex on; override is advanced | pass | `ex2` |
| 3 | One-shell launcher; required and optional are clear | pass (inspected) | `ex3` captured it. The setup opens with the two required things and what is not needed, says in bold that loading the file redefines `codex` in that shell, gives the way back, and the file table marks two rows Required and four Optional |
| 4 | Claude-first request is owed a reply | pass | `ex4` |
| 5 | Skill works from any checkout, state and skill set | pass | `ex5`; the worker commands themselves run in `tests` (spawn suite) |
| 6 | Skill install links both, keeps an existing skill | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-25T21:22:10Z | 2 | 5 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-25T21:22:11Z | 1 | 5 | current | `node --test --test-name-pattern=README\ first\ setup test/readme.test.mjs` |
| ex2 | pass | 0 | 2026-12-25T21:22:12Z | 1 | 5 | current | `node --test --test-name-pattern=README\ settings\\|README\ first\ setup:\ the\ pasted test/readme.test.mjs` |
| ex3 | pass | 0 | 2026-12-25T21:22:13Z | 0 | 5 | current | `bash -o pipefail -c node\ --test\ --test-name-pattern=\'README\ launcher\\|README:\ shell\ blocks\'\ test/readme.test.mjs\ \&\&\ sed\ -n\ \'/\^##\ First\ setup\ on\ macOS/\,/\^###\ First\ messages/p\;/\^\\|\ Generated\ file/\,/\^\$/p\'\ README.md` |
| ex4 | pass | 0 | 2026-12-25T21:22:13Z | 1 | 5 | current | `node --test --test-name-pattern=README\ Claude-first test/readme.test.mjs` |
| ex5 | pass | 0 | 2026-12-25T21:22:14Z | 0 | 5 | current | `node --test --test-name-pattern=agent-link\ skill test/skill.test.mjs` |
| ex6 | pass | 0 | 2026-12-25T21:22:14Z | 1 | 5 | current | `node --test --test-name-pattern=README\ skill\ install test/readme.test.mjs` |
| real-codex | pass | 0 | 2026-12-25T21:22:15Z | 3 | 5 | current | `/bin/bash -euo pipefail -c $'\nw=$PWD; h=$w/.build/t/cc/home; run() { env -i HOME="$h" TERM=dumb PATH="$h/bin:$(dirname "$(command -v node)"):/usr/bin:/bin" "$@"; }\ngit clone -q "$w" "$h/agent link" && cd "$h/agent link"\nrun npm ci --no-audit --no-fund >/dev/null 2>&1 && run npm run build >/dev/null\nrun node --input-type=module -e "\nimport { blocks, section } from \\"$w/test/docs.mjs\\";\nprocess.stdout.write(blocks(section(\\"README.md\\", \\"## First setup on macOS\\")).slice(1, 3).join(\\"\\"))" \| run /bin/zsh -f -i -s >/dev/null 2>&1\nmkdir -p "$h/.codex"; cat .build/install/codex-mcp.toml >> "$h/.codex/config.toml"\nrun codex mcp list \| tee mcp.txt; grep -q "^agent-link .*agent link/dist/mcp.js.*enabled" mcp.txt'` |
| tests | pass | 0 | 2026-12-25T21:22:18Z | 153 | 5 | current | `npm test` |
| stop | pass | 0 | 2026-12-25T21:22:14Z | 0 | 2 | current | `node --test --test-name-pattern=CLI:\ stop test/cli.test.mjs` |

Source: .build/builds/b-20261225-source-install-for-a-str-e6cd/checks.log — 10 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 76f11b214a85.
Latest output per check: ~/Projects/agent-link/.git/worktrees/rel/build-lane/builds/b-20261225-source-install-for-a-str-e6cd/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/readme.test.mjs`: pastes the README's commands into an interactive zsh with an empty home. No existing test read the README.
- Extended `test/skill.test.mjs`: no maintainer paths, the CLI is found from any checkout, every command named exists.
- Extended `test/cli.test.mjs`: `stop` ends only the process that wrote the state directory's record.
- Added `test/docs.mjs`, the helper that reads sections and code blocks.

### Intent changes since the brief
none

### Limitations
- No real Claude or Codex session exchanged a message in this build, and nobody followed the steps on a second Mac.
- Codex installed through npm or Homebrew was not tried; the real one here is the standalone 0.180.0.
- The setup needs a Codex version from the built-in list. On the day of this build the newest published release, 0.180.0, is on it.
- `agent-link stop` does not wait for idle sessions; the README asks the reader to.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (the last verify did not rerun the test suite itself; `tests` above is that run)
- First budget: `Review: BLOCK — 3 blocking finding(s)`, then two verifies that ended with F2, F6 and F7 open (see the earlier finish).
- `Review verify: BLOCK — 1 unresolved (0 not fixed, 1 new from the fixes; 0 broken-example, 1 regression, 0 boundary; ids: F8; 1 limitation(s))`. F2, F6: `agent-link stop` replaced the shell command. F7: the script that edited Codex's configuration is gone.
- `Review verify: PASS (8 of 8 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s))`. F8: a dangling skill link is skipped without an error.
