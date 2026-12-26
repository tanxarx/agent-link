// The filter between a test job and its log: `node .github/test.mjs <part> | node .github/log.mjs <part>`.
// Keep names, timings and diagnostics. Large bursts of redundant TAP lines have been truncated in hosted logs. Check completeness
// here before the log leaves the runner. Only the Linux job may skip a test, and only for a reason that is printed beside it.
// Every line goes out as it comes in: a cancelled job keeps what was printed (#41). awk kept its output back, and Ubuntu's awk
// (mawk) its input too.
import { createInterface } from 'node:readline';

const part = process.argv[2], count = { tests: 0, pass: 0, skipped: 0 };
let reasons = 0;
for await (const line of createInterface({ input: process.stdin })) {
  const [, name, n] = /^# (tests|pass|skipped) (\d+)/.exec(line) ?? []; if (name) count[name] = Number(n);
  if (/ # SKIP [^ ]/.test(line)) reasons++;
  if (!/^# Subtest: |^  (---|\.\.\.|type: )/.test(line)) console.log(line);
}
const excused = part === 'linux' && count.skipped === reasons ? count.skipped : 0;
if (count.tests < 1 || count.pass + excused !== count.tests) {
  console.log(`Expected every registered test to pass, got ${count.pass} of ${count.tests} (${count.skipped} skipped, ${reasons} with a reason)`);
  process.exitCode = 1;
}
if (part === 'linux') console.log(`Linux: ${count.tests} tests, ${count.pass} passed, ${excused} skipped for a printed reason, ${count.tests - count.pass - excused} failed`);
