# The WSL2 check

Follow this on a real WSL2 machine to turn "WSL2 verification pending" into "verified". It takes about half an hour and uses your
own Claude Code and Codex accounts for about eight short turns. **Nobody has run it yet**, so a step that is wrong is a finding
too. Read the [rules for WSL2](platforms.md#rules-for-wsl2) first.

Type everything in the Ubuntu terminal, except where it says PowerShell. Do each step in order and stop at the first result that
differs. Then fill in [the record](#record).

## 1. The machine

In PowerShell:

```powershell
wsl --version
wsl -l -v
```

**Expect** the Ubuntu distribution with `2` under `VERSION`. In Ubuntu:

```sh
grep PRETTY_NAME /etc/os-release
uname -r
echo "$SHELL $XDG_RUNTIME_DIR $(umask)"
command -v node npm claude codex
node --version
claude --version
codex --version
```

**Expect** a kernel name with `microsoft` and `WSL2`, four paths of which none begins with `/mnt/`, Node 22.13 or later, Claude Code
2.1.224 or later, and a Codex version from the [README's list](../README.md#prerequisites). Copy the output into the record. Start
`claude` and `codex` once each, sign in if they ask, and quit.

## 2. Install the packed file

Use the exact file under test. Its CI run holds it as the artifact `package-1`; or make it from a clean checkout of the commit with
`npm ci && npm pack`. From the folder that holds it:

```sh
sha256sum tanxarx-agent-link-*.tgz
npm install -g ./tanxarx-agent-link-*.tgz
command -v agent-link
agent-link --version
agent-link help | tail -1
```

**Expect** a path that does not begin with `/mnt/`, the version with its commit, and a last line that begins
`On this machine: messaging; worker spawning is macOS-only for now`.

```sh
time agent-link spawn codex --name w1 --cwd ~ --json
ls ~/.local/state/agent-link
```

**Expect** `"state": "unsupported"` within a second or so, and `No such file or directory` for the folder, if agent-link never ran here
before.

## 3. Settings

```sh
mkdir -p -m 700 ~/.local/state/agent-link
[ -e ~/.local/state/agent-link/config.json ] || echo '{ "grok": false }' > ~/.local/state/agent-link/config.json
agent-link templates ~/.config/agent-link/install
cat ~/.config/agent-link/install/codex-mcp.toml
```

Paste what the last command printed at the end of `~/.codex/config.toml`. Then `codex mcp list` has to show `agent-link` as enabled.

If a Codex background server is already running, it does not have this entry yet. With no Codex work open, run
`codex app-server daemon restart`.

## 4. Two sessions

Terminal A:

```sh
mkdir -p ~/wsl2-check && cd ~/wsl2-check
claude --name reviewer
```

Run `/status` in it. **Expect** a `Peer address` that begins with `uds:/`. Copy it into the record.

Terminal B:

```sh
cd ~/wsl2-check
codex app-server daemon start
codex --remote "unix://$(agent-link ensure)" -C "$PWD"
```

Codex may ask whether you trust the folder. Answer it yourself. Terminal C:

```sh
agent-link list
agent-link candidates
```

**Expect** three rows in `list`: `reviewer` (`claude`), one `codex-…` (`codex`) and the `agent-link` service. `candidates` prints `[]`.
If Codex is missing, send it one short prompt and look again.

## 5. A request in each direction

**Codex to Claude.** Type this in Codex:

```text
Use agent-link to send a request to reviewer. Ask it to reply once with exactly PONG-42, without reading files or running commands. Finish your turn after sending.
```

**Expect** the request in Claude, and then `PONG-42` in the same Codex session as a new message.

**Claude to Codex.** Run `/list-agents` in Claude. **Expect** the `codex-…` name. Then type this, with that name:

```text
Use SendMessage to send codex-1a2b3c4d exactly the next line, then finish your turn.
[agent-link request] Reply once with exactly PONG-43. Do not read files or run commands.
```

**Expect** `PONG-43` in Claude. In terminal C:

```sh
agent-link trace
```

**Expect** four messages. Each of the two requests has `"request_state": "answered"`, and each answer names its own request in
`in_reply_to`. No answer arrived twice, and neither agent answered an answer.

## 6. Ordinary Codex still works

In a new terminal, without `--remote`:

```sh
cd ~/wsl2-check && codex
```

Send it `Say hello`. **Expect** a normal answer. `agent-link list` in terminal C still shows only the Codex session from step 4. Quit
this one.

## 7. Shut WSL down

Leave both sessions open, as a sudden stop would. In PowerShell:

```powershell
wsl --shutdown
```

Open Ubuntu again. Terminal C:

```sh
agent-link status
```

**Expect** an error (`ECONNREFUSED` or `ENOENT`): nothing is running yet. Now repeat step 4, then:

```sh
agent-link status
agent-link trace
cat ~/.local/state/agent-link/daemon.log
```

**Expect** that `agent-link ensure` started the daemon without any clean-up by hand, that the four earlier messages are still there, and
that the log shows no repeating error. A `stub socket collision` that does not come back is harmless: process numbers start again
after a shutdown. Repeat step 5 with `PONG-44` and
`PONG-45`: `agent-link trace` now shows **eight** messages, the four earlier ones and four new ones, with all four requests answered.
Then repeat step 6.

## 8. Take it out

```sh
agent-link stop
npm uninstall -g @tanxarx/agent-link
```

Remove the two `agent-link` tables from `~/.codex/config.toml`. **Expect** ordinary `codex` and `claude` to work as before.

## If a session is missing

| `agent-link candidates` says | It means |
|---|---|
| `START_TIME_MISMATCH` | This Claude Code version records a process's start in another way than the one agent-link knows |
| `SOCKET_OUTSIDE_ALLOWED_DIR` | Claude's socket is in a folder agent-link does not look in: compare its `Peer address` with [the list](platforms.md#what-is-different-on-linux) |
| `UNTESTED_VERSION` | The Codex background server is not one of the supported versions ([what to do](compatibility.md#when-your-codex-is-refused)) |
| `[]` | Codex was started without `--remote`, or Claude has no `Peer address` |

Put the `code` and `reason` in the record. Leave out message texts and personal paths.

## Record

Copy this table for each run and add it here with a pull request. A run counts as verified only if every step gave the expected result.

| | |
|---|---|
| Date, and who ran it | |
| Windows, `wsl --version`, kernel | |
| Ubuntu version, shell, `XDG_RUNTIME_DIR`, umask | |
| Node, Claude Code, Codex (CLI and background server) | |
| agent-link version and commit, `sha256sum` of the file | |
| Claude's `Peer address` folder | |
| 1 machine · 2 install · 3 settings · 4 sessions | |
| 5 Codex to Claude (`PONG-42`) · Claude to Codex (`PONG-43`) | |
| 6 ordinary Codex | |
| 7 after `wsl --shutdown`: start, old messages, both directions, ordinary Codex | |
| 8 removed | |
| What differed from the text | |
| Result: verified, or failed at step | |

**Runs so far:** none.

After a verified run, change the status in [platforms.md](platforms.md) and the [README](../README.md#supported-platforms) for the
versions in the record.
