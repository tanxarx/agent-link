// A lockfile with native builds, platform filtering, or local links needs an install on the target OS.
import { readFileSync } from 'node:fs';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const { packages } = json('package-lock.json');
const { scripts } = json('package.json');
const lifecycle = ['preinstall', 'install', 'postinstall', 'prepublish', 'preprepare', 'prepare', 'postprepare'];
if (!packages || Object.values(packages).some(p => p.os || p.cpu || p.libc || p.link || p.hasInstallScript) ||
    lifecycle.some(name => scripts?.[name])) {
  console.log('Use native installs on the Mac runners');
  process.exitCode = 1;
}
