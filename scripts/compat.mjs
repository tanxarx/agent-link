// Maintainer tool for the list of verified versions (WORKFLOW.md, section 9). The one source is src/admitted.ts; it is read from the
// source, so no build is needed. Nothing here is in the package, and nothing here admits a release on a running daemon.
//   node scripts/compat.mjs check                                    exit 1 if a published table differs from the source
//   node scripts/compat.mjs write                                    rewrite the tables in docs/compatibility.md and the README
//   node scripts/compat.mjs fold <state-dir> [version...] [--write]  propose what the watcher admitted there; --write adds it
// `fold` only reads the state directory. It takes a release only with its watcher run beside it, and publishes the run's name, never
// a path. A release that a person admitted by hand is added by hand, with its findings document.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.removeAllListeners('warning'); // Node calls stripTypeScriptTypes experimental
const root = fileURLToPath(new URL('../', import.meta.url)), SOURCE = 'src/admitted.ts', LINKS = 'https://github.com/tanxarx/agent-link/blob/main/';
const read = file => readFileSync(join(root, file), 'utf8');
const load = text => import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(text)));

/** Links are absolute: the package has the page, but not the evidence. */
const url = path => /^https:/.test(path) ? path : LINKS + path;
const evidence = v => v.run ? `[automated checks](${url(v.evidence)}), run \`${v.run}\``
  : `[${/\/pull\/(\d+)$/.exec(v.evidence)?.[1].replace(/^/, 'pull request #') ?? 'findings'}](${url(v.evidence)})`;
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map(r => `| ${r.join(' | ')} |`).join('\n');
const blocks = ({ VERIFIED_CODEX, VERIFIED_CLAUDE, admittedRange }) => ({
  'docs/compatibility.md': {
    codex: table(['Codex version accepted', 'Version checked', 'Date', 'Evidence'],
      VERIFIED_CODEX.toReversed().map(v => [`\`${v.version}\``, v.tested ?? v.version, v.date, evidence(v)])),
    claude: table(['Claude Code version checked', 'With Codex', 'Date', 'Evidence'],
      VERIFIED_CLAUDE.toReversed().map(v => [v.version, v.codex, v.date, evidence(v)])),
    install: `\`\`\`sh\nnpm install -g @openai/codex@${VERIFIED_CODEX.at(-1).tested ?? VERIFIED_CODEX.at(-1).version}\n\`\`\``,
  },
  'README.md': { 'codex-list': '  ' + admittedRange([]).split(', ').map(v => `**${v}**`).join(', ') + '.' },
});
/** Every published file with its marked blocks filled from the source: file name -> text. */
function render(source) {
  return Object.entries(blocks(source)).map(([file, parts]) => [file, Object.entries(parts).reduce((text, [name, body]) => {
    const block = new RegExp(`(<!-- compat:${name} -->\n)[^]*?(\\s*<!-- /compat:${name} -->)`);
    if (!block.test(text)) throw new Error(`${file} has no block ${name}`);
    return text.replace(block, (_, open, close) => open + body + '\n' + close.replace(/^\s*\n/, ''));
  }, read(file))]);
}
const save = files => { for (const [file, text] of files) if (text !== read(file)) { writeFileSync(join(root, file), text); console.log(`Wrote ${file}`); } };

/** Why this admission cannot be proposed, or the entry to add. */
function entry(state, a) {
  const run = basename(String(a.evidence)), dir = join(state, 'codex-watch', 'runs', run);
  if (Number.isNaN(Date.parse(a.admitted_at))) return 'it has no date';
  if (!run.startsWith(`${a.version}-`) || !/^[\w.-]+$/.test(run)) return 'it names no watcher run (a release admitted by hand goes in by hand, with its findings document)';
  const missing = ['compare.log', 'lifecycle.log', 'resume-fork.log'].filter(f => !existsSync(join(dir, f)));
  if (!existsSync(dir) || missing.length) return `its watcher run ${run} is not there${existsSync(dir) ? ` in full (${missing.join(', ')})` : ''}`;
  // Runs before December 2026 have no verdict file.
  if (existsSync(join(dir, 'compare-verdict.json'))) {
    let v; try { v = JSON.parse(readFileSync(join(dir, 'compare-verdict.json'), 'utf8')) ?? {}; } catch { return 'its comparison has no readable verdict'; }
    if (v.verdict !== 'compatible' || v.candidate !== a.version) return `its comparison says ${v.verdict} for ${v.candidate}`;
  }
  return { version: a.version, date: new Date(a.admitted_at).toISOString().slice(0, 10), evidence: 'docs/codex-watch.md', run };
}
async function fold(args) {
  const write = args.includes('--write'), [state, ...only] = args.filter(a => a !== '--write');
  if (!state || !statSync(state, { throwIfNoEntry: false })?.isDirectory() || only.some(v => !/^\d+\.\d+\.\d+$/.test(v)))
    throw new Error('usage: compat.mjs fold <state-dir> [version...] [--write]');
  const list = JSON.parse(readFileSync(join(resolve(state), 'codex-admitted.json'), 'utf8')).versions;
  if (!Array.isArray(list) || list.some(a => !/^\d+\.\d+\.\d+$/.test(a?.version))) throw new Error('codex-admitted.json is not a list of admitted releases');
  for (const v of only) if (!list.some(a => a.version === v)) throw new Error(`${v} is not admitted in ${state}`);

  const text = read(SOURCE), source = await load(text), added = [];
  for (const a of list) {
    if ((only.length && !only.includes(a.version)) || source.codexAdmitted(a.version, [])) continue;
    const e = entry(resolve(state), a);
    if (typeof e === 'string') console.log(`Left out ${a.version}: ${e}`); else added.push(e);
  }
  if (!added.length) { console.log('Nothing to add.'); return; }
  const lines = text.split('\n'), from = lines.findIndex(l => l.startsWith('export const VERIFIED_CODEX')) + 1;
  for (const e of added) {
    const line = `  { ${Object.entries(e).map(([k, v]) => `${k}: '${v}'`).join(', ')} },`;
    let at = from; while (lines[at] !== '];' && source.compareVersions(/version: '([^']+)'/.exec(lines[at])[1], e.version) < 0) at++;
    lines.splice(at, 0, line);
    console.log(`${write ? 'Adding' : 'Proposed'} ${line.trim()}`);
  }
  if (!write) { console.log('Nothing was changed. Add --write to put these in the source, the page and the README.'); return; }
  const next = lines.join('\n'), files = render(await load(next)); // everything is worked out before anything is written
  save([[SOURCE, next], ...files]);
  console.log('Read git diff before you commit it.');
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'fold') await fold(args);
  else if (command === 'write') save(render(await load(read(SOURCE))));
  else if (command === 'check') {
    const stale = render(await load(read(SOURCE))).filter(([file, text]) => text !== read(file)).map(([file]) => file);
    if (stale.length) throw new Error(`${stale.join(' and ')} differ from ${SOURCE}: run node scripts/compat.mjs write`);
    console.log('The published tables match the source.');
  } else throw new Error('usage: compat.mjs check | write | fold <state-dir> [version...] [--write]');
} catch (error) { console.error(error.message); process.exitCode = 1; }
