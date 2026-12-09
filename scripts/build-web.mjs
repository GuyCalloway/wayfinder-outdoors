// Copies the static app into www/ for Capacitor (the app itself has no build step).
// Also vendors @capacitor/core so src/platform.js can load native plugins without a bundler.
import { cpSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
const FILES = ['index.html', 'app.js', 'privacy.html', 'manifest.webmanifest', 'sw.js', 'config.json'];
const DIRS = ['src', 'icons'];

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'vendor'), { recursive: true });
for (const f of FILES) copyFileSync(join(root, f), join(out, f));
for (const d of DIRS) cpSync(join(root, d), join(out, d), { recursive: true });
copyFileSync(join(root, 'node_modules/@capacitor/core/dist/index.js'), join(out, 'vendor/capacitor-core.js'));
console.log(`Built ${out}`);
