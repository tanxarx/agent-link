# Compatibility

What this version of agent-link was checked with, and what to do when your Codex is refused. Package version and commit:
`agent-link --version`.

**Platforms:** macOS preview. WSL2 verification pending. [Platforms](platforms.md) says what works where. Everything below was checked
on macOS.

## Codex

agent-link links a Codex session only if its version is in this table. That holds on every computer: a new install accepts
exactly these.

<!-- compat:codex -->
| Codex version accepted | Version checked | Date | Evidence |
| --- | --- | --- | --- |
| `0.180.0` | 0.180.0 | 2026-12-24 | [findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-24-codex-0180.md) |
| `0.178.0` | 0.178.0 | 2026-12-16 | [findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-16-codex-0178.md) |
| `0.173.x` | 0.173.0 | 2026-12-03 | [findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-03-codex-0169-0173.md) |
| `0.164.x` | 0.164.0 | 2026-10-24 | [findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-24-codex-0164.md) |
| `0.163.x` | 0.163.0 | 2026-10-16 | [findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-16-codex-0163.md) |
| `0.162.x` | 0.162.1 | 2026-10-15 | [findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-acceptance.md) |
<!-- /compat:codex -->

**The newest entry is the recommended one.**

**Nothing is inferred from a version number.** A release between two entries, or newer than all of them, is refused until it has been
checked itself. The rows that end in `.x` are the only exception. They are from before December 2026 and accept every patch of that
minor version, of which one was checked. New rows are always one exact release.

**What "verified" means.** The release was run with real Codex windows on a Mac: a session joins, a request reaches the other
session and its matched answer comes back, an approval waits for the person, a busy session is not interrupted, and resumed, forked
and closed sessions are followed. Every release after the first was also compared with an earlier one, on the parts of Codex's
app-server protocol and command line that agent-link uses. The evidence says what was run each time and what was not. It is not a
promise about every feature of Codex.

## Claude Code

agent-link does not refuse a Claude Code version. It needs one with
[cross-session messaging](https://code.claude.com/docs/en/cross-session-messaging#availability): 2.1.224 or later.

<!-- compat:claude -->
| Claude Code version checked | With Codex | Date | Evidence |
| --- | --- | --- | --- |
| 2.1.358 | 0.180.0 | 2026-12-25 | [pull request #39](https://github.com/tanxarx/agent-link/pull/39) |
<!-- /compat:claude -->

In that check a real Claude Code session listed the Codex session, sent it a request and received the matched answer. A request that
starts in Codex was last run with real Claude Code sessions in October 2026
([all routes](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-acceptance.md)); that record does not name the
Claude Code version. Other versions may work and are not verified.

## When your Codex is refused

`agent-link candidates` lists the session with the code `UNTESTED_VERSION`, and the launcher says it before Codex opens. The text names
the version that was seen and the versions that this agent-link supports.

Which version counts, and what happens then, depends on how you open Codex:

- **`agent-link codex`** starts a Codex server of its own, from the `codex` that your shell finds. With an unverified version it prints the
  text above and does not open Codex. Plain `codex` still opens it, without agent-link. This server is separate from Codex's background
  server, and the two can be different versions: agent-link keeps one server per version, and 0.179.0 and 0.180.0 ran side by side in
  [the check](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-26-owned-codex-server.md).
- **The zsh launcher**, and `agent-link codex` on an install that has agent-link in Codex's configuration, use Codex's background server.

**Codex itself keeps working.** A refused session is an ordinary Codex session: it only cannot send or receive agent-link messages.
You can stay on it and do nothing.

**A window that was open while Codex was replaced.** With `agent-link codex`, an open window needs its server started again after a restart
of the agent-link daemon. If your Codex was replaced in place by an unverified version in the meantime, agent-link does not start it, and
the window stays at "Couldn't reconnect to the app server". `agent-link candidates` says why. Close the window and open the session
again: it is kept. Codex's own installer keeps the old version beside the new one, and there the window comes back.

For the background server, the version that counts is its own, which can differ from `codex --version` and which Codex can update by
itself. To see both:

```sh
codex app-server daemon version
```

Then do one of these:

**1. Update agent-link**, if [this page on GitHub](https://github.com/tanxarx/agent-link/blob/main/docs/compatibility.md) lists your Codex
version by now. The package is not on the npm registry yet, so update your checkout. The last line stops the daemon and cuts off
linked sessions, so run it when none is working. The next launch starts the new daemon:

```sh
git pull
npm ci
npm run build
node dist/cli.js stop
```

If you installed the `agent-link` command from a packed file, run `npm pack` after `npm ci` instead, install the file whose name it
prints with `npm install -g ./<file>`, and then run `agent-link stop`. Once the package is on the npm registry, this is
`npm install -g @tanxarx/agent-link@latest` and `agent-link stop`.

**2. Use a version from the table.** This installs the newest one from npm, for example:

<!-- compat:install -->
```sh
npm install -g @openai/codex@0.180.0
```
<!-- /compat:install -->

If you installed Codex another way, that copy may still be the one your shell finds: check with `codex --version`. For
`agent-link codex` that is all. For the background server, restart it while no Codex session is working
([`agent_link_codex_restart`](launcher.md#restart-the-shared-codex-daemon)) and look at its version again. Not checked: whether a
background server that has already updated itself goes back to the older version this way. If it does not, wait for an agent-link that
lists your version.

Checking a new Codex release and publishing agent-link again takes a person, so there can be some days in between.

## Historical evidence

Records of earlier builds. They are not a claim that these checks ran for the current version. All twelve routes between Claude Code, Pi, Codex and Grok
passed a live run in October 2026 ([evidence and limits](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-acceptance.md)). [All dated records](https://github.com/tanxarx/agent-link/blob/main/docs/README.md#historical-evidence).

| Evidence | Scope / limitation |
|---|---|
| [`live-codex`](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-build-codex.md) | Two real visible same-folder Codex TUIs: production MCP request, exact receiver turn/correlated answer, membership removal on close. |
| `node scripts/tui-steady.mjs` (`--plugin-list`) | A real Codex TUI through an isolated, freshly built proxy in front of the running app-server stays on one tunnel for 12 s with no reconnect screens; `--plugin-list` compares the >16 MiB `plugin/list` reply direct vs proxied. Read-only; leaves the launchd daemon alone. |
| `live-peers` (October 2026) | Real Claude, Pi and Codex TUIs, six directed routes and correlated replies; earlier failed runs and parser repair are recorded, not hidden. This is a **three-harness** check. |
| [`grok-live`](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-grok.md) | Real Grok TUIs/leader and adapter, visible delivery, busy queue, ambiguity/close behavior and token identity via a **fixture MCP server**, not the production MCP. `ex1` and `ex5` below have the final production MCP and native lifecycle coverage. |

`npm run check:ex1` through `npm run check:ex6` are the acceptance commands of the first messaging build, with
recorded passes from then. `ex1` launches the real four-harness matrix, including **production Grok MCP**;
`ex5` adds real Codex human-approval wait/queue/close and Grok busy/switch/close checks. `ex6` combines
CLI/launcher/config tests with real native Codex resume/fork/cwd checks.

The [acceptance findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-acceptance.md) distinguish real TUI proof, native
protocol fixtures, offline tests and earlier failures. No persistent launchd installation or Grok
ask-first result is claimed. Unix socket paths must remain short, particularly on macOS.

What is tested now, on every change, without a real agent: [Contributing](https://github.com/tanxarx/agent-link/blob/main/CONTRIBUTING.md#what-ci-runs).
