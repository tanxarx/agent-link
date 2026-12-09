// The real Codex watcher (dist/codex-watch.js) on the owner's installed Codex binaries, in an isolated state
// directory: the owner's daemon state, allowlist and launchd jobs are untouched. Notifications go to a file.
// Default: 0.164.0 forced as the candidate against 0.163.0; --candidate <v> --baseline <v> pick other installed
//   releases. All real steps run (comparison, steady TUI join on the owner's daemon, both live Superset checks)
//   and it must be admitted.
// --differs: 0.154.0 forced against 0.164.0. The comparison differs: nothing admitted, the owner notified once,
//   and a second run neither re-runs nor re-notifies.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import assert from 'node:assert/strict';

const differs = process.argv.includes('--differs');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : fallback; };
const candidate = arg('--candidate', '0.164.0'), baseline = arg('--baseline', '0.163.0');
const state = resolve('.build/t', `we-${Date.now()}`); mkdirSync(state, { recursive: true, mode: 0o700 });
const notes = join(state, 'notify.jsonl');
const watch = (...args) => execFileSync(process.execPath, ['dist/codex-watch.js', ...args], { encoding: 'utf8', timeout: 30 * 60_000,
  env: { ...process.env, AGENT_LINK_STATE: state, AGENT_LINK_NOTIFY: notes, AGENT_LINK_SETTLE_MS: '0' } });
const json = file => JSON.parse(readFileSync(join(state, file), 'utf8'));
const notified = () => existsSync(notes) ? readFileSync(notes, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
const runs = () => readdirSync(join(state, 'codex-watch', 'runs'));

if (!differs) {
  process.stdout.write(watch('--force', candidate, '--baseline', baseline));
  const status = json('codex-watch.json').versions[candidate];
  assert.equal(status.state, 'admitted', status.reason);
  const [admission] = json('codex-admitted.json').versions;
  assert.equal(admission.version, candidate);
  for (const step of ['compare', 'steady', 'lifecycle', 'resume-fork'])
    assert.ok(existsSync(join(admission.evidence, `${step}.log`)), `${step} ran and left evidence`);
  assert.match(readFileSync(join(admission.evidence, 'steady.log'), 'utf8'), /"joined":\["[^"]+"\]/);
  assert.match(readFileSync(join(admission.evidence, 'lifecycle.log'), 'utf8'), /^PASS /m);
  assert.match(readFileSync(join(admission.evidence, 'resume-fork.log'), 'utf8'), /^PASS /m);
  assert.ok(existsSync(join(state, 'codex-surface', candidate, 'codex_app_server_protocol.v2.schemas.json')), 'surface saved');
  assert.deepEqual(notified().map(n => n.title), [`Codex ${candidate} admitted`]);
} else {
  process.stdout.write(watch('--force', '0.154.0', '--baseline', '0.164.0'));
  const status = json('codex-watch.json').versions['0.154.0'];
  assert.equal(status.state, 'needs-owner'); assert.match(status.reason, /FAIL /);
  assert.equal(existsSync(join(state, 'codex-admitted.json')), false, 'nothing admitted');
  // No live step ran after a difference: compare.log is the only step log, beside the comparator's verdict.
  assert.deepEqual(readdirSync(join(status.evidence)).filter(f => f.endsWith('.log')), ['compare.log'], 'no live check after a difference');
  assert.equal(JSON.parse(readFileSync(join(status.evidence, 'compare-verdict.json'), 'utf8')).verdict, 'different');
  assert.deepEqual(notified().map(n => n.title), ['Codex 0.154.0 needs your review']);
  const before = runs();
  process.stdout.write(watch('--force', '0.154.0', '--baseline', '0.164.0'));
  assert.deepEqual(runs(), before, 'second run did not re-run'); assert.equal(notified().length, 1, 'no second notification');
}
console.log(`PASS ${differs ? 'differs' : 'admitted'} (state ${state})`);
