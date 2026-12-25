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

## Working notes
- Run 51683600666 took 332 seconds from the first runner log to the last. Repair, spawn and other tests took 296, 239 and 101 seconds. All 288 passed.
- The build host cannot bind Unix sockets or nest macOS sandboxes. Hosted CI is the full integration check.

- Run 51686964588 passed all 288 original test names and the new partition check in 149 seconds, including two tmux cache misses. The slowest repair job took 101 seconds. The remaining job took 130 seconds, including 45 seconds each of store reads and the comparator. Move these independent files onto the spawn machines.
- Run 51687642736 passed in 187 seconds. One Mac spent 77 seconds on setup-node before reporting a cache timeout and 46 seconds installing dependencies.
- Run 51688097915 shared a single clean build. All 289 passed in 104 seconds, using 320 runner-seconds. Next, remove build tools from the archive, parallelize the launcher tests and prepare tmux once alongside the JavaScript build.
- Run 51688605740 passed 289 tests with a cold tmux cache and warm npm cache in 167 seconds. The once-per-run tmux job took 105 seconds. The two spawn jobs took 47 seconds each. The original main baseline had a warm tmux cache.
- A local row-by-row comparison caught a difference in fixture event numbers. Insert attempts after live messages to retain the original ordering. The first fixture now matches all 50,011 messages, 50,001 attempts and 100,012 events.
- Run 51689252654 passed 289 tests in 85.81 seconds warm. The last job finished 11.66 seconds behind the next. Overlap the two socket suites with the repair tests and build the cold tmux dependency with concurrent downloads and lighter compiler options.

- Run 51689702397 took 158 seconds. Cold tmux preparation fell from 105 to 83 seconds. Move proxy tests back to avoid competing with repair and keep the idle owner API check parallel. All jobs succeeded, but one hosted log ended before the TAP totals. Validate the totals inside the job and remove duplicate log lines.

- Run 51690229914 exposed two socket test failures under load and a long artifact download. Keep the same deadlines. Release each large reply immediately, drain the slow client before parsing and reduce process contention. Bound the initial artifact transfer and retry only the transfer with the same digest requirement.

## Finish
**Candidate**: 53e33713c362
**Run**: Check every job on the PR head. The PR description records the final warm timings.

### Evidence
- `ex1`: All 288 original names including repeats, plus one CI test, in each of the first five hosted runs. No skips, cancellations or todos.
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
Runner speed and availability vary. No test result is cached. Timeouts and traffic to GitHub services still affect wall time. No releases, live agents or running daemons were changed.
