// Which Codex releases a live script's isolated daemon admits beyond the built-in range (src/admitted.ts).
// AGENT_LINK_QUALIFY=<version>: the watcher is qualifying that release, so only it is admitted.
// Otherwise the owner's live install's watcher admissions are copied, so a check run by hand admits what the
// owner's daemon admits. The live state is only read.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import WebSocket from 'ws';
import { readAdmitted, admittedFile, codexAdmitted, admittedRange } from '../dist/admitted.js';

/** The owner's live state, read before a script points AGENT_LINK_STATE at its own. */
export const liveState = (env = process.env) => env.AGENT_LINK_STATE ?? join(homedir(), '.local', 'state', 'agent-link');

export function isolatedAdmissions(env = process.env) {
  if (env.AGENT_LINK_QUALIFY) return [{ version: env.AGENT_LINK_QUALIFY, admitted_at: new Date().toISOString(), evidence: 'qualifying' }];
  return readAdmitted(admittedFile(liveState(env)));
}

/** Writes <state>/codex-admitted.json; returns its path, or undefined when only the built-in range applies. */
export function admitInto(state, versions) {
  if (!versions.length) return undefined;
  const file = admittedFile(state);
  writeFileSync(file, JSON.stringify({ versions }), { mode: 0o600 });
  return file;
}

/** Call before opening panes or an app-server: a refused Codex otherwise only shows as a join timeout.
 * A qualifying run is not checked: the watcher chose the release under test, and the TUI it runs may not be the
 * `codex` this script would ask (tui-steady qualifies the managed daemon's release, not the standalone CLI's). */
export function requireAdmitted(versions, codex = 'codex', env = process.env) {
  if (env.AGENT_LINK_QUALIFY) return env.AGENT_LINK_QUALIFY;
  return requireVersionAdmitted(versions, execFileSync(codex, ['--version'], { encoding: 'utf8' }).trim().split(/\s+/).pop(), env);
}

/** The same check for a release known some other way (a backend's own report). */
export function requireVersionAdmitted(versions, version, env = process.env) {
  if (env.AGENT_LINK_QUALIFY) return env.AGENT_LINK_QUALIFY;
  if (!codexAdmitted(version, versions)) throw new Error(`Codex ${version} is not admitted (admitted: ${admittedRange(versions)}). ` +
    `Admit it through the watcher, or qualify it for this run with AGENT_LINK_QUALIFY=${version}.`);
  return version;
}

/** A --remote TUI joins with its backend's release. A qualifying run is not probed: the watcher chose the release. */
export async function requireBackendAdmitted(versions, socket, env = process.env) {
  if (env.AGENT_LINK_QUALIFY) return env.AGENT_LINK_QUALIFY;
  return requireVersionAdmitted(versions, await backendVersion(socket), env);
}

/** The release a running app-server reports, from its initialize reply's userAgent ("codex-tui/0.175.0 (…)").
 * A TUI started with --remote joins with this release (thread.cliVersion), whatever its own binary is. */
export function backendVersion(socket, timeout = 10_000) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws+unix://${socket}:/`);
    const timer = setTimeout(() => { ws.terminate(); reject(new Error(`no initialize reply from ${socket}`)); }, timeout);
    const done = (fn, value) => { clearTimeout(timer); ws.close(); fn(value); };
    ws.on('open', () => ws.send(JSON.stringify({ id: 'i', method: 'initialize',
      params: { clientInfo: { name: 'agent-link-live-admit', version: '0' }, capabilities: { experimentalApi: true } } })));
    ws.on('message', data => {
      const m = JSON.parse(data.toString()); if (m.id !== 'i') return;
      // The whole release token, prerelease included: the proxy admits exact releases (0.175.0-alpha.1 is not 0.175.0).
      const version = /\/(\d+\.\d+\.\d+[^\s();]*)/.exec(m.result?.userAgent ?? '')?.[1];
      version ? done(resolve, version) : done(reject, new Error(`no release in the backend's userAgent: ${JSON.stringify(m.result?.userAgent ?? m.error)}`));
    });
    ws.on('error', e => done(reject, e));
  });
}

/** The usual sequence: what to admit, refuse early if the installed Codex is outside it, then write it. */
export function prepareAdmission(state, { env = process.env, codex = 'codex', check = true } = {}) {
  const versions = isolatedAdmissions(env);
  const version = check ? requireAdmitted(versions, codex, env) : undefined;
  return { versions, version, file: admitInto(state, versions) };
}
