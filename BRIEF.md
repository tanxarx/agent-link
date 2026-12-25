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
- Next: README first setup, skill, tests, then the review.
