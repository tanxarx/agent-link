# Brief: One launcher for linked Codex
**Build**: b-20261226-one-launcher-for-linked-af17
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things. Have a license which says people can use it, kind of giving them a free product."
**Intent revision**: 2
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 3 of 7 of the public release plan: `agent-link codex [args...]` opens a linked Codex from a normal bash or zsh, with no
shell startup edits, PATH wrappers, launchd, tmux or Superset, and, if the evidence allows, no edit of Codex's configuration.

## Success examples
1. Given a clean bash or `zsh -f`, an empty home and nothing running, when `agent-link codex "prompt"` is run in a project folder,
   then Codex opens in that folder, linked, with the caller's arguments and Codex's exit status, and no file in the home changes.
2. Given any codex command line, when it goes through `agent-link codex` or the generated zsh launcher, then both do the same with it,
   from one definition: `-C`, prompts, `resume` and `fork` are kept, other subcommands run as typed and are named as not linked.
3. Given a session that cannot be linked (no Codex, an untested version, a failed server or daemon, a profile, a socket path that is too
   long), when it is launched, then the reason is printed, the status is 1 and Codex is not opened.
4. Given a server that agent-link owns, when terminals open at the same moment, close, crash, or the daemon dies, then there is one
   server for them, it is never ended while used, sessions come back, and nothing is left running afterwards.
5. Given the real Codex, when the owned server is compared with the user's own Codex for sign-in, profile, project configuration, trust,
   hooks, sessions, resume, fork, simultaneous launches, crashes and upgrades, then each has evidence and a verdict in a findings
   document under `docs/`, and the default follows from it.   (verify: inspect)
6. Given an install that already has agent-link in Codex's configuration, when this version is deployed, then its zsh launcher, workers
   and `agent-link codex` stay on Codex's own server, and a setting chooses either one.
7. Given the README, when a new reader follows it, then `agent-link codex` is how Codex is opened, and the zsh setup is optional and works.
8. Given a home with shell startup files and Codex and Claude settings, when `agent-link codex` runs there, then none of those files
   changes, and what is new lies in agent-link's own state directory (by default inside the home) and in Claude's session list.
   (added 2026-12-26: says exactly what #1 means by "no file in the home changes")

## Constraints
- The generated zsh launcher keeps behaving as it does today for the people who use it: the shared rules decide what is linked and
  with which arguments, but it gets no new message and no new refusal (its `-p` included).
- The owner's live daemon, mailbox, Codex background server, `config.toml` and sign-in files are never changed, joined or restarted.
- Codex's trust and approval choices stay with the user. No approval default that only tests used reaches a user's session.
- Never open an unlinked session after a link failure. Never stop a server or daemon that a session uses.
- The launcher does not assume macOS. The existing machine API keeps its shape; additions only.
- Live checks: few model turns, isolated agent-link state, and nothing left running.
- Authorized: push `build/rel-3-launcher` and open its pull request, stacked on #43 (the owner's standing rule for build branches).

## Exclusions
- `setup` and `uninstall` (step 4), `doctor` and restart policy (step 5), moving spawned workers to the owned server, publishing.

## Open assumptions
- Real sessions are checked on macOS only. Linux is covered with a stand-in Codex until step 7.

## Decisions
- D1 (2026-12-26, rev 2): orchestrating session's direction for this step ("must keep behaving as it does today"), which the builder
  had left out: the zsh launcher constraint. The new notes and refusals belong to `agent-link codex`.
- D2 (2026-12-26, rev 2): builder — example 8 added, implied by #1. No example was edited.

## Working notes
- Directions for this step come from the orchestrating session, acting on the owner's words above.
- The experiment and a first version came before this brief was committed; no code was committed before it.
- The default for an owned server has no pre-approval of agent-link's tools: `live-peers.mjs` is the only place that sets it, and the plan
  says not to copy it. Codex asks natively instead. The owner may want to reverse this in step 4.
- Review 1 blocked with nine findings. F1, F5-F9 were real and are fixed. F2 came from the wording of #1 (see 8), F3 and F4 from the
  missing constraint (see D1). The second full review is due because the intent changed and the fixes added the reaper and stable names.
- Review 2 (full, on revision 2) blocked with eight findings, all fixed: a stop that could not tell now refuses and has no override (F1, F2),
  a server that does not answer is left alone and on record (F3, F4), a server has to answer before Codex opens (F5), socket paths with
  spaces connect (F6), the helper ends with the last server (F7), and only recorded leftovers are removed (F8).
- Its verify left six open, two of them new. Their common causes were fixed by structure: the daemon itself decides about stopping with
  new windows held off (F1); it knows its windows by process, since the launcher becomes Codex; a server's record goes only when its end
  is certain (F4, F9, F10); one probe through the proxy covers every kind of server (F5); the live script ends only recorded processes (F11).
- Found live: a launcher that becomes Codex must not be the daemon's parent, or a dead daemon stays a zombie and looks alive.
