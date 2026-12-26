# Troubleshooting

```sh
agent-link doctor
```

It looks at your setup, changes nothing and uses no model. Each line with `!` has a `do:` and a `check:`. It ends with status 1 when
something needs attention, else 0. What counts in the end is a request with its own answer, not a daemon that runs:

```sh
agent-link test <session> <session>
```

This is the one check that uses your models, about two turns in each session. It sends nothing itself. It prints a text to type in each of
the two windows, and passes when each session got the answer that belongs to its own request. Claude Code and Pi reach each other without
agent-link, so it cannot match their messages: name at least one Codex session. Names and ids are in `agent-link doctor`.

A line with `?` is a check that could not be made, and says why, for example because the daemon is not running (`NOT_CHECKED`), a Codex window's
address cannot be judged without it (`CODEX_WINDOWS_UNKNOWN`), a Claude Code session names no folder (`CLAUDE_FOLDER_UNKNOWN`), a file could not be
read (`CLAUDE_UNREADABLE`, `CLAUDE_SETTINGS_UNREADABLE`, and for what `agent-link setup` made `SETUP_UNREADABLE`, `SETUP_NOT_COMPARED`), or Codex's entry starts an unknown program (`MCP_NOT_KNOWN`). It does not count as fine.

## By symptom

| What you see | Look for these codes in `agent-link doctor --json` | What helps |
|---|---|---|
| `0 agents joined` | `NO_AGENTS` | Open Claude Code (`claude`), and Codex with `agent-link codex` |
| Nothing works at all | `DAEMON_NOT_RUNNING`, `DAEMON_SILENT`, `DAEMON_STARTING`, `DAEMON_OTHER_SOCKET`, `PAUSED`, `CONFIG_UNREADABLE`, `STATE_NOT_PRIVATE`, `SOCKET_PATH_TOO_LONG`, `SOCKET_SETTING_RELATIVE`, `NODE_TOO_OLD` | `agent-link ensure` starts the daemon; `agent-link logs` shows why it did not |
| Claude Code is missing | `CLAUDE_ABSENT`, `CLAUDE_OFF`, `CLAUDE_OTHER_CONFIG`, `CLAUDE_SOCKET_FOLDER`, `CLAUDE_REFUSED`, `CLAUDE_TOO_OLD` | In Claude Code, `/status` has to show a `Peer address` |
| Claude Code does not answer | `CLAUDE_REFUSES`, `CLAUDE_HOLDS`, `CLAUDE_TOOLS_DENIED`, `CLAUDE_NO_ANSWER` | See [below](#claude-code-is-open-and-does-not-answer) |
| Codex opens and is not linked | `CODEX_BYPASS`, `CODEX_NO_SESSION`, `CODEX_ABSENT`, `CODEX_OFF`, `CODEX_NOT_FOUND`, `CODEX_SETUP_UNREADABLE`, `CODEX_SERVER_SILENT` | Open it with `agent-link codex`; `agent-link codex resume` for a session you have |
| Codex has no agent-link tools | `MCP_MISSING`, `MCP_DISABLED`, `MCP_GONE`, `MCP_OTHER_INSTALL`, `MCP_OTHER_STATE`, `MCP_OTHER_SOCKET` | Only for an install that uses Codex's own server: correct its `agent-link` entry. In Codex, `/mcp` lists the tools |
| Codex's version is refused | `CODEX_UNTESTED`, `CODEX_SERVER_UNTESTED`, `CODEX_WINDOW_UNTESTED` | [Compatibility](compatibility.md#when-your-codex-is-refused) |
| The wrong session answers, or none after a restart | `NAME_SHARED`, `MAIL_NOT_REDIRECTED` | Use the id from `agent-link doctor`. A message for a session that closed is never given to a new one |
| Still the old version after an update | `OLD_DAEMON`, `SERVICE_OTHER_INSTALL` | `agent-link restart` |
| A message was accepted, and nothing came back | `MAIL_AWAITING_APPROVAL`, `MAIL_UNCERTAIN`, `MAIL_EXPIRED`, `MAIL_FAILED` | See [below](#what-a-messages-state-means) |
| Ubuntu on Windows (WSL2) | `PROGRAM_ON_WINDOWS`, `STATE_ON_WINDOWS`, `SESSION_ON_WINDOWS` | [Platforms](platforms.md#rules-for-wsl2) |
| Something that `agent-link setup` made is gone, or is not as setup made it | `SETUP_GONE`, `SETUP_CHANGED`, `SETUP_COPY` | See [below](#what-setup-made) |
| Doctor itself could not finish | `CHECK_FAILED` | Report it |

## Claude Code is open and does not answer

Claude Code can have a working socket and drop every message from other sessions without a word. Its own `/status` looks the same then.
Doctor reads the setting that decides this, `crossSessionInbound`, from the user's, the project's and the organisation's settings files, and
the `permissions.deny` rules for `SendMessage` and `ListAgents`. It cannot see settings that were given with `--settings`, by a server or by
device management, nor whether a message was let in.

In that session: `/list-agents` has to list the Codex session, `/status` has to show a `Peer address`, and `SendMessage` has to be allowed when
Claude Code asks. If you or your organisation turned messages off, agent-link leaves it that way.

## What setup made

`agent-link setup` keeps a list of what it made, and doctor compares each thing with what is there now.

- **Gone** (`SETUP_GONE`, marked `!`): run `agent-link setup` again. It makes what is still needed and shows its plan first. If you removed the
  thing on purpose, doctor keeps naming it as long as it is on the list; `agent-link uninstall` takes it off, together with what
  else setup made.
- **Changed** (`SETUP_CHANGED`, marked `·`): your version counts. Setup and uninstall leave it as it is, and nothing needs attention. The settings file is the usual
  case, because you may [change it](configuration.md).
- **A copy** (`SETUP_COPY`, marked `·`): before setup changes Codex's `config.toml`, it copies that file into the state directory. The copy is gone or was changed.
  Nothing needs it.
- **Not run** (`SETUP_NOT_RUN`, marked `·`): agent-link works without setup. What setup would do is in [Setup and uninstall](setup.md).

## What a message's state means

| State | Meaning |
|---|---|
| queued | Stored. The recipient is busy, or delivery is paused |
| awaiting human approval | Codex has it, and its turn waits for you in that window. For Claude Code this cannot be seen |
| submitted | Handed to the recipient. That does not show that it was read |
| answered | The answer to exactly this request is there |
| expired | No answer: 10 minutes passed, or the recipient closed |
| uncertain | It may or may not have arrived. agent-link never sends it again by itself. Look in the recipient's window, then `agent-link resolve <id> done` or `drop` |
| failed | Not delivered. `agent-link trace <id>` has the reason |

## Restart and logs

`agent-link restart` restarts the daemon, and works for one that launchd runs too. It refuses while a linked Codex window is open or a message
is queued, and when no daemon is running (`agent-link ensure` starts one). It has no `--force`: `agent-link stop --force` cuts things off and names them. A message that a session sends in the moment of the
restart is stored, and can then fail because its recipient had to join again; the sender is told.

`agent-link logs [--lines 20]` shows the latest errors of the daemon with their time, and without folders, quoted text and the names of known
sessions. They are in `<state>/errors.log`, which only the daemon writes. A crash of Node itself is not in there: its output goes to
`<state>/daemon.log`, or to `<state>/agentlinkd.log` when launchd runs the daemon. Those files also have what versions before 0.4.0 wrote.
`logs` names them and does not read them.

## Report a problem

[Open an issue](https://github.com/tanxarx/agent-link/issues/new/choose) and add the output of `agent-link doctor --json`. It is made for that:
sessions are called `claude-1` or `codex-1`, folders `~/…`, and message texts are never read into it.
