// Give node --test one entry point per process. The native runner aggregates TAP and propagates failures.
// A test that runs for longer than AGENT_LINK_CI_QUIET (ms) is named while it runs, so the log of a job that hangs and is
// cancelled still says where it was.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { notOnLinux, plan } from './plan.mjs';

const inputs = plan(process.argv[2], readdirSync('test').sort());
if (process.argv[2] === 'linux') {
  console.log(`# Linux: ${inputs.length} test files run here, ${notOnLinux.size} do not:`);
  for (const [file, reason] of notOnLinux) console.log(`# not run: ${file}: ${reason}`);
}
mkdirSync('.build', { recursive: true });
const scratch = mkdtempSync('.build/ci-');
const quiet = Number(process.env.AGENT_LINK_CI_QUIET ?? 120_000);
const said = new Map();
const slow = setInterval(() => {
  for (const file of readdirSync(scratch).filter(f => f.endsWith('.json'))) {
    let now; try { now = JSON.parse(readFileSync(join(scratch, file), 'utf8')); } catch { continue; } // being written, or just ended
    if (Date.now() - Math.max(now.at, said.get(file) ?? 0) < quiet) continue;
    said.set(file, Date.now()); console.log(`# Still running after ${Math.round((Date.now() - now.at) / 1000)} s: ${now.what}`);
  }
}, quiet / 4);
try {
  const paths = inputs.map(({ file, lane }, i) => {
    const path = join(scratch, `worker-${i}.mjs`), running = new URL('./running.mjs', import.meta.url);
    running.searchParams.set('note', resolve(scratch, `worker-${i}.json`)); running.searchParams.set('file', file);
    writeFileSync(path, [running.href, pathToFileURL(resolve('test', file)).href + (lane ? '?part=' + lane : '')].map(url => `import ${JSON.stringify(url)};\n`).join(''));
    return path;
  });
  const concurrency = ['other', 'linux'].includes(process.argv[2]) ? 4 : 5;
  const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=' + concurrency, ...paths], { stdio: 'inherit' });
  process.exitCode = await new Promise((done, fail) => { child.once('error', fail); child.once('exit', code => done(code ?? 1)); });
} finally {
  clearInterval(slow);
  rmSync(scratch, { recursive: true, force: true });
}
