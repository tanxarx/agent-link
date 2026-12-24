# Brief: Release v0.3.0
**Build**: b-20261224-release-v0-3-0-6ecd
**Format**: 1
**Started**: 2026-12-25 · **Owner's words**: "okay once in main, then ensure readme is updated and also do a github release as well"
**Intent revision**: 1

## Goal
The README says what agent-link does today, and v0.3.0 is on GitHub with notes on everything since v0.2.0.

## Success examples
<!-- append-only: never edit or delete an example's text. Add new ones at the end with "(added <date>: why)".
     Superseding needs the owner's decision: append "(superseded by #N, <date>: <owner's reason>)" to the
     old one and add #N with "(replaces #M, <date>)". -->
1. Given the README, when a reader follows its links and looks for the tests, CI, the watcher, the settings and how changes are made, then every link works for someone who only has the repository, and what it says matches the code. Check: `ex1`.
2. Given a watcher installed without a repair setting, or with an unreadable config, when a release breaks something, then no repair starts and the owner is told; only `"codexRepair": true` starts one. Check: `ex2` (fails before the change).
3. Given the version, when it is read from the package, the lock file, the MCP server and the Grok client, then it is 0.3.0 everywhere. Check: `ex3`.
4. Given the change, when the full suite runs locally and on GitHub, then every test passes. Check: `ex4`.
5. Given `main` is green, when the release is published, then v0.3.0 is the latest release, its tag is that commit of `main`, and its notes name the requirements and known limits. Check: `ex5`.

## Constraints
- No AI attribution; no private paths or session names in the README, the notes or the PR.
- The owner's setting stays as it is: repairs off.
- Authorized: push `build/v030` and open its PR (standing rule); create the GitHub release v0.3.0 ("do a github release as well").

## Exclusions
- Merging the PR and deploying to the owner's machine: the owner's word.
- Fixing #21 to #27. Choosing a license. Publishing to npm (the package is private).

## Open assumptions
- Minor version: new features, nothing removed.

## Decisions
<!-- append-only: one line per change to Goal, Success examples, Constraints or Exclusions:
     "D<n> (<date>, rev <N>): <owner | builder> — <what changed and why>" -->
- none

## Working notes
- Repairs were on by default, also with a missing or broken config. With seven open issues about them, a public release should not start them by itself.
