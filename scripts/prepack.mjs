// `npm pack` and `npm publish` run this first: a package is always built from the source beside it, never from what an
// earlier build left in dist/. dist/ is replaced only by a build that compiled. Do not pack in the checkout that a live
// install runs from (WORKFLOW.md, section 9): this replaces its dist/.
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
if (process.argv[2] === '--clean') rmSync('commit.json', { force: true }); // postpack
else {
  const next = '.build/dist-pack', tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  mkdirSync('.build', { recursive: true }); rmSync(next, { recursive: true, force: true });
  // stdout belongs to npm: `npm pack` prints the file name there.
  execFileSync(process.execPath, [tsc, '--noEmitOnError', '--outDir', next], { stdio: ['ignore', 2, 2] });
  rmSync('dist', { recursive: true, force: true }); renameSync(next, 'dist');
  const { checkoutBuild } = await import('../dist/version.js');
  writeFileSync('commit.json', JSON.stringify(checkoutBuild(process.cwd())) + '\n');
}
