# Brief: Reproduce and fix the inbox failure after merge
**Build**: b-20261225-router-clock
**Format**: 1
**Started**: 2026-12-25
**Intent revision**: 1

## Goal
Explain the failed inbox assertion on the merge of #33 and make the affected router tests deterministic.

## Success examples
1. Reproduce the failure with a pause longer than the 150 ms lifetime, then verify the corrected test under the same pause. Check: `ex1`.
2. Retain the busy-target, in-flight submission, inbox and pending probe assertions under load. Check: `ex2`.
3. Compare hosted results against the complete suite with all test names and counts preserved. Check: `ex3`.

## Constraints
Keep the production router, timeouts, test names and workflow unchanged.

## Finish
**Candidate**: 92a14752f4c7

The [merge job](https://github.com/tanxarx/agent-link/actions/runs/51692146315/job/159794383865) saw a failed message where the inbox test expected an in-flight submission. Five synchronous sends shared a 150 ms window before the tick checked expiry. Adding a 220 ms pause after the sends reproduced the same assertion, with the stored reason `expired`. The unchanged merge passed on [rerun](https://github.com/tanxarx/agent-link/actions/runs/51692146315/job/159796497460).

### Evidence

- `ex1` With the same 220 ms pause, the corrected test reached `unknown` with reason `native submission pending` and passed. The test clock advances only at the intended deadlines.
- `ex2` All 800 router test executions passed across 80 suite runs with eight concurrent processes. The tests wait for an actual adapter call before inspecting in-flight state. An additional check excludes old-generation mail before its deadline.
- `build` The TypeScript build passed. No production code, configuration or CI scheduling changed.
- `ex3` The follow-up PR records the full hosted results on this candidate.
