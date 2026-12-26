// Protocol owner: real SDK stdio client -> production MCP server -> real daemon identity gate.
// Sender claims inside model arguments must never become native transport metadata.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startDaemon } from '../dist/daemon.js';

test('MCP: official SDK cannot join a helper or spoof caller identity in arguments', async t => {
  mkdirSync('.build/runtime', { recursive: true });
  const state = mkdtempSync(resolve('.build/runtime/mcp-'));
  const previous = process.env.AGENT_LINK_STATE; process.env.AGENT_LINK_STATE = state;
  writeFileSync(join(state, 'config.json'), JSON.stringify({ codex: false, peers: false, grok: false }));
  const daemon = await startDaemon();
  const client = new Client({ name: 'unjoined-helper-check', version: '1.0.0' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('dist/mcp.js')], env: { ...process.env, AGENT_LINK_STATE: state }, stderr: 'pipe' });
  t.after(async () => { await client.close(); await daemon.close(); if (previous === undefined) delete process.env.AGENT_LINK_STATE; else process.env.AGENT_LINK_STATE = previous; rmSync(state, { recursive: true }); });
  await client.connect(transport);
  const inventory = await client.listTools();
  assert.ok(inventory.tools.some(t => t.name === 'send' && /agent-link/.test(t.description)), 'native codemode discovery must find the messaging tool by product description even when names are unqualified');
  const spoofed = await client.callTool({ name: 'send', arguments: {
    to: 'anyone', body: 'must never be accepted', kind: 'notification',
    _meta: { 'x-codex-turn-metadata': { thread_id: 'spoofed-visible-thread' }, callId: 'spoofed-call' }, from: 'agent-link',
  } });
  assert.equal(spoofed.isError, true);
  assert.match(JSON.stringify(spoofed.content), /missing or inconsistent harness-set Codex/);
  const unjoined = await client.callTool({ name: 'send', arguments: { to: 'anyone', body: 'also forbidden', kind: 'notification' },
    _meta: { 'x-codex-turn-metadata': { thread_id: 'real-metadata-but-unjoined-helper' }, callId: 'one-native-call' } });
  assert.equal(unjoined.isError, true);
  assert.match(JSON.stringify(unjoined.content), /Codex thread is not joined/);
  assert.equal(daemon.store.messages().length, 0);
});
