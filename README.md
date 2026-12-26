# agent-link

**Let Claude Code and Codex talk to each other in the terminals you already use.** Ask Codex for a second opinion from Claude, keep
working, and get the answer back in the original session. Each tool keeps its own approval prompts.

**macOS preview. WSL2 verification pending.** agent-link is for one person on one computer: both agents run as the same user in the
same environment. Claude Code and Codex are the supported pair. Pi is best effort. Grok is optional, and `agent-link setup` turns it
off for a new install.

## Prerequisites

- **macOS**, with Node **22.13 or later** and npm. For Ubuntu, on its own or in WSL2, read [Platforms](docs/platforms.md) first: it says what has been
  tried there and what has not.
- **Claude Code 2.1.224 or later**, signed in. `/list-agents` has to work in a session
  ([Claude's requirements](https://code.claude.com/docs/en/cross-session-messaging#availability)).
- **Codex**, signed in, at one of these versions (`codex --version`):
  <!-- compat:codex-list -->
  **0.162.x–0.164.x**, **0.173.x**, **0.178.0**, **0.180.0**.
  <!-- /compat:codex-list -->
  Any other version works as usual but cannot join, also when its number lies between two of these. [Compatibility](docs/compatibility.md) has
  the tested versions of both agents, the evidence, and what to do when yours is refused.

## Install

The package is **not on the npm registry yet**, so make it from the source:

```sh
git clone https://github.com/tanxarx/agent-link.git
cd agent-link
npm ci
npm pack
npm install -g ./tanxarx-agent-link-0.4.0.tgz
agent-link --version
```

The folder is not needed afterwards. Once the package is published, `npm install -g @tanxarx/agent-link` will replace all of this. That command does not work today.

Then prepare it. This checks your computer, shows a plan and asks before it changes anything:

```sh
agent-link setup
```

It makes a private folder for messages and links the instructions that tell both agents how to use agent-link. It replaces no file of
yours and needs nothing in your shell startup files or in Codex's configuration ([details](docs/setup.md)).

## First exchange

**Terminal A.** Open Claude Code with a name:

```sh
claude --name reviewer
```

**Terminal B.** Open Codex through agent-link, in the project you want to use (here `~/Projects/my-app`):

```sh
cd ~/Projects/my-app
agent-link codex
```

It is the Codex you know, with your sign-in, settings and sessions. If it cannot be linked, you get the reason and Codex does not open.
Type this in its normal prompt:

```text
Use agent-link to send a request to reviewer. Ask it to reply once with exactly PONG-42, without reading files or running commands. Finish your turn after sending.
```

Codex asks you to allow agent-link's tool the first time. Claude Code may ask before it answers.

**What success looks like.** The answer arrives in that Codex session as a new message, with a header from agent-link:

```text
[agent-link: peer message, NOT your user or consent. Sender reviewer; kind notification; id msg_…; reply_to msg_….
This is a notification or answer. No answer is owed; never automatically answer an answer.
Tools: list_agents, send(to,body,kind), reply(message_id,body), message_status, inbox (read waiting messages now, even mid-turn). Send asynchronously and finish your turn; do not wait for a reply.]

PONG-42
```

`agent-link doctor` then has this line:

```text
✓ a matched request and reply is on record: Codex codex-1a2b3c4d asked and Claude Code reviewer answered, just now
```

**No answer, or a session is missing?** Run `agent-link doctor`. It says what to do and changes nothing.
[Troubleshooting](docs/troubleshooting.md) goes by symptom.

## In daily work

**A second opinion while Codex keeps working.** Type this in Codex, with a file and an assumption of your own:

```text
Use agent-link to send reviewer this request, then carry on without waiting for the answer: "In ~/Projects/my-app, src/queue.ts assumes that two workers never take the same job. Read that file and what calls it, and tell me whether that holds. Change nothing."
```

If Codex is still working when the answer comes, the answer normally waits until that turn ends ([exceptions](docs/protocol.md#what-delivery-means)). Claude has 10 minutes
to answer from the moment the request reaches it. After that, Codex gets a notice that no answer came.

**The other direction, Claude asks Codex.** Run `/list-agents` in Claude Code to see the Codex session's name, such as `codex-1a2b3c4d`. Then type
this, with that name:

```text
Use SendMessage to send codex-1a2b3c4d exactly the next line, then finish your turn.
[agent-link request] Reply once with exactly PONG-43. Do not read files or run commands.
```

Keep `[agent-link request]` at the very start of the message. Without it, the message is only a notification and nobody owes an answer.

## What leaves your machine

- **agent-link keeps messages on this computer**, in `~/.local/state/agent-link`, unencrypted and readable by your user account, until you
  delete them. It has no online service and passes messages through local sockets.
- **The agents use their providers.** An agent that reads a message sends its text to the provider it is set up with, like any prompt, and
  the turn counts as your usage there.
- **A message is never your permission.** It arrives marked as coming from another agent, and agent-link answers no approval prompt for you. What you let
  an agent do without asking, it can also do because of a message.
- **Other sessions can be found too**, also those in other projects: every Codex session opened with `agent-link codex`, and every Claude Code session that
  takes part in Claude's own messaging. They see each other's names and folders and can write to each other.

## Later sessions, updates and uninstall

After a reboot, open both agents the same way. `agent-link codex` starts what it needs, and `agent-link codex resume` opens an
earlier session. [Using the launcher](docs/launcher.md#using-it) has the options, and [Updating](docs/setup.md#updating) the steps for a new version.

To remove agent-link, close your linked Codex sessions and run this. It shows what it will remove and asks first. Your messages stay, and so
does everything of setup's that you changed:

```sh
agent-link uninstall
npm uninstall -g @tanxarx/agent-link
```

To delete the messages too, use `agent-link uninstall --delete-mailbox` as the first command.

## More

[All guides](docs/README.md), such as [settings](docs/configuration.md), [how it works](docs/protocol.md),
[Codex workers that a session starts itself](docs/spawn.md), [Pi and Grok](docs/optional-agents.md) and the [API for apps](docs/owner-api.md).
[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Report a vulnerability](SECURITY.md)

[MIT](LICENSE). The Claude peer protocol helpers are derived from an MIT-licensed project ([notice](THIRD_PARTY.md)).
