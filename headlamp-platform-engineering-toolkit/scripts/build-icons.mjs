#!/usr/bin/env node
//
// Generates src/icons/bundle.json with only the "mdi:<name>" icons referenced in src/, so
// @iconify/react never fetches from the Iconify CDN and the plugin works in air-gapped clusters.
// src/common/icons.ts registers the bundle at startup.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const outFile = path.join(srcDir, 'icons', 'bundle.json');

const walk = dir =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full) : /\.tsx?$/.test(e.name) ? [full] : [];
  });

const wanted = new Set();
for (const file of walk(srcDir)) {
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/['"`]mdi:([a-z0-9-]+)['"`]/g))
    wanted.add(m[1]);
}

const full = JSON.parse(fs.readFileSync(require.resolve('@iconify-json/mdi/icons.json'), 'utf8'));
const icons = {};
const aliases = {};
const missing = [];
for (const name of [...wanted].sort()) {
  if (full.icons[name]) icons[name] = full.icons[name];
  else if (full.aliases?.[name] && full.icons[full.aliases[name].parent]) {
    aliases[name] = full.aliases[name];
    icons[full.aliases[name].parent] = full.icons[full.aliases[name].parent];
  } else missing.push(name);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
const next = `${JSON.stringify([
  {
    prefix: 'mdi',
    width: full.width,
    height: full.height,
    icons,
    ...(Object.keys(aliases).length ? { aliases } : {}),
  },
])}\n`;
if (!fs.existsSync(outFile) || fs.readFileSync(outFile, 'utf8') !== next)
  fs.writeFileSync(outFile, next);
console.log(`icons: bundled ${Object.keys(icons).length} icons into src/icons/bundle.json`);
if (missing.length) {
  console.error(`icons: unknown mdi icon ids: ${missing.join(', ')}`);
  process.exit(1);
}
