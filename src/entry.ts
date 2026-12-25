import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Whether the module at `url` is the program Node was asked to run. npm installs each command as a symlink, and Node names
 * the symlink in argv but the real file in `import.meta.url`, so the two are compared after resolving the link. */
export function isEntry(url: string, argv1 = process.argv[1]): boolean {
  if (!argv1) return false;
  try { return url === pathToFileURL(realpathSync(argv1)).href; }
  catch { return false; } // not a file: this module was imported, for example from `node -e`
}
