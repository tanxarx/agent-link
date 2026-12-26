# Working on agent-link from goal to deployed daemon

Use this guide when changing **agent-link itself**. To install and use agent-link, start with the
[README](README.md). To send a change from outside, without the maintainer's tools, read [CONTRIBUTING](CONTRIBUTING.md).

```text
goal → worktree from origin/main → /build → PR → merge on GitHub
                                                     ↓
      verify live ← restart daemon ← build dist/ ← fast-forward the primary checkout
```

The owner decides when to merge and when to deploy. A merged PR changes source; a deploy changes what
the daemon, the watcher and every Codex pane run. You can stop after either. The one exception, off
unless the owner turns it on: the watcher merges and deploys its own Codex-release repairs ([Repair](docs/codex-watch.md#repair)).

## 1. Know the checkouts

| Location | What belongs there |
| --- | --- |
| `~/Projects/agent-link` | The **primary checkout**. Its `dist/` is the live install: launchd runs `dist/daemon.js` and `dist/codex-watch.js` from here, and the Codex launcher sourced by `~/.zshrc` calls `dist/cli.js`. Keep it clean and equal to `origin/main`. |
| `.build/<slug>` in the primary checkout | One linked worktree per build or task, on its own branch from `origin/main`. Keep the slug short: tests put unix sockets under `<worktree>/.build/runtime/`, and macOS caps a socket path at 104 bytes. |
| `.build/`, `.claude/` | Local only (git-ignored, public repo): build evidence, live-check scratch state, generated templates, the lane hook. |
| `~/.local/state/agent-link` | Live state: `mail.sqlite`, `codex-admitted.json`, `codex-surface/`, `codex-watch.json`, logs. Written by the daemon and the watcher; a person writes it only for a hand admission (section 7). |
| `~/Library/LaunchAgents/local.agent-link.{daemon,codex-watch}.plist` | The installed jobs. Installing or changing them is an owner action ([the daemon](docs/daemon.md#start-it-at-login-macos-optional), [the watcher](docs/codex-watch.md#install-owner-action)). |

Every change reaches `main` through a PR, so the primary checkout only ever fast-forwards. Edits,
merges and builds of unmerged code happen in worktrees.

## 2. Start a build

```sh
cd ~/Projects/agent-link
git fetch origin
slug=codex-0179                       # short: see the socket limit above
git worktree add --no-track -b "build/$slug" ".build/$slug" origin/main
ln -s "$PWD/node_modules" ".build/$slug/node_modules"
mkdir -p ".build/$slug/.claude" && cp .claude/settings.local.json ".build/$slug/.claude/"   # the lane hook
cd ".build/$slug" && ~/.claude/build-lane/bin/build-preflight
```

Start the coding session inside the worktree and run `/build <goal>` there. A finished `BRIEF.md` from an
earlier build is archived by the new build. Work belonging to another session stays where it is: commit
it to its own branch if it has to move.

## 3. Make the change where it belongs

| If you are changing… | Start here |
| --- | --- |
| Which Codex releases may join | `VERIFIED_CODEX` in [`src/admitted.ts`](src/admitted.ts), then `node scripts/compat.mjs write`; [watcher](docs/codex-watch.md), the latest `docs/findings-*-codex-*.md` |
| What a new Codex release may change | [`src/codex-compare.ts`](src/codex-compare.ts) (the comparison rules stay strict; a person admits a release that differs, or a [repair](docs/codex-watch.md#repair) does if the owner turned them on) |
| The Codex proxy, joining, delivery, activity | [`src/codex.ts`](src/codex.ts) |
| Mailbox, routing, MCP tools, owner API | [`src/store.ts`](src/store.ts), [`src/router.ts`](src/router.ts), [`src/mcp.ts`](src/mcp.ts), [owner API](docs/owner-api.md) |
| `agent-link codex`, its argument rules, and the Codex server it owns | [`src/launch.ts`](src/launch.ts), [`src/codex-args.ts`](src/codex-args.ts), [`src/codex-server.ts`](src/codex-server.ts), [`src/codex-keeper.ts`](src/codex-keeper.ts), [launcher](docs/launcher.md) |
| `agent-link setup` and `uninstall` | [`src/setup.ts`](src/setup.ts), [`src/uninstall.ts`](src/uninstall.ts), [`src/found.ts`](src/found.ts) and [`src/services.ts`](src/services.ts) (read only), [`src/owned.ts`](src/owned.ts) (the only code that changes or removes), [setup](docs/setup.md); `node scripts/check-codex-entry.mjs` tries the entry on the real Codex |
| The zsh launcher and install templates | [`src/install.ts`](src/install.ts), [launcher](docs/launcher.md) |
| Spawned Codex workers | [`src/spawn.ts`](src/spawn.ts), [`src/workers.ts`](src/workers.ts), [spawn](docs/spawn.md) |

A change to `src/store.ts` that adds a column or migration must also leave the database readable by the
code before it: a rollback (section 6) runs the older code on the migrated database.

## 4. Verify

Run every check through the lane wrapper from the worktree, so it is logged as evidence:

```sh
~/.claude/build-lane/bin/build-check tests -- bash -c 'npm run build && npm test'
```

Every test file imports [`test/sockets.cjs`](test/sockets.cjs) first. It refuses writes, sockets and connections in `/tmp/cc-socks*`, where Claude Code keeps its
own sockets, and in the agents' folders of your real home, for the test and the Node programs that it starts, and fails the file afterwards.
A file that starts a daemon or Codex also imports [`test/codex-home.mjs`](test/codex-home.mjs), which refuses a Codex home that is not a test's own.

Live checks drive real Codex TUIs and spend model turns. Run them from the worktree too: their scratch
state goes under the current directory's `.build/`, and their TUIs open in `~/Projects`, a folder Codex
already trusts.

```sh
node scripts/tui-steady.mjs --joins                                        # a real TUI on the owner's daemon joins
node scripts/live-codex.mjs --lifecycle && node scripts/live-codex.mjs --resume-fork   # isolated app-server; needs Superset
node scripts/live-launcher.mjs            # `agent-link codex` in plain terminals: throwaway Codex home, stand-in model, no usage
node scripts/live-launcher.mjs --sign-in  # the same with your account: one request and its answer
node scripts/live-anchor.mjs   # a real Claude TUI lists and messages a Codex TUI through its stub (/bin/cat on macOS) and gets the answer; no registry entry stays
```

`AGENT_LINK_QUALIFY=<version>` admits one unadmitted release for a single run; leave it unset to test the
gate as shipped. These local results go into the PR as evidence, because CI cannot run them.

**CI** ([`ci.yml`](.github/workflows/ci.yml)) runs on each pull request and each push to `main`. One Ubuntu
job checks out the commit, runs `npm ci` and `npm pack`, which does the full TypeScript build, then passes a single archive to five
Intel Mac jobs and one Ubuntu job. The archive holds the tracked files, `dist` and the locked runtime packages. Each job downloads
the artifact by ID from that run and verifies its digest. If [the dependency check](.github/portable.mjs) finds a
platform filter, install script or local link, the archive contains only source and each machine installs and builds.
Keep the native path for dependencies that generate or download machine-specific files.

In parallel, an Intel Mac checks out the tmux scripts, restores or builds tmux once and packages the
binary. Only the two spawn jobs wait for it. They receive it alongside the JavaScript archive.

Each of `spawn` and `codex-repair` spans two machines with four isolated Node processes apiece. Cases are
assigned by registration order, including new table rows and duplicate names. The launcher tests run in two
processes on `other`. The spawn machines also run store reads and the Codex comparator, one file apiece.
The second repair machine also runs the CLI tests. The two large socket suites start early on `other`
with a four-process limit. Each Mac uses its preinstalled Node 22 if
there is a single complete installation meeting the engine requirement, with `setup-node` as a fallback.
`other` picks up every test file without an explicit assignment in [the plan](.github/plan.mjs).
A test that has been running for two minutes is named in every job's log ("Still running after"), so a job that hangs says where.

The `linux` job runs every test file on Ubuntu except those that the plan names with a reason (`notOnLinux`). A single test that needs a
Mac is skipped with a reason of its own (`test/platform.mjs`). The job prints both and the counts, and fails on a skip without a reason. When a
test fails there because agent-link is wrong on Linux, fix agent-link. It is not a WSL2 result ([platforms](docs/platforms.md)).

CI has no secrets, and its logs are public. It does not
replace the live checks, the review or a rehearsal: they need the owner's Codex, Claude or saved state. A test that
passes here and fails there is often a time limit, since those machines are slower: find out why before raising it. "The
job was not acquired" means that GitHub had no machine free and nothing was tested: `gh run rerun <run> --failed`.

The same Ubuntu job keeps the packed file. Three `package` jobs (Ubuntu, an Intel Mac, an Apple silicon Mac) install that exact
file with npm outside any checkout and run [`test/packed.mjs`](test/packed.mjs) on it ([section 9](#9-package-and-release)).
The Apple silicon job asks for the label `mini-tart`: the owner's Mac mini runs it in a fresh macOS VM that is deleted when the
job ends. It runs one job at a time, so it can wait behind another repository's run; if it stays queued, the Mini or its
runner is down. A pull request from another repository gets a hosted `macos-26` runner instead.

To reproduce a job after building, run `node .github/test.mjs` with one of `codex-repair`, `codex-repair-2`,
`spawn`, `spawn-2`, `other`, or `linux`. Keep using `npm test` for an unpartitioned run. The repair gate also runs
every case without partitioning. When changing the split, compare the combined TAP test names (including
repeats) to the unpartitioned run. Every job must succeed.

## 5. Open the PR

Commit with Conventional Commit subjects and no AI co-author trailers. Push the build branch and open the
PR from it: the branch already starts from `origin/main`, and `BRIEF.md` travels with it, as in earlier
build PRs. `.build/` never does.

```sh
git push -u origin "$(git branch --show-current)"
gh pr create --base main --title "feat(codex): …" --body-file /path/to/pr.md
```

The body follows the `pr` skill: summary, before-and-after evidence, merge danger. The Codex connector
reviews every PR: 👀 while it runs, inline comments for findings, 👍 when it finds nothing. Check each
comment against the code, fix real defects with a regression test, push, and wait for its next pass.

## 6. Merge, sync and deploy

**Merge** (owner's word), pinned to the head that was tested and reviewed:

```sh
gh pr view <n> --json headRefOid,mergeable,mergeStateStatus,reviews,comments
gh pr checks <n>                          # every CI job passed on that head
gh pr merge <n> --merge --match-head-commit "$(git rev-parse HEAD)"
```

**Sync** the primary checkout. It must be clean; stop if it has diverged rather than merging into it.

```sh
cd ~/Projects/agent-link
git status --short                        # only untracked files you own may remain
git fetch origin && git merge --ff-only origin/main
```

**Deploy** (owner's word) from that checkout, never from a worktree, and always as a whole `dist/`:
copying single files into `dist/` leaves the daemon running code that is in no commit.

```sh
rm -rf .build/dist-next
npx tsc --noEmitOnError --outDir .build/dist-next || echo "BUILD FAILED: nothing to deploy"
diff -rq dist .build/dist-next            # expect only this release's changes; a removed file is code going away
```

Swap only a build that compiled: with `--noEmitOnError` a failed build writes no `daemon.js`, so the
guard below stops it.

```sh
prev=".build/dist-prev-$(date +%Y%m%dT%H%M%S)"   # one per deploy: never reuse a rollback directory
test -f .build/dist-next/daemon.js && test ! -e "$prev" && mv dist "$prev" && mv .build/dist-next dist &&
  launchctl kickstart -k "gui/$(id -u)/local.agent-link.daemon"
```

Then verify the live install: `node dist/cli.js hello` reports the expected `tested.codex`,
`node dist/cli.js candidates` lists no unexpected refusals, the joined endpoints from before the restart
are back (`node dist/cli.js endpoints`), and `~/.local/state/agent-link/agentlinkd.log` shows no new
errors. A Codex TUI that does not reconnect on its own comes back on its next message or with
`codex resume <thread>`. The watcher picks up the new `dist/` on its next run.

**Roll back** to the release that `$prev` saved (the newest `.build/dist-prev-*` if the shell is gone):

```sh
failed=".build/dist-failed-$(date +%Y%m%dT%H%M%S)"
test ! -e "$failed" && mv dist "$failed" && mv "$prev" dist &&
  launchctl kickstart -k "gui/$(id -u)/local.agent-link.daemon"
```

## 7. When a new Codex release is refused

The watcher qualifies each new release on its own and admits it into `codex-admitted.json`; the running
daemon re-reads that file within about 2 s. A release with a difference agent-link may notice
stops at `needs-owner`, and a person decides, starting from the evidence directory named in `<state>/codex-watch.json`. (With
repairs on, it stops there only when the [repair](docs/codex-watch.md#repair) cannot be proven, and keeps its worktree.)

1. Run `node scripts/compare-codex.mjs <baseline> <candidate>` and confirm agent-link does not use what
   changed (precedents: [0.173](docs/findings-2026-12-03-codex-0169-0173.md),
   [0.178.0](docs/findings-2026-12-16-codex-0178.md),
   [0.180.0](docs/findings-2026-12-24-codex-0180.md)).
2. Build (sections 2–5): an exact entry in `VERIFIED_CODEX` with a findings doc as its evidence, `node scripts/compat.mjs write` for
   the published tables, the live checks passing with no qualifying override.
3. With the owner's word, make it live before the deploy: save the comparator's surface to
   `<state>/codex-surface/<version>/` (the next baseline) and add the release to `codex-admitted.json`
   with the findings doc as evidence.

Either way the release is admitted on this Mac only. Everyone else is refused until agent-link is published again:
[a compatibility-only release](#a-compatibility-only-release).

## 8. Tidy up

After the PR is merged and deployed, from the primary checkout:

```sh
git worktree list
mv ".build/$slug/.build/builds/"* .build/builds/      # keep the build's evidence
git worktree remove ".build/$slug" && git branch -d "build/$slug"
```

Remove a worktree only when its tree is clean and no session is working in it. Deleting remote branches
and old `.build/dist-prev-*` copies is the owner's call.

## 9. Package and release

`npm pack` makes the published package, `@tanxarx/agent-link`. It always builds `dist/` from clean first
([`scripts/prepack.mjs`](scripts/prepack.mjs)), so run it in a worktree, never in the primary checkout: there it would replace the
live `dist/` outside a deploy. `files` in `package.json` names each file that ships, so a new runtime module has to be added there, and `test/package.test.mjs` fails when a module is
missing or a maintainer's file slips in. The watcher, the repair and the comparator are built into `dist/` for the primary
checkout and left out of the package.

```sh
npm run test:package     # packs an unbuilt copy, installs it in .build/p with npm, runs every command; needs the npm registry
```

The version lives in `package.json` only (and its lockfile). A build that is not a clean checkout of the commit tagged
`v<version>` calls itself a development build and names its commit.

**Release** (owner's word for each step). The `@tanxarx` scope has to exist on npm before the first one.

1. On `main`: the version, the changelog heading (remove "Not released yet") and the README's file name agree.
2. Tag the merged commit `v<version>`, and in a clean worktree of that tag run `npm ci` and `npm pack`.
3. Test that file: `AGENT_LINK_RELEASE=1 AGENT_LINK_TARBALL="$PWD/<file>.tgz" npm run test:package`.
4. Publish that same file, `npm publish ./<file>.tgz`, and attach it to the GitHub release. Then the README can show the registry
   command as the install.

### A compatibility-only release

The fast path for the day a new Codex ships: from then on every new user is refused until agent-link lists it. Nothing changes but the
list, the version and the notes. In a new worktree from `origin/main` ([section 2](#2-start-a-build)):

1. **Take in what the watcher admitted.** This reads the state directory and never writes to it. Name the releases, or it proposes every one
   that is not listed yet:

   ```sh
   node scripts/compat.mjs fold ~/.local/state/agent-link 0.181.0            # shows the entry, changes nothing
   node scripts/compat.mjs fold ~/.local/state/agent-link 0.181.0 --write    # src/admitted.ts, docs/compatibility.md, README.md
   ```

   It takes a release only with its watcher run there. Read that run before you trust it: `compare.log`, `lifecycle.log` and
   `resume-fork.log` in `~/.local/state/agent-link/codex-watch/runs/<run>/`. A release that a person admitted goes in as in
   [section 7](#7-when-a-new-codex-release-is-refused).
2. **Claude Code**, if you checked a new version: `node scripts/live-anchor.mjs`, then a row in `VERIFIED_CLAUDE` with the pull request or
   findings doc that records it, and `node scripts/compat.mjs write`.
3. **Version:** the next patch number in `package.json`, `package-lock.json` (twice) and the README's file name, and a changelog entry
   that names the Codex release.
4. **Check** ([section 4](#4-verify)): `npm run build && npm test` and `npm run test:package`. They open a session of every listed version, and of those
   around them, on an empty state directory and compare the result with the published table.
   No test names the listed releases, so none has to be edited. If one fails, that is a finding.
5. **Pull request, merge and release** as above. `git diff` should show only the files named here.

`node test/rehearse-release.mjs` rehearses steps 1 and 3 and the `npm test` of step 4 on a copy, with made-up admissions (a few
minutes). It leaves out two test files whose socket paths do not fit in the copy, and says so.

## 10. Before calling it stable

agent-link is a macOS preview until these are done. Each needs the owner: an account, a machine or other people.

1. **Publish the package.** On [npmjs.com](https://www.npmjs.com/) sign in and create an organization named `tanxarx`: a scope belongs to an organization, or to a user, of that name. Run `npm login`,
   then `npm whoami`. Then follow **Release** in [section 9](#9-package-and-release). Afterwards make the registry command the install in the README, in [setup](docs/setup.md#updating) and in
   [compatibility](docs/compatibility.md#when-your-codex-is-refused), and check it on an empty account: `npm install -g @tanxarx/agent-link && agent-link --version`.
2. **Turn on private vulnerability reporting,** which [SECURITY.md](SECURITY.md) names and which was off on 26 December 2026: run `gh api -X PUT
   repos/tanxarx/agent-link/private-vulnerability-reporting`, or use the repository's security settings. `gh api repos/tanxarx/agent-link/private-vulnerability-reporting` then says `{"enabled":true}`.
3. **Run [the WSL2 check](docs/wsl2-check.md)** on a real Windows machine, with the packed file of the release. Put its record in that page. Only then change "WSL2 verification pending", in
   the places that the page names and in [compatibility](docs/compatibility.md).
4. **Test with five unfamiliar users,** on both platforms. Give each a computer that meets the README's prerequisites and only the link to the README, and do not help.
   - Pass: five of five get a matched reply (`agent-link doctor` says that one is on record) within five minutes each, counted from after the prerequisites.
   - Then each repeats the exchange after an upgrade, and removes agent-link with the README's commands. Their own settings are as before.
   - Record every intervention as an onboarding defect: one issue each, with the README line where it happened.
5. **Record the two terminals.** Follow the README's first exchange on a clean account, with both windows visible, until the answer arrives. Keep names, folders and other sessions out of
   the picture. Add it under "First exchange". The page has no placeholder for it.
6. **Go through the [open issues](https://github.com/tanxarx/agent-link/issues).** The builds of the release plan filed their narrow findings there. Fix or accept each one, and say in the changelog which stay open.
