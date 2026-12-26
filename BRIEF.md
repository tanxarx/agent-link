# Brief: First page, guides and setup check
**Build**: b-20261226-first-page-guides-and-se-570f
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
The last step of the public release plan: a stranger reads one short first page and gets from install to a first answered request; everything
that crowded that page has a guide of its own; the repository has the files that outside contributors and reporters need; and
`agent-link doctor` also says what became of the things that `agent-link setup` made.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given an empty home and stand-ins for `claude` and `codex`, when tests take the fenced shell commands of README.md from installing to the
   two open terminals as they are written and run them in a shell, then each ends as the page says. Three things differ from a reader's run: fetching
   the source (`git clone`, `cd`, `npm ci`) is not run, `agent-link setup` gets `--yes` because nobody can answer it there, and in the test without
   the npm registry the installed command is the checkout's own build (`npm run test:package` runs `npm pack` and `npm install -g`).
2. Given a real daemon and stand-ins for the two sessions, when the request texts printed on README.md are sent the way each agent sends them (Codex with
   agent-link's `send` tool, Claude Code with `SendMessage`), then each gets one answer matched to that request in the session that asked, and
   the example output on the page is what that test captured, with ids replaced.
3. Given README.md, when a reader opens it, then it is at most 200 lines; it starts with what agent-link is for; it has prerequisites, install, setup, the first
   exchange, an example of success, the link for a missing peer, a second everyday example, the reverse direction, the checked versions (a generated list
   and a link to the compatibility page), uninstall and what leaves the machine; it says "macOS preview", "WSL2 verification pending" and one user on
   one machine; and it has no "MVP", no badge and no placeholder for a recording. (verify: inspect)
4. Given the README.md of commit 0b4464a, when its sections are followed one by one, then each has a place in the new README.md or in a named guide, recorded
   as a map; every file that was under `docs/` is still at its path; `docs/README.md` lists every page of `docs/`; every relative link and anchor in
   README.md, WORKFLOW.md, CONTRIBUTING.md, SECURITY.md, `docs/README.md` and the guides resolves; and `node scripts/compat.mjs check` finds the published tables equal
   to the source.
5. Given a state directory, when `agent-link doctor` runs, then it says as information that setup was not run there and what setup would do; or names each thing that setup
   made and that is now gone or changed, with what to do and how to check it; or marks a record that cannot be read with `?` and the reason. It changes no
   file, and `--json` names no folder of the user's.
6. Given the public repository, when somebody outside wants to contribute or report, then CONTRIBUTING.md gives build and test commands that exist and need none of the
   maintainer's tools, SECURITY.md names GitHub's private vulnerability reporting and no email address, the problem form asks for `agent-link doctor --json` and links
   troubleshooting first, and one maintainer section has the five remaining owner steps before calling it stable. (verify: inspect)

## Constraints
- Work only in this worktree. The live install, its daemon, state and services, `~/.codex`, `~/.claude`, `~/.grok` and `~/.zshrc` are not written or restarted.
- No model turns, live agent sessions, screenshots, browser, Docker or VM.
- Existing files under `docs/`, `WORKFLOW.md`, `CLAUDE.md`, `research/` and `spikes/` are not moved or renamed; `docs/suggestions/` is not touched.
- Every sentence is one that the code or a recorded check supports; what is unverified says so.
- Authorized: push this branch and open its pull request (the owner's standing rule for build branches). Merge, deploy, tag, release and publish are not.

## Exclusions
- Product behaviour other than the new check in `agent-link doctor`; the filed issues; renamed commands; anything on the npm registry.
- A recording or screenshot, a code of conduct, a funding file.

## Open assumptions
- A thing of setup's that is gone counts as something that needs attention; one that is changed is the user's choice and is reported as information.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- The previous brief (setup build, outcome `incomplete`, closed by the owner's decision; PR #77 merged on his word) was archived unchanged with the step in
  CLAUDE.md, by direction of the orchestrating session: `build-lane start` refuses an unfinished brief, and `--archive-open` refuses because `.build/` is ignored here.
- Private vulnerability reporting was off for the repository on 2026-12-26 (`gh api …/private-vulnerability-reporting`): turning it on is an owner step.
- **Map of the old README (0b4464a, 546 lines) to where its content is now:**
  - Title, badge, "What it does" → README opening and "More"; docs/protocol.md opening. The CI badge is dropped (the plan's page has none).
  - Prerequisites (and the "MVP" and identity note) → README "Prerequisites", opening; docs/protocol.md "Trust"; Grok and Pi versions in docs/optional-agents.md; `tmux` in docs/spawn.md.
  - Supported platforms → README opening; the table was and is in docs/platforms.md.
  - First setup on macOS → README "Install" and "First exchange"; docs/setup.md.
  - First messages → README "First exchange" and "In daily work"; held messages in docs/protocol.md "Trust".
  - When a session is missing → README "First exchange" (doctor); docs/troubleshooting.md; `list` and `candidates` in docs/daemon.md.
  - Good to know about `agent-link codex` → docs/launcher.md "Using it".
  - Later sessions, updates and undoing it → README "Later sessions, updates and uninstall"; docs/setup.md "Updating".
  - Run from the checkout, with the zsh launcher → docs/checkout.md.
  - Generate and explicitly install templates → docs/launcher.md "Templates"; the LaunchAgent commands in docs/daemon.md "Start it at login".
  - Manual daemon and operator CLI → docs/daemon.md; the state files in docs/protocol.md "Files in the state directory".
  - Join visible sessions: Codex → docs/launcher.md "Using it", docs/protocol.md; Grok → docs/optional-agents.md; Claude Code and Pi → docs/protocol.md;
    Spawned Codex workers → docs/spawn.md; The `agent-link` skill → docs/setup.md "The instructions for agents", from a checkout docs/checkout.md.
  - MCP tools, identity and delivery meaning → docs/protocol.md.
  - Optional daemon configuration and environment → docs/configuration.md.
  - Validation → docs/compatibility.md "Historical evidence"; local development in CONTRIBUTING.md; CI in CONTRIBUTING.md and WORKFLOW.md.
  - Further reading → docs/README.md. License → README.
- Inspected for example 3: the page is 143 lines (was 546). Sections: Prerequisites, Install, First exchange, In daily work, What leaves your machine, Later
  sessions, updates and uninstall, More. It opens with the plan's sentence, then "macOS preview", "WSL2 verification pending", one person on one computer. No badge, no "MVP", no picture.
- Inspected for example 6: CONTRIBUTING.md's Node-only commands ran with only Node added to the system's own PATH; WORKFLOW.md section 10 has six steps, the five
  of the example and turning on private vulnerability reporting.
- Codex sessions of the day in `~/.codex/sessions`: 309 before and 309 after the first full run.

## Finish
**Outcome**: ready with limitations
**Candidate**: 2258f0800060
**Intent**: dbea574cef8e (revision 1)
**Run**: `less README.md` (then `agent-link doctor` in a build of this branch)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | The first page's commands end as it says, install to two open terminals | pass | `ex1`, with the packed install; three differences from a reader's run are named in the example |
| 2 | The page's requests each get their matched answer; the output shown is what arrives | pass | `ex2` |
| 3 | The first page is short and has the plan's parts | pass (inspected) | `ex3` captured it: 143 lines (was 546), 7 sections, the plan's opening sentence, "macOS preview", "WSL2 verification pending", one person on one computer; no "MVP", badge or placeholder |
| 4 | Every old section has a place, every link resolves, no page moved | pass | `ex4`, and the map in Working notes |
| 5 | `agent-link doctor` and what setup made | pass | `ex5` |
| 6 | Contributing, security, problem form, owner steps | pass (inspected) | `ex6`; the Node-only commands ran; no address in SECURITY.md; the problem form needed no change; WORKFLOW.md section 10 has the five steps and one more |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| ex2 | pass | 0 | 2026-12-26T13:40:05Z | 4 | 4 | current | `bash -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ --test-name-pattern=\'README\ requests\'\ test/readme.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T13:40:09Z | 0 | 4 | current | `bash -c node\ --test\ --test-reporter=tap\ --test-name-pattern=\'README:\ it\ is\ short\'\ test/readme.test.mjs\ \&\&\ wc\ -l\ README.md\ \&\&\ grep\ -n\ \'\^#\'\ README.md\ \&\&\ cat\ README.md` |
| ex4 | pass | 0 | 2026-12-26T13:40:09Z | 2 | 4 | current | `bash -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ --test-name-pattern=\'guides:\\|platform\ pages\'\ test/readme.test.mjs\ \&\&\ node\ scripts/compat.mjs\ check\ \&\&\ test\ -z\ \"\$\(git\ diff\ --name-only\ --diff-filter=DR\ 0b4464a\ --\ docs\ WORKFLOW.md\ CLAUDE.md\ research\ spikes\)\"\ \&\&\ grep\ -A24\ \'Map\ of\ the\ old\ README\'\ BRIEF.md\ \&\&\ git\ show\ 0b4464a:README.md\ \\|\ grep\ \'\^#\'` |
| ex5 | pass | 0 | 2026-12-26T13:40:11Z | 37 | 4 | current | `bash -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ test/doctor.test.mjs` |
| ex6 | pass | 0 | 2026-12-26T13:40:48Z | 9 | 4 | current | `bash -c npm\ run\ build\ \&\&\ npm\ run\ demo\ \&\&\ node\ --test\ --test-reporter=tap\ test/router.test.mjs\ test/store-reads.test.mjs\ test/codex-proxy.test.mjs\ test/messaging.test.mjs\ \&\&\ node\ --test\ --test-reporter=tap\ --test-name-pattern=\'project\ pages\\|guides:\ shell\'\ test/readme.test.mjs\ \&\&\ sed\ -n\ \'/\^##\ 10/\,\$p\'\ WORKFLOW.md` |
| tests | pass | 0 | 2026-12-26T13:40:57Z | 161 | 4 | current | `bash -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ test/\*.test.mjs` |
| ex1 | pass | 0 | 2026-12-26T13:39:40Z | 26 | 3 | current | `bash -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ --test-name-pattern=\'README\ first\ setup\\|checkout\ page\'\ test/readme.test.mjs\ \&\&\ npm\ run\ test:package` |
| f7 | pass | 0 | 2026-12-26T13:39:23Z | 13 | 2 | current | `bash -c npm\ run\ build\ \&\&\ node\ --test\ --test-reporter=tap\ --test-name-pattern=\'setup:\ doctor\ says\'\ test/doctor.test.mjs` |

Source: .build/builds/b-20261226-first-page-guides-and-se-570f/checks.log — 8 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 2258f0800060.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/dc/build-lane/builds/b-20261226-first-page-guides-and-se-570f/output/<name>.log (outside the working tree, never committed).

### Tests
- Extended: `test/readme.test.mjs` (the first page's commands, now in the page's order; the settings, checkout and skill examples in their new pages; its two link and
  command tests now cover every guide), `test/doctor.test.mjs`, `test/packed.mjs`, `test/package.test.mjs`.
- Added: the page's requests between stand-ins with its example output compared; the first page's length and labels; the project pages; doctor's setup check from a real `agent-link setup`.
- `f7` is the regression case of the last review finding: it failed on the code before the fix and passes after.

### Intent changes since the brief
none

### Limitations
- Private vulnerability reporting is off for the repository, so the form that SECURITY.md names first is not there yet. The page says what to do then; turning it on is an owner step.
- Not verified: the first exchange with real Claude Code and Codex sessions on this version (stand-ins only, no model turns), the page read by a stranger, anything inside WSL2, the npm
  registry install, and the npm and GitHub settings steps in WORKFLOW.md section 10.
- A thing that a person removed on purpose stays a warning in doctor until `agent-link uninstall`. A changed thing and a missing copy are information.
- The package leaves out docs/README.md, CONTRIBUTING.md and SECURITY.md. The README's links to them work on GitHub.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (a missing copy is information, not a warning)
- Review: BLOCK — 6 blocking finding(s) (codex, base 97283c3; .build/builds/b-20261226-first-page-guides-and-se-570f/review.md)
- Review verify: BLOCK — 1 unresolved (0 not fixed, 1 new from the fixes; 0 broken-example, 1 regression, 0 boundary; ids: F7; 1 limitation(s); codex, latest fixes 641a44d..a8511b4; .build/builds/b-20261226-first-page-guides-and-se-570f/review-verify.md)
- Review verify: PASS (7 of 7 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes a8511b4..f25038b; .build/builds/b-20261226-first-page-guides-and-se-570f/review-verify.md)
- F1: the index lists every page below docs/. F2: doctor also names the copies that setup made. F3: the logs' redaction is as it was. F4: an answer "normally" waits, with a link to the exceptions.
  F5: `codex.backend` also selects Codex's own server. F6: how to start the daemon when none runs. F7: one unreadable copy hides no other finding.
