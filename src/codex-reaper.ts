// Started by the daemon behind a pipe that closes when the daemon ends (src/codex-server.ts, guard).
// Arguments: the state directory, and the id in the daemon's lock record.
import { reap } from './codex-server.js';
await reap(process.argv[2]!, process.argv[3]!);
