# Changelog

Notes for earlier versions are on the [releases page](https://github.com/tanxarx/agent-link/releases).

## 0.4.0

Not released yet.

### New

- **A license.** agent-link is free to use, change and share under the [MIT License](LICENSE).
- **An installable package**, `@tanxarx/agent-link`, with the commands `agent-link`, `agent-linkd` and `agent-link-mcp`. It holds only
  what an installed copy needs. It is not on the npm registry yet: the README shows how to install it from a packed file.
- **`agent-link --version`.** A build that is not exactly a release also names its commit.
- **`agent-link stop`** stops the daemon that your state directory's own record names, and nothing else.
- **First setup on macOS** in the README works on any Mac: plain Terminal, any folder, no Superset. It separates what is required
  from what is optional and shows a first request in both directions.

- **[Compatibility](docs/compatibility.md)**: the Codex and Claude Code versions this release was checked with. A new install accepts
  exactly the listed Codex versions.
- **A refused Codex version says what to do.** `candidates`, `spawn` and the launcher name the version that was seen, the supported
  ones, how to update agent-link and a verified Codex version to use instead.

### Fixed

- The installed `agent-linkd` started nothing and reported success. It now starts, and says why when it cannot.
- The MCP server and the Grok client reported a version written in the code. Everything now reports the package's.
- The agent-link skill no longer assumes where agent-link is installed, which state directory it uses, or that another skill exists.
- The README's settings example turned Claude off and pointed Codex at a placeholder socket.
- An answer that finished just before the next message arrived could be lost ([#35](https://github.com/tanxarx/agent-link/pull/35)).
- When forwarding that answer failed, it was dropped and the sender got an expiry notice instead. It is now tried again until it is
  recorded once, and the request is never run a second time ([#46](https://github.com/tanxarx/agent-link/pull/46)).

### Changed

- A message to an idle Codex or Grok session is delivered at once instead of at the next step ([#37](https://github.com/tanxarx/agent-link/pull/37)).
- The daemon uses less memory for each session that Claude can see, and reads less of the mailbox
  ([#39](https://github.com/tanxarx/agent-link/pull/39), [#40](https://github.com/tanxarx/agent-link/pull/40)).

### Upgrading from 0.3.0 in a checkout

`git pull && npm ci && npm run build`, then restart the daemon. Existing generated files, settings and messages keep working.
