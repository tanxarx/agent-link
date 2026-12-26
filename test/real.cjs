// Where a path really leads, for the guards of the tests (test/sockets.cjs, test/guard.mjs).
const { readlinkSync } = require('node:fs');
const { dirname, join } = require('node:path');
const { fileURLToPath } = require('node:url');

/** Step by step as the system does it: `..` counts from where a link led. `last`: also through a link at its end. */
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
/** These use what a link at the end of the path names; the others change the name itself. */
const through = /^(writeFile|appendFile|open|truncate|chmod|chown|utimes|copyFile|cp|connect)(Sync)?$/;
/** What the function `name` would touch. */
const leads = (name, path) => real(path, through.test(name));
module.exports = { leads };
