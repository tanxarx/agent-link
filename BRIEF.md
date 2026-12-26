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
  they should use the function from this build.
