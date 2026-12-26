# Changelog

Notes for earlier versions are on the [releases page](https://github.com/tanxarx/agent-link/releases).

## 0.4.0

Released on 2026-12-26.

### New

- **`agent-link codex`** opens Codex linked to agent-link from bash or zsh, with every Codex argument. It needs no entry in Codex's
  `config.toml`, no shell startup line and no service: agent-link starts a Codex server of its own and ends it after the last window
  closes. When the agent-link daemon restarts, a running turn finishes first, and then open windows resume on a new server. Plain
  `codex` is untouched. An install that already has the entry keeps using Codex's own server.
  ([findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-12-26-owned-codex-server.md))
- **`agent-link setup`** checks what agent-link needs, names what another install left, shows a plan and asks before it changes anything. It
  links the instructions for Claude Code and Codex and turns Grok off for a new install. `--dry-run` only shows the plan. An optional
  `--codex-config` adds the entry that spawned workers need; it approves no tool unless you add `--approve-tools`.
- **`agent-link uninstall`** takes back what setup made and you did not change. Your messages stay unless you add `--delete-mailbox`.
  ([setup and uninstall](docs/setup.md))
- **A request says how to answer it in the session that gets it**: Claude Code reads about `SendMessage`, Codex about agent-link's `reply` tool.
- **A license.** agent-link is free to use, change and share under the [MIT License](LICENSE).
- **An installable package**, `@tanxarx/agent-link`, with the commands `agent-link`, `agent-linkd` and `agent-link-mcp`. It holds only
  what an installed copy needs. It is not on the npm registry yet: the README shows how to install it from a packed file.
- **`agent-link --version`.** A build that is not exactly a release also names its commit.
- **`agent-link stop`** stops the daemon that your state directory's own record names, and nothing else. It refuses while a linked
  Codex session is open; `--force` cuts it off.
- **`agent-link doctor`** says why two agents do not reach each other, what to do and how to check it, without changing anything or using a
  model. `--json` is a report without names, folders and message texts. [Troubleshooting](docs/troubleshooting.md) goes by symptom.
- **`agent-link test <session> <session>`** proves one real request and its answer each way between two sessions that you choose.
- **`agent-link restart`** restarts the daemon when nothing uses it, and **`agent-link logs`** shows its latest errors.
- **`agent-link status` counts agents**: `agents.joined` leaves agent-link's own service out, and `adapters` says what is only enabled. The
  older fields are unchanged. `hello` also names the daemon's commit.
- **Messaging on Linux.** agent-link finds Claude Code sessions on Linux, and its messaging tests run on Ubuntu for every change. Real
  sessions inside WSL2 have not been tried: WSL2 verification is pending. [Platforms](docs/platforms.md) says what works where, and
  [the WSL2 check](docs/wsl2-check.md) is the run that is missing.
- **A short first page.** The README goes from install to a first answered request in two ordinary terminals, shows what success looks like, and says what
  leaves your computer. Everything else has a guide of its own, listed in [docs/README.md](https://github.com/tanxarx/agent-link/blob/main/docs/README.md).
- **[Contributing](https://github.com/tanxarx/agent-link/blob/main/CONTRIBUTING.md)** and **[security](https://github.com/tanxarx/agent-link/blob/main/SECURITY.md)** pages: build and test with public tools only, and report a vulnerability privately.
- **`agent-link doctor` looks at what `agent-link setup` made** and says what of it is gone or changed, or that setup has not run.
- **[Compatibility](docs/compatibility.md)**: the Codex and Claude Code versions this release was checked with. A new install accepts
  exactly the listed Codex versions.
- **A refused Codex version says what to do.** `candidates`, `spawn` and the launcher name the version that was seen, the supported
  ones, how to update agent-link and a verified Codex version to use instead.

### Fixed

- A state directory with a space or an accent in its path now works for Codex sessions.
- agent-link looked for Codex's background server and Claude's sessions in `~/.codex` and `~/.claude` only. It now follows `CODEX_HOME` and
  `CLAUDE_CONFIG_DIR`.
- A relative `AGENT_LINK_SOCKET` meant another place for agent-link's tools in Codex, and could leave a daemon that `agent-link stop` did not reach
  ([#54](https://github.com/tanxarx/agent-link/issues/54), [#56](https://github.com/tanxarx/agent-link/issues/56)).
- The installed `agent-linkd` started nothing and reported success. It now starts, and says why when it cannot.
- The MCP server and the Grok client reported a version written in the code. Everything now reports the package's.
- The agent-link skill no longer assumes where agent-link is installed, which state directory it uses, or that another skill exists.
- The README's settings example turned Claude off and pointed Codex at a placeholder socket.
- An answer that finished just before the next message arrived could be lost ([#35](https://github.com/tanxarx/agent-link/pull/35)).
- When forwarding that answer failed, it was dropped and the sender got an expiry notice instead. It is now tried again until it is
  recorded once, and the request is never run a second time ([#46](https://github.com/tanxarx/agent-link/pull/46)).
- `agent-link spawn` waited 90 seconds and failed on systems other than macOS. It now says at once that worker spawning is macOS-only,
  and creates nothing.
- When the daemon could not start, `agent-link ensure` only named a log file. It now gives the reason, for example that `ps` cannot run.
- A state directory whose path is too long for a socket is refused with its length and the limit.

### Changed

- A message to an idle Codex or Grok session is delivered at once instead of at the next step ([#37](https://github.com/tanxarx/agent-link/pull/37)).
- The daemon uses less memory for each session that Claude can see, and reads less of the mailbox
  ([#39](https://github.com/tanxarx/agent-link/pull/39), [#40](https://github.com/tanxarx/agent-link/pull/40)).

### Upgrading from 0.3.0 in a checkout

`git pull && npm ci && npm run build`, then restart the daemon. Existing generated files, settings and messages keep working.
