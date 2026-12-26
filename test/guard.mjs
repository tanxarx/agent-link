// Loaded into every program that the setup tests start (`node --import`): a write outside the test's own folder is refused and put on
// record, wherever the path leads through links. The real home of whoever runs the tests is never a test target.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.GUARD_ROOT, log = join(root, 'guard.log'), { appendFileSync, readlinkSync } = fs;
/** Where a path really leads, step by step as the system does it: `..` counts from where a link led. `last`: also through a link at its end. */
function real(path, last) {
  const given = path instanceof URL ? fileURLToPath(path) : String(path), rest = (given.startsWith('/') ? given : `${process.cwd()}/${given}`).split('/'); let at = '/';
  for (let links = 0; rest.length;) {
    const name = rest.shift(); if (name === '' || name === '.') continue; if (name === '..') { at = dirname(at); continue; }
    let to; if (last || rest.some(r => r && r !== '.')) try { to = readlinkSync(join(at, name)); } catch { /* not a link */ }
    if (to === undefined) { at = join(at, name); continue; }
    if (++links > 40) return at; if (to.startsWith('/')) at = '/'; rest.unshift(...to.split('/'));
  }
  return at;
}
/** These write into what a link at the end of the path names; the others change the name itself. */
const through = /^(writeFile|appendFile|open|truncate|chmod|chown|utimes|copyFile|cp)(Sync)?$/;
const check = (name, path) => {
  if (typeof path === 'number') return; const at = real(path, through.test(name)); if (at === '/dev/null' || at.startsWith(root + '/')) return;
  appendFileSync(log, `${name} ${path}\n`); throw new Error(`GUARD: ${name} outside the test's folder: ${path}`);
};
/** Which arguments name what is written. */
const writes = { mkdir: [0], mkdtemp: [0], writeFile: [0], appendFile: [0], rename: [0, 1], symlink: [1], link: [1], unlink: [0], rmdir: [0], rm: [0], chmod: [0], chown: [0], lchown: [0], utimes: [0], truncate: [0], copyFile: [1], cp: [1] };
for (const [name, at] of Object.entries(writes)) for (const [on, key] of [[fs, name], [fs, name + 'Sync'], [fs.promises, name]]) {
  const was = on[key]; if (was) on[key] = function (...args) { for (const i of at) check(key, args[i]); return was.apply(this, args); };
}
for (const [on, key] of [[fs, 'open'], [fs, 'openSync'], [fs.promises, 'open']]) {
  const was = on[key]; on[key] = function (path, flags, ...rest) { if (typeof flags === 'string' && flags !== 'r' || typeof flags === 'number' && flags & 3) check(key, path); return was.call(this, path, flags, ...rest); };
}
syncBuiltinESMExports();
