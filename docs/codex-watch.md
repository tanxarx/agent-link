# Codex watcher: admitting new Codex releases automatically

Codex updates itself (the managed app-server daemon under `~/.codex/packages/app-server-daemon/`, and the
standalone CLI under `~/.codex/packages/standalone/`). agent-link only joins sessions whose app-server
version it has validated, so every update used to leave Codex sessions in Not Joined until someone
approved the release by hand. `dist/codex-watch.js` does that approval on the same evidence.

## What one run does

1. Reads which releases the two `current` links point at. Any release not already admitted (the built-in
   0.162.x–0.164.x, 0.173.x, 0.178.0 and 0.180.0, or `<state>/codex-admitted.json`) is a candidate. After an update it waits until the link is
   two minutes old, so the updater can finish.
2. For each candidate, stops at the first failing step:
   - `compare`: `scripts/compare-codex.mjs <baseline> <candidate>`. The baseline is the newest admitted release
     below the candidate, from disk or from the snapshot saved when it was admitted (`<state>/codex-surface/`).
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
   - `steady` (only for the managed daemon's release): `scripts/tui-steady.mjs --joins`, a real TUI on the
     owner's running app-server through an isolated proxy that admits the candidate.
   - `lifecycle` and `resume-fork`: `scripts/live-codex.mjs`, with the candidate as the isolated app-server
     and real TUIs in Superset panes. These run model turns.
3. Records the outcome in `<state>/codex-watch.json`, with every step's output under
   `<state>/codex-watch/runs/<version>-<time>/`:

| Outcome | What happens |
|---|---|
| all steps pass, with a complete surface | The surface snapshot is saved to `<state>/codex-surface/<version>/` and the release is added to `<state>/codex-admitted.json`; without a complete surface it can save, nothing is admitted (`retrying`). The running daemon re-reads the file within about 2 s: new sessions join, and open sessions refused for that version join without reconnecting (activity shows "unknown" until Codex's next status event). `hello.tested.codex` reports the newest admitted release. Notification: "Codex X admitted". |
| `compare` finds a difference | Nothing is admitted and no live check runs. Status `needs-owner`, notification "Codex X needs your review", once. The watcher never loosens the comparison rules; a person decides (as for 0.164) and then runs `node dist/codex-watch.js --reset X`. |
| anything else fails (Superset closed, flake, timeout, missing binary) | Status `retrying`; the next run tries again. Notification only on the 3rd consecutive failure. |

Admission is per exact release (0.165.0 does not admit 0.165.1; that release is qualified on its own).
Runs never overlap (claims in `<state>/codex-watch.claims/`; a run that sees another live run exits). The run log is `<state>/codex-watch.log`.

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
