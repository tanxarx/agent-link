// `agent-link test <session> <session>`: one real request and its answer, each way, between two sessions that the user chose. It sends
// nothing. Only a session can be a sender (src/dispatch.ts), so the user types the request there, and this command watches the mailbox
// for exactly that request and the answer that belongs to its id.
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { inFlight, mailState, PRODUCT } from './doctor.js';
import * as look from './look.js';
import { toolSocket } from './paths.js';
import type { Endpoint, Message } from './store.js';

const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
const label = (e: Endpoint) => `${PRODUCT[e.harness]} ${plain(e.name)}`;
const native = (e: Endpoint) => e.harness === 'claude' || e.harness === 'pi';

/** Exactly one joined session, by name or id. Several of one name are for the user to choose from. */
export function choose(value: string, endpoints: Endpoint[]): Endpoint {
  const open = endpoints.filter(e => e.joined && e.harness !== 'service'), list = (all: Endpoint[]) => all.map(e => `\n  ${e.id}  ${label(e)}  ${plain(e.cwd)}`).join('');
  const hits = open.filter(e => e.id === value || `${e.id}@${e.generation}` === value), found = hits.length ? hits : open.filter(e => e.name === value);
  if (found.length === 1) return found[0];
  if (found.length) throw new Error(`${found.length} open sessions are called ${plain(value)}. Choose one by its id:${list(found)}`);
  throw new Error(`no open session is called ${plain(value)}.${open.length ? ` Open now:${list(open)}` : ' 0 agents joined: open Claude Code, and Codex with agent-link codex'}`);
}
const asks = (code: string) => `agent-link test ${code}`, answers = (code: string) => `pong ${code}`;
/** What the user types in `from`. */
export const prompt = (from: Endpoint, to: Endpoint, code: string) => { const body = `${asks(code)}. Reply with exactly: ${answers(code)}`; return native(from)
  // Between these two agent-link is not on the way, so its marker would only be noise.
  ? `Use ${from.harness === 'pi' ? 'claude-link send' : 'SendMessage'} once, to "${plain(to.name)}", with exactly this message: ${native(to) ? '' : '[agent-link request] '}${body}`
  : `Use agent-link's send tool once, with to "${to.id}", kind "request" and body "${body}". Then end your turn without waiting.`; };

export type Verdict = { done: boolean; ok: boolean; says: string };
/** How far the exchange with this code got, from the messages since the test began. */
export function judge(all: Message[], from: Endpoint, to: Endpoint, code: string, waiting: ReadonlySet<string>): Verdict {
  const fail = (says: string): Verdict => ({ done: true, ok: false, says }), on = (says: string): Verdict => ({ done: false, ok: false, says });
  const is = (m: Message, a: Endpoint, b: Endpoint) => m.from_id === a.id && m.from_gen === a.generation && m.to_id === b.id && m.to_gen === b.generation;
  // The one that was asked may quote the request, so its messages are not taken for it.
  const sent = all.filter(m => !m.in_reply_to && m.from_id !== to.id && m.body.includes(asks(code))), request = sent.find(m => m.kind === 'request' && is(m, from, to));
  if (!request) {
    const [other] = sent; if (!other) return on('waiting for the request');
    if (other.from_id !== from.id) return fail(`the request came from another session than ${label(from)}`);
    if (other.to_id !== to.id) return fail(`the request went to another session than ${label(to)}`);
    if (other.kind !== 'request') return fail('the message arrived as a notification: it has to begin with [agent-link request], or to have the kind "request"');
    return fail('one of the two sessions restarted during the test');
  }
  const state = mailState(request, waiting), answer = all.find(m => m.in_reply_to === request.id && is(m, to, from));
  if (state === 'answered' && answer) {
    if (answer.state === 'queued') return on(`answered; the answer waits until ${label(from)} is free`);
    if (inFlight(answer)) return on(`answered; the answer is on its way to ${label(from)}`);
    if (answer.state !== 'delivered') return fail(`the answer was ${answer.state === 'unknown' ? 'submitted, and whether it arrived is uncertain' : 'not delivered'} (${answer.id})`);
    return answer.body.includes(answers(code)) ? { done: true, ok: true, says: `matched: ${answer.id} answers ${request.id}` } : fail(`the answer belongs to the request and does not have the text that was asked for (${answer.id})`);
  }
  if (state === 'uncertain') return fail(`it is uncertain whether the request arrived; it is not sent again (${request.id})`);
  if (['expired', 'failed', 'closed'].includes(state)) return fail(`the request ${state === 'expired' ? 'expired without an answer' : 'was not delivered'} (${request.id})`);
  return on(state === 'awaiting human approval' ? `awaiting human approval: answer the question in the window of ${label(to)}` : state === 'submitted' ? `submitted to ${label(to)}; waiting for its answer` : state === 'queued' ? `queued until ${label(to)} is free` : state);
}

export async function testCommand(args: string[]): Promise<number> {
  const usage = 'usage: agent-link test <session> <session> [--timeout <minutes>m]', limit = args[2] === undefined ? '10m' : args[2] === '--timeout' ? args[3] : undefined, minutes = Number(/^(\d+(?:\.\d+)?)m$/.exec(limit ?? '')?.[1]);
  if (args.length < 2 || args.length > 4 || args.slice(0, 2).some(a => a.startsWith('-')) || !(minutes > 0)) throw new Error(`${usage}\nagent-link list shows the open sessions`);
  const ask = async (method: Parameters<typeof look.ask>[1], more?: Parameters<typeof look.ask>[2]) => { const a = await look.ask(toolSocket(), method, more); if (a.error) throw Object.assign(new Error(`the agent-link daemon does not answer (${a.error.message}); run agent-link doctor`), { code: a.error.code }); return a.value; };
  const { seq } = await ask('hello'), endpoints = await ask('endpoints'), [a, b] = [choose(args[0], endpoints), choose(args[1], endpoints)];
  if (a.id === b.id) throw new Error('choose two different sessions');
  if ((await ask('status')).paused) throw new Error('delivery is paused; run agent-link resume first');
  console.log(`This uses your models: about two turns in each session, on the accounts they are signed in with.\nThis command sends nothing itself. Do not type anything if you do not want that; Ctrl-C ends the test.\n\nTesting ${label(a)} (${a.id}) and ${label(b)} (${b.id}).`);
  if (native(a) && native(b)) {
    for (const [n, from, to] of [[1, a, b], [2, b, a]] as const) console.log(`\n${n} of 2, for the window of ${label(from)}:\n\n  ${prompt(from, to, randomBytes(4).toString('hex'))}`);
    console.log('\nNot verified: 0 of 2 requests seen. Claude Code and Pi reach each other without agent-link, so it cannot see these messages or match their\nanswers. Look yourself whether each answer comes back, or name a Codex session as one of the two.');
    return 1;
  }
  const seen = new Map<string, Message>(); let after: number = seq;
  for (const [n, from, to] of [[1, a, b], [2, b, a]] as const) {
    const code = randomBytes(4).toString('hex'), end = Date.now() + minutes * 60_000; let last = '';
    console.log(`\n${n} of 2: type this in the window of ${label(from)}:\n\n  ${prompt(from, to, code)}\n`);
    for (;;) {
      for (let more = true; more;) { const page = await ask('messages', { after_seq: after, limit: 200 }); for (const m of page.messages) seen.set(m.id, m); after = page.seq; more = page.more; }
      const waiting = new Set<string>((await ask('status')).codex_waiting ?? []), v = judge([...seen.values()], from, to, code, waiting);
      if (v.says !== last) console.log(`  ${last = v.says}`);
      if (v.done && !v.ok) { console.log(`\nNot verified. agent-link doctor says what can be seen of the reason.`); return 1; }
      if (v.done) break;
      const open: Endpoint[] = await ask('endpoints'), gone = [from, to].find(e => !open.some(o => o.id === e.id && o.generation === e.generation));
      if (gone) { console.log(`\nNot verified: ${label(gone)} closed or restarted during the test.`); return 1; }
      if (Date.now() > end) { console.log(`\nNot verified: nothing more within ${minutes} minutes. agent-link doctor says what can be seen of the reason.`); return 1; }
      await sleep(400);
    }
  }
  console.log('\nTwo-way messaging verified: each session got the answer that belongs to its own request.');
  return 0;
}
