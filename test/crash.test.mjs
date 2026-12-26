// Durability owner: actual SIGKILL, SQLite WAL and public Router acceptance/submission boundaries.
// Unlike close/reopen tests this catches crash-loss of uncheckpointed transactions/attempt intent.
// No native model/transport claim; only a test-owned child process is killed.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { Store } from '../dist/store.js';
import { Router } from '../dist/router.js';

for (const phase of ['stored-before-return', 'submission-intent']) {
  test(`crash recovery: SIGKILL at ${phase} preserves one acceptance and never retries uncertain submission`, async t => {
    mkdirSync('.build/runtime', { recursive: true, mode: 0o700 });
    const dir = mkdtempSync(resolve('.build/runtime/cr-')), db = join(dir, 'mail.sqlite');
    let reopened;
    t.after(() => { reopened?.close(); rmSync(dir, { recursive: true }); });
    const program = `
      import {Store} from ${JSON.stringify(new URL('../dist/store.js', import.meta.url).href)};
      import {Router} from ${JSON.stringify(new URL('../dist/router.js', import.meta.url).href)};
      const s=new Store(${JSON.stringify(db)}), r=new Router(s);
      const peer=n=>s.join({native:n,name:n,harness:'codex',cwd:'/same',binding:n,seen:Date.now()});
      const a=peer('a'), b=peer('b');
      r.send(a.id,'stable-call',{to:b.id,kind:'request',body:'one request'});
      ${phase === 'submission-intent' ? `r.adapters.set('codex',{async deliver(){process.stdout.write('READY\\n'); await new Promise(()=>{});}}); void r.tick();` : `process.stdout.write('READY\\n');`}
      setInterval(()=>{},1000);
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', program], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = ''; child.stderr.on('data', data => { stderr += data; });
    t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`child not ready: ${stderr}`)), 10000);
      child.stdout.on('data', data => { if (data.toString().includes('READY')) { clearTimeout(timeout); resolve(); } });
      child.once('exit', () => { clearTimeout(timeout); reject(new Error(`child exited: ${stderr}`)); });
    });
    const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGKILL'); await exited;
    const store = reopened = new Store(db);
    const r = new Router(store), a = store.resolve('a'), b = store.resolve('b');
    const prior = store.messages()[0];
    const repeated = r.send(a.id, 'stable-call', { to: b.id, kind: 'request', body: 'one request' });
    assert.equal(repeated.id, prior.id); assert.equal(store.messages().length, 1);
    let submissions = 0;
    r.adapters.set('codex', { async deliver() { submissions++; return { state: 'delivered', turn: 'one-native-turn' }; } });
    await r.tick(); await r.tick();
    assert.equal(submissions, phase === 'submission-intent' ? 0 : 1);
    assert.equal(store.message(prior.id).state, phase === 'submission-intent' ? 'unknown' : 'delivered');
  });
}
