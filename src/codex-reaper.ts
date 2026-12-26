// Started by the daemon behind a pipe that closes when the daemon ends (src/codex-server.ts, guard).
import { reap } from './codex-server.js';
await reap(process.argv[2]!);
