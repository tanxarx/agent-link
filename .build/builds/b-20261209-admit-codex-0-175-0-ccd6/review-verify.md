## Findings

- F1 [FIXED] A signal-killed probe no longer counts as a refusal — My probe printed the `apply` diagnostic and terminated with `SIGTERM`. Node reported `status: null`, and `refused('apply')` returned `false`.
- F2 [FIXED] Both diagnostic formats are recognized — I ran two probes that exited 2, one with single quotes on stdout and one with double quotes on stderr. Both returned `true` with the repair and `false` at `f263db8`.
- F3 [FIXED] A timeout no longer counts as a refusal — My probe handled `SIGTERM` by exiting 2. Node reported `ETIMEDOUT`, status 2, and no signal. The repaired predicate returned `false`.

## New problems from the fixes

- F4 [broken-example #2] [scripts/compare-codex.mjs:141](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:141) — Joining stderr and stdout can manufacture a refusal that neither stream contains — My probe wrote `'apply' accepted as a prompt` to stdout, then `renderer failed: unrecognized subcommand ` to stderr and exited 2. The prior predicate returned `false`. The repaired comparison joined the streams in reverse order, reported `apply` as refused, and exited 0.
- F5 [broken-example #2] [scripts/compare-codex.mjs:139](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:139) — The matcher can mistake a refusal of a different word for a refusal of `apply` — My probe printed `error: unrecognized subcommand 'apply"preview'` and exited 2. The prior predicate returned `false`. The repaired matcher treated the embedded double quote as the closing quote, so the comparison reported `apply` as refused and exited 0.

## Limitations

- none


## Finding ledger

- F1 [broken-example #2] [FIXED] [scripts/compare-codex.mjs:136](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:136) — The comparison can report a removed word as refused when the probe terminated before returning an exit code. The catch block checks only the output text. — Observed with the delivered `refused()` function: a synthetic `apply --help` probe printed `checking unrecognized subcommand handling` and terminated with `SIGTERM`. Node reported `status: null`, yet `refused('apply')` returned `true`.
- F2 [regression] [FIXED] [scripts/compare-codex.mjs:137](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:137) — The comparison now reports that the binary does not refuse `apply` if the diagnostic uses stdout or double quotes — I ran two probes that exited 2, one printing `error: unrecognized subcommand 'apply'` on stdout and one printing `error: unrecognized subcommand "apply"` on stderr. The previous predicate recognized both refusals. The repaired predicate rejected both.
- F3 [broken-example #2] [FIXED] [scripts/compare-codex.mjs:135](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:135) — The new timeout can make a binary that accepts `apply` appear to refuse it — I ran a probe that logged `checking unrecognized subcommand 'apply' handling`, then printed prompt help after 31 seconds and exited 0. The previous predicate returned `false`. The repaired probe timed out at 30 seconds, its `SIGTERM` handler exited 2, and Node reported `ETIMEDOUT`, `status: 2`, and `signal: null`. The repaired predicate returned `true`.
- F4 [broken-example #2] [NOT FIXED] [scripts/compare-codex.mjs:141](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:141) — Joining stderr and stdout can manufacture a refusal that neither stream contains — My probe wrote `'apply' accepted as a prompt` to stdout, then `renderer failed: unrecognized subcommand ` to stderr and exited 2. The prior predicate returned `false`. The repaired comparison joined the streams in reverse order, reported `apply` as refused, and exited 0.
- F5 [broken-example #2] [NOT FIXED] [scripts/compare-codex.mjs:139](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:139) — The matcher can mistake a refusal of a different word for a refusal of `apply` — My probe printed `error: unrecognized subcommand 'apply"preview'` and exited 2. The prior predicate returned `false`. The repaired matcher treated the embedded double quote as the closing quote, so the comparison reported `apply` as refused and exited 0.

VERDICT: BLOCK
