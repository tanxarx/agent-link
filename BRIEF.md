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
- Outside the plan: `test/compare-codex.test.mjs` gave a stand-in one second to start and failed twice on a slow hosted Mac. Only the case
  about a hanging probe keeps that limit.
- State: built, reviewed and finished. The PR is #47.

## Finish
**Outcome**: ready with limitations
**Candidate**: 647262482017
**Intent**: f89d07d1e558 (revision 1)
**Run**: `npm run build && node --test test/messaging.test.mjs test/linux.test.mjs`

WSL2 verification pending: nothing here ran inside WSL2.

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | One matched answer each way between stand-ins, on Ubuntu and macOS | pass | `ex1`: the hosted run of d9e580e, and the same test here |
| 2 | Spawn refused at once, nothing left; macOS spawning unchanged | pass | `ex2`: hosted, simulated Linux on macOS, and all 56 spawn tests |
| 3 | No usable `ps`: starts on Ubuntu, names `ps` and leaves nothing on macOS | pass | `ex3`: missing, not executable and failing, on both |
| 4 | Ubuntu CI job, same archive, counts and reasons, no secrets | pass | `ex4`: 242 tests, 238 passed, 4 skipped and 9 files left out with a reason, 0 failed; one archive digest on Ubuntu and a Mac |
| 5 | README and platform page | pass (inspected) | `ex5` printed both: the table has every platform named in the example, "WSL2 verification pending" stands beside what was and was not shown, and the five WSL2 rules are marked untested |
| 6 | WSL2 checklist | pass (inspected) | `ex6` printed it: eight steps with expected results, from install to `wsl --shutdown` and ordinary Codex, and a record with OS, shell, versions, result and date |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| tests | pass | 0 | 2026-12-26T06:19:05Z | 157 | 3 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| build | pass | 0 | 2026-12-26T06:23:54Z | 1 | 3 | current | `npm run build` |
| ex5 | pass | 0 | 2026-12-26T06:23:55Z | 1 | 3 | current | `bash -euo pipefail -c out=\$\(node\ --test\ --test-reporter=tap\ --test-name-pattern=\"\^platform\ pages\"\ test/readme.test.mjs\)\;\ grep\ -x\ \"#\ pass\ 1\"\ \<\<\<\"\$out\"\;\ sed\ -n\ \"/\^###\ Supported\ platforms/\,/\^##\ First\ setup/p\"\ README.md\;\ cat\ docs/platforms.md\;\ for\ w\ in\ \"Preview\"\ \"WSL2\ verification\ pending\"\ \"Best\ effort\"\ \"Native\ Windows\,\ WSL1\"\ \"macOS\ only\ for\ now\"\ \"Untested\"\ \"One\ Ubuntu\ distribution\"\ \"Linux\ builds\ of\ Node\,\ Claude\ Code\ and\ Codex\"\ \"Linux\ file\ system\"\ \"Linux\ home\"\ \"/mnt/\"\;\ do\ grep\ -qF\ \"\$w\"\ docs/platforms.md\;\ done` |
| ex6 | pass | 0 | 2026-12-26T06:23:56Z | 0 | 3 | current | `bash -euo pipefail -c out=\$\(node\ --test\ --test-reporter=tap\ --test-name-pattern=\"\^platform\ pages\"\ test/readme.test.mjs\)\;\ grep\ -x\ \"#\ pass\ 1\"\ \<\<\<\"\$out\"\;\ cat\ docs/wsl2-check.md\;\ for\ w\ in\ \"npm\ install\ -g\ ./tanxarx-agent-link\"\ PONG-42\ PONG-43\ in_reply_to\ \"wsl\ --shutdown\"\ \"Ordinary\ Codex\ still\ works\"\ PONG-44\ \"\*\*eight\*\*\ messages\"\ \"Ubuntu\ version\,\ shell\"\ \"Node\,\ Claude\ Code\,\ Codex\"\ \"Date\,\ and\ who\ ran\ it\"\ \"Result:\ verified\,\ or\ failed\"\;\ do\ grep\ -qF\ \"\$w\"\ docs/wsl2-check.md\;\ done` |
| ex1 | pass | 0 | 2026-12-26T06:23:27Z | 9 | 2 | current | `bash -euo pipefail -c $'\nsha=$(git rev-parse HEAD); run=$(gh run list --branch build/rel-7-linux --workflow ci.yml --commit "$sha" --limit 1 --json databaseId --jq ".[0].databaseId" 2>/dev/null)\njob=$(gh run view "$run" --json jobs --jq ".jobs[]\|select(.name==\\"linux\\" and .conclusion==\\"success\\").databaseId" 2>/dev/null)\nlog=$(gh api --allow-escape-sequences "repos/tanxarx/agent-link/actions/jobs/$job/logs" 2>/dev/null \| cut -c30-)\necho "hosted run $run, job $job, commit $sha"; grep -m1 "Image: ubuntu-24.04" <<<"$log"\ngrep -E "^ok [0-9]+ - messaging: Claude and Codex each send a request and get the one answer that belongs to it$" <<<"$log"\ngrep -E "^ok [0-9]+ - messaging: after the computer stopped without warning" <<<"$log"\nout=$(node --test --test-reporter=tap test/messaging.test.mjs); grep -E "^(ok\|# (pass\|fail))" <<<"$out"; grep -qx "# pass 2" <<<"$out"'` |
| ex2 | pass | 0 | 2026-12-26T06:23:56Z | 157 | 2 | current | `bash -euo pipefail -c $'\nsha=$(git rev-parse HEAD); run=$(gh run list --branch build/rel-7-linux --workflow ci.yml --commit "$sha" --limit 1 --json databaseId --jq ".[0].databaseId" 2>/dev/null)\njob=$(gh run view "$run" --json jobs --jq ".jobs[]\|select(.name==\\"linux\\" and .conclusion==\\"success\\").databaseId" 2>/dev/null)\ngh api --allow-escape-sequences "repos/tanxarx/agent-link/actions/jobs/$job/logs" 2>/dev/null \| cut -c30- \| grep -E "^ok [0-9]+ - spawn: refused at once where a worker.s process cannot be proven, before anything is started, reserved or created$"\nout=$(node --test --test-reporter=tap --test-name-pattern="^spawn: refused at once" test/linux.test.mjs); grep -qx "# pass 1" <<<"$out"; echo "simulated Linux on macOS: pass"\nout=$(node --test --test-reporter=tap test/spawn.test.mjs); grep -E "^# (tests\|pass\|fail\|skipped)" <<<"$out"; grep -qx "# fail 0" <<<"$out"; grep -qx "# skipped 0" <<<"$out"'` |
| ex3 | pass | 0 | 2026-12-26T06:23:35Z | 6 | 2 | current | `bash -euo pipefail -c $'\nsha=$(git rev-parse HEAD); run=$(gh run list --branch build/rel-7-linux --workflow ci.yml --commit "$sha" --limit 1 --json databaseId --jq ".[0].databaseId" 2>/dev/null)\njob=$(gh run view "$run" --json jobs --jq ".jobs[]\|select(.name==\\"linux\\" and .conclusion==\\"success\\").databaseId" 2>/dev/null)\nlog=$(gh api --allow-escape-sequences "repos/tanxarx/agent-link/actions/jobs/$job/logs" 2>/dev/null \| cut -c30-)\nfor how in missing "not executable" failing; do grep -E "^ok [0-9]+ - start: with ps $how, the daemon starts" <<<"$log"; done\nout=$(node --test --test-reporter=tap test/lock-daemon.test.mjs); grep -E "^(ok\|# (pass\|fail))" <<<"$out"; grep -qx "# pass 4" <<<"$out"'` |
| ex4 | pass | 0 | 2026-12-26T06:23:42Z | 13 | 2 | current | `bash -euo pipefail -c $'\nsha=$(git rev-parse HEAD); run=$(gh run list --branch build/rel-7-linux --workflow ci.yml --commit "$sha" --limit 1 --json databaseId --jq ".[0].databaseId" 2>/dev/null)\ngh run view "$run" --json event,conclusion,headSha --jq "\\"\\\\(.event) run \\\\(.conclusion) on \\\\(.headSha)\\"" 2>/dev/null; [ "$(gh run view "$run" --json conclusion --jq .conclusion 2>/dev/null)" = success ]\nlogof() { gh api --allow-escape-sequences "repos/tanxarx/agent-link/actions/jobs/$(gh run view "$run" --json jobs --jq ".jobs[]\|select(.name==\\"$1\\").databaseId" 2>/dev/null)/logs" 2>/dev/null \| cut -c30-; }\nlin=$(logof linux); mac=$(logof other); digest() { grep -oE "[0-9a-f]{64}" <<<"$1" \| sort \| uniq -c \| sort -rn \| head -1 \| tr -d " " \| sed -E "s/^[0-9]+([0-9a-f]{64})$/\\1/"; }\necho "archive on linux: $(digest "$lin")"; echo "archive on a Mac: $(digest "$mac")"; [ -n "$(digest "$lin")" ] && [ "$(digest "$lin")" = "$(digest "$mac")" ]\ngrep -E "^# (Linux\|not run)\|^ok .*# SKIP\|^Linux:" <<<"$lin"; line=$(grep "^Linux:" <<<"$lin")\nskips=$(grep -cE "^ok .*# SKIP [^ ]" <<<"$lin"); [[ "$line" == *", $skips skipped for a printed reason, 0 failed" ]]\n[ "$(grep -cE "^# not run: [^ ]+: .+" <<<"$lin")" = "$(node -e "import(\\"./.github/plan.mjs\\").then(p=>console.log(p.notOnLinux.size))")" ]\n[ "$(grep -c "secrets\\." .github/workflows/ci.yml \|\| true)" = 0 ]; echo "no secrets in the workflow"'` |

Source: .build/builds/b-20261226-messaging-core-on-linux-4a54/checks.log — 8 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 647262482017.
Latest output per check: ~/Projects/agent-link/.git/worktrees/lx/build-lane/builds/b-20261226-messaging-core-on-linux-4a54/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/messaging.test.mjs`: the daemon, the proxy and the MCP server as one piece on default paths, and two launches after a sudden stop.
- Added `test/linux.test.mjs`: the Linux rules on every system, from recorded `/proc` files, and the refused spawn.
- Extended `test/lock-daemon.test.mjs` (no usable `ps`), `test/ci.test.mjs` (what the Linux job leaves out), `test/readme.test.mjs` (the platform pages).
- Adapted `cli`, `identity`, `stubs`, `peer-deliver` and `skill` tests to run on both systems; `package` to the two new pages.

### Intent changes since the brief
none

### Limitations
- **WSL2 verification pending.** No real Claude Code or Codex session ran on Linux. `docs/wsl2-check.md` is the missing run.
- Claude Code's Linux rules were read from 2.1.224. The newest release is compiled, so only its path strings could be compared.
- There is no failing Ubuntu run of the old code; the refusals follow from its checks and Claude Code's code.
- On Linux the Codex launcher (zsh) is untested, and `templates` still writes a launchd file there. Grok is not supported there.
- An app that calls `worker.reserve` on the socket itself is not refused on Linux; only `agent-link spawn` is.
- One hosted Mac job needed a rerun: a Grok test reads an event of its stand-in without waiting for it. This build does not touch it.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1: Linux behaviour was simulated in the review; `ex1` to `ex4` have since read the hosted run
- `Review: BLOCK — 2 blocking finding(s)`. F1: a daemon recorded by an earlier build on Linux is recognised by its date. F2: the checklist expects eight messages after the exchange is repeated.
- `Review verify: PASS (2 of 2 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s))`
