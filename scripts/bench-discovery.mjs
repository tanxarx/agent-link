// CPU the daemon spends on one Claude/Pi peer discovery pass (Peers.refresh), on a snapshot of the owner's real mailbox
// and the live session registry. The live mailbox is only read (VACUUM INTO a private copy); joins and leaves go to
// the copy. Discovery probes each registered peer socket with a connect-and-close, as the daemon does every 2 s.
// Measures this process's own user+system CPU (process.cpuUsage), so the `ps` children discovery starts are excluded.
//   node scripts/bench-discovery.mjs [--passes 5] [--max-cpu-ms N] [--mailbox FILE] [--registry DIR] [--dist DIR]
// --max-cpu-ms: exit 1 when the median pass exceeds it. --dist: the compiled Store/Peers to measure (default ../dist).
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const state = process.env.AGENT_LINK_STATE ?? join(homedir(), '.local', 'state', 'agent-link');
const mailbox = resolve(opt('mailbox', join(state, 'mail.sqlite')));
const registry = resolve(opt('registry', join(homedir(), '.claude', 'sessions')));
const dist = resolve(opt('dist', new URL('../dist', import.meta.url).pathname));
const passes = Number(opt('passes', '5'));
const max = opt('max-cpu-ms') === undefined ? undefined : Number(opt('max-cpu-ms'));
if (!Number.isInteger(passes) || passes < 1 || (max !== undefined && !(max > 0))) { console.error('usage: --passes N (>=1) --max-cpu-ms N (>0)'); process.exit(2); }

const { Store } = await import(pathToFileURL(join(dist, 'store.js')).href);
const { Peers } = await import(pathToFileURL(join(dist, 'peers.js')).href);

const dir = mkdtempSync(join(tmpdir(), 'al-bench-'));
try {
  const copy = join(dir, 'mail.sqlite');
  const source = new DatabaseSync(mailbox, { readOnly: true });
  try { source.prepare('VACUUM INTO ?').run(copy); } finally { source.close(); }
  const store = new Store(copy);
  try {
    // The daemon's allowed peer socket directories (src/daemon.ts).
    const dirs = [join(tmpdir(), 'cc-socks'), '/tmp/cc-socks', `/tmp/cc-socks-${process.getuid?.()}`];
    const peers = new Peers(store, registry, dirs, () => undefined);
    const all = store.endpoints();
    const ms = [];
    for (let i = 0; i < passes; i++) {
      const before = process.cpuUsage();
      await peers.refresh();
      const used = process.cpuUsage(before);
      ms.push((used.user + used.system) / 1000);
    }
    const sorted = [...ms].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    console.log(JSON.stringify({ dist, endpoints: all.length, joined_before: all.filter(e => e.joined).length, peers: peers.rows.length,
      cpu_ms_per_pass: ms.map(v => Math.round(v)), median_cpu_ms: Math.round(median), max_cpu_ms: max ?? null }));
    if (max !== undefined && median > max) { console.error(`FAIL: median ${median.toFixed(0)} ms CPU per discovery pass exceeds ${max} ms`); process.exitCode = 1; }
    else console.log('PASS');
  } finally { store.close(); }
} finally { rmSync(dir, { recursive: true, force: true }); }
