// The one place that decides how something of the user's is shown: in full on their own screen, or without names, folders and message
// text in anything meant to be shared (`doctor --json`, `logs`). Text for either is built with `say`, which takes no plain string as a
// value: whoever puts something in has to say what it is.

/** `name`: a session. `path`: a file or folder. `foreign`: text that somebody else wrote. `own`: agent-link's own words. */
export type Mark = { kind: 'name' | 'path' | 'foreign' | 'own'; value: string };
export type Text = (string | Mark)[];
export const name = (value: string): Mark => ({ kind: 'name', value });
export const path = (value: string): Mark => ({ kind: 'path', value });
export const foreign = (value: string): Mark => ({ kind: 'foreign', value });
/** Only for constants of this program, and for texts made of nothing else. */
export const own = (value: string): Mark => ({ kind: 'own', value });
/** A release or a commit that another program named: anything that does not look like one is not repeated. */
export const release = (value: unknown): Mark => own(typeof value === 'string' && /^\d+\.\d+\.\d+(-[a-z]+(\.\d+)*)?$/.test(value) ? value : 'unknown');
export const commit = (value: unknown): Mark => own(typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value.slice(0, 12) : 'unknown');
/** agent-link's own ids (`msg_…`, `ep_…`) are random; nothing else is taken for one. */
export const id = (value: string): Mark => own(/^(msg|ep)_[0-9a-f-]{36}$/.test(value) ? value : 'unknown id');
export function say(strings: TemplateStringsArray, ...values: (Mark | number | Text)[]): Text {
  return strings.flatMap((s, i) => [s, ...(i < values.length ? [values[i]].flatMap(v => typeof v === 'number' ? [String(v)] : v) : [])]);
}
export const join = (texts: Text[], between = ', '): Text => texts.flatMap((t, i) => i ? [between, ...t] : t);

export type Known = {
  home: string; user: string;
  /** Folders with a name of their own in a report, such as the state directory. */
  places: [folder: string, label: string][];
  /** Sessions, by name: `claude-1`. */
  names: Map<string, string>;
};
const PROGRAMS = /^\/(?:usr\/(?:local\/)?|opt\/homebrew\/|)bin\/(?:node|codex|claude)$/, SOCKETS = /^(?:\/private)?\/(?:tmp|run\/user\/\d+)\/cc-socks(?:-\d+)?$/;
/** agent-link's own files in its folders. Anything else there is only `…`. */
const FILES = /^\/(?:tools\.sock|codex\.sock|daemon\.json|daemon\.log|agentlinkd\.log|config\.json|codex-server\.log|config\.toml|settings\.json|sessions)$/;
const inside = (file: string, folder: string) => folder !== '/' && (file === folder || file.startsWith(folder + '/'));
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What may be shared of a value of the user's. `log` is one line of a log: known names and folders are replaced, and everything that is
 * quoted, or follows an unknown path, is left out. */
export function redact(kind: Mark['kind'] | 'log', value: string, known: Known): string {
  switch (kind) {
    case 'own': return value;
    case 'name': return known.names.get(value) ?? '<session>';
    case 'foreign': return '<text left out>';
    case 'path': {
      const place = known.places.filter(([folder]) => inside(value, folder)).sort((a, b) => b[0].length - a[0].length)[0];
      if (place) { const rest = value.slice(place[0].length); return place[1] + (!rest || FILES.test(rest) ? rest : '/…'); }
      if (PROGRAMS.test(value) || SOCKETS.test(value)) return value;
      return value.startsWith('/mnt/') ? '/mnt/…' : inside(value, known.home) || value.startsWith('~/') ? '~/…' : value.startsWith('/') ? '/…' : '…';
    }
    case 'log': {
      let line = value;
      // From the first quote to the last one: what is quoted may have quotes in it.
      line = line.replace(/".*"/, '"…"').replace(/`.*`/, '`…`').replace(/(?<!\w)'.*'(?!\w)/, "'…'").replace(/"(?!…"|$).*$/, '"…');
      line = line.replace(/\S+@\S+\.\S+/g, '<address>').replace(/\b[a-z]+:\/\/\S*/gi, '<link>');
      // A path may have spaces, so nothing says where it ends.
      line = line.replace(/(?<![\w…])(?:~|\/(?!\/))[^\s]*.*$/, rest => {
        const token = /^\S*?(?=[,;:)]?(?:\s|$))/.exec(rest)![0], shown = redact('path', token, known);
        return shown.includes('…') || shown === '~' ? `${shown} <rest left out>` : shown + redact('log', rest.slice(token.length), known);
      });
      for (const [n, label] of [...known.names, [known.user, '<user>'] as const].filter(([n]) => n).sort((a, b) => b[0].length - a[0].length))
        line = line.replace(new RegExp(`(?<![\\w-])${escape(n)}(?![\\w-])`, 'g'), label);
      return line;
    }
  }
}
/** `known`: for sharing. Without it, for the user's own screen; control characters are never passed to a terminal. */
export const render = (text: Text, known?: Known): string => text.map(part => typeof part === 'string' ? part
  : (known ? redact(part.kind, part.value, known) : part.value).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')).join('');
/** How a line begins that the daemon itself wrote. Any other line is the rest of a text from elsewhere, whatever is in it. */
const BEGINS = /^(?:\[?[A-Z]\w*Error\b|Error\b|agent-link[:d ]|agent-linkd\b|Codex |Grok |delivery of |stub refused|spawn |abandoned spawn |rollback after |\(node:\d+\))/;
/** The lines of a daemon's log, for sharing. A text that spans lines is only shown where it begins. */
export function redactLog(lines: string[], known: Known): string[] {
  const out: string[] = []; let left = 0;
  const skip = () => { if (left) out.push(`  … ${left} more line${left > 1 ? 's' : ''} left out`); left = 0; };
  let open = false;
  for (const line of lines) {
    const quotes = line.split('"').length - 1, within = open;
    if (quotes % 2) open = !open;
    if (within || !BEGINS.test(line)) { left++; if (!within && quotes % 2) open = false; continue; }
    skip(); out.push(redact('log', line.replace(/^((?:abandoned )?spawn )\S+:/, '$1<worker>:'), known).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '));
  }
  skip(); return out;
}
