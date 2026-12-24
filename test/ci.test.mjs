import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cases } from '../.github/partition.mjs';

test('CI: partitions cover new and repeated cases exactly once, and ordinary imports run them all', () => {
  const suite = 'file:///test/example.test.mjs';
  const register = part => {
    const seen = [];
    const run = cases(suite + part, (name, i) => seen.push([name, i]));
    for (let i = 0; i < 57; i++) run(`table row ${i % 5}`, i);
    return seen;
  };
  const all = register('');
  assert.equal(all.length, 57);
  const lanes = Array.from({ length: 8 }, (_, i) => register(`?part=${i}/8`));
  assert.deepEqual(lanes.flat().sort((a, b) => a[1] - b[1]), all);
  for (const bad of ['?part=1/1', '?part=-1/2', '?part=0/0', '?wrong']) assert.throws(() => register(bad));
});
