# Brief: Make failure actionable
**Build**: b-20261226-make-failure-actionable-af45
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 5 of 7 of the public release plan: when a stranger does not get a matched reply, `agent-link doctor` says what it can see, what to do
and how to check that it worked; `status` counts real agents; `restart`, `logs` and an optional `test` of two chosen sessions complete it.

## Success examples
1. Given a daemon that only agent-link's own service has joined, with the Claude and Codex adapters enabled, when `agent-link status` and
   `agent-link doctor` run, then `status` reports 0 joined agents in fields of their own beside its unchanged old ones, and doctor says
   "0 agents joined" and tells the user to open Claude and to start Codex with `agent-link codex`.
2. Given one of these states, observable from the daemon's answers, the mailbox, the process list or a settings file, when doctor runs, then it
   reports it by a code of its own, and every warning has an action and a way to verify recovery: Claude's messages refused or held by a
   settings file, its tools denied there, another config directory or socket folder, a path under `/mnt/` on Linux; a Codex window that is not
   on agent-link's proxy, an MCP entry that is missing, disabled or for another install, a Codex version that is not verified; two joined
   sessions of one name; a running daemon of another version or commit, and the service that owns it; a message that is queued, awaiting human
   approval, submitted, answered, expired or uncertain. What it cannot see from outside, it names.
3. Given a home with agent-link, Claude and Codex files in it, when default doctor runs, then no file or folder there is created, removed or
   changed by agent-link, no daemon is started or stopped, no message is sent and no turn is started, also when no daemon is running.
4. Given a daemon that nothing uses and no queued message, when `agent-link restart` runs, then a new daemon answers on the same mailbox and an
   uncertain message is still there, uncertain and not sent again. Given a linked Codex window or a queued message, it refuses, says why, and
   the daemon and the message stay as they were. `agent-link logs` shows the latest errors of the daemon's log, redacted.
5. Given two joined sessions that the user names, when `agent-link test <a> <b>` runs, then it warns about model usage first, sends nothing itself,
   gives the user a text to type in each session, and passes only if in both directions the request with the unique text went from the one
   chosen session to the other and the answer that belongs to that request's id came back; otherwise it fails and says how far it got.
6. Given sessions, project folders, a user name and message bodies with recognisable names, when `agent-link doctor --json` runs, then its output has
   versions, platform, states and codes and none of those names, and a GitHub issue template asks for it.

## Constraints
- The machine API stays stable: fields and methods are added, none is renamed, removed or given another meaning.
- Default doctor is read-only by construction: one module opens files, sockets and programs, and it has no way to write.
- `restart` calls the existing stop logic. An uncertain message is never sent again by any of these commands.
- The caller identity rules in `src/dispatch.ts` stay as they are: no command of this build can act as a sender.
- Restrictions are respected and named, never worked around: Claude's inbound policy, tool permissions, version refusals.
- The refusal text for a Codex version is the existing one (`codexRefusal`), and its version comes from `serverVersion`.
- Evidence is offline, with stand-in sessions and isolated state. The owner's daemon, mailbox and settings are never written or restarted.
- Authorized: push `build/rel-5-doctor` and open its pull request (the owner's standing rule for build branches).

## Exclusions
- `setup` and `uninstall` (step 4, another branch), the first-page README rewrite, the launcher's keeper, the lists of verified versions, worker
  spawning on Linux, issues #54 and #56.

## Open assumptions
- "Read-only" is about what agent-link does. Doctor asks the user's own Codex for its version and its agent-link entry, and that program may
  keep temporary files of its own in its home (`tmp/arg0-…`, seen with 0.180.0).
- `doctor --json` is always the redacted form; the human form is for the user's own screen and shows names and folders.

## Decisions
- none

## Working notes
- The previous brief (step 3, `b-20261226-one-launcher-for-linked-af17`) had the outcome `incomplete` and was closed by the owner's cap; PR #55 was
  opened on his word. `build-lane start` refused to start over it, and `--archive-open` refuses a git-ignored folder, so it was archived
  unchanged with the step in `CLAUDE.md` (`mv` and `git rm --cached`), on the orchestrating session's direction. It is also in git at `6ecc94c`.
- Seam with step 4: `src/paths.ts` gets exactly two lines after the `toolSocket` line, which itself is not touched. That file is theirs.
- PR #55 is merged (`8a54cb4`, head `6ecc94c`, where this branch starts), so the PR targets `main` and no merge is needed unless `main` moves.
- Where things are: `src/look.ts` opens everything and only reads; `src/doctor.ts` gathers `Facts` once, and `CHECKS` is a list of independent
  functions over them; `src/redact.ts` has the one `redact` function and the `say` template, which takes no unmarked string;
  `src/operate.ts` is `restart` and `logs`; `src/exchange.ts` is `test`; `test/stand-ins.mjs` holds the stand-ins that `messaging.test.mjs` had.
- **After both branches are merged**, the check "what did setup install, and is it still intact" plugs in here: read the manifest through
  step 4's read-only function in `gather` (add a field to `Facts`), and add `{ name: 'setup', run: setup }` to `CHECKS`. New codes go in
  `docs/troubleshooting.md` (a test checks that). Nothing about their manifest is assumed here.
- `restart` refuses while a message is queued, because a session has to join again after a restart and a queued message for it can fail then.
- Review 1 blocked with F1 to F11. All were right and are fixed, each with a regression case in `test/doctor.test.mjs`. For F10 (two Claude sessions
  in `test`) the example stays as it is: they get the warning and both texts, and the result is "not verified", because agent-link is not on their way.
- Its verify left F2, F4, F5, F7, F8 and found F12, F13. F8 and F12 contradict each other as long as a log line may hold line breaks from elsewhere, so
  the daemon now writes one line with a time per entry (`logLine`), and `logs` shows only such entries. The others got exact rules: the socket is
  compared as the system resolves it and with the process that answers; the program of an MCP entry decides; each Claude Code session is judged
  by its own config directory, and Pi by none.
