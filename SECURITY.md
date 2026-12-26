# Security

## Report a vulnerability

Use GitHub's private vulnerability reporting: open
[Report a vulnerability](https://github.com/tanxarx/agent-link/security/advisories/new) in this repository's **Security** tab. Only you and the maintainer can
read it there.

If GitHub does not offer you that form, open an ordinary issue that says only that you want to report a vulnerability privately, without any
detail, and wait for an answer.

Please say what an attacker can do and what they need for it, the output of `agent-link --version`, your platform, and the steps. Leave out private
names and message texts. One person maintains agent-link, so there is no promised response time.

Only the newest version gets fixes. The current one is a preview.

## What agent-link protects, and what it does not

agent-link is a tool for one user on one computer. It has no accounts and listens on no network port.

**What the code enforces:**

- **Other users of the computer stay out.** The state directory has to be a folder of yours that nobody else can enter (mode 0700); otherwise the daemon
  does not start. Its sockets have mode 0600.
- **A message is not your consent.** agent-link marks each message that it delivers as coming from a peer. It answers no approval or folder-trust question of Claude Code or
  Codex, and passes no option that loosens their permissions. An entry with pre-approval for agent-link's own tools is made only when you ask for it.
- **A Codex session cannot choose who it is.** Its identity comes from what Codex attaches to a tool call, never from the model's arguments.
- **An answer belongs to one request.** It is matched by the request's id, and a message for a session that closed is not given to another one.
- **Shared diagnostics are redacted.** `agent-link doctor --json` leaves out session names, folders, your user name and message texts. `agent-link logs`
  leaves out folders, quoted text and the names of known sessions, but can hold other words.
- **Setup and uninstall change only what setup made** and nobody changed since.

**What it does not protect against:**

- **Programs that run as you.** Any of them can read the mailbox, which is not encrypted, and use the daemon's socket.
- **A message that talks an agent into something.** The agent that receives it acts under its own settings. What you let it do without asking, a message can make it do.
- **A false name from a Claude Code or Pi session.** The sender's claim is checked against running processes. That is not cryptographic proof.
- **Grok in leader mode**, which in the tested setup runs tools without asking ([details](docs/optional-agents.md)).

**In scope** is whatever breaks a line of the first list, or lets agent-link send your data off the computer, run a command for somebody else, or delete or change files that
are not its own. A weakness in Claude Code, Codex, Pi or Grok themselves goes to their makers.
