# Brief: One launcher for linked Codex
**Build**: b-20261226-one-launcher-for-linked-af17
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things. Have a license which says people can use it, kind of giving them a free product."
**Intent revision**: 6
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 3 of 7 of the public release plan: `agent-link codex [args...]` opens a linked Codex from a normal bash or zsh, with no
shell startup edits, PATH wrappers, launchd, tmux or Superset, and, if the evidence allows, no edit of Codex's configuration.

## Success examples
1. Given a clean bash or `zsh -f`, an empty home and nothing running, when `agent-link codex "prompt"` is run in a project folder,
   then Codex opens in that folder, linked, with the caller's arguments and Codex's exit status, and no file in the home changes.
   (superseded by #9, 2026-12-26: asked whether agent-link may create its own files in the home, the owner said "for step 3 question, yes")
2. Given any codex command line, when it goes through `agent-link codex` or the generated zsh launcher, then both do the same with it,
   from one definition: `-C`, prompts, `resume` and `fork` are kept, other subcommands run as typed and are named as not linked.
3. Given a session that cannot be linked (no Codex, an untested version, a failed server or daemon, a profile, a socket path that is too
   long), when it is launched, then the reason is printed, the status is 1 and Codex is not opened.
4. Given a server that agent-link owns, when terminals open at the same moment, close, crash, or the daemon dies, then there is one
   server for them, it is never ended while used, sessions come back, and nothing is left running afterwards.
   (superseded by #10, 2026-12-26: the owner chose the simpler design, "okay, 1, simplify")
5. Given the real Codex, when the owned server is compared with the user's own Codex for sign-in, profile, project configuration, trust,
   hooks, sessions, resume, fork, simultaneous launches, crashes and upgrades, then each has evidence and a verdict in a findings
   document under `docs/`, and the default follows from it.   (verify: inspect)
6. Given an install that already has agent-link in Codex's configuration, when this version is deployed, then its zsh launcher, workers
   and `agent-link codex` stay on Codex's own server, and a setting chooses either one.
7. Given the README, when a new reader follows it, then `agent-link codex` is how Codex is opened, and the zsh setup is optional and works.
8. Given a home with shell startup files and Codex and Claude settings, when `agent-link codex` runs there, then none of those files
   changes, and what is new lies in agent-link's own state directory (by default inside the home) and in Claude's session list.
   (added 2026-12-26: says exactly what #1 means by "no file in the home changes")
9. Given a clean bash or `zsh -f`, an empty home and nothing running, when `agent-link codex "prompt"` is run in a project folder,
   then Codex opens in that folder, linked, with the caller's arguments and Codex's exit status. No file that is already in the home
   changes, and agent-link creates only its own state (by default `~/.local/state/agent-link`) and its entries in Claude's session list
   (`~/.claude/sessions`). (replaces #1, 2026-12-26)
10. Given a server that agent-link owns, when terminals open at the same moment, close or crash, then there is one server for them, it is
   not ended while a window uses it, and nothing is left running afterwards. When its daemon dies or is restarted, its keeper lets
   running work finish and then ends it, and an open window resumes its session on a new server, which may take up to about a minute.
   (replaces #4, 2026-12-26)

## Constraints
- The generated zsh launcher keeps behaving as it does today for the people who use it: the shared rules decide what is linked and
  with which arguments, but it gets no new message and no new refusal (its `-p` included).
- The owner's live daemon, mailbox, Codex background server, `config.toml` and sign-in files are never changed, joined or restarted.
- Codex's trust and approval choices stay with the user. No approval default that only tests used reaches a user's session.
- Never open an unlinked session after a link failure. Never stop a server or daemon that a session uses, unless the user says so with
  `agent-link stop --force`, which names what it cuts off.
- agent-link only kills or removes what it can prove is its own, at the moment it acts. What it cannot prove, it leaves alone and says so.
- The launcher does not assume macOS. The existing machine API keeps its shape; additions only.
- Live checks: few model turns, isolated agent-link state, and nothing left running.
- Authorized: push `build/rel-3-launcher` and open its pull request against `main` (the owner's standing rule for build branches).

## Exclusions
- `setup` and `uninstall` (step 4), `doctor` and restart policy (step 5), moving spawned workers to the owned server, publishing.

## Open assumptions
- Real sessions are checked on macOS only. Linux is covered with a stand-in Codex until step 7.
- #10, "lets running work finish": running work is a turn that runs; one that waits for a person is not, since nobody can answer it any
  more. The limit is 10 minutes. The "about a minute" is counted from the end of the old server: without a running turn a window is back in
  seconds, and behind a long turn it waits for that turn. Codex gives up reconnecting after about 100 s and then needs one Enter. A limit
  of one minute would avoid that and cut off every longer turn; the owner can choose it (`LINGER_MS` in `src/app-server.ts`).
- #10 is about a Codex that can be linked. If Codex is replaced in place by an untested release while a window is open, and its server
  has to start again, #3 and the constraint "never open an unlinked session" decide: nothing is started, and the reason is logged. With
  Codex's own installer the old release stays on disk, and the window goes on with it.

## Decisions
- D6 (2026-12-26, rev 6): orchestrating session's direction — the pull request goes to `main`, since #43 is merged. Nothing else changed.
- D1 (2026-12-26, rev 2): orchestrating session's direction for this step ("must keep behaving as it does today"), which the builder
  had left out: the zsh launcher constraint. The new notes and refusals belong to `agent-link codex`.
- D5 (2026-12-26, rev 5): owner — "okay, 1, simplify", passed on by the orchestrating session, choosing between three options. Option 1, as
  he read it: each Codex server gets a small keeper process as its parent; if the daemon dies, the keeper lets running work finish and
  then ends the server; this removes the record file, the handover, the lock and the process matching; the cost is that after a daemon
  crash or restart an open window may wait up to about a minute before its session resumes. #10 replaces #4: all of #4 except that a
  server survives its daemon. He was told that this grants a fresh repair budget.
- D4 (2026-12-26, rev 4): owner — "for step 3 question, yes", passed on by the orchestrating session. The question: may `agent-link codex`
  create its own files in the home, namely its state and its entries in Claude's session list, with no existing file changed; the
  alternative would stop Claude from discovering Codex sessions. #9 replaces #1: all of #1, with only the clause about the home changed.
- D3 (2026-12-26, rev 3): orchestrating session's direction — the rule about proof, and an explicit `--force` for `agent-link stop`, with
  refusal as the default.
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
- Resumed 2026-12-26 with one more repair budget. The orchestrating session gave the direction first; the owner confirmed it afterwards,
  having read that step 3 was incomplete, in words the orchestrating session passed on: "cool, keep going, use more sub agents if needed".
  Scope: F12, F13, F14, F15, F16, F1. If it is spent with blockers open: stop, and it goes to the owner.
- Basis for example 8: the owner's plan itself puts agent-link's state in the home (`agent-link-release-plan.md`, step 1: "the existing
  default `~/.local/state/agent-link`"). Example 8 follows from that; it gives no permission that the plan does not.
- Paused for a decision about the wording of example 1; the owner answered (D4). Review 3's F2, F9 and F10 were fixed before the pause.
- `main` moved meanwhile: #42, #43 and #46 (the #36 fix) are merged, so this branch takes a merge of `origin/main` and its PR targets
  `main`. The changed intent and the merged upstream work both rule out `--verify`: a full review is due.
- Resumed 2026-12-26 on the owner's choice (D5): replace, not extend, what kept a server alive across daemons. Keeper rules: started by the
  daemon, one per server, parent of that Codex; watches one pipe from the daemon; on "end" it ends its child now; when the pipe closes it
  waits while a turn runs (one that waits for a person does not count), 10 minutes at most, and ends it; it signals only its child's
  handle and removes only an empty folder it made. If the keeper is killed, the server goes on, is used while it answers, and is reported,
  never signalled. What stays on disk is the list of open windows, so that a restarted daemon offers them their proxy again.
- Done on the resumed build: the merge of `main` with #47 (its help line "On this machine" had been dropped and is back), the keeper
  (`src/codex-keeper.ts`, `src/app-server.ts`), F1, F13 and F17, docs, tests, live checks. Gone with the design: the record file, the
  handover, the lock around it, the reaper, matching by `ps`, and with them F2, F9, F11, F14, F15 and F16.
- Found live, and the reason for `earlierEnded` in `src/codex-server.ts`: a window that reconnects to a second server while the first one
  still holds its session is told "This conversation is unavailable" for good. So a new daemon lets nobody in before the old server is over.
- Issue #36 was fixed elsewhere (#46). Steps 4 to 6 build on this one side by side:
  what they need from the launcher is an exported function or an owner-API call, listed in `docs/launcher.md`.
- Found live: a launcher that becomes Codex must not be the daemon's parent, or a dead daemon stays a zombie and looks alive.

## Earlier finish: incomplete (2026-12-26)
**Outcome**: incomplete
**Candidate**: 08d021abdc4d
**Intent**: c36bcaca0bd5 (revision 2)
**Run**: `node scripts/live-launcher.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Linked Codex from bash and zsh, in the folder, with its exit status | pass | `ex1` |
| 2 | Same rules for the command and the zsh launcher | pass | `ex2` |
| 3 | What cannot be linked is an error, and Codex is not opened | pass, with F14 open | `ex3`; F14 is a case it does not cover |
| 4 | One server, never ended while used, nothing left | pass, with F12, F13 and F16 open | `ex4`; the findings are cases it does not cover |
| 5 | Parity with evidence and a verdict | pass (inspected) | `ex5`: 14 live checks with the real Codex and a stand-in model. I read the findings document against that output: each parity item has a result and how it was checked, and the differences and unverified items are named |
| 6 | An install that is set up stays on Codex's own server | pass | `ex6`, with a stand-in Codex |
| 7 | README: `agent-link codex` first, zsh setup optional | pass | `ex7` |
| 8 | Own settings unchanged, new files only where stated | pass | `ex8` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T02:27:49Z | 2 | 6 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T02:27:51Z | 4 | 6 | current | `node --test --test-name-pattern=from\ bash\ and\ zsh\ it\ opens\\|a\ lone\ SIGTERM\\|finds\ Codex\ past test/launch.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T02:27:55Z | 2 | 6 | current | `bash -c node\ --test\ test/codex-args.test.mjs\ \&\&\ node\ --test\ --test-name-pattern=\'not\ a\ linked\ session\'\ test/launch.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T02:27:57Z | 3 | 6 | current | `node --test --test-name-pattern=cannot\ be\ linked\\|too\ long\ for\ a\ socket test/launch.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T02:28:00Z | 61 | 6 | current | `node --test --test-name-pattern=owned\ Codex\ server\\|share\ one\ server\\|agent-link\ stop\\|agent-link\ ensure test/launch.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T02:29:01Z | 29 | 6 | current | `bash -c node\ --test\ --test-name-pattern=\'stays\ on\ it\'\ test/launch.test.mjs\ \&\&\ node\ --test\ test/install.test.mjs` |
| ex7 | pass | 0 | 2026-12-26T02:29:31Z | 3 | 6 | current | `node --test test/readme.test.mjs test/skill.test.mjs` |
| package | pass | 0 | 2026-12-26T02:29:33Z | 13 | 6 | current | `npm run test:package` |
| ex5 | pass | 0 | 2026-12-26T02:29:46Z | 138 | 6 | current | `bash -c node\ scripts/live-launcher.mjs\ \&\&\ grep\ -c\ \"\^\\|\ \"\ docs/findings-2026-12-26-owned-codex-server.md` |
| tests | pass | 0 | 2026-12-26T02:32:06Z | 153 | 5 | current | `npm test` |
| ex8 | pass | 0 | 2026-12-26T02:32:05Z | 1 | 5 | current | `node --test --test-name-pattern=settings\ of\ its\ own test/launch.test.mjs` |
| sign-in | pass | 0 | 2026-12-26T01:34:44Z | 23 | 1 | STALE 2508de22d32c | `node scripts/live-launcher.mjs --sign-in` |
| stop | pass | 0 | 2026-12-26T02:32:04Z | 1 | 1 | current | `node --test test/cli.test.mjs test/daemon-settings.test.mjs` |

Source: .build/builds/b-20261226-one-launcher-for-linked-af17/checks.log — 13 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: 08d021abdc4d.
Latest output per check: ~/Projects/agent-link/.git/worktrees/rel/build-lane/builds/b-20261226-one-launcher-for-linked-af17/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/codex-args.test.mjs`: every command line runs through the TypeScript rules and the generated zsh launcher.
- Added `test/launch.test.mjs` with `test/fixtures/codex/codex`, a stand-in Codex: launch, refusals, discovery, server life, stop.
- Added `scripts/live-launcher.mjs` and `scripts/terminal.py`: the real Codex in plain terminals.
- Extended the CLI, README, skill, package and packed-install tests.

### Intent changes since the brief
- D1 (rev 2): the zsh launcher keeps today's behaviour, from the orchestrating session's direction.
- D2 (rev 2): example 8 added, implied by #1.

### Limitations
- **Open blocker F12**: ending a recorded server can signal an unrelated process group if that server's pid was reused.
- **Open blocker F16**: two Codex homes whose seven-digit names collide would share a server, so possibly an account.
- **Open blocker F14**: a changed `codex.backend` is ignored while a running daemon still uses the old one.
- **Open blocker F13**: a dangling link that someone puts at a cleared socket path can be removed.
- **Open blocker F15**: `codex.serve` now needs `pid` and no longer returns the server's. It was never released.
- **Open blocker F1**: `agent-link stop` on a daemon from before this version cannot see a window that has no session yet.
- `sign-in` passed on an earlier commit of this build and is stale. It uses the owner's account, so it runs again on the final code.
- Not verified: Linux and WSL2 with a real Codex, Codex from npm or Homebrew, and `agent-link codex` on Codex's own server with a real Codex.

### Review
**Open blockers**: 3 boundary (F1, F12, F13), 3 regression (F14, F15, F16)
**Non-blocking limitations**: 2 (the review did not rerun tests; `sign-in` is stale)
- Full review 1: `Review: BLOCK — 9 blocking finding(s)`. Fixed, or answered by D1 and D2.
- Full review 2, due after the intent change: `Review: BLOCK — 8 blocking finding(s)`
- `Review verify: BLOCK — 6 unresolved (3 not fixed, 3 new from the fixes; 3 broken-example, 1 regression, 2 boundary; ids: F1, F4, F5, F9, F10, F11; 1 limitation(s))`
- `Review verify: BLOCK — 6 unresolved (1 not fixed, 5 new from the fixes; 0 broken-example, 3 regression, 3 boundary; ids: F1, F12, F13, F14, F15, F16; 2 limitation(s))`

## Earlier finish: incomplete (2026-12-26, before the keeper)
**Outcome**: incomplete
**Candidate**: 5513aebfeef3
**Intent**: 674a4fad8dd2 (revision 4)
**Run**: `node scripts/live-launcher.mjs`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Linked Codex, no file in the home changes | superseded → #9 | owner, 2026-12-26 |
| 2 | Same rules for the command and the zsh launcher | pass | `ex2` |
| 3 | What cannot be linked is an error, and Codex is not opened | pass | `ex3` |
| 4 | One server, never ended while used, nothing left | FAIL | `ex4` passes, but F14 and F17 are cases of this example that it does not cover |
| 5 | Parity with evidence and a verdict | pass (inspected) | `ex5`: 14 live checks with the real Codex and a stand-in model; the findings document names each item, its result, how it was checked, and what was not |
| 6 | An install that is set up stays on Codex's own server | pass | `ex6`, with a stand-in Codex |
| 7 | README: `agent-link codex` first, zsh setup optional | pass | `ex7` |
| 8 | Own settings unchanged, new files only where stated | FAIL | `ex8` passes, but F13: a temporary folder is made beside the state directory, not in it |
| 9 | Linked Codex from bash and zsh; only agent-link's own files are new | pass, with F13 open | `ex9` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T05:21:24Z | 1 | 14 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-26T05:21:25Z | 4 | 14 | current | `node --test --test-name-pattern=from\ bash\ and\ zsh\ it\ opens\\|a\ lone\ SIGTERM\\|finds\ Codex\ past test/launch.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T05:21:33Z | 2 | 14 | current | `bash -c node\ --test\ test/codex-args.test.mjs\ \&\&\ node\ --test\ --test-name-pattern=\'not\ a\ linked\ session\'\ test/launch.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T05:21:35Z | 3 | 14 | current | `node --test --test-name-pattern=cannot\ be\ linked\\|too\ long\ for\ a\ socket\\|changed\ under\ a\ running test/launch.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T05:21:38Z | 99 | 14 | current | `node --test --test-name-pattern=owned\ Codex\ server\\|only\ its\ own\\|share\ one\ server\\|agent-link\ stop\\|agent-link\ ensure\\|codex.serve test/launch.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T05:23:18Z | 31 | 14 | current | `bash -c node\ --test\ --test-name-pattern=\'stays\ on\ it\\|chooseServer\'\ test/launch.test.mjs\ \&\&\ node\ --test\ test/install.test.mjs` |
| ex7 | pass | 0 | 2026-12-26T05:23:49Z | 3 | 14 | current | `node --test test/readme.test.mjs test/skill.test.mjs` |
| package | pass | 0 | 2026-12-26T05:23:52Z | 11 | 14 | current | `npm run test:package` |
| ex5 | pass | 0 | 2026-12-26T05:24:03Z | 164 | 14 | current | `bash -c node\ scripts/live-launcher.mjs\ \&\&\ grep\ -c\ \"\^\\|\ \"\ docs/findings-2026-12-26-owned-codex-server.md` |
| tests | pass | 0 | 2026-12-26T05:26:50Z | 159 | 13 | current | `npm test` |
| ex8 | pass | 0 | 2026-12-26T05:26:49Z | 1 | 13 | current | `node --test --test-name-pattern=settings\ of\ its\ own test/launch.test.mjs` |
| sign-in | pass | 0 | 2026-12-26T03:31:51Z | 21 | 2 | STALE 91ce80c56250 | `node scripts/live-launcher.mjs --sign-in` |
| stop | pass | 0 | 2026-12-26T05:26:48Z | 2 | 9 | current | `node --test test/cli.test.mjs test/daemon-settings.test.mjs` |
| ex9 | pass | 0 | 2026-12-26T05:21:29Z | 3 | 4 | current | `node --test --test-name-pattern=from\ bash\ and\ zsh\ it\ opens\\|a\ lone\ SIGTERM\\|finds\ Codex\ past\\|settings\ of\ its\ own test/launch.test.mjs` |
| answers | pass | 0 | 2026-12-26T05:21:33Z | 1 | 4 | current | `node --test test/codex-answer.test.mjs test/grok-answer.test.mjs test/router.test.mjs` |

Source: .build/builds/b-20261226-one-launcher-for-linked-af17/checks.log — 15 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: 5513aebfeef3.
Latest output per check: ~/Projects/agent-link/.git/worktrees/rel/build-lane/builds/b-20261226-one-launcher-for-linked-af17/output/<name>.log (outside the working tree, never committed).

### Tests
- Added: `test/codex-args.test.mjs`, `test/launch.test.mjs`, `test/own.mjs`, the stand-in `test/fixtures/codex/codex`, `scripts/live-launcher.mjs`.
- Extended: the CLI, settings, README, skill, package and packed-install tests. #46's answer tests run unchanged on the merged code (`answers`).

### Intent changes since the brief
- D1 to D4: today's zsh launcher is kept; example 8; the rule about proof and `--force`; example 9 replaces 1 on the owner's word.

### Limitations
- **Real and small**: F13 (temporary folder beside the state directory), F17 (two reconnects at once can start two servers), F14 (a refused
  `stop` can end the helper that would clean up later), F15 (`stop` reports success when it could not tell).
- **Narrow**: F1 and F2 need another program to act within an instant, at a random private name or between two file operations. F9 needs
  one that quotes a random path of ours. F16 needs a wrapper that reorders Codex's arguments. F11 is about a record format that only
  existed between two commits of this branch.
- `sign-in` passed before the merge of `main` and is stale. Real Linux, WSL2 and Codex's own server with a real Codex are not verified.

### Review
**Open blockers**: 3 broken-example (F13, F14, F17), 3 regression (F11, F15, F16), 3 boundary (F1, F2, F9)
**Non-blocking limitations**: 3, among them that a first reconnect while a proxy is being set up can fail once
- A full review was due, not `--verify`: the intent changed (D4) and `main` was merged.
- `Review: BLOCK — 8 blocking finding(s)`
- `Review verify: BLOCK — 7 unresolved (3 not fixed, 4 new from the fixes; 3 broken-example, 1 regression, 3 boundary; ids: F1, F2, F4, F9, F10, F11, F12; 2 limitation(s))`
- `Review verify: BLOCK — 9 unresolved (4 not fixed, 5 new from the fixes; 3 broken-example, 3 regression, 3 boundary; ids: F1, F2, F9, F11, F13, F14, F15, F16, F17; 3 limitation(s))`
