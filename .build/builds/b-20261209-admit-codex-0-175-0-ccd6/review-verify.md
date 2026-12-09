## Findings

- F1 [FIXED] The original `warning: treating unrecognized subcommand 'apply' as a prompt` diagnostic is rejected — I ran the same synthetic candidate against `12baf8f` and `fffa7e7`. Both comparisons exited 1 with `RESULT: differs`.
- F2 [FIXED] Bare refusals of `apply` and `cloud` are recognized — the candidate printed each refusal on stderr and exited 2. `12baf8f` rejected both. `fffa7e7` reported both as refused and exited 0.

## New problems from the fixes

- F3 [broken-example #2] [scripts/compare-codex.mjs:140](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:140) — The matcher accepts a line beginning `unrecognized subcommand 'apply', treating it as a prompt` because it stops at the closing quote. — I ran a synthetic candidate that printed that line, then exited 1 because stdin was not a terminal. `12baf8f` exited 1 with `RESULT: differs`. `fffa7e7` reported `apply` as refused and exited 0 with `RESULT: relied-upon surface unchanged`.

## Limitations

- none


## Finding ledger

- F1 [broken-example #2] [FIXED] [scripts/compare-codex.mjs:139](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:139) — The comparison can report `apply` as refused when the candidate accepts it as a TUI prompt. I ran the comparison logic against saved surfaces and a synthetic candidate that printed `warning: treating unrecognized subcommand 'apply' as a prompt`, then exited 1 because stdin was not a terminal. The matcher found the phrase in the warning, reported `apply` as refused, and exited 0 with `RESULT: relied-upon surface unchanged`.
- F2 [regression] [FIXED] [scripts/compare-codex.mjs:140](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:140) — Requiring the literal `error: ` prefix rejects a genuine refusal. I ran the same synthetic candidate against both commits. It printed `unrecognized subcommand 'apply'` on stderr and exited 2, with the same behavior for `cloud`. `3aac2cd` accepted both refusals. `12baf8f` reported both as failures and printed `RESULT: differs`.
- F3 [broken-example #2] [NOT FIXED] [scripts/compare-codex.mjs:140](/Users/tanujsharma/Projects/agent-link/scripts/compare-codex.mjs:140) — The matcher accepts a line beginning `unrecognized subcommand 'apply', treating it as a prompt` because it stops at the closing quote. — I ran a synthetic candidate that printed that line, then exited 1 because stdin was not a terminal. `12baf8f` exited 1 with `RESULT: differs`. `fffa7e7` reported `apply` as refused and exited 0 with `RESULT: relied-upon surface unchanged`.

VERDICT: BLOCK
