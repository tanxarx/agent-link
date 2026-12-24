// Feed native node --test one entry point per process. It aggregates TAP, propagates failures and
// runs all files even if one fails. No list of case names to update when tests are added or renamed.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [part] = process.argv.slice(2);
const split = ['spawn', 'codex-repair'];
const files = readdirSync('test').filter(f => f.endsWith('.test.mjs')).sort();
const inputs = [];
mkdirSync('.build', { recursive: true });
const scratch = mkdtempSync('.build/ci-');
try {
  if (part === 'other') {
    for (const file of files) {
      if (!split.some(name => file === `${name}.test.mjs`)) inputs.push(join('test', file));
    }
  } else {
    const suite = split.find(name => part === name || part === name + '-2');
    if (!suite) throw new Error(`Unknown CI job: ${part}`);
    // Even and odd lanes go to different machines. Each machine runs four isolated workers.
    for (let i = part === suite ? 0 : 1; i < 8; i += 2) {
      const entry = join(scratch, `${suite}-${i}.mjs`);
      writeFileSync(entry, `import '../../test/${suite}.test.mjs?part=${i}/8';\n`);
      inputs.push(entry);
    }
  }
  if (!inputs.length) throw new Error('No tests selected');
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=5', ...inputs], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
