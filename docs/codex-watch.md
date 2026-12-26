# Codex watcher: admitting new Codex releases automatically

Codex updates itself (the managed app-server daemon under `~/.codex/packages/app-server-daemon/`, and the
standalone CLI under `~/.codex/packages/standalone/`). agent-link only joins sessions whose app-server
version it has validated, so every update used to leave Codex sessions in Not Joined until someone
approved the release by hand. `dist/codex-watch.js` does that approval on the same evidence. A release that needs a
change in agent-link waits for the owner, or, if the owner turned repairs on, is repaired, merged and deployed (see
[Repair](#repair)).

## What one run does

1. Reads which releases the two `current` links point at. Any release not already admitted (built in, as listed in
   [Compatibility](compatibility.md), or in `<state>/codex-admitted.json`) is a candidate. After an update it waits until the link is
   two minutes old, so the updater can finish.
2. For each candidate, stops at the first failing step:
   - `compare`: `scripts/compare-codex.mjs <baseline> <candidate>`. The baseline is the newest admitted release
     below the candidate, or without one the newest admitted release, from disk or from the snapshot saved when it was admitted (`<state>/codex-surface/`).
     A subcommand the candidate removed fails the comparison unless agent-link's launcher only passes it through
     and the candidate's binary refuses it as an unrecognized subcommand (Codex 0.175.0 removed `apply` and
     `cloud`); such a word can never reach a TUI that agent-link did not join.
     The watcher decides from the comparator's verdict file, `<run>/compare-verdict.json` (`--verdict`), never
     from its output: `{ format: 1, baseline, candidate, verdict, failures, notes, surface }`, where `verdict` is
     `compatible`, `different` (a completed comparison that found a relied-upon change or removal, each named in
     `failures`) or `incomplete` (a release could not be read: no binary and no saved snapshot, an unreadable or
     malformed file). The script removes any verdict at that path when it starts and writes its own last, so a
     run that crashes or times out leaves none. The step passes only on a `compatible` verdict for exactly this
     baseline and candidate with exit 0, and immediately copies the verdict's `surface` into `<run>/surface`
     (all seven files present and readable). A `different` verdict with exit 1 and at least one failure is a
     difference; anything else (no verdict, a malformed one, one for another comparison, an exit code that
     contradicts it, a timeout) is retried. The rules themselves are `src/codex-compare.ts`.
     What passes without anyone looking: added optional properties (also on the one union variant agent-link uses),
     removed definitions that nothing relied upon refers to, and removed server requests that attention detection does
     not match. Four releases (0.169, 0.173, 0.178, 0.180) had stopped only for such changes.
   - `steady` (only for the managed daemon's release): `scripts/tui-steady.mjs --joins`, a real TUI on the
     owner's running app-server through an isolated proxy that admits the candidate.
   - `lifecycle` and `resume-fork`: `scripts/live-codex.mjs`, with the candidate as the isolated app-server
     and real TUIs in Superset panes. These run model turns.
3. Records the outcome in `<state>/codex-watch.json`, with every step's output under
   `<state>/codex-watch/runs/<version>-<time>/`:

| Outcome | What happens |
|---|---|
| all steps pass, with a complete surface | The surface snapshot is saved to `<state>/codex-surface/<version>/` and the release is added to `<state>/codex-admitted.json`; without a complete surface it can save, nothing is admitted (`retrying`). The running daemon re-reads the file within about 2 s: new sessions join, and open sessions refused for that version join without reconnecting (activity shows "unknown" until Codex's next status event). `hello.tested.codex` reports the newest admitted release. Notification: "Codex X admitted". |
| `compare` finds a difference | Nothing is admitted and no live check runs. With repairs on, the repair starts at once. Otherwise: status `needs-owner`, notification "Codex X needs your review", once; a person decides and then runs `node dist/codex-watch.js --reset X`. |
| anything else fails (Superset closed, flake, timeout, missing binary) | Status `retrying`; tried again after 10 minutes. The 3rd failure in a row gives a notification; with repairs on, a 3rd one of the live checks starts the repair instead. Later scheduled runs keep trying. |

An admission counts on this Mac only. Other people get it with the next release of agent-link
([how](../WORKFLOW.md#a-compatibility-only-release)).

Admission is per exact release (0.165.0 does not admit 0.165.1; that release is qualified on its own).
Runs never overlap (claims in `<state>/codex-watch.claims/`; a run that sees another live run exits). The run log is `<state>/codex-watch.log`.

## Repair

**Off unless the owner turns it on** with `"codexRepair": true` in `<state>/config.json`: a repair is merged and deployed
with nobody reading it. It is experimental, with known gaps
([open issues](https://github.com/tanxarx/agent-link/issues?q=is%3Aissue+is%3Aopen+%22Codex+repair%22)).

`src/codex-repair.ts`, only in the scheduled run of the primary checkout. It merges and deploys Codex-release repairs that
pass every gate; it does nothing else unattended.

0. **Baseline.** `main` is built and its whole suite run. If that fails, nothing starts. Here and before every later suite or
   live check it waits, up to two hours, while the machine is busy (load above 1.5 per core): time limits would fail.
1. **Worker.** `claude -p` edits a new worktree (`.build/r<release>`, branch `auto/codex-<version>`) from `origin/main`, given the
   failed run's logs and both releases' schemas. It runs restricted and sandboxed: no network, no local sockets, no
   writes outside the worktree, no reads of the owner's files (live state, logins, other projects), no owner settings or MCP servers, 45 minutes and $20 a round at most, three rounds. It may change
   `src/`, `test/`, `docs/` and `README.md`, but no script (the live checks judge it), nor the watcher, the repair or
   their tests. New tests go in new files; existing test files may only gain table rows and releases in lists, and change what
   they expect of the release itself. If a live check or any other expectation would have to change, it stops and says so.
2. **Gates.** They run in the watcher's own process, from the code on `main`, on a fresh checkout of the worker's commit
   (`.build/g<release>`), never in the worker's directory. In order: allowed paths, no links, nothing private (home paths,
   session names or ids) and no AI attribution, no other change to an existing test file (a case can be dropped without any test name going missing); an independent review by Codex (`codex exec`, read-only) before anything is executed; build and full suite, with nothing
   failed or skipped and every test that runs on `main` still running. Then, on a second checkout (`.build/l<release>`)
   that nothing of the repair's could write to: `BUILTIN_CODEX` admits the release; every live check, with
   `main`'s own scripts and real Codex sessions. Build and suite run in a macOS sandbox: no internet, no logins, not the live agent-link,
   Codex, Claude sessions or tmux, no writes outside the checkout and temporary directories. The live checks need all of
   that, so there the reviewed code runs as the owner, as it would once deployed (accepted by the owner, 2026-12-24). A rejected attempt is redone with the
   reason and never reaches GitHub.
3. **Merge.** A PR, then the GitHub review by Codex: its findings, or the owner's comments, start another round. A review
   that has started (summary comment, 👀, review record) is waited for; if none starts within 10 minutes it goes on.
   The watcher makes the merge commit itself, with exactly the tree the gates saw, and pushes it without force: GitHub
   refuses it if `main` moved even at that moment (`gh pr merge` cannot pin `main`), and otherwise shows the PR as merged.
   A PR that someone closed, or whose branch is no longer at the proven commit, is not merged; one closed in the very moment
   of the push still lands on `main` (git cannot ask GitHub whether a PR is open), but is not deployed.
   If `main` moved, it is taken in and every gate runs again.
4. **Deploy.** Exactly the merge commit, never what `main` became since, as in `WORKFLOW.md` section 6. The primary checkout
   must be on `main` without changes. The build goes beside `dist/`; it waits up to two hours until no Codex session is
   working, refused ones included; then swaps `dist/` and restarts the daemon. If within 90 s a session that was joined is not back, the daemon
   does not admit the release, or a Codex session is newly refused, the previous `dist/` is restored. New errors in the daemon's log are
   part of the notification. If `main` also held changes that were never deployed, the deploy is left to the owner.

| Result | What happens |
|---|---|
| deployed | The release is admitted and its surface saved. Notification "Codex X repaired", with the PR. If the surface cannot be saved the status stays `merged`, and later runs try only that. |
| merged, not deployed (a session is working, the checkout is not clean, undeployed changes) | Status `merged`, notification; later runs try only the deploy, or notice that the owner did it. |
| interrupted (a crash, a reboot) | Not started again: as for "not proven". |
| no worker did anything (unclean checkout, `main` fails its tests, a login, a usage limit) | Qualified again on the next run; at most three such tries per release. |
| not proven | Nothing is merged. The worktree is kept. Notification "Codex X needs you". It is not repaired again until `--reset`. A difference then waits (`needs-owner`); live checks keep being retried. |
| rolled back | The merge stays on `main`, the previous build runs, status `needs-owner`, notification. The same when someone puts an older build back by hand before the release was recorded. |

Until a release is admitted its sessions only show in Not Joined; nothing else stops working. Everything a repair did is
in the run's evidence directory.

## Install (owner action)

```sh
node dist/cli.js templates .build/install   # fresh output directory
cp .build/install/local.agent-link.codex-watch.plist "$HOME/Library/LaunchAgents/"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.agent-link.codex-watch.plist"
```

The job runs at load, whenever either Codex install directory changes, and every 3 hours. Its PATH puts
`~/.local/bin` (the owner's `codex`) before `~/.superset/bin` (the `superset` CLI the live checks drive). The
live checks need Superset running with a workspace for this checkout.

Manual use: `node dist/codex-watch.js` (one run), `--force <version> [--baseline <version>]` (qualify a release
even if admitted), `--reset <version>` (clear a `needs-owner` or `retrying` status).
