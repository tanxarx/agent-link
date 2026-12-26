# Platforms

| Platform | Messaging | Worker spawning |
|---|---|---|
| macOS (Apple silicon, Intel) | **Preview** | **Preview** |
| Ubuntu on WSL2 | **WSL2 verification pending** | Not available: macOS only for now |
| Native Linux | Best effort | Not available: macOS only for now |
| Native Windows, WSL1 | Not supported | Not supported |
| One agent on Windows, the other inside WSL | Not supported | Not supported |

Claude Code and Codex are the supported pair. Both agents and agent-link have to run as the same user on the same system.

## What has been shown for Ubuntu

**WSL2 verification pending** means that nobody has recorded a run inside WSL2 yet. This is what there is:

| Shown, on GitHub's Ubuntu 24.04 runners, for every pull request | Not shown |
|---|---|
| The offline tests of the messaging core pass, from the same build as on macOS. The job's log counts them and names each test that did not run, with the reason. | Real Claude Code and Codex sessions on Linux, in either direction. |
| A real agent-link daemon carries a request each way between **stand-ins** for Claude Code and Codex, and matches each answer. | Anything inside WSL2: its clock, its runtime folder, `wsl --shutdown`. |
| The packed file installs with npm on Node 22.13, its commands run, and the daemon starts, refuses a second start and stops. | Codex's own background server on Linux. |

The stand-ins follow what Claude Code's Linux build does (read from version 2.1.224): where it puts its socket, how it records
when a process started, and its file modes. A later version may differ. A GitHub runner is not a WSL2 machine.

[The WSL2 check](wsl2-check.md) is the run that would change "pending" to "verified".

## Rules for WSL2

> **Untested.** Nobody has followed these on a WSL2 machine yet.

1. **One Ubuntu distribution, on WSL 2.** Install agent-link, Claude Code and Codex in it and use one user. `wsl -l -v` in
   PowerShell has to show version 2. A session in another distribution or on Windows cannot be reached.
2. **Linux builds of Node, Claude Code and Codex.** WSL puts the Windows `PATH` behind the Linux one, so a program that is missing
   in Ubuntu can start its Windows version instead. Nothing printed here may begin with `/mnt/`:

   ```sh
   command -v node npm claude codex
   ```

3. **The mailbox and the sockets on the Linux file system.** The default, `~/.local/state/agent-link`, is right. Do not point
   `AGENT_LINK_STATE` into `/mnt/c`: private folders and Unix sockets do not work there as agent-link needs.
4. **Projects under your Linux home**, such as `~/projects/my-app`, not under `/mnt/c`
   ([Microsoft's advice](https://learn.microsoft.com/en-us/windows/wsl/filesystems)).
5. **Start on demand.** No service is needed. WSL can stop everything in it when no terminal is open. The next `agent-link ensure`
   starts the daemon again, and stored messages are still there.

## What is different on Linux

- **Starting Codex.** `agent-link codex` works in bash and starts a Codex server of its own. Its tests run on Ubuntu with a stand-in for
  Codex; a real one has not been tried there. The generated [zsh launcher](launcher.md#the-codex-launcher) is for macOS. With
  agent-link's entry in Codex's configuration, these two commands do its main work:

  ```sh
  codex app-server daemon start
  codex --remote "unix://$(agent-link ensure)" -C "$PWD"
  ```

- **`spawn` is refused at once**, before it reserves a name or creates anything. A worker is tied to its terminal by proving which
  process is behind its connection, and agent-link can do that only on macOS. Messages do not need it. The `pid` of a Codex
  session is `null` for the same reason.
- **`ps` is not needed.** agent-link reads `/proc`. On macOS it needs `ps`, and the daemon says so when it cannot run it.
- **Claude's sockets** are found in `$XDG_RUNTIME_DIR/cc-socks`, `/run/user/<uid>/cc-socks`, the temp folder's `cc-socks` and
  `/tmp/cc-socks-<uid>`.
- **A socket path** may be 107 bytes long (103 on macOS).
- **Not for Linux:** launchd jobs (`templates` still writes the file), the Codex watcher, and Grok.
