# Brief: Faster full CI
**Build**: b-20261225-parallel-ci
**Format**: 1
**Started**: 2026-12-25 · **Owner's words**: "A 2x improvement is the bare minimum. Aim for 4x. Challenge yourself to achieve 10x."
**Intent revision**: 1

## Goal
Reduce time to the last green job, cold and warm. Measure the entire run and the expensive steps separately.

## Success examples
1. On a pull request or a push to main, all original tests still run once. New files and table cases run automatically. Check: `ex1`.
2. A failure in any partition fails the job. Normal local and repair-gate runs still exercise the full suite. Check: `ex2`.
3. Measure wall time and total runner time against the successful main run at 61bc0a8. Check: `ex3`.

## Constraints
- Retain the macOS integration boundary, strict build, read-only token, pinned actions, all assertions and all commit triggers.
- No changes to the running product, live installation, login-dependent checks or deployment.

## Measurements on hosted runners

The original three successful runs with the same 288 tests took 302.66, 364.57 and 331.97 seconds.
The median is the main run at 61bc0a8. These are wall times from the first runner log to the last.
Every intermediate result, including the failed run, is in the PR.

| Run | Seconds | Observation |
| --- | ---: | --- |
| 51683600666 | 331.97 | Original test phases took 296 s for repair, 239 s for spawn and 101 s for other. |
| 51686964588 | 148.91 | Splitting cases exposed two independent long files on the last Mac. |
| 51687642736 | 186.85 | One Mac lost 77 s in Node setup and 46 s installing dependencies. |
| 51688097915 | 103.50 | All five Macs shared one clean build with a cold Linux npm cache. |
| 51688605740 | 167.08 | The separate tmux job needed 105 s on a cache miss. |
| 51689252654 | 85.81 | Warm caches. The general test job finished 12 s after the next job. |
| 51689702397 | 158.16 | Cold tmux preparation fell to 83 s. All jobs passed but one hosted log ended before the test totals. |
| 51690229914 | 260.60 | Failed. Two socket tests timed out under load. An artifact request also stalled for 181 s. |
| 51690836275 | 119.04 | Both socket cases and all remaining tests passed. One repair machine took 80 s on tests and the other 37 s. |

The final implementation keeps the real socket deadlines and payloads. It drains the slow socket
before decoding, releases each large reply after use and limits contention on that Mac. A failed
artifact transfer gets one bounded retry with the same digest checks. Test totals are checked in
each job. A trial of a local Node compile cache gave no consistent improvement.

## Finish
**Candidate**: 53e33713c362
**Run**: [51690836275](https://github.com/tanxarx/agent-link/actions/runs/51690836275) passed all seven jobs in 119.04 seconds, using 312.30 runner-seconds. The PR records the repeat on this documentation update.

### Evidence
- `ex1`: All 288 original names including repeats, plus one CI test, on the final implementation and the first five intermediate runs. No skips, cancellations or todos.
- `ex2`: Compare an ordinary 119-case run to the five routed jobs. Inject one failing test on each side of both large suites and check that each job fails.
- `ex3`: Wall time spans the first to the last runner log including inter-job waits. Runner time sums job durations. Initial queueing before a runner writes its first line is excluded.
- `artifact`: A local archive round-trip preserved tracked files, executable fixtures, npm links and emitted JavaScript. 101 tests passed from the extracted tree with build dependencies removed.
- `fixture`: Compared messages, attempts and events row by row with the first original large store.
- `lint`: actionlint, ShellCheck for the tmux build, and git whitespace checks.
- `sources`: Both invalid source downloads were rejected before extraction.
- `tap`: A real failure, a skip, a todo, missing counts, empty input and a nonzero subprocess exit all fail the reporting pipeline.
- `frames`: The new fixture produces byte-identical WebSocket text payloads at both 17 and 40 MiB.
- `node-step`: Check a valid cached Node and fallback for missing, incomplete, ambiguous or broken installations.

### Limitations
These runs measure GitHub-hosted machines. The local build host blocks Unix socket listeners, process inspection and nested macOS sandboxes. Runner speed and availability vary. No test result is cached. Timeouts and traffic to GitHub services still affect wall time. No releases, live agents or running daemons were changed.
