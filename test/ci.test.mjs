import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { cases } from '../.github/partition.mjs';
import { jobs, plan } from '../.github/plan.mjs';

test('CI: partitions cover new and repeated cases exactly once, and ordinary imports run them all', () => {
  // Exercise the actual matrix, including a missing machine, a new file and more cases than fit evenly.
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const parts = [...workflow.matchAll(/^ +part: \[([^\]]+)\]/gm)].flatMap(m => m[1].split(/,\s*/));
  assert.deepEqual(parts.sort(), [...jobs].sort());
  const files = [...readdirSync('test'), 'a new file.test.mjs'];
  const inputs = parts.flatMap(part => plan(part, files));
  const register = lane => {
    const seen = [];
    const url = 'file:///test/example.test.mjs' + (lane ? '?part=' + lane : '');
    const run = cases(url, (name, i) => seen.push([name, i]));
    for (let i = 0; i < 57; i++) run(`table row ${i % 5}`, i);
    return seen;
  };
  const all = register();
  assert.equal(all.length, 57);
  for (const file of files.filter(f => f.endsWith('.test.mjs'))) {
    const entries = inputs.filter(input => input.file === file);
    const combined = entries.flatMap(input => register(input.lane));
    assert.deepEqual(combined.sort((a, b) => a[1] - b[1]), all, file);
  }
  assert.throws(() => plan('unknown', files));
  for (const bad of ['1/1', '-1/2', '0/0', 'wrong']) assert.throws(() => register(bad));
});
