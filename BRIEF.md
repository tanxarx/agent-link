# Brief: One tested npm artifact
**Build**: b-20261225-one-tested-npm-artifact-93bb
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things. Have a license which says people can use it, kind of giving them a free product."
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 2 of 7 of the public release plan: `npm pack` turns any checkout into one MIT-licensed package, `@tanxarx/agent-link`
0.4.0, whose installed commands work on their own, and CI proves that on the exact file that would be published.

## Success examples
1. Given a clean, unbuilt copy of the source, when it is packed and that tarball is installed with npm into an empty prefix and
   home, then `agent-link`, `agent-linkd` and `agent-link-mcp` work by their installed names, a daemon starts on isolated
   state, answers, refuses a second start and stops cleanly, and every module they load comes from that install.
2. Given the installed `agent-linkd` symlink and a malformed `config.json`, when it is run, then it exits non-zero and says why.
3. Given the tarball, when its contents are listed, then they are exactly the runtime code, the agent instructions, the license,
   notices, changelog and user documents: no tests, scripts, research, spikes, brief, or watcher and repair code. Every file the
   shipped code imports is there, and installing changes nothing in the home folder.
4. Given one version in `package.json`, when the CLI, the MCP server, the daemon's `hello` and the changelog are asked, then they
   agree on it. A checkout or a tarball that is not exactly a release also names its commit; an exact release does not.
5. Given a pull request, when CI runs, then it packs once and installs that same tarball outside the repository on Ubuntu, an
   Intel Mac and an Apple silicon Mac, without secrets, and example 1's checks pass on each.   (verify: inspect)
6. Given the README, when a reader installs the command from a packed tarball as written, then it works before anything is
   published, the registry command is marked as not available yet, the skill finds the installed CLI, and step 1's source setup
   still works.

## Constraints
- The owner's checkout install keeps working: launchd runs `dist/daemon.js` and `dist/codex-watch.js`; deploys use `npx tsc`.
- Nothing runs on install, and nothing changes user configuration.
- CI has no secrets. Issue #41's diagnostics must not get worse.
- The machine API (`hello` and the other socket methods) keeps its shape. No publish, tag, release or deploy.
- Never write to the primary checkout, the live state directory, LaunchAgents, shell files or the real agent homes.
- Authorized: push `build/rel-2-npm` and open its pull request, stacked on #42 (the owner's standing rule for build branches).

## Exclusions
- `agent-link codex` (step 3), `setup` and `uninstall` (step 4), `doctor` (step 5), Homebrew, publishing, the first-page rewrite.

## Open assumptions
- The npm scope `@tanxarx` does not exist yet; the owner creates it before the first publish.
- Example 5 needs a pull request to run, so the PR opens as a draft before the Finish and is marked ready after it.

## Decisions
- none

## Working notes
- Directions for this step (package name, MIT, 0.4.0, no publish) come from the orchestrating session, acting on the owner's words above.
- `npm install github:…` runs only `prepare`, never `prepack`, so it would install a package without `dist/`. A `prepare` script would
  also run on every `npm ci` and turn off CI's shared build (`.github/portable.mjs`). So the README packs a tarball instead.
- The maintainer modules (`codex-watch`, `codex-repair`, `codex-compare`) are imported by no runtime module, so leaving them out of the
  package needs no change to `dist/` or launchd.
- The worktree's `node_modules` is a symlink to the primary checkout's. The packed test must record what is loaded, not trust the folder.
- State: built, reviewed and finished. The draft PR is #43.

## Finish
**Outcome**: ready with limitations
**Candidate**: 2d9ca6072306
**Intent**: 52572ad8881a (revision 1)
**Run**: `npm run test:package`

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | Unbuilt copy packed, installed, all commands run, nothing loaded from outside | pass | `ex1` |
| 2 | `agent-linkd` through its symlink reports a malformed config | pass | `ex2`, and on the installed command in `ex1` |
| 3 | Exact contents; nothing runs on install | pass | `ex3`; the empty home after installing in `ex1` |
| 4 | One version source; commit unless a release | pass | `ex4`; `release` packs a tagged clone and tests it as a release |
| 5 | CI installs one file on Ubuntu, Intel and Apple silicon | pass (inspected) | `ex5` read the hosted run of this commit: three jobs, 7 of 7 tests in each, on images ubuntu-24.04, macos-26 (Intel) and macos-26-arm64, and one digest (`e5edf717…`) for the downloaded file. The workflow uses no secrets |
| 6 | README install from a packed file; skill and source setup work | pass | `ex6` |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-25T21:48:48Z | 2 | 4 | current | `npm run build` |
| ex1 | pass | 0 | 2026-12-25T21:48:50Z | 7 | 4 | current | `npm run test:package` |
| ex2 | pass | 0 | 2026-12-25T21:48:57Z | 0 | 4 | current | `node --test --test-name-pattern=commands:\ started\ through\ a\ symlink test/package.test.mjs` |
| ex3 | pass | 0 | 2026-12-25T21:48:58Z | 1 | 4 | current | `node --test --test-name-pattern=\^package: test/package.test.mjs` |
| ex4 | pass | 0 | 2026-12-25T21:48:58Z | 1 | 4 | current | `node --test --test-name-pattern=\^version: test/package.test.mjs` |
| ex6 | pass | 0 | 2026-12-25T21:49:00Z | 8 | 4 | current | `bash -c npm\ run\ test:package\ \&\&\ node\ --test\ test/readme.test.mjs\ test/skill.test.mjs` |
| release | pass | 0 | 2026-12-25T21:49:07Z | 7 | 4 | current | `bash -euo pipefail -c w=\$PWD\;\ r=\$w/.build/t/r\;\ rm\ -rf\ .build/t/r\;\ git\ clone\ -q\ .\ .build/t/r\;\ cd\ .build/t/r\;\ git\ tag\ \"v\$\(node\ -p\ \"require\(\\\"./package.json\\\"\).version\"\)\"\;\ npm\ ci\ --no-audit\ --no-fund\ \>/dev/null\ 2\>\&1\;\ npm\ pack\ 2\>/dev/null\;\ cd\ \"\$w\"\;\ AGENT_LINK_RELEASE=1\ AGENT_LINK_TARBALL=\"\$\(ls\ \"\$r\"/\*.tgz\)\"\ npm\ run\ test:package\;\ rm\ -rf\ .build/t/r` |
| tests | pass | 0 | 2026-12-25T21:49:14Z | 153 | 4 | current | `npm test` |
| ex5 | pass | 0 | 2026-12-25T22:03:50Z | 10 | 1 | current | `bash -euo pipefail -c $'\nrun=$(gh run list --branch build/rel-2-npm --workflow ci.yml --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId --jq ".[0].databaseId" 2>/dev/null)\ngh run view "$run" --json conclusion,headSha,jobs --jq "\\"run \\(.conclusion) on \\(.headSha)\\", (.jobs[]\|\\"\\(.name): \\(.conclusion)\\")" 2>/dev/null\n[ "$(gh run view "$run" --json conclusion --jq .conclusion 2>/dev/null)" = success ]\nn=0; digests=""\nfor j in $(gh run view "$run" --json jobs --jq ".jobs[]\|select(.name\|startswith(\\"package (\\"))\|.databaseId" 2>/dev/null); do\n  log=$(gh api --allow-escape-sequences "repos/tanxarx/agent-link/actions/jobs/$j/logs" 2>/dev/null \| cut -c30-)\n  grep -E "^(node: v\|Image: \|# pass 7$\|# fail 0$)" <<<"$log"; grep -q "^# pass 7" <<<"$log"; grep -q "^# fail 0" <<<"$log"\n  digests="$digests$(grep -o "downloaded artifact is [0-9a-f]*" <<<"$log")"$\'\\n\'; n=$((n+1))\ndone\necho "$digests" \| sort -u; [ "$n" = 3 ] && [ "$(printf "%s" "$digests" \| sort -u \| wc -l \| tr -d " ")" = 1 ]\n[ "$(grep -c "secrets\\." .github/workflows/ci.yml \|\| true)" = 0 ]'` |

Source: .build/builds/b-20261225-one-tested-npm-artifact-93bb/checks.log — 9 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: 2d9ca6072306.
Latest output per check: ~/Projects/agent-link/.git/worktrees/rel/build-lane/builds/b-20261225-one-tested-npm-artifact-93bb/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/package.test.mjs` (in the suite): contents, metadata, version sources, commit rule, programs started through a symlink.
- Added `test/packed.mjs` (`npm run test:package`, and CI's `package` jobs): the real tarball, installed by npm. It needs the registry, so it is not in `npm test`.
- Changed `test/readme.test.mjs`: each document's links are checked against its own headings.

### Intent changes since the brief
none

### Limitations
- Nothing is published, so the registry install is untested. The owner has to create the `@tanxarx` npm scope first.
- The package jobs use no real Codex or Claude. A daemon that starts on Ubuntu is not a WSL2 result.
- `npm pack` in the primary checkout would replace its live `dist/`. WORKFLOW section 9 says not to; nothing prevents it.
- `hello` reports the version without a commit, so two development builds of 0.4.0 look the same to an app.
- The Apple silicon runner took about 10 minutes to arrive, so CI can take longer than before.

### Review
**Open blockers**: none
**Non-blocking limitations**: none open; the review noted that example 5 was still waiting for the hosted run, which `ex5` now covers
- `Review: BLOCK — 2 blocking finding(s)`. F1: each shipped file is named, so an untracked source file cannot ship. F2: any added file makes a build a development build.
- `Review verify: BLOCK — 1 unresolved (0 not fixed, 1 new from the fixes; 0 broken-example, 1 regression, 0 boundary; ids: F3; 0 limitation(s))`. F3: a git answer that is too long no longer loses the commit.
- `Review verify: PASS (3 of 3 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 0 limitation(s))`
