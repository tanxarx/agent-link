// One owner for every test file. The two big files use eight processes each, four per machine.
// Fill the fifth slot on each machine with an independent file. The socket tests spend much
// of their time waiting for real deadlines and can overlap the Git and npm subprocesses.
const split = ['spawn', 'codex-repair'];
const owners = new Map([
  ['store-reads.test.mjs', 'spawn'], ['compare-codex.test.mjs', 'spawn-2'],
  ['codex-proxy.test.mjs', 'codex-repair'], ['owner-api.test.mjs', 'codex-repair-2'],
]);
export const jobs = [...split.flatMap(suite => [suite, suite + '-2']), 'other'];

export function plan(part, files) {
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
    } else if ((owners.get(file) ?? 'other') === part) {
      inputs.push({ file });
    }
  }
  if (!inputs.length) throw new Error(`No tests for ${part}`);
  return inputs;
}
