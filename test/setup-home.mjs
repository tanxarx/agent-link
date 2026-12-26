// A home of its own for each setup test, inside the worktree, with a space and an accent in its path. Nothing outside it may be written
// (test/guard.mjs), and the service managers are stand-ins that must never be called.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { call } from '../dist/ipc.js';
import { ownCodexHome } from './codex-home.mjs';
import { endOwn } from './own.mjs';

/** Everything below a folder: links with their target, files with their mode and content. `but`: paths to leave out. */
export function tree(dir, but = []) {
  const all = {};
  const walk = at => { for (const name of readdirSync(at).sort()) {
    const path = join(at, name), key = relative(dir, path), s = lstatSync(path); if (but.some(b => key === b || key.startsWith(b + '/'))) continue;
    all[key] = s.isSymbolicLink() ? `-> ${readlinkSync(path)}` : s.isDirectory() ? `dir ${(s.mode & 0o777).toString(8)}` : s.isFile() ? `${(s.mode & 0o777).toString(8)} ${readFileSync(path, 'latin1')}` : 'other';
    if (s.isDirectory()) walk(path);
  } };
  walk(dir); return all;
}
export function makeHome(t, { agents = ['codex', 'claude'] } = {}) {
  mkdirSync('.build', { recursive: true });
  const dir = realpathSync(mkdtempSync(resolve('.build/é ')));
  const home = join(dir, 'h'), bin = join(dir, 'bin'), called = join(dir, 'called');
  for (const d of [home, bin, join(dir, 't'), join(dir, 't', 'cc-socks')]) // the last: where a daemon puts its sockets for Claude, instead of /tmp
    mkdirSync(d, { mode: 0o700 });
  const script = (name, body) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
  symlinkSync(process.execPath, join(bin, 'node'));
  if (agents.includes('codex')) symlinkSync(resolve('test/fixtures/setup/codex'), join(bin, 'codex'));
  if (agents.includes('claude')) script('claude', 'echo "${FAKE_CLAUDE:-2.1.358} (Claude Code)"');
  for (const name of ['launchctl', 'systemctl', 'npm']) script(name, `echo "${name} $*" >> '${called}'`);
  // The default state directory where its sockets fit, a shorter one where the checkout lies too deep for that.
  const usual = join(home, '.local', 'state', 'agent-link'), short = join(home, 's'), fits = Buffer.byteLength(usual) <= 87, state = fits ? usual : short;
  const env = { HOME: home, TMPDIR: join(dir, 't'), PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, GUARD_ROOT: dir, NODE_OPTIONS: `--import=${JSON.stringify(resolve('test/guard.mjs'))}`, ...(fits ? {} : { AGENT_LINK_STATE: state }) };
  /** The command of an install (`root`), as its own program. `say`: what a person types on a terminal is not covered here. */
  const run = (args, { root = resolve('.'), cwd = home, ...extra } = {}) => new Promise(done => {
    const p = spawn(process.execPath, [join(root, 'dist', 'cli.js'), ...args], { cwd, env: ownCodexHome({ ...env, ...extra }, cwd), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.on('exit', status => done({ status, out, err, all: out + err }));
  });
  /** Another install of the same code: npm's folder layout, or a checkout's. */
  const install = at => { const root = join(dir, at); mkdirSync(root, { recursive: true }); for (const f of ['dist', 'skills', 'package.json']) cpSync(resolve(f), join(root, f), { recursive: true }); return root; };
  const put = (path, text, mode = 0o644) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text, { mode }); return path; };
  const daemon = () => { try { return JSON.parse(readFileSync(join(state, 'daemon.json'), 'utf8')); } catch { return undefined; } };
  t.after(async () => {
    if (daemon()) await call(join(state, 'tools.sock'), { method: 'daemon.stop', force: true }).catch(() => {});
    for (let i = 0; i < 100 && daemon(); i++) await new Promise(r => setTimeout(r, 50));
    endOwn([daemon()]);
    const outside = existsSync(join(dir, 'guard.log')) ? readFileSync(join(dir, 'guard.log'), 'utf8') : '', used = existsSync(called) ? readFileSync(called, 'utf8') : '';
    rmSync(dir, { recursive: true, force: true });
    assert.equal(outside, '', 'nothing outside the test\'s folder is written'); assert.equal(used, '', 'no service manager and no npm is called');
  });
  return { dir, home, bin, state, env, run, install, put, script, daemon, tree: but => tree(home, but), read: path => readFileSync(path, 'utf8') };
}
