// The real Codex reads what `agent-link setup --codex-config` writes, and keeps it apart from its own writing in that file. No model turn, no
// account: a throwaway HOME and CODEX_HOME under .build/, and only `codex mcp …`. Needs Codex itself first on PATH, not a wrapper:
// PATH="$HOME/.local/bin:$PATH" node scripts/check-codex-entry.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { findCodex } from '../dist/launch.js';

const { bin, version } = await findCodex();
mkdirSync('.build', { recursive: true });
const dir = realpathSync(mkdtempSync(resolve('.build/ce-'))), home = join(dir, 'cx'), file = join(home, 'config.toml'), tools = join(dir, 'bin');
try {
  for (const d of [home, tools]) mkdirSync(d, { mode: 0o700 });
  symlinkSync(bin, join(tools, 'codex')); symlinkSync(process.execPath, join(tools, 'node')); writeFileSync(join(tools, 'claude'), '#!/bin/sh\necho "2.1.358 (Claude Code)"\n'); chmodSync(join(tools, 'claude'), 0o755);
  const env = { HOME: dir, CODEX_HOME: home, AGENT_LINK_STATE: join(dir, 's'), PATH: `${tools}:${dirname(realpathSync(bin))}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: dir };
  const codex = (...args) => execFileSync(bin, args, { env, cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const link = (...args) => execFileSync(process.execPath, [resolve('dist/cli.js'), ...args], { env, cwd: dir, encoding: 'utf8' });
  const mine = '# a comment\nmodel = "gpt-5"\n\n[mcp_servers.before]\ncommand = "true"'; writeFileSync(file, mine);
  link('setup', '--yes', '--codex-config');
  const entry = () => JSON.parse(codex('mcp', 'get', 'agent-link', '--json')), t = entry().transport;
  assert.deepEqual([t.command, t.args, t.env], [process.execPath, [resolve('dist/mcp.js')], { AGENT_LINK_STATE: env.AGENT_LINK_STATE }]); assert.match(codex('mcp', 'list'), /^agent-link[\s\S]*^before/m);
  link('setup', '--yes', '--codex-config', '--approve-tools'); assert.ok(entry());
  codex('mcp', 'add', 'after', '--', 'true'); // Codex writes the file again
  assert.match(link('setup', '--yes'), /Nothing to change/, 'the block is still as setup wrote it');
  link('uninstall', '--yes'); const rest = readFileSync(file, 'utf8');
  assert.doesNotMatch(rest, /agent-link/); assert.ok(rest.startsWith(mine)); assert.match(codex('mcp', 'list'), /before[\s\S]*after|after[\s\S]*before/);
  assert.throws(() => codex('mcp', 'get', 'agent-link'), /No MCP server named/);
  console.log(`ok: Codex ${version} (${basename(bin)}) reads the entry, writes beside it, and does not have it after uninstall`);
} finally { rmSync(dir, { recursive: true, force: true }); }
