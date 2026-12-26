// Started by the daemon behind a pipe that closes when the daemon ends (src/codex-server.ts, guard).
// Arguments: the state directory, and the daemon's pid and start time.
import { reap } from './codex-server.js';
const [dir, pid, start] = process.argv.slice(2);
await reap(dir!, { pid: Number(pid), start: start! });
