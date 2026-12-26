// Boundary owner: skills/agent-link/SKILL.md frontmatter must be valid YAML, because strict loaders (Codex)
// drop a skill whose frontmatter fails to parse. A plain (unquoted) scalar may not contain ": " or " #".
// The text itself must work on any computer: no path, state directory or other skill of the maintainer's.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { blocks, section } from './docs.mjs';

test('agent-link skill: frontmatter is valid YAML with a name and a quoted-or-plain-safe description', () => {
  const text = readFileSync('skills/agent-link/SKILL.md', 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(m, 'frontmatter block');
  const fields = Object.fromEntries(m[1].split('\n').map(l => { const i = l.indexOf(': '); return [l.slice(0, i), l.slice(i + 2)]; }));
  assert.equal(fields.name, 'agent-link');
  for (const [k, v] of Object.entries(fields)) {
    const quoted = /^"(?:[^"\\]|\\.)*"$/.test(v) || /^'(?:[^']|'')*'$/.test(v);
    if (!quoted) assert.ok(!v.includes(': ') && !v.includes(' #') && !/^[\[{&*!|>%@`'"]/.test(v), `${k}: plain scalar is not valid YAML: ${v}`);
  }
  assert.match(fields.description, /^"Use when /);
});

const file = 'skills/agent-link/SKILL.md', skill = readFileSync(file, 'utf8');

test('agent-link skill: names nothing that exists only on the maintainer\'s computer', () => {
  for (const own of [/Projects\/agent-link/i, /\/Users\//, /this Mac/i, /\.local\/state/, /codex-workers/])
    assert.doesNotMatch(skill, own);
});

test('agent-link skill: its command finds the CLI from a linked skill in any checkout, and says so when the skill is a copy', t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const base = realpathSync(mkdtempSync(resolve('.build/runtime/skill-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const checkout = join(base, 'some where', 'al'), home = join(base, 'home');
  cpSync('skills', join(checkout, 'skills'), { recursive: true }); mkdirSync(join(checkout, 'dist'));
  writeFileSync(join(checkout, 'dist', 'cli.js'), '');
  // Codex's link to Claude's link to the checkout, and a copied folder.
  const linked = join(home, '.claude', 'skills', 'agent-link'), chained = join(home, '.agents', 'skills', 'agent-link'), copied = join(home, 'copy', 'skills', 'agent-link');
  for (const dir of [linked, chained]) mkdirSync(dirname(dir), { recursive: true });
  symlinkSync(join(checkout, 'skills', 'agent-link'), linked); symlinkSync(linked, chained);
  cpSync('skills/agent-link', copied, { recursive: true });
  const [find] = blocks(section(file, '## The `agent-link` command'));
  assert.ok(find.includes('<folder of this SKILL.md>'));
  // zsh is not part of Ubuntu; every Mac has all three.
  const shells = ['/bin/sh', '/bin/bash', '/bin/zsh'].filter(shell => process.platform === 'darwin' || existsSync(shell)); assert.ok(shells.length >= 2);
  if (shells.length < 3) t.diagnostic('zsh is not installed here: checked with sh and bash only');
  for (const shell of shells) {
    const run = folder => spawnSync(shell, ['-c', find.replace('<folder of this SKILL.md>', folder)], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin' } });
    for (const folder of [join(checkout, 'skills', 'agent-link'), linked, chained])
      assert.equal(run(folder).stdout, join(checkout, 'dist', 'cli.js') + '\n', `${shell} ${folder}`);
    assert.notEqual(run(copied).status, 0, `${shell}: a copy is not next to a CLI`);
  }
});

test('agent-link skill: every agent-link command and option it names is one the CLI has', () => {
  const help = execFileSync(process.execPath, ['dist/cli.js', 'help'], { encoding: 'utf8' });
  const words = new Set(help.match(/(?:--)?[a-z][a-z-]*/g));
  const used = [...blocks(skill).join('').matchAll(/^agent-link (.+)$/gm), ...skill.matchAll(/`agent-link ([a-z][^`\n]*)`/g)].map(m => m[1]);
  assert.deepEqual([...new Set(used.map(u => u.split(' ')[0]))].sort(), ['candidates', 'codex', 'escalations', 'kill', 'spawn', 'trace', 'workers']);
  for (const use of used) for (const word of [use.split(' ')[0], ...(use.match(/--[a-z-]+/g) ?? [])]) assert.ok(words.has(word), `${word} in: agent-link ${use}`);
  // The worker fallback covers a worker's whole life.
  const [workers] = blocks(section(file, '## Spawning Codex workers'));
  assert.match(workers, /^agent-link spawn codex --name \S+ --cwd \S+ --json\nagent-link workers --json\nagent-link escalations --json\nagent-link kill \S+ --json\n$/);
});
