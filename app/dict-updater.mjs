import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REPO_OWNER = 'seeuyy1';
export const REPO_NAME = 'antigravity-zh-helper';
const BRANCH = 'main';

const MIRROR_BASES = [
  `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${BRANCH}/dict`,
  `https://cdn.jsdelivr.net/gh/${REPO_OWNER}/${REPO_NAME}@${BRANCH}/dict`
];

const FETCH_TIMEOUT_MS = 10000;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export function isRepoConfigured() {
  return REPO_OWNER !== 'YOUR_GITHUB_USERNAME' && Boolean(REPO_OWNER) && Boolean(REPO_NAME);
}

export function compareVersions(a = '0', b = '0') {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return 0;
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function hasCoreDictFiles(dir) {
  return (
    fs.existsSync(path.join(dir, 'exact.json')) &&
    fs.existsSync(path.join(dir, 'regex.json'))
  );
}

export function resolveActiveDict(bundledDictDir, userDictDir) {
  const bundledManifest = readJsonSafe(path.join(bundledDictDir, 'manifest.json'), {
    version: '0.0.0'
  });
  const userManifest = readJsonSafe(path.join(userDictDir, 'manifest.json'), null);

  const useUserCache =
    Boolean(userManifest) &&
    hasCoreDictFiles(userDictDir) &&
    compareVersions(userManifest.version, bundledManifest.version) >= 0;

  const activeDir = useUserCache ? userDictDir : bundledDictDir;
  const manifest = useUserCache ? userManifest : bundledManifest;
  const exact = readJsonSafe(path.join(activeDir, 'exact.json'), {});
  const regex = readJsonSafe(path.join(activeDir, 'regex.json'), []);

  return {
    dir: activeDir,
    source: useUserCache ? 'online' : 'bundled',
    version: manifest?.version || '0.0.0',
    updatedAt: manifest?.updatedAt || '',
    notes: manifest?.notes || '',
    exactCount: Object.keys(exact || {}).length,
    regexCount: Array.isArray(regex) ? regex.length : 0
  };
}

async function fetchTextWithMirrors(relativeFile, bustCache = false, onLog = () => {}) {
  let lastError = null;
  const query = bustCache ? `?t=${Date.now()}` : '';

  for (const base of MIRROR_BASES) {
    const url = `${base}/${relativeFile}${query}`;
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Antigravity-ZH-Helper' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_FILE_BYTES) {
        throw new Error('文件体积超出安全上限');
      }
      return { buf, text: buf.toString('utf8'), url };
    } catch (err) {
      lastError = err;
      onLog(`线路 ${new URL(base).host} 获取 ${relativeFile} 失败 (${err.message})，尝试备用线路...`);
    }
  }
  throw new Error(`无法获取 ${relativeFile}：${lastError?.message || '网络连接失败'}`);
}

function validateDictPayload(fileName, text) {
  const data = JSON.parse(text);

  if (fileName === 'exact.json') {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('exact.json 格式错误：必须是键值对象');
    }
    for (const [k, v] of Object.entries(data)) {
      if (typeof k !== 'string' || typeof v !== 'string') {
        throw new Error(`exact.json 包含非字符串条目: ${k}`);
      }
    }
  } else if (fileName === 'regex.json') {
    if (!Array.isArray(data)) {
      throw new Error('regex.json 格式错误：必须是数组');
    }
    for (const rule of data) {
      if (!rule || typeof rule.pattern !== 'string' || typeof rule.replace !== 'string') {
        throw new Error('regex.json 存在缺少 pattern 或 replace 的规则');
      }
      new RegExp(rule.pattern, rule.flags || '');
    }
  } else if (fileName === 'main-patches.json') {
    if (!Array.isArray(data)) {
      throw new Error('main-patches.json 格式错误：必须是数组');
    }
  }
  return data;
}

export async function checkDictUpdate(bundledDictDir, userDictDir, onLog = () => {}) {
  if (!isRepoConfigured()) {
    throw new Error('尚未配置 GitHub 仓库信息，请先修改 app/dict-updater.mjs 顶部的 REPO_OWNER 与 REPO_NAME。');
  }
  const current = resolveActiveDict(bundledDictDir, userDictDir);
  onLog('正在检查云端最新词典版本...');

  const { text } = await fetchTextWithMirrors('manifest.json', true, onLog);
  const remote = JSON.parse(text);
  if (!remote || typeof remote.version !== 'string') {
    throw new Error('云端 manifest.json 格式无效');
  }

  const hasUpdate = compareVersions(remote.version, current.version) > 0;
  return {
    hasUpdate,
    currentVersion: current.version,
    latestVersion: remote.version,
    notes: remote.notes || '',
    updatedAt: remote.updatedAt || '',
    remoteManifest: remote
  };
}

export async function downloadDictUpdate(bundledDictDir, userDictDir, onLog = () => {}) {
  const check = await checkDictUpdate(bundledDictDir, userDictDir, onLog);
  const remote = check.remoteManifest;
  const fileSpecs = remote.files || {
    'exact.json': {},
    'regex.json': {},
    'main-patches.json': { optional: true }
  };

  const downloaded = new Map();

  for (const [fileName, meta] of Object.entries(fileSpecs)) {
    try {
      onLog(`正在下载 ${fileName}...`);
      const { buf, text } = await fetchTextWithMirrors(fileName, true, onLog);

      if (meta?.sha256) {
        const actual = crypto.createHash('sha256').update(buf).digest('hex');
        if (actual !== meta.sha256.toLowerCase()) {
          throw new Error(`${fileName} SHA-256 校验失败，已中止更新`);
        }
      }

      validateDictPayload(fileName, text);
      downloaded.set(fileName, text);
    } catch (err) {
      if (meta?.optional) {
        onLog(`可选文件 ${fileName} 跳过: ${err.message}`);
        continue;
      }
      throw err;
    }
  }

  fs.mkdirSync(userDictDir, { recursive: true });
  for (const [fileName, text] of downloaded.entries()) {
    const target = path.join(userDictDir, fileName);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, text, 'utf8');
    fs.renameSync(tmp, target);
  }

  if (!downloaded.has('main-patches.json')) {
    const staleMain = path.join(userDictDir, 'main-patches.json');
    if (fs.existsSync(staleMain)) fs.unlinkSync(staleMain);
  }

  const manifestTmp = path.join(userDictDir, 'manifest.json.tmp');
  const manifestPath = path.join(userDictDir, 'manifest.json');
  fs.writeFileSync(manifestTmp, JSON.stringify(remote, null, 2) + '\n', 'utf8');
  
  fs.renameSync(manifestTmp, manifestPath);

  const active = resolveActiveDict(bundledDictDir, userDictDir);
  onLog(
    `词典已更新至 v${active.version}（精确词条 ${active.exactCount} 条，正则 ${active.regexCount} 条）。`
  );
  return active;
}

export function resetDictToBundled(bundledDictDir, userDictDir, onLog = () => {}) {
  if (fs.existsSync(userDictDir)) {
    fs.rmSync(userDictDir, { recursive: true, force: true });
  }
  const active = resolveActiveDict(bundledDictDir, userDictDir);
  onLog(`已恢复为程序内置词典 v${active.version}。`);
  return active;
}
