<!-- build-lane:begin — managed by `build-lane init`; edits inside these markers are overwritten -->
## Build lane project

This project uses the build lane (`/build <goal>`), not the spec kit: no spec phases, approvals or task check-offs apply here.
- State is `BRIEF.md` + git. `/build` starts or resumes; a `## Finish` section means done.
- Work through to done. Stop only if the goal or a success example would change, an external or destructive action is needed, or a stated constraint would be crossed.
- Success examples in `BRIEF.md` are append-only: never edit or delete one to make it pass.
- Run every check as `~/.claude/build-lane/bin/build-check <name> -- <cmd>`. Claim only checks that are in `.build/checks.log`.
- Stay inside this directory. A hook asks the owner before writes outside it, force-push, publish/deploy, sudo, or touching other repos.
- Never report a check or review as passed when it did not run.
<!-- build-lane:end -->

## Workflow
[`WORKFLOW.md`](WORKFLOW.md) is how a change gets from goal to the live daemon: read it before starting a build, opening or merging a PR, deploying, or admitting a Codex release. Builds run in a worktree from `origin/main` and end in a PR; the primary checkout `~/Projects/agent-link` only fast-forwards and its `dist/` is the live install.

## Local-only lane files
`.build/` and `.claude/` are git-ignored (public repo). Build evidence (archived briefs, `checks.log`, reviews) stays on disk only: never `git add` or `git add -f` anything under `.build/`, and archive a finished brief with `mv BRIEF.md .build/builds/<id>/BRIEF.md && git rm --cached BRIEF.md` instead of `git mv`. The lane hook lives in `.claude/settings.local.json`.
