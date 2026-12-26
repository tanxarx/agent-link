# Contributing

Bug reports, documentation fixes and code are welcome. For something that does not work, start with
[Troubleshooting](docs/troubleshooting.md) and the [problem form](https://github.com/tanxarx/agent-link/issues/new/choose). For a larger change, open an issue
first. A vulnerability goes through [SECURITY.md](SECURITY.md), not an issue.

You need none of the maintainer's own tools. `BRIEF.md`, `.build/`, the "build lane", Superset, the Codex watcher, the live checks and the Mac mini that
[WORKFLOW.md](WORKFLOW.md) and [CLAUDE.md](CLAUDE.md) describe are his way of working on his computer. If a coding agent helps you,
tell it to follow this page where the two differ.

## Build

Node 22.13 or later and npm:

```sh
git clone https://github.com/tanxarx/agent-link.git
cd agent-link
npm ci
npm run build
npm run demo
```

The demo is an offline exchange with a stand-in session. It uses no agent and no model.

Keep the path of your checkout short: the tests open Unix sockets below it, and macOS allows 103 bytes for the path of one.

## Test

The tests use stand-ins for Claude Code and Codex, with homes of their own. They spend no model turns and need no account.

**With nothing to install but Node**, on a Mac or on Linux: the mailbox, the routing, the Codex proxy and a full exchange through a real daemon:

```sh
npm run build
node --test test/router.test.mjs test/store-reads.test.mjs test/codex-proxy.test.mjs test/messaging.test.mjs
```

**The whole suite** needs a Mac with `tmux`, and a `python3` that is 3.11 or later. It takes some minutes:

```sh
npm run build
npm test
```

**On Linux**, this runs what CI runs there. It names each file that it leaves out, with the reason, and needs a `python3` too:

```sh
npm run build
node .github/test.mjs linux
```

**The package**, installed with npm into an empty folder. It needs the npm registry:

```sh
npm run test:package
```

If your shell sets `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `AGENT_LINK_STATE` or `AGENT_LINK_SOCKET`, unset them before you run tests. Do not run
`scripts/live-*.mjs`, `scripts/tui-steady.mjs` or `npm run check:ex1`, `check:ex5` and `check:ex6` as tests: they open real agent sessions, and some use your account.

## Send a change

1. Fork, and make a branch from `main`.
2. Change one thing, with a test that fails without it. Read the closest existing test first and extend it if it fits.
3. Keep the documentation true. The README and the guides are checked against the code: commands are run, links are followed.
4. Write commit subjects as [Conventional Commits](https://www.conventionalcommits.org/), for example `fix(router): …`.
5. Open a pull request against `main`. Say what was wrong before, and how you saw that it works now.

Some files follow rules of their own:

| If you change | Then |
|---|---|
| The list of tested versions, `src/admitted.ts` | It needs evidence from real sessions, so open an issue instead. The tables in the documentation are written by `node scripts/compat.mjs write` |
| Which modules an installed copy needs | Name the new file under `files` in `package.json`; `test/package.test.mjs` says when one is missing |
| A guide in `docs/` | List a new page in [docs/README.md](docs/README.md). Do not move or rename an existing one: issues and code link to them |

[WORKFLOW.md, section 3](WORKFLOW.md#3-make-the-change-where-it-belongs) says which source file does what.

## What CI runs

GitHub may wait for the maintainer before it runs CI on a first contribution. Every pull request, also one from a fork, then gets
([`ci.yml`](.github/workflows/ci.yml)):

- a clean build, and one packed file from it;
- the whole suite on Intel Macs, in five jobs;
- the tests that apply to Linux, on Ubuntu;
- an install of the packed file on Ubuntu, an Intel Mac and an Apple silicon Mac. For a pull request from a fork, the Apple silicon job runs on
  GitHub's hosted `macos-26` runner instead of the maintainer's own machine.

CI has no secrets and uses no real agent. The maintainer runs the live checks, and decides about merging and releasing.
