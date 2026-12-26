import './sockets.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeBusyHold } from '../scripts/live-judge.mjs';

const msg = (state, reason = null) => ({ id: 'msg_1', state, reason });
const attempt = (outcome, native_turn = null) => ({ id: `attempt_${outcome}`, message_id: 'msg_1', outcome, native_turn });

test('busy hold: a push into the busy recipient fails, whatever its outcome', () => {
  for (const a of [attempt('delivered', 'turn-1'), attempt('pending'), attempt('failed'), attempt('unknown')]) {
    const r = judgeBusyHold({ message: msg(a.outcome === 'delivered' ? 'delivered' : 'queued'), attempts: [a] });
    assert.equal(r.ok, false, a.outcome); assert.match(r.reason, /delivery attempt/);
  }
  // A push alongside the recipient's own read still fails.
  assert.equal(judgeBusyHold({ message: msg('delivered', 'read via inbox'), attempts: [attempt('inbox'), attempt('delivered', 't')] }).ok, false);
});

test('busy hold: still queued with no attempt passes', () => {
  assert.deepEqual(judgeBusyHold({ message: msg('queued'), attempts: [] }), { ok: true, path: 'queued' });
});

test("busy hold: the recipient's own inbox read passes", () => {
  assert.deepEqual(judgeBusyHold({ message: msg('delivered', 'read via inbox'), attempts: [attempt('inbox')] }), { ok: true, path: 'inbox' });
});

test('busy hold: delivered without any attempt, or queued after a read, is unexplained and fails', () => {
  assert.equal(judgeBusyHold({ message: msg('delivered'), attempts: [] }).ok, false);
  assert.equal(judgeBusyHold({ message: msg('queued'), attempts: [attempt('inbox')] }).ok, false);
});
