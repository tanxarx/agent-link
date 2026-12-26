# Guides

Start with the [README](../README.md): install, first exchange, uninstall. These pages have the rest.

## Using it

| Page | For |
|---|---|
| [Troubleshooting](troubleshooting.md) | A session is missing, or no answer comes: `agent-link doctor`, by symptom |
| [Setup and uninstall](setup.md) | What `agent-link setup` makes, updating, removing it, two installs on one computer |
| [The launcher](launcher.md) | `agent-link codex` and its options, the optional zsh launcher, files to install by hand |
| [Configuration](configuration.md) | The settings file and the environment variables |
| [The daemon and its commands](daemon.md) | Looking at messages, pausing, a service that starts at login |
| [Spawned Codex workers](spawn.md) | A session that opens, directs and stops Codex sessions in tmux (macOS) |
| [Pi and Grok](optional-agents.md) | The two optional agents, and the risk that comes with Grok |

## Reference

| Page | For |
|---|---|
| [How agent-link works](protocol.md) | Trust, how sessions join, the five tools, what delivery states mean |
| [Owner socket API](owner-api.md) | For apps: sessions, messages, events, settling an uncertain delivery |
| [Instructions for agents](../skills/agent-link/SKILL.md) | What Claude Code and Codex read about agent-link |
| [Changelog](../CHANGELOG.md) | What each version changes |

## Platforms and compatibility

| Page | For |
|---|---|
| [Compatibility](compatibility.md) | Tested Codex and Claude Code versions, their evidence, and what to do when yours is refused |
| [Platforms](platforms.md) | macOS, Ubuntu on WSL2, Linux: what was tried where |
| [The WSL2 check](wsl2-check.md) | The run that is still missing for WSL2, step by step |

## Contributors and maintainers

| Page | For |
|---|---|
| [Contributing](../CONTRIBUTING.md) | Build, test and send a change with only public tools |
| [Security](../SECURITY.md) | Report a vulnerability; what agent-link protects |
| [Run from a checkout](checkout.md) | The setup from before `agent-link codex`, with the zsh launcher |
| [Workflow](../WORKFLOW.md) | The maintainer's way from a goal to a release, and [what is left before calling it stable](../WORKFLOW.md#10-before-calling-it-stable) |
| [Codex watcher](codex-watch.md) | How new Codex releases are checked and admitted, and the optional repair |

## Historical evidence

These pages are dated records. They say what was true and tested on their day, not what holds now. [Compatibility](compatibility.md) is the current list.

| Date | Record |
|---|---|
| October 2026 | [Can Claude, Codex and Grok message each other?](findings-2026-10-13.md) · [Design spikes](findings-2026-10-14.md) · [Evidence behind the design decisions](findings-2026-10-15.md) |
| October 2026 | [Acceptance of the first messaging build](findings-2026-10-15-acceptance.md), all twelve routes between the four agents · [The Codex bridge](findings-2026-10-15-build-codex.md) · [Grok](findings-2026-10-15-grok.md) |
| October 2026 | [Codex identity, remote folders and folder trust](findings-2026-10-15-remote.md) · [Why saved threads do not prove an open window](findings-2026-10-15-lifecycle.md) |
| October to December 2026 | Codex releases: [0.163](findings-2026-10-16-codex-0163.md) · [0.164](findings-2026-10-24-codex-0164.md) · [0.167](findings-2026-11-06-codex-0167.md) · [0.169 to 0.173](findings-2026-12-03-codex-0169-0173.md) · [the live checks](findings-2026-12-03-codex-live-checks.md) · [0.178](findings-2026-12-16-codex-0178.md) · [0.180](findings-2026-12-24-codex-0180.md) |
| December 2026 | [A Codex server owned by agent-link](findings-2026-12-26-owned-codex-server.md) |
| Plans and design | [Hardening plan](plan-2026-12-09-hardening.md) · [Design overview](design-overview.md), a proposal from October 2026, with diagrams of the [architecture](diagrams/agent-link-architecture.html) and the [message flow](diagrams/agent-link-message-flow.html) |
| Notes | Early comments on the design: [1](suggestions/file-1.md) · [2](suggestions/file-2.md) |
| Experiments | [`research/`](../research/) and [`spikes/`](../spikes/): earlier reviews and throwaway experiments, not something to run |
