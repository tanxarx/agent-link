// Reads README and skill text the way a person or an agent uses it: by section, taking the commands as written.
import { readFileSync } from 'node:fs';

/** The text under one heading, up to the next heading of the same or a higher level. */
export function section(file, heading) {
  const lines = readFileSync(file, 'utf8').split('\n'), level = heading.match(/^#+/)[0].length;
  let fenced = false; const heads = lines.map(l => { if (l.startsWith('```')) fenced = !fenced; return fenced ? 0 : /^(#+) /.exec(l)?.[1].length ?? 0; });
  const from = lines.indexOf(heading);
  if (from < 0) throw new Error(`${file} has no heading ${heading}`);
  const to = heads.findIndex((h, i) => i > from && h > 0 && h <= level);
  return lines.slice(from, to < 0 ? undefined : to).join('\n');
}
/** The fenced blocks of a text, in order. */
export const blocks = (text, langs = ['sh', 'zsh']) =>
  [...text.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].filter(m => langs.includes(m[1])).map(m => m[2]);
