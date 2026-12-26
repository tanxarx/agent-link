// Boundary owner: which `codex` command lines are linked and where the link options go: src/codex-args.ts, and the zsh
// launcher generated from it. Every row runs in both, so the two cannot drift apart.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { linkedArgs, planCodex } from '../dist/codex-args.js';
import { templates } from '../dist/install.js';
import { macOnly } from './platform.mjs';

const P = ['--remote', 'unix:///p.sock'], C = ['-C', '<here>'], L = [...P, ...C];
/** What was typed -> what Codex gets; a string says why the line is left as typed. */
const rows = [
  [[], L], [['fix the bug'], [...L, 'fix the bug']], [['-m', 'o3', 'hi'], [...L, '-m', 'o3', 'hi']], [[''], [...L, '']],
  [['resume'], ['resume', ...L]], [['resume', '--last'], ['resume', ...L, '--last']], [['fork', 'id', 'go on'], ['fork', ...L, 'id', 'go on']],
  [['-m', 'o3', 'resume', 'id'], ['-m', 'o3', 'resume', ...L, 'id']],
  // The caller's folder, in every form, before or after the subcommand.
  [['-C', '/x'], [...P, '-C', '/x']], [['-C/x', 'hi'], [...P, '-C/x', 'hi']], [['--cd', '/x'], [...P, '--cd', '/x']], [['--cd=/x'], [...P, '--cd=/x']],
  [['resume', '-C', '/x', 'id'], ['resume', ...P, '-C', '/x', 'id']], [['-C', '/x', 'resume'], ['-C', '/x', 'resume', ...P]], [['-C', 'exec'], [...P, '-C', 'exec']], [['-C\n/x', 'hi'], [...P, '-C\n/x', 'hi']],
  // Values and prompts are never subcommands or options.
  [['-m', 'resume'], [...L, '-m', 'resume']], [['-c', 'x=-C'], [...L, '-c', 'x=-C']], [['--enable', 'exec', 'hi'], [...L, '--enable', 'exec', 'hi']],
  [['-s', 'read-only', '-a', 'never'], [...L, '-s', 'read-only', '-a', 'never']], [['--model=exec'], [...L, '--model=exec']],
  [['--', 'exec'], [...L, '--', 'exec']], [['--', '--remote'], [...L, '--', '--remote']], [['resume', '--', '-C'], ['resume', ...L, '--', '-C']],
  [['fix', 'exec'], [...L, 'fix', 'exec']], [['fix', 'resume'], [...L, 'fix', 'resume']],
  [['-i', 'a.png', 'exec', '-m', 'o3', 'hi'], [...L, '-i', 'a.png', 'exec', '-m', 'o3', 'hi']], [['--image', 'a', '--', 'exec'], [...L, '--image', 'a', '--', 'exec']],
  // Nothing is added to what the caller allows, and nothing is taken away.
  [['--dangerously-bypass-approvals-and-sandbox', 'hi'], [...L, '--dangerously-bypass-approvals-and-sandbox', 'hi']],
  // Left as typed: another place, or no terminal session.
  [['--remote', 'ws://h'], '--remote'], [['--remote=ws://h', 'hi'], '--remote'], [['--no-daemon'], '--no-daemon'], [['resume', '--no-daemon'], '--no-daemon'], [['--cloud', '--env', 'e', 'hi'], '--cloud'],
  [['exec', 'do it'], 'exec'], [['e', 'x'], 'e'], [['login'], 'login'], [['mcp', 'list'], 'mcp'], [['-m', 'o3', 'exec', 'x'], 'exec'], [['app-server', 'daemon', 'stop'], 'app-server'], [['agents'], 'agents'],
  [['--help'], 'info'], [['-V'], 'info'], [['resume', '-h'], 'info'], [['--version'], 'info'],
];

test('codex arguments: each command line is linked, or left as typed, as expected', () => {
  for (const [args, want] of rows) {
    const plan = planCodex(args);
    if (typeof want === 'string') assert.deepEqual(plan, want === 'info' ? { kind: 'info' } : { kind: 'unlinked', because: want }, args.join(' '));
    else { assert.equal(plan.kind, 'linked', args.join(' ')); assert.deepEqual(linkedArgs(args, plan, '/p.sock', '<here>'), want); }
  }
});

test('codex arguments: a profile is recognised in every form, and only where it is an option', () => {
  for (const args of [['-p', 'work'], ['--profile', 'work', 'hi'], ['-pwork'], ['-p=work'], ['--profile=work'], ['resume', '-p', 'work']]) assert.equal(planCodex(args).profile, 'work', args.join(' '));
  assert.equal(planCodex(['-p\nwork']).profile, '\nwork');
  for (const args of [['hi'], ['--', '-p', 'work'], ['-m', '-p']]) assert.equal(planCodex(args).profile, undefined, args.join(' '));
  assert.equal(planCodex(['exec', '-p', 'work']).kind, 'unlinked');
});

test('codex arguments: the generated zsh launcher does the same with every one of these command lines', macOnly('it runs the zsh launcher, which is for macOS'), t => {
  mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(resolve('.build/runtime/ca-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'dist')); mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'work'));
  writeFileSync(join(dir, 'dist/cli.js'), "console.log('/p.sock')\n");
  // Calls end in a record separator, arguments in a unit separator.
  writeFileSync(join(dir, 'bin/codex'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\037' "$a"; done >> '${dir}/log'\nprintf '\\036' >> '${dir}/log'\n`); chmodSync(join(dir, 'bin/codex'), 0o755);
  writeFileSync(join(dir, 'l.zsh'), templates(dir, join(dir, 'state'))['agent-link-codex.zsh']);
  const work = join(dir, 'work');
  for (const [args, want] of rows) {
    rmSync(join(dir, 'log'), { force: true });
    const r = spawnSync('/bin/zsh', ['-f', '-c', 'source "$1"; shift; codex "$@"', 'zsh', join(dir, 'l.zsh'), ...args], { cwd: work, encoding: 'utf8', env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin`, HOME: dir, PWD: work } });
    const calls = readFileSync(join(dir, 'log'), 'utf8').split('\x1e').slice(0, -1).map(c => c.split('\x1f').slice(0, -1).map(a => a === work ? '<here>' : a));
    assert.deepEqual(calls, typeof want === 'string' ? [args] : [['app-server', 'daemon', 'start'], want], `${args.join(' ')}: ${r.stderr}`);
  }
});
