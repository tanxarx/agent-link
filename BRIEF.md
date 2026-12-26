# Brief: Messaging core on Linux
**Build**: b-20261226-messaging-core-on-linux-4a54
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
The first half of step 7 of the public release plan: agent-link's messaging core is correct on Linux and tested on GitHub's Ubuntu
runners, worker spawning is refused at once where it cannot work, and the support text says exactly what is and is not verified.

## Success examples
1. Given a real agent-link daemon on GitHub's Ubuntu runner, with stand-ins that register and connect the way the Linux builds of
   Claude Code and Codex do (no real agent, no model), when each side sends the other a request, then each gets one answer matched
   to its own request. The same test passes on macOS.
2. Given a machine where a worker's process cannot be proven (GitHub's Ubuntu runner, and a simulated Linux platform on macOS), when
   `agent-link spawn codex` is run with a worktree and a name, then it exits non-zero within 5 seconds and says that worker spawning
   is macOS-only for now and that messaging is unaffected, and no daemon was started, no name reserved, and no worktree or tmux
   pane created. The existing spawn tests still pass on macOS.
3. Given a `ps` that cannot be executed, when the daemon is started, then on GitHub's Ubuntu runner it starts and answers, and on
   macOS it exits non-zero with a message that names `ps`, leaving no lock record and no socket behind.
4. Given a pull request, when CI runs, then an Ubuntu job tests the same build archive as the Mac jobs, its log shows how many tests
   ran, passed and were skipped, every test or file that did not run there has a named reason in that log, and CI uses no secrets.
5. Given the README and the platform page it links to, when a reader looks up a platform, then they find macOS as the preview
   platform, Ubuntu on WSL2 messaging as "WSL2 verification pending" with what has and has not been shown, worker spawning as
   macOS-only, native Linux as best effort, native Windows, WSL1 and cross-side routing as not supported, and the WSL2 setup rules
   marked as untested.   (verify: inspect)
6. Given someone with a WSL2 machine, when they open the checklist, then it gives the exact steps and expected results for installing
   the packed file, a request in each direction with a matched reply, `wsl --shutdown` and relaunch, and ordinary standalone Codex,
   and a place to record OS, shell, versions, result and date.   (verify: inspect)

## Constraints
- No WSL2 result is claimed anywhere. The outcome is described as "WSL2 verification pending".
- macOS worker spawning does not change. No native dependency or compiler is added. The owner API keeps its shape.
- CI has no secrets. No VM, container or other emulation on this Mac, and no live Codex or Claude session.
- Never write to the primary checkout, the live state directory, LaunchAgents, shell files or the real agent homes.
- Authorized: push `build/rel-7-linux` and open its pull request against `main` (the owner's standing rule for build branches).

## Exclusions
- Linux worker spawning; `agent-link codex` (step 3); `setup` and `uninstall` (step 4); `doctor` (step 5); Codex version
  compatibility (step 6). Grok and the zsh launcher on Linux.

## Open assumptions
- Claude Code's Linux behaviour is read from its published Linux build, not observed in a running session.

## Decisions
- none

## Working notes
- Directions for this step come from the orchestrating session, acting on the owner's words above.
- Examples 1 to 4 need hosted Ubuntu runs, so the pull request opens as a draft before the Finish and is marked ready after it.
- Read from `@anthropic-ai/claude-code-linux-x64` 2.1.224 (plain text): on Linux `procStart` is field 22 of `/proc/<pid>/stat`, not a
  `ps` date; the socket is `$XDG_RUNTIME_DIR/cc-socks/<pid>.sock`, else `CLAUDE_CODE_TMPDIR` or the temp folder, else (over 103
  bytes) `/tmp/cc-socks-<uid>`; registry files take the umask, inside a 0700 folder. 2.1.358 is compiled, with the same path strings.
  So today every Linux Claude session is refused (START_TIME_MISMATCH, SOCKET_OUTSIDE_ALLOWED_DIR).
- `ps` on Linux works a start date out from the wall clock, so a stepped clock changes it. The daemon's own records use the kernel's
  tick count and boot id instead. That also needs no `ps`.
- Linux file systems reuse inode numbers at once, so an inode alone does not identify a recorded socket.
