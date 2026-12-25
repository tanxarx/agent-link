// The split suites use process-wide state or own real child processes. Run their cases in separate
// Node processes, never as concurrent callbacks in one process. Ordinary imports always run everything.
import { test } from 'node:test';

export function cases(url, register = test) {
  const { search } = new URL(url);
  if (!search) return register;
  const match = /^\?part=(\d+)\/(\d+)$/.exec(search);
  if (!match || Number(match[1]) >= Number(match[2])) throw new Error(`Invalid partition: ${search}`);
  const index = Number(match[1]), count = Number(match[2]);
  let next = 0;
  return (...args) => {
    if (next++ % count === index) return register(...args);
  };
}
