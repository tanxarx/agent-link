# Pi and Grok

Claude Code and Codex are the supported pair. These two are extra. agent-link does not install them.

## Pi: best effort

Pi takes part through **[pi-claude-link](https://github.com/alonw0/pi-claude-link)**, which gives it Claude Code's messaging. It needs no setting in
agent-link: Pi and Claude Code share one discovery path. For that reason `"peers": false` in the [settings](configuration.md) turns Claude Code off
too, and there is no setting for Pi alone. Pi was last checked with real sessions in October 2026 ([evidence](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-acceptance.md)).

## Grok: optional

Only Grok **1.0.52** can join; other releases are refused. `agent-link setup` turns Grok off for a new install. To turn it on, remove `"grok": false` from
`~/.local/state/agent-link/config.json`. The daemon reads that file when it starts. If one is running (`agent-link status` answers), run `agent-link restart`;
otherwise start it with `agent-link ensure`.

Grok needs its leader mode: `agent-link templates <folder>` writes `grok-config.toml`, which you review and merge into `~/.grok/config.toml` yourself. **Read
the accepted risk below first.** Then launch a visible Grok TUI:

```sh
grok --leader
```

Start a normal conversation yourself: **the home screen with no turn does not join**. The adapter
requires a matching live TUI PID/start time, a proven socket link to the configured leader,
resident roster membership, and conversation history. Saved history or leader residency alone
is not liveness. Discovery uses `~/.grok/active_sessions.json` and `~/.grok/leader.sock` by default.
agent-link attaches its own per-session MCP server through native `session/load`; there is no
shared static Grok MCP identity to configure manually.

Keep **one open session/tab per TUI process**. After `/new`, multiple open registry entries for
the same TUI make visibility ambiguous: **all that TUI's sessions fail closed and leave the
network**. Use a fresh single-session TUI to rejoin, and verify with `list`.

**Accepted risk, not an ask-first assurance:** Grok leader mode refuses a sandbox profile. The
approved/tested setup is unsandboxed with `permission_mode = "always-approve"`; a peer message can
therefore run tools without a prompt. agent-link does not remove a profile or change that mode;
a session retaining a sandbox profile stays off-network. A tested `--permission-mode default`
flag still did not make the leader ask. **Grok ask-first safety is not established or supported by
agent-link.** Native requests received by agent-link are refused, not approved, but that does not
prevent Grok itself from always-approving. See the [Grok findings](https://github.com/tanxarx/agent-link/blob/main/docs/findings-2026-10-15-grok.md).
