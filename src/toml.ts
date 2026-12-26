// The keys of a TOML text, for one question: whether Codex's configuration has an agent-link entry, and where. Values are only skipped.

/** A key that is set, or a table that is opened, by its full name. `at`: where its line begins in the text. `under`: the table it stands in. */
export type Key = { path: string[]; opens: boolean; at: number; under: string[] };
const ESCAPES: Record<string, string> = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };

/** Throws when the text is not TOML as far as this has to read it. */
export function tomlKeys(text: string): Key[] {
  let i = 0, under: string[] = []; const keys: Key[] = [];
  const bad = (): never => { throw new Error(`line ${text.slice(0, i).split('\n').length} is not TOML`); };
  const blank = () => { while (text[i] === ' ' || text[i] === '\t') i++; };
  const comment = () => { if (text[i] === '#') while (i < text.length && text[i] !== '\n') i++; };
  const lineEnd = () => { blank(); comment(); if (text[i] === '\r') i++; if (i < text.length && text[i++] !== '\n') bad(); };
  /** A string on one line, or (`long`) one in three quotes. */
  const string = (long: boolean): string => {
    const quote = text[i]!, end = quote.repeat(long && text.startsWith(quote.repeat(3), i) ? 3 : 1); let out = ''; i += end.length;
    for (;;) {
      if (i >= text.length || end.length === 1 && text[i] === '\n') bad();
      if (text.startsWith(end, i)) { i += end.length; if (end.length === 3) while (text[i] === quote) i++; return out; } // up to two quotes may stand before the end
      if (quote === '"' && text[i] === '\\') {
        const code = /^\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8}))/.exec(text.slice(i, i + 10)), number = code && Number.parseInt((code[1] ?? code[2] ?? code[3])!, 16);
        if (code) { if (number! > 0x10ffff) bad(); out += String.fromCodePoint(number!); i += code[0].length; } else { out += ESCAPES[text[i + 1]!] ?? ''; i += 2; }
      } else out += text[i++];
    }
  };
  const name = (): string[] => {
    for (const parts: string[] = [];;) {
      blank();
      if (text[i] === '"' || text[i] === "'") parts.push(string(false));
      else { const from = i; while (/[\w-]/.test(text[i] ?? '')) i++; if (i === from) bad(); parts.push(text.slice(from, i)); }
      blank(); if (text[i] !== '.') return parts; i++;
    }
  };
  const value = () => {
    for (let depth = 0, from = i;;) {
      const c = text[i];
      if (c === '"' || c === "'") string(true);
      else if (c === '#') comment();
      else if (depth === 0 && (c === undefined || c === '\n' || c === '\r')) { if (text.slice(from, i).trim() === '') bad(); return; }
      else if (c === undefined) bad();
      else { if (c === '[' || c === '{') depth++; if (c === ']' || c === '}') if (--depth < 0) bad(); i++; }
    }
  };
  if (text[0] === '\uFEFF') i++;
  while (i < text.length) {
    blank(); if (/[#\r\n]/.test(text[i] ?? '\n')) { lineEnd(); continue; }
    const at = i;
    if (text[i] === '[') {
      const list = text[i + 1] === '['; i += list ? 2 : 1; under = name();
      if (!text.startsWith(list ? ']]' : ']', i)) bad(); i += list ? 2 : 1;
      keys.push({ path: under, opens: true, at, under: [] });
    } else { const path = name(); if (text[i++] !== '=') bad(); blank(); keys.push({ path: [...under, ...path], opens: false, at, under }); value(); }
    lineEnd();
  }
  return keys;
}
