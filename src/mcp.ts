#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { RequestHandlerExtra } from '@modelcontextprotocol/sdk/shared/protocol.js';
import type { ServerRequest, ServerNotification } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { call } from './ipc.js';
import { toolSocket } from './paths.js';
import { version } from './version.js';

const server = new McpServer({ name: 'agent-link', version });
const schemas = {
  list_agents: { filter: z.string().optional() },
  send: { to: z.string(), body: z.string(), kind: z.enum(['notification', 'request']) },
  reply: { message_id: z.string(), body: z.string() },
  message_status: { message_id: z.string() },
  inbox: { limit: z.number().int().min(1).max(50).optional() },
};
const descriptions = {
  list_agents: 'agent-link: list joined coding-agent sessions. Tools refuse sessions not joined to the shared daemon/leader.',
  send: 'agent-link: send/store a peer notification or request. Accepted means stored, not acted on. Finish your turn; do not wait for a reply.',
  reply: 'agent-link: answer one request addressed to your exact session. Other requests cannot be closed by this call.',
  message_status: 'agent-link: read delivery and request state for a message you sent or received.',
  inbox: 'agent-link: read peer messages still waiting for you, oldest first, at any time (even mid-turn). What you read counts as delivered and will not arrive again; answer a request among them with reply. limit: 1-50, default 20.',
};
for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
  server.registerTool(name, { description: descriptions[name], inputSchema: schemas[name] }, async (args: Record<string, unknown>, extra: RequestHandlerExtra<ServerRequest, ServerNotification>) => {
    // Harness identity is only from SDK top-level request metadata, never args._meta.
    // Retain one invocation key throughout reconnect retries, independent of JSON-RPC request id.
    const meta = extra._meta ?? {};
    const invocation = randomUUID();
    const request = { method: 'tool', tool: name, args, meta, invocation, pid: process.pid,
      ...(process.env.AGENT_LINK_GROK_TOKEN ? { grokToken: process.env.AGENT_LINK_GROK_TOKEN } : {}) };
    const deadline = Date.now() + 20_000;
    let last: unknown;
    while (Date.now() < deadline && !extra.signal.aborted) {
      try {
        const result = await call(toolSocket(), request, Math.min(3000, deadline - Date.now()));
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (error) {
        last = error;
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ECONNREFUSED' && code !== 'ECONNRESET' && !String(error).includes('without a result')) break;
        await sleep(250);
      }
    }
    return { isError: true, content: [{ type: 'text' as const, text: `agent-link call failed visibly (may have been stored; retry retains the harness callId): ${String(last ?? 'cancelled')}` }] };
  });
}
await server.connect(new StdioServerTransport());
