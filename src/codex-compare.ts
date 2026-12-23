// The rules scripts/compare-codex.mjs applies to two collected Codex surfaces: which differences agent-link can live
// with and which wait for the owner. Pure: no binary, file or process access. Collection (schema generation, help text,
// subcommand probes) stays in the script, which runs supervised. The relied-upon names are an argument (`rules`), so
// the rules can be tested on hand-written fixtures; `PRODUCTION_RULES` is what the script uses.
import { codexPassthrough } from './install.js';
import { ATTENTION } from './attention.js';

type Definitions = Record<string, any>;
/** The files a surface is made of: what the comparator collects and what the watcher saves as a release's snapshot. */
export const SURFACE_FILES = ['codex_app_server_protocol.v2.schemas.json', 'codex_app_server_protocol.schemas.json',
  'ClientRequest.json', 'ServerNotification.json', 'ServerRequest.json', 'help.txt', 'version.txt'] as const;
/** One release's surface as the script collected it. */
export type Surface = {
  /** The release as asked for (e.g. 0.175.0); failures name it. */
  version: string;
  /** codex_app_server_protocol.v2.schemas.json and codex_app_server_protocol.schemas.json `definitions`. */
  v2: Definitions; all: Definitions;
  /** Method names from ClientRequest.json, ServerNotification.json and ServerRequest.json. */
  client: string[]; notifications: string[]; requests: string[];
  /** Subcommands listed under `Commands:` in `codex --help`. */
  subcommands: string[];
};
/** What the new release's binary answered: for each removed passthrough subcommand whether `<word> --help` was refused as
 * an unrecognized subcommand, and for each hidden subcommand whether it still runs. 'no-binary': there was none to ask. */
export type Probes = {
  removed: Record<string, 'refused' | 'not-refused' | 'no-binary'>;
  hidden: Record<string, 'present' | 'gone' | 'no-binary'>;
};
export type Rules = {
  /** Definitions read or sent; any change except added optional properties or changed descriptions differs. */
  relied: string[];
  /** Unions where agent-link touches one variant: that variant may only gain optional properties, none may vanish. */
  unions: Record<string, string>;
  /** Only `properties.thread` and `required` are read. */
  readResponse: string;
  /** Used where a release has them; a later release may not change or remove what an earlier one had. */
  since: { definitions: string[]; client: string[]; notifications: string[] }[];
  /** Compared exactly (from the full schema). */
  exact: string[];
  /** Methods agent-link calls / listens for; each must exist in the new release. */
  client: string[]; notifications: string[];
  /** Server requests attention detection matches: none may be removed. */
  attention: RegExp;
  /** Subcommand classes: the launcher opens a TUI for these, passes these through, and relies on these hidden ones. */
  tui: string[]; passthrough: string[]; hidden: string[];
};

export const PRODUCTION_RULES: Rules = {
  // src/codex.ts: thread.{id,cwd,cliVersion,ephemeral,threadSource,status.type,name,parentThreadId,source}; start/resume/fork results;
  // thread/read; turn/start; turn/started|completed; thread/status/changed; item/completed agentMessage final_answer;
  // TUI-originated thread/unsubscribe and turn/start|steer|interrupt (threadId); opt-in peer turn/steer
  // (threadId, expectedTurnId, input -> turnId).
  relied: ['Thread', 'ThreadStatus', 'ThreadSource', 'ThreadStartResponse', 'ThreadResumeResponse', 'ThreadForkResponse',
    'ThreadReadParams', 'TurnStartParams', 'TurnStartResponse', 'UserInput', 'Turn', 'TurnStatus', 'TurnStartedNotification',
    'TurnCompletedNotification', 'ThreadStatusChangedNotification', 'ItemCompletedNotification', 'ThreadItem', 'MessagePhase',
    'ThreadUnsubscribeParams', 'TurnSteerParams', 'TurnSteerResponse', 'TurnInterruptParams'],
  // src/codex.ts reads only ThreadItem agentMessage (item/completed final answer) and sends only UserInput text
  // (turn/start, turn/steer). Other variants may change; none may vanish.
  unions: { ThreadItem: 'agentMessage', UserInput: 'text' },
  // src/codex.ts (`probe`, and `stop` for a worker kill): thread/read, only result.thread. Additional optional siblings are harmless.
  readResponse: 'ThreadReadResponse',
  since: [
    // src/codex.ts (`stop` for a worker kill; the waiting-on-human status): used where the release has them (0.164+); calls degrade to errors before that.
    { definitions: ['ThreadBackgroundTerminal', 'ThreadBackgroundTerminalsListParams', 'ThreadBackgroundTerminalsListResponse',
      'ThreadBackgroundTerminalsTerminateParams', 'ServerRequestResolvedNotification'],
      client: ['thread/backgroundTerminals/list', 'thread/backgroundTerminals/terminate'], notifications: ['serverRequest/resolved'] },
    // src/codex.ts goal steering: a busy thread whose goal status is `active` is steered without opt-in. Read from
    // thread/goal/updated|cleared and thread/goal/get (threadId -> goal.status); where a release lacks them, an error
    // reads as "no goal".
    { definitions: ['ThreadGoal', 'ThreadGoalStatus', 'ThreadGoalGetParams', 'ThreadGoalGetResponse',
      'ThreadGoalUpdatedNotification', 'ThreadGoalClearedNotification'],
      client: ['thread/goal/get'], notifications: ['thread/goal/updated', 'thread/goal/cleared'] },
  ],
  // src/codex.ts: the proxy's initialize handshake.
  exact: ['InitializeParams', 'InitializeResponse'],
  // src/codex.ts (the proxy, `probe` and `stop`).
  client: ['initialize', 'thread/start', 'thread/resume', 'thread/fork', 'thread/read', 'thread/unsubscribe', 'turn/start', 'turn/steer', 'turn/interrupt'],
  notifications: ['turn/started', 'turn/completed', 'thread/status/changed', 'item/completed'],
  attention: ATTENTION,
  // src/install.ts: the launcher.
  tui: ['resume', 'fork'], passthrough: codexPassthrough, hidden: ['responses-api-proxy', 'stdio-to-uds', 'execpolicy'],
};

/** Read one release's surface from its files' texts (undefined: missing or unreadable). Either the surface, with the
 * version text as printed, or why these files are not a surface a comparison can read: the one definition of a usable
 * surface, for the comparator's collection and the watcher's saved snapshot alike. Each of `unions` that is present
 * must be a union of typed variants, as the rules read it (`variants`). */
export function parseSurface(version: string, files: Partial<Record<string, string>>, unions: string[] = []): { surface: Surface; versionText: string } | { problem: string } {
  class Unusable extends Error {}
  const text = (f: string) => { const t = files[f]; if (typeof t !== 'string') throw new Unusable(`Codex ${version}: ${f} is unreadable`); return t; };
  const json = (f: string) => { try { return JSON.parse(text(f)); } catch (e) { throw e instanceof Unusable ? e : new Unusable(`Codex ${version}: ${f} is unreadable: ${String((e as Error)?.message ?? e).split('\n')[0]}`); } };
  const definitions = (f: string) => { const d = json(f)?.definitions; if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Unusable(`Codex ${version}: ${f} has no definitions`); return d; };
  const methods = (f: string) => {
    const doc = json(f), list = doc?.oneOf ?? doc?.anyOf;
    const names = Array.isArray(list) ? list.map((x: any) => x?.properties?.method?.enum?.[0]) : [];
    if (!names.length || names.some((m: unknown) => typeof m !== 'string')) throw new Unusable(`Codex ${version}: ${f} does not list methods`);
    return names as string[];
  };
  try {
    const block = text('help.txt').split(/\nCommands:\n/)[1]?.split(/\n\n/)[0];
    if (block === undefined) throw new Unusable(`Codex ${version}: help.txt has no Commands: block`);
    const versionText = text('version.txt').trim();
    if (!versionText) throw new Unusable(`Codex ${version}: version.txt is empty`);
    const v2 = definitions('codex_app_server_protocol.v2.schemas.json');
    for (const k of unions) if (v2[k] && !variants(v2[k])) throw new Unusable(`${k} in ${version} is not a union of typed variants`);
    return { versionText, surface: { version, v2,
      all: definitions('codex_app_server_protocol.schemas.json'), client: methods('ClientRequest.json'),
      notifications: methods('ServerNotification.json'), requests: methods('ServerRequest.json'),
      // wrapped descriptions are indented further
      subcommands: block.split('\n').map(l => /^  (\S+)/.exec(l)?.[1]).filter((c): c is string => Boolean(c)) } };
  } catch (e) { if (e instanceof Unusable) return { problem: e.message }; throw e; }
}

/** compatible / different: the comparison completed. incomplete: a surface was not shaped as a schema can be read. */
export type Comparison = { verdict: 'compatible' | 'different' | 'incomplete'; failures: string[]; lines: string[] };

/** A union definition's variants by their `type`; undefined when it is not shaped as one. */
function variants(d: any): Record<string, any> | undefined {
  if (!Array.isArray(d?.oneOf)) return;
  const out: Record<string, any> = {};
  for (const v of d.oneOf) {
    const type = v?.properties?.type?.enum?.[0];
    if (typeof type !== 'string') return;
    out[type] = v;
  }
  return out;
}
/** Words removed from the help that the rules ask the binary about (passthrough ones only; others fail regardless). */
export function removedToProbe(before: Surface, after: Surface, rules: Rules) {
  return before.subcommands.filter(c => !after.subcommands.includes(c) && rules.passthrough.includes(c));
}

/** Definitions agent-link depends on in a surface: those the rules name, and all they refer to. Of a union where one
 * variant is used, only that variant is followed (the others may change, so what only they refer to may go). */
function reachable(defs: Definitions, roots: string[], rules: Rules): Set<string> {
  const seen = new Set<string>();
  const visit = (k: string) => {
    if (seen.has(k) || !defs[k]) return;
    seen.add(k);
    const used = rules.unions[k];
    JSON.stringify(used ? variants(defs[k])?.[used] ?? defs[k] : defs[k], (key, v) => {
      if (key === '$ref' && typeof v === 'string') visit(v.split('/').at(-1)!);
      return v;
    });
  };
  for (const k of roots) visit(k);
  return seen;
}

export function compareSurfaces(a: Surface, b: Surface, probes: Probes, rules: Rules): Comparison {
  const lines: string[] = []; const failures: string[] = [];
  const fail = (message: string) => { failures.push(message); lines.push(`FAIL ${message}`); };
  const malformed = (why: string): Comparison => ({ verdict: 'incomplete', failures: [why], lines: [...lines, `ERROR ${why}`] });
  // Descriptions are documentation. Optional properties added beside unchanged ones are harmless: agent-link
  // only builds params from properties it knows and only reads fields it knows.
  const bare = (x: unknown) => JSON.stringify(x, (k, v) => k === 'description' ? undefined : v);
  const additive: string[] = [];
  const compatible = (k: string, x: any, y: any) => {
    if (bare(x) === bare(y)) { if (JSON.stringify(x) !== JSON.stringify(y)) additive.push(`${k}: descriptions`); return true; }
    if (!x?.properties || !y?.properties || bare({ ...x, properties: 0 }) !== bare({ ...y, properties: 0 })) return false;
    const added = Object.keys(y.properties).filter(p => !(p in x.properties));
    if (Object.keys(x.properties).some(p => bare(x.properties[p]) !== bare(y.properties[p]))) return false;
    additive.push(`${k}: optional ${added.join(', ')}`); return true;
  };
  for (const k of rules.relied) {
    const x = a.v2[k], y = b.v2[k];
    if (!x) { fail(`${k} absent in ${a.version}`); continue; }
    if (!y) { fail(`${k} absent in ${b.version}`); continue; }
    const used = rules.unions[k];
    if (used) {
      const vx = variants(x), vy = variants(y);
      if (!vx) return malformed(`${k} in ${a.version} is not a union of typed variants`);
      if (!vy) return malformed(`${k} in ${b.version} is not a union of typed variants`);
      for (const t of Object.keys(vx)) if (!vy[t]) fail(`${k} variant ${t} removed`);
      if (vx[used] && vy[used] ? !compatible(`${k} ${used}`, vx[used], vy[used]) : vx[used] !== vy[used]) fail(`${k} ${used} variant changed`);
      const other = Object.keys(vx).filter(t => t !== used && vy[t] && JSON.stringify(vx[t]) !== JSON.stringify(vy[t]));
      if (other.length) additive.push(`${k}: unused variants ${other.join(', ')}`);
    } else if (!compatible(k, x, y)) fail(`${k} changed`);
  }
  for (const group of rules.since) {
    for (const k of group.definitions) if (a.v2[k] && (!b.v2[k] || !compatible(k, a.v2[k], b.v2[k]))) fail(`${k} changed or removed`);
    for (const m of group.client) if (a.client.includes(m) && !b.client.includes(m)) fail(`client request ${m} removed`);
    for (const m of group.notifications) if (a.notifications.includes(m) && !b.notifications.includes(m)) fail(`notification ${m} removed`);
  }
  if (additive.length) lines.push(`relied-upon, compatible ${JSON.stringify(additive)}`);
  for (const k of rules.exact) if (JSON.stringify(a.all[k]) !== JSON.stringify(b.all[k])) fail(`${k} changed`);
  const rx = a.v2[rules.readResponse], ry = b.v2[rules.readResponse];
  if (!rx) fail(`${rules.readResponse} absent in ${a.version}`);
  else if (!ry) fail(`${rules.readResponse} absent in ${b.version}`);
  else if (JSON.stringify(rx.properties?.thread) !== JSON.stringify(ry.properties?.thread) || JSON.stringify(rx.required) !== JSON.stringify(ry.required))
    fail(`${rules.readResponse}.thread or its required set changed`);
  for (const m of rules.client) if (!b.client.includes(m)) fail(`client request ${m} missing`);
  for (const m of rules.notifications) if (!b.notifications.includes(m)) fail(`notification ${m} missing`);
  // Attention detection matches server-request method names (`rules.attention`). A new request may be one that waits for
  // a human without matching, so any addition differs; a removed one matters only if attention detection relied on it.
  if (b.requests.some(m => !a.requests.includes(m)) || a.requests.some(m => rules.attention.test(m) && !b.requests.includes(m))) fail(`server requests changed: ${a.requests} -> ${b.requests}`);
  const diffList = (x: string[], y: string[]) => ({ added: y.filter(m => !x.includes(m)), removed: x.filter(m => !y.includes(m)) });
  const defs = { added: Object.keys(b.v2).filter(k => !a.v2[k]), removed: Object.keys(a.v2).filter(k => !b.v2[k]),
    changed: Object.keys(a.v2).filter(k => b.v2[k] && JSON.stringify(a.v2[k]) !== JSON.stringify(b.v2[k])) };
  lines.push(`definitions ${JSON.stringify(defs)}`);
  lines.push(`client requests ${JSON.stringify(diffList(a.client, b.client))}`);
  lines.push(`notifications ${JSON.stringify(diffList(a.notifications, b.notifications))}`);
  lines.push(`server requests ${JSON.stringify(diffList(a.requests, b.requests))}`);
  // Only a removed definition that something relied upon refers to matters (Codex 0.178.0 renamed two that nothing did).
  // The handshake (`exact`) lives in the full schema, and so does what it refers to.
  const needed = reachable(a.v2, [...rules.relied, rules.readResponse, ...rules.since.flatMap(g => g.definitions)], rules);
  const shaken = reachable(a.all, rules.exact, rules);
  const gone = [...new Set([...defs.removed.filter(k => needed.has(k)), ...[...shaken].filter(k => !b.all[k] && !rules.exact.includes(k))])];
  if (gone.length) fail(`definitions removed: ${gone}`);

  // Launcher: every subcommand of the new release must be classified exactly as before. A new subcommand is allowed only
  // once the launcher classifies it. A removed one fails unless the launcher passes it through and the new release
  // refuses it as an unrecognized subcommand: then the word still never reaches a TUI.
  const sa = a.subcommands, sb = b.subcommands;
  lines.push(`subcommands ${JSON.stringify(diffList(sa, sb))}`);
  for (const c of sa.filter(c => !sb.includes(c))) {
    const probe = probes.removed[c];
    if (!rules.passthrough.includes(c)) fail(`documented subcommand ${c} removed (not passthrough)`);
    else if (probe === 'no-binary') fail(`documented subcommand ${c} removed (no ${b.version} binary to ask)`);
    else if (probe !== 'refused') fail(`documented subcommand ${c} removed but ${b.version} does not refuse it`);
    else lines.push(`removed passthrough subcommand ${c}: refused by ${b.version}`);
  }
  for (const c of sb) if (!rules.tui.includes(c) && !rules.passthrough.includes(c)) fail(`subcommand ${c} is neither TUI nor passthrough`);
  for (const c of rules.hidden) {
    const probe = probes.hidden[c];
    if (probe === 'no-binary') lines.push(`hidden subcommand ${c}: not checked (no ${b.version} binary)`);
    else if (probe !== 'present') fail(`hidden subcommand ${c} gone`);
  }
  return { verdict: failures.length ? 'different' : 'compatible', failures, lines };
}
