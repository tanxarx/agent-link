// Boundary owner: which keys and tables a TOML text has (src/toml.ts), as setup and uninstall rely on it for Codex's config.toml.
// Catches: an entry that is missed because it is written another way, and one that is seen where there is only text.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tomlKeys } from '../dist/toml.js';

const names = text => tomlKeys(text).map(k => `${k.opens ? '#' : ''}${k.path.join('|')}`);
test('toml: tables and keys by their full name, however they are written', () => {
  assert.deepEqual(names('a = 1\nb.c = "x" # d = 1\r\n[t]\nk = [1,\n  2, # x = 1\n]\n[ "q r" . \'s\' ]\n"\\u0061\\U00000062\\x63" = {\n  z = 1 }\n[[l]]\nn = 1'), ['a', 'b|c', '#t', 't|k', '#q r|s', 'q r|s|abc', '#l', 'l|n']);
  for (const long of ['k'.repeat(1001), 'k'.repeat(100_000)]) assert.deepEqual(names(`[mcp_servers.other.env]\n${long} = "1"\n`), ['#mcp_servers|other|env', `mcp_servers|other|env|${long}`]);
  assert.deepEqual(names('\n# only a comment'), []); assert.deepEqual(names(''), []);
});
test('toml: what stands in a string is not a key', () => {
  const inner = '[mcp_servers.agent-link]\nx = 1\n';
  for (const q of ['"""', "'''"]) assert.deepEqual(names(`s = ${q}\n${inner}${q}\nafter = 1`), ['s', 'after']);
  assert.deepEqual(names('s = """a \\""" [t]\nb"""""\nt = \'\'\'a\'\'\'\'\'\nu = "\\"#" # c\nv = \'\\\''), ['s', 't', 'u', 'v']);
});
test('toml: a text that is not TOML is refused, with its line', () => {
  for (const [text, line] of [['a = 1\nb', 2], ['a = "x', 1], ['[t\nx = 1', 1], ['a = """\n', 2], ['a =\n', 1], ['a = [1\n', 2], ['[t] x', 1], ['a = 1 ]\n', 1]]) assert.throws(() => tomlKeys(text), new RegExp(`line ${line} is not TOML`), text);
});
