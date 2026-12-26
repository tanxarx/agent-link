// Queue owner: a slow native submission must not stop unrelated sessions' delivery.
// Router policy tests use immediate adapters, so cannot detect sequential-await regressions.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';
import { setTimeout as sleep } from 'node:timers/promises';
test('delivery isolation: a blocked native endpoint does not block another endpoint', async () => {
  const store = new Store(':memory:'); const router = new Router(store);
  const peer = native => store.join({ native, name: native, harness: 'codex', cwd: '/same', seen: Date.now(), binding: native });
  const a = peer('sender'), b = peer('blocked'), c = peer('other');
  const first = router.send(a.id, 'first', { to: b.id, kind: 'notification', body: 'wait' });
  const second = router.send(a.id, 'second', { to: c.id, kind: 'notification', body: 'proceed' });
  let release; const wait = new Promise(r => { release = r; });
  router.adapters.set('codex', { async deliver(endpoint) { if (endpoint.id === b.id) await wait; return { state: 'delivered' }; } });
  const ticking = router.tick();
  try {
    await sleep(20);
    assert.equal(store.message(first.id).state, 'unknown');
    assert.equal(store.message(second.id).state, 'delivered');
  } finally { release(); await ticking; store.close(); }
});

// The owner's live mailbox was created by the previous release, whose workers table lacks the newer columns.
test('workers migration: a previous-release workers table gains the new columns and keeps its rows', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { resolve, join } = await import('node:path');
  const dir = await mkdtemp(resolve('.build/runtime/mig-')); t.after(() => rm(dir, { recursive: true }));
  const file = join(dir, 'mail.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE workers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, request_id TEXT UNIQUE, state TEXT NOT NULL, reason TEXT,
    created INTEGER NOT NULL, updated INTEGER NOT NULL, cwd TEXT NOT NULL, worktree TEXT, branch TEXT,
    scope_path TEXT, scope_sha256 TEXT, orchestrator TEXT, hang_minutes REAL NOT NULL,
    endpoint_id TEXT, thread_id TEXT, pid INTEGER, pid_start TEXT, tmux_session TEXT, tmux_socket TEXT,
    pane_id TEXT, pane_pid INTEGER, codex_bin TEXT, kickoff_turn TEXT, joined_ms INTEGER, ready_ms INTEGER);
    INSERT INTO workers(id,name,state,created,updated,cwd,hang_minutes) VALUES ('wk_old','old','killed',1,1,'/x',20);`);
  old.close();
  const store = new Store(file);
  const [row] = store.workers();
  assert.equal(row.name, 'old'); assert.equal(row.tmux_bin, null); assert.equal(row.spawner_pid, null); assert.equal(row.spawner_start, null);
  store.insertWorker({ ...row, id: 'wk_new', name: 'new', state: 'spawning', tmux_bin: '/opt/homebrew/bin/tmux', spawner_pid: 42, spawner_start: 'x' });
  store.updateWorker('wk_new', { tmux_bin: '/usr/bin/tmux' });
  assert.equal(store.workers().find(w => w.id === 'wk_new').tmux_bin, '/usr/bin/tmux');
  store.close();
});
