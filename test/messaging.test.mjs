// Boundary owner: the messaging core as one piece, on whatever system runs it: the real daemon and MCP server as processes, on
// default paths, between stand-ins that register and connect the way Claude Code and Codex do. No agent, no model.
// Catches: a session refused for how its system writes a start time, places a socket or sets file modes; a Codex stub Claude
// would take for dead; an answer matched to the wrong request; and a restart of the computer that leaves the daemon unable to
// start, or two of them running. The router, proxy and stub tests cover each part's rules; they pass each other's formats by hand.
import './sockets.cjs';
import './codex-home.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { claude, codex, computer, until } from './stand-ins.mjs';
import { otherStart } from './platform.mjs';

test('messaging: Claude and Codex each send a request and get the one answer that belongs to it', async t => {
  const c = computer(t), reviewer = await claude(c, 'reviewer'), backend = await codex(c, '0199-thread-12345678');
  const started = await c.ensure(); assert.equal(started.code, 0, started.stderr); assert.equal(started.stdout, c.at('s/codex.sock') + '\n');
  const session = await backend.attach(c.at('s/codex.sock'));
  const joined = await until('both sessions join', async () => { const all = await c.owner('endpoints'), find = h => all.find(e => e.harness === h);
    return find('claude') && find('codex') && { claude: find('claude'), codex: find('codex') }; }).catch(async error => { throw new Error(`${error.message}: ${JSON.stringify(await c.owner('candidates'))}`); });
  assert.deepEqual([joined.claude.name, joined.codex.name], ['reviewer', 'codex-12345678']);
  assert.deepEqual(await c.owner('candidates'), [], 'nothing was refused');

  // Codex asks. Two requests are open at once and answered in the other order, so an answer cannot match by luck.
  const ask = async (body, id) => (await session.tool('send', { to: 'reviewer', kind: 'request', body }, id)).id;
  const first = await ask('Say PONG-1', 'call-1'), second = await ask('Say PONG-2', 'call-2');
  await until('both requests reach Claude', () => reviewer.frames.length === 2);
  assert.deepEqual(reviewer.frames.map(f => [f.msg_id, /Say PONG-\d/.exec(f.message.content)[0]]), [[first, 'Say PONG-1'], [second, 'Say PONG-2']]);
  // The reply address is a session Claude lists as alive, beside its own socket.
  const stub = reviewer.peers().find(p => p.name === 'codex-12345678');
  assert.ok(stub, 'Claude sees the Codex session'); assert.equal(reviewer.frames[0].from, `uds:${stub.messagingSocketPath}`);
  assert.equal(dirname(stub.messagingSocketPath), dirname(reviewer.sock));
  await reviewer.send(stub.messagingSocketPath, `[agent-link reply_to=${second}] PONG-2`);
  await reviewer.send(stub.messagingSocketPath, `[agent-link reply_to=${first}] PONG-1`);
  await until('both answers reach Codex', () => backend.turns.length === 2);
  for (const [id, text] of [[first, 'PONG-1'], [second, 'PONG-2']]) {
    const got = backend.turns.filter(turn => turn.includes(`reply_to ${id}.`)); assert.equal(got.length, 1, text); assert.ok(got[0].endsWith(`\n\n${text}`));
    assert.equal((await session.tool('message_status', { message_id: id }, `status-${id}`)).request_state, 'answered');
  }

  // Claude asks. Codex's final answer comes back by itself, as the answer to that request.
  reviewer.frames.length = 0; backend.answers(text => text.endsWith('Say PONG-3') && 'PONG-3');
  await reviewer.send(stub.messagingSocketPath, '[agent-link request] Say PONG-3');
  await until('the answer reaches Claude', () => reviewer.frames.length);
  const request = (await c.owner('messages', { after_seq: 0 })).messages.find(m => m.body === 'Say PONG-3');
  assert.equal(request.request_state, 'answered'); assert.match(reviewer.frames[0].message.content, new RegExp(`reply_to ${request.id}\\.[^]*\\n\\nPONG-3\\n`));
  await sleep(700); assert.equal(reviewer.frames.length, 1, 'once'); assert.equal(backend.turns.length, 3);
});

test('messaging: after the computer stopped without warning, two launches at once start one daemon with the same mail', async t => {
  const c = computer(t, { codex: undefined, peers: false }); // the backend is not running: only the daemon matters here
  assert.equal((await c.ensure()).code, 0);
  const before = c.record(); process.kill(before.pid, 'SIGKILL');
  await until('it is gone', () => { try { process.kill(before.pid, 0); return false; } catch { return true; } });
  // Left behind, as a power cut or `wsl --shutdown` leaves them: the record, the sockets and the mailbox. After the restart the
  // recorded pid belongs to something else, here this test.
  for (const s of ['tools.sock', 'codex.sock']) assert.ok(lstatSync(c.at('s', s)).isSocket());
  writeFileSync(c.at('s/daemon.json'), JSON.stringify({ ...before, pid: process.pid, start: otherStart }), { mode: 0o600 });
  const mail = lstatSync(c.at('s/mail.sqlite')).ino;
  const launches = await Promise.all([c.ensure(), c.ensure()]);
  assert.deepEqual(launches.map(l => [l.code, l.stdout]), Array(2).fill([0, c.at('s/codex.sock') + '\n']), launches.map(l => l.stderr).join('\n'));
  const now = c.record(); assert.notEqual(now.owner, before.owner);
  assert.equal(now.sockets.length, 2); for (const s of now.sockets) assert.equal(lstatSync(s.path).ino, s.inode, 'the record names the live sockets');
  assert.equal((await c.owner('status')).paused, false); assert.equal(lstatSync(c.at('s/mail.sqlite')).ino, mail);
  assert.ok(existsSync(c.at('s/daemon.log')));
});
