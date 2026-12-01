import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DICT_DIR = path.join(ROOT, 'dict');

for (const name of fs.readdirSync(DICT_DIR).filter((n) => n.endsWith('.json'))) {
  const full = path.join(DICT_DIR, name);
  const data = JSON.parse(fs.readFileSync(full, 'utf8'));
  if (name === 'regex.json') {
    for (const rule of data) new RegExp(rule.pattern, rule.flags || '');
  }
  console.log('JSON OK:', name);
}

const jsTargets = [
  'app/main.mjs',
  'app/patcher.mjs',
  'app/preload.cjs',
  'app/dict-updater.mjs',
  'app/app-updater.mjs',
  'app/dict-custom.mjs',
  'scripts/gen-manifest.mjs'
];

for (const rel of jsTargets) {
  execFileSync(process.execPath, ['--check', path.join(ROOT, rel)], { stdio: 'inherit' });
  console.log('JS OK:', rel);
}
