# Setup and uninstall

`agent-link setup` prepares agent-link for the agents on this computer. `agent-link uninstall` takes that back. Both show what they will
do and ask before they do it. `--dry-run` shows it and ends; `--yes` answers the question in advance, and is needed where no terminal can.

One rule holds for both: **a thing is changed or removed only if setup made it and it is still exactly as setup made it.** Everything else
stays, and is named.

## What setup does

1. **It checks** Node with SQLite (Node 22 may print a warning that SQLite is experimental), `codex` and `claude` on `PATH` (each has to answer `--version` as that program does, so another program or a
   wrapper that leads back here is passed over), the state directory, the length of socket paths, and the folders of both agents. If something
   would keep agent-link from working, setup says what to do, changes nothing and ends with 1. With only one of the two agents it goes on for that one.
2. **It says what is there already:** [another install](#another-install-on-the-same-computer), settings that turn something off, an untested version.
3. **It shows the plan**, and after a yes makes what is missing:

| What | Where | When |
|---|---|---|
| The state directory, private to you | `~/.local/state/agent-link`, or `AGENT_LINK_STATE` | if it does not exist |
| `config.json` with Grok off | in the state directory | if there is none, and no Grok session has used this mailbox |
| The [instructions](../skills/agent-link/SKILL.md) for Claude Code, as a link into this install | `~/.claude/skills/agent-link`, or under `CLAUDE_CONFIG_DIR` | if Claude Code was found and nothing has that name |
| The same for Codex | `~/.agents/skills/agent-link`, whatever `CODEX_HOME` says | if Codex was found and no skill has that name, there or in its older folder `<CODEX_HOME>/skills` |
| `setup.json`, the list of the above | in the state directory | always |

`--no-claude-instructions` and `--no-codex-instructions` leave one of the links out. Messages work without them: each message says how to answer it.
Setup changes no permission or approval, and nothing about which messages Claude Code accepts. It starts nothing.

Run it again after you moved or updated the package: it points what it made to the new place. If nothing is to be done, it says so and changes nothing.

### The entry in Codex's configuration (optional)

`agent-link codex` needs no entry, because it gives its own Codex server agent-link's tools. An entry in `config.toml` is needed for
[spawned workers](spawn.md), the [zsh launcher](launcher.md) and `"codex": { "server": "managed" }`. To add it:

```sh
agent-link setup --codex-config
```

It goes at the end of the file, after a copy of the file into the state directory. If Codex has an entry named `agent-link` already, none is added.

- **Approval.** The entry approves nothing, so Codex asks before it uses one of agent-link's tools. A spawned worker stops there until somebody
  approves in its window. `--codex-config --approve-tools` lets Codex use agent-link's own tools without asking, in every session: listing sessions, reading
  waiting messages, sending and replying. It covers no other tool. To take it back, run setup with `--codex-config` alone.
- **Which server `agent-link codex` uses.** Without a setting, an entry would move it to Codex's background server. In a `config.json` that setup made,
  it therefore sets `"codex": { "server": "own" }`. A `config.json` of yours is not changed: if it does not say which server to use, setup asks you to
  write that first, and changes nothing.

## What uninstall does

```sh
agent-link uninstall
```

1. If a LaunchAgent, or on Linux a systemd user unit, starts the daemon on this state directory, it would start it again at once. Uninstall names it, its file
   and the commands that remove it, changes nothing and ends with 1. Run it again afterwards. It never calls the service manager itself. Uninstall
   believes a service only in the plain form that agent-link writes: a direct command, one literal state directory, no `HOME` of its own. Any other that
   names agent-link or its daemon has to go first as well, also one that never starts the daemon: a wrong guess could cost you your messages. Looked at are `~/Library/LaunchAgents` and the user units in `~/.config/systemd/user` and
   `~/.local/share/systemd/user`; something else that starts the daemon, such as a login item or cron, is not found.
2. It stops the daemon, if it is this install's. While a linked Codex is open it refuses, unless you add `--force`.
3. It removes what setup made and nobody changed. It takes its entry out of Codex's `config.toml` and leaves the rest of that file as it is. If a
   setting for the entry stands beside it (Codex writes one when you always allow a tool), the entry stays and is named: Codex does not start with only
   that setting. Folders go if they are empty. What stayed is still on the list, for the next time.
4. Your messages stay. `--delete-mailbox` deletes them for good.

The last step is npm's: `npm uninstall -g @tanxarx/agent-link`.

## Updating

Install the new package the way you installed the first one. Then close your linked Codex sessions and stop the daemon. It refuses while one is still
open, unless you add `--force`:

```sh
agent-link stop
```

The next `agent-link codex` starts the new version. Your messages, settings and sessions are kept: `agent-link codex resume` opens a session again. Run
`agent-link setup` once more, so that the links it made follow the new package. Installing changes no settings and starts nothing. A Node version
manager keeps separate global packages for each Node version, so install agent-link again after a change of Node. If a [service](daemon.md#start-it-at-login-macos-optional) runs the
daemon, use `agent-link restart` instead of `stop`.

## The instructions for agents

[`skills/agent-link/SKILL.md`](../skills/agent-link/SKILL.md) tells a session how to use agent-link: finding peers, requests and replies in each agent, what
delivery states mean, how to treat a message from a peer, and how to report a session that has not joined. It is the one source of these rules for agents.
Messages work without it, because each received message says how to answer. `agent-link setup` links them for Claude Code and Codex. To do it by hand from the installed package, run this. It leaves
a skill alone that you already have under that name:

```sh
mkdir -p ~/.claude/skills ~/.agents/skills
[ -e ~/.claude/skills/agent-link ] || [ -L ~/.claude/skills/agent-link ] || ln -s "$(npm root -g)/@tanxarx/agent-link/skills/agent-link" ~/.claude/skills/agent-link
[ -e ~/.agents/skills/agent-link ] || [ -L ~/.agents/skills/agent-link ] || ln -s "$(npm root -g)/@tanxarx/agent-link/skills/agent-link" ~/.agents/skills/agent-link
```

## Another install on the same computer

Setup changes nothing of another install. It names each part it finds, with the install and the state directory it belongs to, and how to end it:
a running daemon (also one that was started for another Codex background server), a LaunchAgent or systemd user unit, a line in a zsh startup file that loads the generated `codex`
function, an entry in Codex's configuration, links to instructions, and another `agent-link` on `PATH`. Only one daemon can use a state directory. On another state directory, sessions do
not see the ones here.

To move from a checkout to the package: stop the daemon with the checkout's `agent-link stop`, remove what setup names, and run setup again. The state
directory with the messages stays the same.

`agent-link doctor` says which things on setup's list are gone or changed ([what that means](troubleshooting.md#what-setup-made)).

## For other parts of agent-link

`readManifest(stateDir)` in `src/owned.ts` returns what setup made, or `null` if it has not run for that state directory. It reads
`<state>/setup.json` and changes nothing. It throws, with a message for people, if that file is not one that setup wrote, or is from a newer agent-link.

```ts
type Manifest = { format: 1; version: string; root: string; entries: Entry[] };   // the package that setup ran from last
type Entry =
  | { kind: 'directory'; path: string }
  | { kind: 'file'; path: string; text: string; before?: string }                 // a whole file, with its content
  | { kind: 'link'; path: string; text: string; before?: string }                 // a symbolic link, with its target
  | { kind: 'block'; path: string; text: string; before?: string;                 // a part of a file of the user's
      made: boolean; backups: { path: string; sha256: string }[] };               // made: the file is setup's too
```

`before` is there only while a change is under way. `look(entry)` compares an entry with what is on disk: `ours` (as setup made it), `gone` or `changed`.
`findClaude()`, `daemons(stateDir)`, `shellLaunchers()` and `codexEntry(bin)` in `src/found.ts`, and `services()` with `startsHere(service, stateDir)` in
`src/services.ts`, say what else is there. All of them only read.
