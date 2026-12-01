import fs from 'node:fs';
import path from 'node:path';

export function getCustomDictPath(userDataDir) {
  return path.join(userDataDir, 'custom-exact.json');
}

function readJsonObject(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const sorted = Object.fromEntries(
    Object.entries(obj).sort(([a], [b]) => a.localeCompare(b))
  );
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sorted, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

export function loadCustomExact(customDictPath) {
  return readJsonObject(customDictPath);
}

export function getCustomCount(customDictPath) {
  return Object.keys(loadCustomExact(customDictPath)).length;
}

export function getMergedDictEntries(activeDictDir, customDictPath) {
  const baseExact = readJsonObject(path.join(activeDictDir, 'exact.json'));
  const customExact = loadCustomExact(customDictPath);

  const keys = new Set([...Object.keys(baseExact), ...Object.keys(customExact)]);
  const entries = [];

  for (const en of keys) {
    const hasBase = Object.prototype.hasOwnProperty.call(baseExact, en);
    const hasCustom = Object.prototype.hasOwnProperty.call(customExact, en);
    const status = hasCustom ? (hasBase ? 'override' : 'custom') : 'base';

    entries.push({
      en,
      zh: hasCustom ? customExact[en] : baseExact[en],
      baseZh: hasBase ? baseExact[en] : '',
      status
    });
  }

  const weight = { custom: 0, override: 1, base: 2 };
  entries.sort((a, b) => {
    const diff = weight[a.status] - weight[b.status];
    return diff !== 0 ? diff : a.en.localeCompare(b.en);
  });

  return {
    entries,
    totalCount: entries.length,
    customCount: Object.keys(customExact).length
  };
}

export function setCustomEntry(activeDictDir, customDictPath, rawEn, rawZh) {
  const en = String(rawEn || '').trim();
  const zh = String(rawZh || '').trim();

  if (!en) throw new Error('英文原文不能为空');
  if (!zh) throw new Error('中文译文不能为空');

  const baseExact = readJsonObject(path.join(activeDictDir, 'exact.json'));
  const customExact = loadCustomExact(customDictPath);

  if (Object.prototype.hasOwnProperty.call(baseExact, en) && baseExact[en] === zh) {
    delete customExact[en];
  } else {
    customExact[en] = zh;
  }

  writeJsonAtomic(customDictPath, customExact);
  return {
    en,
    zh,
    status: Object.prototype.hasOwnProperty.call(customExact, en)
      ? Object.prototype.hasOwnProperty.call(baseExact, en)
        ? 'override'
        : 'custom'
      : 'base'
  };
}

export function deleteCustomEntry(customDictPath, rawEn) {
  const en = String(rawEn || '').trim();
  if (!en) throw new Error('缺少英文词条键名');

  const customExact = loadCustomExact(customDictPath);
  if (Object.prototype.hasOwnProperty.call(customExact, en)) {
    delete customExact[en];
    writeJsonAtomic(customDictPath, customExact);
  }
  return true;
}

export function clearCustomEntries(customDictPath) {
  if (fs.existsSync(customDictPath)) {
    fs.unlinkSync(customDictPath);
  }
  return true;
}
