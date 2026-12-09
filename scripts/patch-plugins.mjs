// Fixes third-party Capacitor plugins that don't build with the current Android toolchain.
// Runs on npm install (postinstall), so a fresh clone builds without editing node_modules by hand.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PATCHES = [
  {
    pkg: '@capacitor-community/background-geolocation',
    versions: /^1\.3\./,
    file: 'android/build.gradle',
    replacement: 'scripts/patches/background-geolocation.build.gradle',
  },
];

for (const p of PATCHES) {
  const dir = join(root, 'node_modules', p.pkg);
  if (!existsSync(join(dir, 'package.json'))) continue;
  const { version } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  if (!p.versions.test(version)) {
    console.warn(`[patch-plugins] ${p.pkg}@${version} is not the version this patch was written for. Skipping; check whether it is still needed.`);
    continue;
  }
  const target = join(dir, p.file);
  const want = readFileSync(join(root, p.replacement), 'utf8');
  if (readFileSync(target, 'utf8') === want) continue;
  writeFileSync(target, want);
  console.log(`[patch-plugins] patched ${p.pkg}@${version} ${p.file}`);
}
