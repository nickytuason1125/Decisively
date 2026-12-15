#!/usr/bin/env node
// Build updates/<flavor>/latest.json (Tauri v2 static manifest) from the
// signed artifacts `npm run tauri -- build` leaves next to each bundle:
//   Windows: …/bundle/nsis/Decisively_<v>_x64-setup.exe   + .exe.sig
//   macOS:   …/bundle/macos/Decisively.app.tar.gz         + .tar.gz.sig
//
//   node scripts/make_update_manifest.mjs --version 1.2.0 --notes "Fixes" \
//     --base-url https://releases.decisively.studio/1.2.0 \
//     --artifact windows-x86_64=path/to/Decisively_1.2.0_x64-setup.exe \
//     --artifact darwin-aarch64=path/to/Decisively.app.tar.gz \
//     --out dist-updates/full/latest.json
// Refuses an artifact without its .sig: an unsigned update is never published.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: {
  version: { type: 'string' }, notes: { type: 'string', default: '' },
  'base-url': { type: 'string' }, artifact: { type: 'string', multiple: true, default: [] },
  out: { type: 'string' },
} });
const fail = (m) => { console.error(`make_update_manifest: ${m}`); process.exit(2); };
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(values.version ?? '')) fail('--version must be semver, e.g. 1.2.0');
if (!/^https:\/\//.test(values['base-url'] ?? '')) fail('--base-url must be https');
if (!values.out) fail('--out is required');
if (!values.artifact.length) fail('give at least one --artifact <target-arch>=<file>');

const platforms = {};
for (const spec of values.artifact) {
  const [platform, file] = spec.split(/=(.*)/s);
  if (!/^(windows|darwin|linux)-(x86_64|aarch64|i686|armv7)$/.test(platform)) fail(`unknown platform '${platform}'`);
  if (!/\.(exe|msi|app\.tar\.gz|AppImage)$/.test(file ?? '')) fail(`${file}: updates are .exe/.msi (Windows) or .app.tar.gz (macOS)`);
  if (!existsSync(file)) fail(`${file} not found`);
  if (!existsSync(`${file}.sig`)) fail(`${file}.sig not found: build with TAURI_SIGNING_PRIVATE_KEY set`);
  platforms[platform] = {
    signature: readFileSync(`${file}.sig`, 'utf8').trim(),
    url: `${values['base-url'].replace(/\/$/, '')}/${encodeURIComponent(basename(file))}`,
  };
}
const manifest = { version: values.version, notes: values.notes, pub_date: new Date().toISOString(), platforms };
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, JSON.stringify(manifest, null, 2) + '\n');
console.log(`wrote ${values.out}: ${Object.keys(platforms).join(', ')}`);
