// Give node --test one entry point per process. The native runner aggregates TAP and propagates failures.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { plan } from './plan.mjs';

const inputs = plan(process.argv[2], readdirSync('test').sort());
mkdirSync('.build', { recursive: true });
const scratch = mkdtempSync('.build/ci-');
try {
  const paths = inputs.map(({ file, lane }, i) => {
    const path = resolve('test', file);
    if (!lane) return path;
    const entry = join(scratch, `worker-${i}.mjs`);
    writeFileSync(entry, `import ${JSON.stringify(pathToFileURL(path).href + '?part=' + lane)};\n`);
    return entry;
  });
  const concurrency = process.argv[2] === 'other' ? 4 : 5;
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=' + concurrency, ...paths], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
