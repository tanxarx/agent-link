// One owner for every test file. The two big files use eight processes each, four per machine.
// Leave room for the two large socket transfers on the general test machine.
const split = ['spawn', 'codex-repair'];
const owners = new Map([
  ['store-reads.test.mjs', 'spawn'], ['compare-codex.test.mjs', 'spawn-2'],
  ['cli.test.mjs', 'codex-repair-2'],
]);
export const jobs = [...split.flatMap(suite => [suite, suite + '-2']), 'other'];

// `linux` runs beside those jobs, on Ubuntu: every test file except these, each for the reason the job prints. A single test
// that needs a Mac says so itself (test/platform.mjs). A test that fails because agent-link is wrong on Linux belongs in neither.
const maintainer = 'the watcher and repair of Codex releases run only on the maintainer\'s Mac, on its macOS install of Codex';
const grok = 'Grok sessions are proven through the macOS output of lsof; Grok is not supported on Linux';
export const notOnLinux = new Map([
  ['spawn.test.mjs', 'worker spawning is macOS-only; test/linux.test.mjs covers its refusal'],
  ['install.test.mjs', 'the zsh launcher and the launchd templates are for macOS'],
  ['codex-watch.test.mjs', maintainer], ['codex-repair.test.mjs', maintainer], ['compare-codex.test.mjs', maintainer],
  ['codex-compare.test.mjs', maintainer], ['live-admit.test.mjs', maintainer], ['live-judge.test.mjs', maintainer],
  ['grok.test.mjs', grok],
]);

export function plan(part, files) {
  if (part === 'packed') return [{ file: 'packed.mjs' }]; // the package jobs: the packed file alone, not a part of the suite
  if (part === 'linux') return files.filter(file => file.endsWith('.test.mjs') && !notOnLinux.has(file)).map(file => ({ file }));
  if (!jobs.includes(part)) throw new Error(`Unknown CI job: ${part}`);
  const inputs = [];
  for (const file of files) {
    if (!file.endsWith('.test.mjs')) continue;
    const suite = split.find(name => file === name + '.test.mjs');
    if (suite) {
      for (let i = 0; i < 8; i++) {
        if (part === (i % 2 ? suite + '-2' : suite)) inputs.push({ file, lane: `${i}/8` });
      }
    } else if (file === 'install.test.mjs') {
      // Keep the two groups of real zsh launcher tests off each other's critical path.
      if (part === 'other') inputs.unshift({ file, lane: '0/2' }, { file, lane: '1/2' });
    } else if (part === 'other' && ['codex-proxy.test.mjs', 'owner-api.test.mjs'].includes(file)) {
      inputs.unshift({ file });
    } else if ((owners.get(file) ?? 'other') === part) {
      inputs.push({ file });
    }
  }
  if (!inputs.length) throw new Error(`No tests for ${part}`);
  return inputs;
}
