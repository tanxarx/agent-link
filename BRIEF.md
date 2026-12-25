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
- Next: version module, entry check, package metadata, prepack, packed test, CI, README.
