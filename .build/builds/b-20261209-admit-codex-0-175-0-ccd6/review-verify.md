## Findings

- F1 [FIXED] The prompt warning no longer counts as a refusal — I ran the regression test against both commits. With the same warning and exit code 1, `3aac2cd` reported `apply` as refused. At `12baf8f`, the comparison exits 1 and reports that the candidate does not refuse `apply`.

## New problems from the fixes

- F2 [regression] [scripts/compare-codex.mjs:140](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:140) — Requiring the literal `error: ` prefix rejects a genuine refusal. I ran the same synthetic candidate against both commits. It printed `unrecognized subcommand 'apply'` on stderr and exited 2, with the same behavior for `cloud`. `3aac2cd` accepted both refusals. `12baf8f` reported both as failures and printed `RESULT: differs`.

## Limitations

- none


## Finding ledger

- F1 [broken-example #2] [FIXED] [scripts/compare-codex.mjs:139](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:139) — The comparison can report `apply` as refused when the candidate accepts it as a TUI prompt. I ran the comparison logic against saved surfaces and a synthetic candidate that printed `warning: treating unrecognized subcommand 'apply' as a prompt`, then exited 1 because stdin was not a terminal. The matcher found the phrase in the warning, reported `apply` as refused, and exited 0 with `RESULT: relied-upon surface unchanged`.
- F2 [regression] [NOT FIXED] [scripts/compare-codex.mjs:140](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:140) — Requiring the literal `error: ` prefix rejects a genuine refusal. I ran the same synthetic candidate against both commits. It printed `unrecognized subcommand 'apply'` on stderr and exited 2, with the same behavior for `cloud`. `3aac2cd` accepted both refusals. `12baf8f` reported both as failures and printed `RESULT: differs`.

VERDICT: BLOCK
