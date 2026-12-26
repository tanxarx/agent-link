// Boundary owner: src/codex-compare.ts, the comparison rules as a pure function, on hand-written surfaces and rules.
// Deliberately not the production list of relied-upon names: the rules are tested, not the list.
// Catches: a missing definition read as a crash instead of a named difference, a changed relied-upon definition passed,
// an added optional property failed, a removed subcommand admitted without a refusal, malformed unions read as differences.
import './sockets.cjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareSurfaces, parseSurface, SURFACE_FILES } from '../dist/codex-compare.js';

const rules = {
  relied: ['Alpha', 'Choice'], unions: { Choice: 'used' }, readResponse: 'ReadBack',
  since: [{ definitions: ['Later'], client: ['later/call'], notifications: ['later/event'] }],
  exact: ['Hello'], client: ['do/thing'], notifications: ['thing/done'], attention: /human/,
  tui: ['open'], passthrough: ['tool', 'old'], hidden: ['secret'],
};
const kind = (type, props = {}) => ({ type: 'object', properties: { type: { type: 'string', enum: [type] }, ...props } });
const str = { type: 'string' };
function surface(version, edit = () => {}) {
  const s = {
    version,
    v2: { Alpha: { type: 'object', properties: { id: str } }, Choice: { oneOf: [kind('used', { text: str }), kind('spare', { url: str })] },
      ReadBack: { properties: { thread: { $ref: '#/definitions/Alpha' } }, required: ['thread'] },
      Later: { type: 'object', properties: { n: str } } },
    all: { Hello: { type: 'object' } },
    client: ['do/thing', 'later/call'], notifications: ['thing/done', 'later/event'], requests: ['ask/human'],
    subcommands: ['open', 'tool', 'old'],
  };
  edit(s); return s;
}
const probes = (removed = {}, hidden = { secret: 'present' }) => ({ removed, hidden });
const run = (edit, p = probes(), editBefore) => compareSurfaces(surface('1.0.0', editBefore), surface('1.1.0', edit), p, rules);

test('rules: an identical surface is compatible; added optional properties and descriptions are compatible', () => {
  assert.equal(run(() => {}).verdict, 'compatible');
  const r = run(s => { s.v2.Alpha.properties.extra = str; s.v2.Alpha.description = 'docs'; });
  assert.equal(r.verdict, 'compatible', r.failures.join('; ')); assert.ok(r.lines.some(l => /Alpha: optional extra/.test(l)));
  assert.equal(run(s => { s.v2.Choice.oneOf[1] = kind('spare', { url: str, more: str }); }).verdict, 'compatible', 'an unused variant may change');
});

// The four releases that once stopped for the owner (0.169, 0.173, 0.178, 0.180) differed only in these ways.
test('rules: an optional property on the used variant, and removals nothing relied-upon refers to, are compatible', () => {
  const used = extra => ({ ...kind('used', { text: str, ...extra }), required: ['type', 'text'] });
  const before = s => { s.v2.Choice.oneOf[0] = used(); s.v2.Unused = str; s.v2.Inner = str; s.v2.Deep = { $ref: '#/definitions/Inner' };
    s.all.Hello = { properties: { caller: { $ref: '#/definitions/Caller' } } }; s.all.Caller = str; s.all.Other = str;
    s.v2.Alpha.properties.deep = { $ref: '#/definitions/Deep' }; s.v2.SpareOnly = str;
    s.v2.Choice.oneOf[1] = kind('spare', { url: { $ref: '#/definitions/SpareOnly' } }); s.requests = ['ask/human', 'clock/read']; };
  const after = edit => run(s => { before(s); edit(s); }, probes(), before);
  const added = after(s => { s.v2.Choice.oneOf[0] = used({ place: str }); });
  assert.equal(added.verdict, 'compatible', added.failures.join('; ')); assert.ok(added.lines.some(l => /Choice used: optional place/.test(l)));
  assert.equal(after(s => { delete s.v2.Unused; delete s.all.Other; }).verdict, 'compatible');
  assert.equal(after(s => { delete s.v2.SpareOnly; s.v2.Choice.oneOf[1] = kind('spare'); }).verdict, 'compatible', 'only an unused variant referred to it');
  assert.equal(after(s => { s.requests = ['ask/human']; }).verdict, 'compatible', 'a removed request nobody waits on');
  const differs = [
    [s => { s.v2.Choice.oneOf[0] = { ...used({ place: str }), required: ['type', 'text', 'place'] }; }, 'Choice used variant changed'],
    [s => { s.v2.Choice.oneOf[0] = { ...used(), properties: { type: used().properties.type, text: { type: 'integer' } } }; }, 'Choice used variant changed'],
    [s => { delete s.v2.Inner; }, 'definitions removed: Inner'],
    [s => { delete s.v2.Unused; delete s.v2.Deep; }, 'definitions removed: Deep'],
    [s => { s.requests = ['clock/read']; }, 'server requests changed: ask/human,clock/read -> clock/read'],
    [s => { delete s.all.Caller; }, 'definitions removed: Caller'],
  ];
  for (const [edit, named] of differs) { const r = after(edit); assert.equal(r.verdict, 'different', named); assert.ok(r.failures.includes(named), `${named}: ${r.failures}`); }
});

test('rules: removals end as a difference naming what is gone — ordinary, union, read response, since-release, methods', () => {
  const cases = [
    [s => { delete s.v2.Alpha; }, 'Alpha absent in 1.1.0'],
    [s => { delete s.v2.Choice; }, 'Choice absent in 1.1.0'],
    [s => { delete s.v2.ReadBack; }, 'ReadBack absent in 1.1.0'],
    [s => { delete s.v2.Later; }, 'Later changed or removed'],
    [s => { s.client = ['do/thing']; }, 'client request later/call removed'],
    [s => { s.notifications = ['thing/done']; }, 'notification later/event removed'],
    [s => { s.client = ['later/call']; }, 'client request do/thing missing'],
    [s => { s.v2.Choice.oneOf.pop(); }, 'Choice variant spare removed'],
  ];
  for (const [edit, named] of cases) {
    const r = run(edit);
    assert.equal(r.verdict, 'different', named); assert.ok(r.failures.includes(named), `${named}: ${JSON.stringify(r.failures)}`);
  }
  // Missing in the baseline is named too, and a since-release definition the baseline lacks is not required.
  assert.ok(run(() => {}, probes(), s => { delete s.v2.Alpha; }).failures.includes('Alpha absent in 1.0.0'));
  assert.equal(run(s => { delete s.v2.Later; }, probes(), s => { delete s.v2.Later; }).verdict, 'compatible');
});

test('rules: changes to what agent-link reads or sends differ', () => {
  const cases = [
    [s => { s.v2.Alpha.properties.id = { type: 'integer' }; }, 'Alpha changed'],
    [s => { s.v2.Alpha = { type: 'string' }; }, 'Alpha changed'],
    [s => { s.v2.Choice.oneOf[0] = kind('used', { content: str }); }, 'Choice used variant changed'],
    [s => { s.v2.ReadBack.required = []; }, 'ReadBack.thread or its required set changed'],
    [s => { s.v2.ReadBack = { type: 'object' }; }, 'ReadBack.thread or its required set changed'],
    [s => { s.all.Hello = { type: 'object', properties: {} }; }, 'Hello changed'],
    [s => { s.requests = ['ask/human', 'ask/more']; }, 'server requests changed: ask/human -> ask/human,ask/more'],
    [s => { s.v2.Later = { type: 'string' }; }, 'Later changed or removed'],
  ];
  for (const [edit, named] of cases) {
    const r = run(edit);
    assert.equal(r.verdict, 'different', named); assert.ok(r.failures.includes(named), `${named}: ${JSON.stringify(r.failures)}`);
  }
});

test('rules: removed and new subcommands follow the launcher classes and the refusal probes', () => {
  const gone = s => { s.subcommands = ['open', 'tool']; };
  assert.equal(run(gone, probes({ old: 'refused' })).verdict, 'compatible');
  assert.ok(run(gone, probes({ old: 'refused' })).lines.includes('removed passthrough subcommand old: refused by 1.1.0'));
  assert.ok(run(gone, probes({ old: 'not-refused' })).failures.includes('documented subcommand old removed but 1.1.0 does not refuse it'));
  assert.ok(run(gone, probes({ old: 'no-binary' })).failures.includes('documented subcommand old removed (no 1.1.0 binary to ask)'));
  assert.ok(run(gone, probes({})).failures.includes('documented subcommand old removed but 1.1.0 does not refuse it'), 'no probe is no refusal');
  assert.ok(run(s => { s.subcommands = ['tool', 'old']; }, probes({ open: 'refused' })).failures.includes('documented subcommand open removed (not passthrough)'));
  assert.ok(run(s => { s.subcommands.push('brand-new'); }).failures.includes('subcommand brand-new is neither TUI nor passthrough'));
  assert.ok(run(() => {}, probes({}, { secret: 'gone' })).failures.includes('hidden subcommand secret gone'));
  assert.ok(run(() => {}, probes({}, {})).failures.includes('hidden subcommand secret gone'), 'no probe is not present');
  const r = run(() => {}, probes({}, { secret: 'no-binary' }));
  assert.equal(r.verdict, 'compatible'); assert.ok(r.lines.includes('hidden subcommand secret: not checked (no 1.1.0 binary)'));
});

test('rules: a union that is not a union of typed variants is incomplete, never a difference or a crash', () => {
  for (const bad of [{ type: 'object' }, { oneOf: [{ type: 'object' }] }, { oneOf: 'x' }]) {
    const r = run(s => { s.v2.Choice = bad; });
    assert.equal(r.verdict, 'incomplete', JSON.stringify(bad)); assert.match(r.failures[0], /Choice in 1\.1\.0 is not a union of typed variants/);
  }
  assert.equal(run(() => {}, probes(), s => { s.v2.Choice = { oneOf: [{}] }; }).verdict, 'incomplete');
});

test('surface files: parseSurface reads a usable surface or names why not, for the comparator and the watcher alike', () => {
  const methods = ms => JSON.stringify({ oneOf: ms.map(m => ({ properties: { method: { enum: [m] } } })) });
  const files = () => ({ 'codex_app_server_protocol.v2.schemas.json': '{"definitions":{"A":{}}}', 'codex_app_server_protocol.schemas.json': '{"definitions":{}}',
    'ClientRequest.json': methods(['do/thing']), 'ServerNotification.json': methods(['thing/done']), 'ServerRequest.json': methods(['ask/human']),
    'help.txt': 'Usage: x\n\nCommands:\n  open    Open it\n          wrapped text\n  tool  Tool\n\nOptions:\n', 'version.txt': 'codex-cli 1.0.0\n' });
  assert.deepEqual(Object.keys(files()).sort(), [...SURFACE_FILES].sort());
  const ok = parseSurface('1.0.0', files());
  assert.equal(ok.versionText, 'codex-cli 1.0.0'); assert.deepEqual(ok.surface.subcommands, ['open', 'tool']);
  assert.deepEqual(ok.surface.client, ['do/thing']); assert.deepEqual(Object.keys(ok.surface.v2), ['A']); assert.equal(ok.surface.version, '1.0.0');
  const bad = [
    [{ 'ClientRequest.json': undefined }, 'Codex 1.0.0: ClientRequest.json is unreadable'],
    [{ 'codex_app_server_protocol.v2.schemas.json': '{ nope' }, /^Codex 1\.0\.0: codex_app_server_protocol\.v2\.schemas\.json is unreadable: /],
    [{ 'codex_app_server_protocol.schemas.json': '{}' }, 'Codex 1.0.0: codex_app_server_protocol.schemas.json has no definitions'],
    [{ 'ServerRequest.json': '{}' }, 'Codex 1.0.0: ServerRequest.json does not list methods'],
    [{ 'ServerNotification.json': '{"oneOf":[{"properties":{}}]}' }, 'Codex 1.0.0: ServerNotification.json does not list methods'],
    [{ 'help.txt': 'Usage: x\n' }, 'Codex 1.0.0: help.txt has no Commands: block'],
    [{ 'version.txt': '  \n' }, 'Codex 1.0.0: version.txt is empty'],
  ];
  // Named unions must be unions of typed variants, as the rules read them; unnamed definitions are not checked.
  const union = { 'codex_app_server_protocol.v2.schemas.json': '{"definitions":{"Choice":{"oneOf":[{}]}}}' };
  assert.equal(parseSurface('1.0.0', { ...files(), ...union }, ['Choice']).problem, 'Choice in 1.0.0 is not a union of typed variants');
  assert.ok('surface' in parseSurface('1.0.0', { ...files(), ...union }), 'not named: not checked');
  assert.ok('surface' in parseSurface('1.0.0', files(), ['Choice']), 'named but absent: the rules name it as absent');
  for (const [change, why] of bad) {
    const r = parseSurface('1.0.0', { ...files(), ...change });
    assert.ok('problem' in r, JSON.stringify(change));
    if (typeof why === 'string') assert.equal(r.problem, why); else assert.match(r.problem, why);
  }
});
