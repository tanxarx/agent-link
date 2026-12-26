# Brief: Compatibility is part of each release
**Build**: b-20261226-compatibility-is-part-of-7492
**Format**: 1
**Started**: 2026-12-26 · **Owner's words**: "go ahead … let it implement all of the things" and "keep going, use more sub agents if needed"
**Intent revision**: 1
**Source**: ~/Projects/mac-setup/agent-link/agent-link-release-plan.md @ 6c20980e3e7678ae0441d212195e59cdacde7bfe

## Goal
Step 6 of 7 of the public release plan: a release of agent-link says exactly which Codex and Claude Code versions it was verified
with, accepts exactly the listed Codex releases on a computer that has nothing else, tells a refused user how to recover, and
takes in what the maintainer's watcher admitted through one reviewed step.

## Success examples
1. Given a daemon with an empty home and a state directory that holds only its settings file, when Codex sessions of the releases
   0.160.0 up to two minor releases past the newest listed one (patches 0 to 5 of each) open through it, then the ones that join are
   exactly those that the table in `docs/compatibility.md` accepts, and every other one is refused as `UNTESTED_VERSION`.
2. Given the lists of verified versions in the source, when `npm test` runs, then it fails if the tables in `docs/compatibility.md` or
   the Codex versions in the README differ from them; one command rewrites both. The page and the list are in the npm package.
3. Given a Codex release that is not listed, when a session of it is refused, then `agent-link candidates`, a failed
   `agent-link spawn codex --json` and `agent-link ensure` (which the zsh launcher runs before it opens Codex) give the same text. It
   names the observed version, the supported versions, this agent-link's version and where its update steps are, and a listed Codex
   version with a command that installs it, and says that Codex itself keeps working. The code `UNTESTED_VERSION`, the state
   `version_refused` and the existing fields stay; `ensure` still prints only the socket path on stdout and still succeeds.
4. Given a state directory whose `codex-admitted.json` holds releases that the shipped list lacks, when the maintainer runs the
   release step on it, then it proposes those whose watcher run is there and names the others with the reason. With `--write` it adds
   the proposed ones to the source list, the page and the README, and a second run proposes none of them. It changes nothing in
   the state directory and writes no path of the maintainer's home folder into the repository.
5. Given `docs/compatibility.md` and `WORKFLOW.md`, when a user or the maintainer reads them, then the page has the tables, what
   "verified" means, that nothing is inferred from a version number, how to recover, links to the evidence, "macOS preview" and "WSL2
   verification pending"; and WORKFLOW.md has the steps of a compatibility-only patch release.   (verify: inspect)
6. Given a test that never finishes, when CI's test command runs it, then the command's output names that test and its file while it
   is still running, and the output so far is readable even if the command is then killed (issue #41).

## Constraints
- The gate stays strict: exact entries, and nothing is admitted because of a higher version number.
- How the watcher, the comparator and the repair decide stays as it is, and they stay out of the package.
- The owner API stays compatible: fields may be added, none renamed or removed.
- The product fetches no compatibility list from the network.
- Nothing invented: a version is listed only if the repository's findings or pull requests record its check.
- Never write to the primary checkout, the live state directory, LaunchAgents, shell files or the real agent homes. No model turns.
- Authorized: push `build/rel-6-compat` and open its pull request (the owner's standing rule for build branches).

## Exclusions
- `agent-link codex` (step 3), `setup` and `uninstall` (step 4), `doctor` (step 5), Linux and WSL behaviour (step 7), issue #31.
- Adding the maintainer's present local admissions to the shipped list: that is the owner's review at a release.
- Publishing, tagging, deploying.

## Open assumptions
- "Listed" for an entry such as `0.162.x` means every patch of that minor, as the gate has always done; the page says so.

## Decisions
- none

## Working notes
- The list stays in `src/admitted.ts`: compiled into `dist/`, so a deploy or a rollback of `dist/` carries its own list, and the repair
  worker (which may change only src, test, docs and README.md) can still add to it.
- Step 3 (branch `build/rel-3-launcher`, unmerged) has its own wording in `src/launch.ts` and `src/codex-server.ts`; after both merge
  they should use `codexRefusal` from this build.
- State: built, reviewed and finished again after merging #47; pull request #48 is open.

## Earlier finish: ready with limitations (2026-12-26)
**Outcome**: ready with limitations
**Candidate**: a028272cf097
**Intent**: 6abacab04bfa (revision 1)
**Run**: `node scripts/compat.mjs fold ~/.local/state/agent-link` (shows what a release would take in; changes nothing)

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | An empty machine accepts exactly the published table | pass | `ex1`; also on the installed package, `packed` |
| 2 | The tables cannot drift from the source, and ship | pass | `ex2` |
| 3 | One refusal text in `candidates`, `spawn` and `ensure`, with how to recover | pass | `ex3` |
| 4 | The release step takes in the watcher's admissions, reading only | pass | `ex4` |
| 5 | The page and the workflow say it all | pass (inspected) | `ex5` printed both. The page has both tables, the meaning of "verified", the no-inference rule with the old `.x` rows as its stated exception, two recovery ways, evidence links and the two platform labels. The workflow has five steps, and the rehearsal ran them on a copy |
| 6 | A hanging test is named while it hangs | pass | `ex6`, on the workflow's own step |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T06:11:01Z | 1 | 4 | current | `npm run build` |
| tests | pass | 0 | 2026-12-26T06:11:19Z | 154 | 4 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| ex1 | pass | 0 | 2026-12-26T06:11:02Z | 0 | 3 | current | `bash -o pipefail -c node\ --input-type=module\ -e\ \"import\ assert\ from\ \\\"node:assert/strict\\\"\;\ import\ \{\ codexAdmitted\ \}\ from\ \\\"./dist/admitted.js\\\"\;\ const\ r\ =\ \[\\\"0.177.4\\\"\,\\\"0.178.0\\\"\,\\\"0.179.0\\\"\,\\\"0.180.0\\\"\].map\(v\ =\>\ \[v\,\ codexAdmitted\(v\,\ \[\]\)\]\)\;\ console.log\(r\)\;\ assert.deepEqual\(r.map\(x\ =\>\ x\[1\]\)\,\ \[false\,\ true\,\ false\,\ true\]\)\"\ \&\&\ node\ --test\ --test-name-pattern=\"an\ empty\ machine\ accepts\"\ test/compatibility.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T06:11:03Z | 0 | 3 | current | `node --test --test-name-pattern=published\ tables\ match\\|check\ fails\ when\\|package:\ ships test/compatibility.test.mjs test/package.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T06:11:03Z | 5 | 3 | current | `node --test --test-name-pattern=every\ place\ says\ the\ same\\|allowlist\ admission\\|version_refused\\|what\ a\ successful\ ensure\ says test/compatibility.test.mjs test/codex-proxy.test.mjs test/spawn.test.mjs test/install.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T06:11:08Z | 1 | 3 | current | `node --test --test-name-pattern=the\ release\ step test/compatibility.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T06:13:53Z | 157 | 3 | current | `bash -o pipefail -c cat\ docs/compatibility.md\ \&\&\ sed\ -n\ \"/\^###\ A\ compatibility-only\ release/\,\\\$p\"\ WORKFLOW.md\ \&\&\ for\ w\ in\ \"macOS\ preview\"\ \"WSL2\ verification\ pending\"\ \"Nothing\ is\ inferred\"\ \"What\ \\\"verified\\\"\ means\"\ \"When\ your\ Codex\ is\ refused\"\;\ do\ grep\ -q\ \"\$w\"\ docs/compatibility.md\ \\|\\|\ \{\ echo\ \"missing:\ \$w\"\;\ exit\ 1\;\ \}\;\ done\ \&\&\ node\ test/rehearse-release.mjs` |
| ex6 | pass | 0 | 2026-12-26T06:11:09Z | 1 | 3 | current | `node --test --test-name-pattern=a\ test\ that\ hangs test/ci.test.mjs` |
| packed | pass | 0 | 2026-12-26T06:11:10Z | 9 | 3 | current | `npm run test:package` |

Source: .build/builds/b-20261226-compatibility-is-part-of-7492/checks.log — 9 check name(s) ran, 0 listed but not run, 0 stale. Current candidate: a028272cf097.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/cp/build-lane/builds/b-20261226-compatibility-is-part-of-7492/output/<name>.log (outside the working tree, never committed).

### Tests
- Added `test/compatibility.test.mjs` (with `test/app-server.mjs`): the published table against a real daemon on an empty home, the
  refusal text, and the release step on made-up state directories. Nothing compared the documents with the gate before.
- Added a case to `test/ci.test.mjs` (#41), `test/install.test.mjs` (the launcher passes the text on) and `test/packed.mjs`.
- Extended `test/spawn.test.mjs` and `test/codex-proxy.test.mjs`. The latter, `codex-watch` and `live-admit` no longer use real release
  numbers as examples of refused ones.
- Added `test/rehearse-release.mjs`, run by hand: the documented release steps on a copy, with the whole suite.
- Broken on purpose to see the tests fail: the gate, the exact entries shown as a range, the text of `ensure`, the flush in CI.

### Intent changes since the brief
none

### Limitations
- Going back to a verified Codex is only partly proven: Codex 0.180.0 is on npm, and a session of it joins. Whether Codex's own background
  server, once it has updated itself, returns to an older version was not tried. The page says so.
- The Claude Code row rests on what pull request #39 records (2.1.358 with Codex 0.180.0, a request from Claude and its answer). A request
  that starts in Codex has no record with a named Claude Code version.
- 13 releases that the watcher admitted on the owner's Mac are not in the shipped list. The step proposes them; the owner decides.
- New users are refused from the day a newer Codex ships until agent-link is published again.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (the rehearsal needs a free one-letter folder, r to z, in `.build`)
Review: BLOCK — 2 blocking finding(s) (codex, base 3525ee0). F1: an already refused session kept the old list of supported versions;
re-reading the admissions now words it again. F2: listing a new release failed tests that used its number; they no longer do.
Review verify: BLOCK — 1 unresolved (0 not fixed, 1 new from the fixes; boundary; F3). F3: the rehearsal removed `.build/r` whoever made it; it
now makes its own folder and removes only that.
Review verify: PASS (3 of 3 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes 76368c1..b493904).

## Finish
**Outcome**: ready with limitations
**Candidate**: a24c48cd56bd
**Intent**: 6abacab04bfa (revision 1)
**Run**: `node scripts/compat.mjs fold ~/.local/state/agent-link` (shows what a release would take in; changes nothing)

Finished again because the code changed: the connector's finding on #48, and `main` with #47 (messaging on Linux) merged in.

### Examples
| # | Example (short) | Result | Evidence |
|---|---|---|---|
| 1 | An empty machine accepts exactly the published table | pass | `ex1`; also on the installed package, `packed` |
| 2 | The tables cannot drift from the source, and ship | pass | `ex2` |
| 3 | One refusal text in `candidates`, `spawn` and `ensure`, with how to recover | pass | `ex3` |
| 4 | The release step takes in the watcher's admissions, reading only | pass | `ex4` |
| 5 | The page and the workflow say it all | pass (inspected) | `ex5` printed both: the tables, "verified", the no-inference rule with the old `.x` rows as its stated exception, two recovery ways, evidence links, the two platform labels with a link to `docs/platforms.md`, and the five release steps, which the rehearsal ran on a copy |
| 6 | A hanging test is named while it hangs | pass | `ex6`, on the workflow's own steps for `other`, `linux` and the package jobs |

### Checks
| Check | Result | Exit | Last run (UTC) | Secs | Runs | Candidate | Command |
|---|---|---|---|---|---|---|---|
| build | pass | 0 | 2026-12-26T06:52:19Z | 1 | 9 | current | `npm run build` |
| tests | pass | 0 | 2026-12-26T06:52:39Z | 155 | 9 | current | `bash -c npm\ run\ build\ \&\&\ npm\ test` |
| ex1 | pass | 0 | 2026-12-26T06:52:20Z | 1 | 8 | current | `bash -o pipefail -c node\ --input-type=module\ -e\ \"import\ assert\ from\ \\\"node:assert/strict\\\"\;\ import\ \{\ codexAdmitted\ \}\ from\ \\\"./dist/admitted.js\\\"\;\ const\ r\ =\ \[\\\"0.177.4\\\"\,\\\"0.178.0\\\"\,\\\"0.179.0\\\"\,\\\"0.180.0\\\"\].map\(v\ =\>\ \[v\,\ codexAdmitted\(v\,\ \[\]\)\]\)\;\ console.log\(r\)\;\ assert.deepEqual\(r.map\(x\ =\>\ x\[1\]\)\,\ \[false\,\ true\,\ false\,\ true\]\)\"\ \&\&\ node\ --test\ --test-name-pattern=\"an\ empty\ machine\ accepts\"\ test/compatibility.test.mjs` |
| ex2 | pass | 0 | 2026-12-26T06:52:21Z | 0 | 8 | current | `node --test --test-name-pattern=published\ tables\ match\\|check\ fails\ when\\|package:\ ships test/compatibility.test.mjs test/package.test.mjs` |
| ex3 | pass | 0 | 2026-12-26T06:52:22Z | 5 | 8 | current | `node --test --test-name-pattern=every\ place\ says\ the\ same\\|allowlist\ admission\\|version_refused\\|what\ a\ successful\ ensure\ says test/compatibility.test.mjs test/codex-proxy.test.mjs test/spawn.test.mjs test/install.test.mjs` |
| ex4 | pass | 0 | 2026-12-26T06:52:26Z | 1 | 8 | current | `node --test --test-name-pattern=the\ release\ step test/compatibility.test.mjs` |
| ex5 | pass | 0 | 2026-12-26T06:55:15Z | 155 | 8 | current | `bash -o pipefail -c cat\ docs/compatibility.md\ \&\&\ sed\ -n\ \"/\^###\ A\ compatibility-only\ release/\,\\\$p\"\ WORKFLOW.md\ \&\&\ for\ w\ in\ \"macOS\ preview\"\ \"WSL2\ verification\ pending\"\ \"Nothing\ is\ inferred\"\ \"What\ \\\"verified\\\"\ means\"\ \"When\ your\ Codex\ is\ refused\"\;\ do\ grep\ -q\ \"\$w\"\ docs/compatibility.md\ \\|\\|\ \{\ echo\ \"missing:\ \$w\"\;\ exit\ 1\;\ \}\;\ done\ \&\&\ node\ test/rehearse-release.mjs` |
| ex6 | pass | 0 | 2026-12-26T06:52:27Z | 3 | 8 | current | `node --test --test-name-pattern=a\ test\ that\ hangs\\|names\ the\ test\ that\ hangs\\|a\ job\ passes\ only test/ci.test.mjs` |
| packed | pass | 0 | 2026-12-26T06:52:30Z | 9 | 8 | current | `npm run test:package` |
| probe | pass | 0 | 2026-12-26T06:24:33Z | 4 | 2 | STALE c2ebf81de4f7 | `node --test --test-name-pattern=never\ answers test/compatibility.test.mjs` |

Source: .build/builds/b-20261226-compatibility-is-part-of-7492/checks.log — 10 check name(s) ran, 0 listed but not run, 1 stale. Current candidate: a24c48cd56bd.
Latest output per check: /Users/tanujsharma/Projects/agent-link/.git/worktrees/cp/build-lane/builds/b-20261226-compatibility-is-part-of-7492/output/<name>.log (outside the working tree, never committed).

### Tests
As in the earlier finish, and since then: a Codex server that never answers (failed at 5,044 ms before the fix), the CI step for `linux` and
the package jobs, and the rules by which a job passes.

### Intent changes since the brief
none

### Limitations
- Going back to a verified Codex is only partly proven: Codex 0.180.0 is on npm, and a session of it joins. Whether Codex's own background
  server, once it has updated itself, returns to an older version was not tried. The page says so.
- `ensure` gives the Codex server three seconds. If it answers later, the launcher opens Codex without the text; `candidates` still has it.
- The Claude Code row rests on what pull request #39 records (2.1.358 with Codex 0.180.0, a request from Claude and its answer). A request
  that starts in Codex has no record with a named Claude Code version. Nothing was run with real sessions on Linux.
- 13 releases that the watcher admitted on the owner's Mac are not in the shipped list. The step proposes them; the owner decides.
- New users are refused from the day a newer Codex ships until agent-link is published again.
- The rehearsal leaves out `linux.test.mjs` and `messaging.test.mjs`, whose socket paths do not fit in its copy. `tests` ran both.

### Review
**Open blockers**: none
**Non-blocking limitations**: 1 (the hosted CI had not run on the merged code when this was written)
After the earlier finish, `build-review --verify` on the connector's fix: BLOCK, F4 (regression): the limit of `ensure` had gone from three
seconds to two. It is three again.
Then `main` was merged, which rules out `--verify`, so a second full review ran:
Review: BLOCK — 1 blocking finding(s) (codex, base 3525ee0). F1 of that review (broken-example #6): the package jobs ran `node --test`
directly and could not name a hanging test; they now use the same runner and filter.
Review verify: PASS (1 of 1 finding(s) fixed; 0 broken-example, 0 regression, 0 boundary; ids: none; 1 limitation(s); codex, latest fixes 7130d87..ffc1222)
