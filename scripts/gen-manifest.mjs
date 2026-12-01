import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DICT_DIR = path.join(ROOT, 'dict');
const MANIFEST_PATH = path.join(DICT_DIR, 'manifest.json');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function nextVersion(prevVersion) {
  const now = new Date();
  const today = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('.');

  if (typeof prevVersion === 'string' && prevVersion.startsWith(`${today}.`)) {
    const seq = parseInt(prevVersion.split('.')[3], 10) || 0;
    return `${today}.${seq + 1}`;
  }
  return `${today}.1`;
}

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 && process.argv[idx + 1] ? process.argv[idx + 1] : '';
}

const prev = fs.existsSync(MANIFEST_PATH)
  ? JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  : {};

const version = getArg('--version') || nextVersion(prev.version);
const notes = getArg('--notes') || '更新界面汉化词条';

const files = {};
for (const name of ['exact.json', 'regex.json', 'main-patches.json']) {
  const full = path.join(DICT_DIR, name);
  const optional = name === 'main-patches.json';
  if (!fs.existsSync(full)) {
    if (!optional) throw new Error(`缺少必需词典文件: dict/${name}`);
    continue;
  }
  const raw = fs.readFileSync(full);
  const parsed = JSON.parse(raw.toString('utf8'));
  if (name === 'regex.json') {
    for (const r of parsed) new RegExp(r.pattern, r.flags || '');
  }
  files[name] = { sha256: sha256(raw), ...(optional ? { optional: true } : {}) };
}

const manifest = {
  version,
  updatedAt: new Date().toISOString(),
  notes,
  files
};

fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
console.log(`[清单已更新] v${version} (${Object.keys(files).join(', ')})`);
