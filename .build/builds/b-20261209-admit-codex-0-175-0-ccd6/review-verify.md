## Findings

- F1 [FIXED] A signal-killed probe no longer counts as a refusal — I ran both revisions’ `refused('apply')` with a child that printed `error: unrecognized subcommand 'apply'` and terminated with `SIGTERM`. Node reported `status: null`. The predicate returned `true` before the repair and `false` after it.

## New problems from the fixes

- F2 [regression] [scripts/compare-codex.mjs:137](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:137) — The comparison now reports that the binary does not refuse `apply` if the diagnostic uses stdout or double quotes — I ran two probes that exited 2, one printing `error: unrecognized subcommand 'apply'` on stdout and one printing `error: unrecognized subcommand "apply"` on stderr. The previous predicate recognized both refusals. The repaired predicate rejected both.
- F3 [broken-example #2] [scripts/compare-codex.mjs:135](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:135) — The new timeout can make a binary that accepts `apply` appear to refuse it — I ran a probe that logged `checking unrecognized subcommand 'apply' handling`, then printed prompt help after 31 seconds and exited 0. The previous predicate returned `false`. The repaired probe timed out at 30 seconds, its `SIGTERM` handler exited 2, and Node reported `ETIMEDOUT`, `status: 2`, and `signal: null`. The repaired predicate returned `true`.

## Limitations

- none


## Finding ledger

- F1 [broken-example #2] [FIXED] [scripts/compare-codex.mjs:136](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:136) — The comparison can report a removed word as refused when the probe terminated before returning an exit code. The catch block checks only the output text. — Observed with the delivered `refused()` function: a synthetic `apply --help` probe printed `checking unrecognized subcommand handling` and terminated with `SIGTERM`. Node reported `status: null`, yet `refused('apply')` returned `true`.
- F2 [regression] [NOT FIXED] [scripts/compare-codex.mjs:137](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:137) — The comparison now reports that the binary does not refuse `apply` if the diagnostic uses stdout or double quotes — I ran two probes that exited 2, one printing `error: unrecognized subcommand 'apply'` on stdout and one printing `error: unrecognized subcommand "apply"` on stderr. The previous predicate recognized both refusals. The repaired predicate rejected both.
- F3 [broken-example #2] [NOT FIXED] [scripts/compare-codex.mjs:135](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:135) — The new timeout can make a binary that accepts `apply` appear to refuse it — I ran a probe that logged `checking unrecognized subcommand 'apply' handling`, then printed prompt help after 31 seconds and exited 0. The previous predicate returned `false`. The repaired probe timed out at 30 seconds, its `SIGTERM` handler exited 2, and Node reported `ETIMEDOUT`, `status: 2`, and `signal: null`. The repaired predicate returned `true`.

VERDICT: BLOCK
