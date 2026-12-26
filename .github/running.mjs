// Imported before a test file, in its process: keeps the name of the test that runs now in a file, for .github/test.mjs.
// node --test holds a file's results back until the files before it are done, and never says what has only started.
import { rmSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach } from 'node:test';

const { searchParams } = new URL(import.meta.url);
const note = what => writeFileSync(searchParams.get('note'), JSON.stringify({ at: Date.now(), what: `${searchParams.get('file')}: ${what}` }));
note('before its first test');
beforeEach(t => note(t.fullName ?? t.name));
afterEach(t => note(`after ${t.fullName ?? t.name}`));
process.on('exit', () => rmSync(searchParams.get('note'), { force: true }));
