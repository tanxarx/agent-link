// The first import of every test file (test/ci.test.mjs checks that). Claude Code keeps its sockets in /tmp/cc-socks or /tmp/cc-socks-<uid>, and a daemon
// that has no folder of its own there uses it too. No test may: this process, and every Node program that it starts, refuses to write, listen or connect
// there, and to write in the agents' folders of the real home. A refusal is put on record, and the test file fails at its end, also if the program
// that was refused went on. A test that runs a daemon gives it a folder: TMPDIR with a private `cc-socks` in it.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const { syncBuiltinESMExports } = require('node:module');
const net = require('node:net');
const { userInfo } = require('node:os');
const { join, resolve } = require('node:path');
const { fileURLToPath } = require('node:url');

const { appendFileSync, existsSync, readFileSync, rmSync } = fs, home = userInfo().homedir;
const mine = process.env.AGENT_LINK_TEST_REFUSED === undefined, log = process.env.AGENT_LINK_TEST_REFUSED ??= resolve(`.build/refused-${process.pid}`);
const shared = path => { const at = resolve(path instanceof URL ? fileURLToPath(path) : String(path)); return /^(\/private)?\/tmp\/cc-socks/.test(at) || ['.claude', '.codex', '.agents', '.grok', '.local/state/agent-link'].some(d => (at + '/').startsWith(join(home, d) + '/')); };
const check = (name, path) => { if (typeof path === 'number' || path === undefined || !shared(path)) return; appendFileSync(log, `${name} ${path}\n`); throw new Error(`TEST: ${name} in a folder that is not the test's: ${path}`); };

/** A stand-in with everything that hangs on the original. */
const like = (was, made) => { for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(was))) if (!['length', 'name', 'prototype'].includes(key)) Object.defineProperty(made, key, d); return made; };
const writes = { mkdir: [0], mkdtemp: [0], writeFile: [0], appendFile: [0], rename: [0, 1], symlink: [1], link: [1], unlink: [0], rmdir: [0], rm: [0], chmod: [0], truncate: [0], copyFile: [1], cp: [1] };
for (const [name, at] of Object.entries(writes)) for (const [on, key] of [[fs, name], [fs, name + 'Sync'], [fs.promises, name]]) {
  const was = on[key]; on[key] = like(was, function (...args) { for (const i of at) check(key, args[i]); return was.apply(this, args); });
}
for (const [on, key] of [[fs, 'open'], [fs, 'openSync'], [fs.promises, 'open']]) {
  const was = on[key]; on[key] = like(was, function (path, flags, ...rest) { if (typeof flags === 'string' && flags !== 'r' || typeof flags === 'number' && flags & 3) check(key, path); return was.call(this, path, flags, ...rest); });
}
const where = args => typeof args[0] === 'string' && !/^\d+$/.test(args[0]) ? args[0] : args[0]?.path;
for (const [on, key] of [[net.Server.prototype, 'listen'], [net.Socket.prototype, 'connect']]) { const was = on[key]; on[key] = function (...args) { check(key, where(Array.isArray(args[0]) ? args[0] : args)); return was.apply(this, args); }; }

// Every program that is started from here loads this file as well, whatever environment the test gives it.
const load = `--require=${JSON.stringify(__filename)}`, passed = env => ({ ...env, AGENT_LINK_TEST_REFUSED: log, NODE_OPTIONS: env.NODE_OPTIONS?.includes(load) ? env.NODE_OPTIONS : `${load} ${env.NODE_OPTIONS ?? ''}`.trim() });
if (mine) {
  // What the developer's shell says about real folders is not for a test: with CODEX_HOME set there, a stand-in window reached the real Codex server.
  for (const key of ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'AGENT_LINK_STATE', 'AGENT_LINK_SOCKET', 'XDG_RUNTIME_DIR', 'CLAUDE_CODE_TMPDIR', 'ZDOTDIR']) delete process.env[key];
  for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const was = childProcess[key]; childProcess[key] = like(was, function (...args) {
      const at = args.findIndex((a, i) => i > 0 && a !== null && typeof a === 'object' && !Array.isArray(a));
      if (at > 0) args[at] = { ...args[at], env: passed(args[at].env ?? process.env) };
      else { const call = args.findIndex(a => typeof a === 'function'); args.splice(call < 0 ? args.length : call, 0, { env: passed(process.env) }); }
      return was.apply(this, args);
    });
  }
  process.on('exit', () => {
    if (!existsSync(log)) return;
    console.error(`A test left its own folder:\n${readFileSync(log, 'utf8')}`); rmSync(log); process.exitCode = 1;
  });
}
syncBuiltinESMExports();
