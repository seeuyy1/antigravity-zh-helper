import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DICT_DIR = path.join(ROOT, 'dict');
const UPSTREAM_REPO =
  'https://github.com/antigravity-cn-community/Antigravity-Chinese-Localization.git';

const HAS_LATIN = /[A-Za-z]{2,}/;
const HAS_CJK = /[\u4e00-\u9fff]/;

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function walkFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'tests') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, results);
    else results.push(full);
  }
  return results;
}

function collectFromValue(val, exactOut, regexOut, seen = new WeakSet()) {
  if (!val || typeof val !== 'object') return;
  if (seen.has(val)) return;
  seen.add(val);

  if (val instanceof Map) {
    for (const [k, v] of val.entries()) {
      if (typeof k === 'string' && typeof v === 'string') {
        addExact(k, v, exactOut);
      }
    }
    return;
  }

  if (Array.isArray(val)) {
    for (const item of val) {
      if (Array.isArray(item) && item.length >= 2) {
        const [first, second] = item;
        if (first instanceof RegExp && typeof second === 'string') {
          addRegex(first.source, first.flags, second, regexOut);
        } else if (typeof first === 'string' && typeof second === 'string') {
          addExact(first, second, exactOut);
        }
      } else if (item && typeof item === 'object') {
        const re = item.pattern ?? item.regex ?? item.re ?? item.match;
        const rep = item.replace ?? item.replacement ?? item.to ?? item.zh;
        if (re instanceof RegExp && typeof rep === 'string') {
          addRegex(re.source, re.flags, rep, regexOut);
        } else if (typeof re === 'string' && typeof rep === 'string') {
          addRegex(re, typeof item.flags === 'string' ? item.flags : '', rep, regexOut);
        } else {
          collectFromValue(item, exactOut, regexOut, seen);
        }
      }
    }
    return;
  }

  for (const [k, v] of Object.entries(val)) {
    if (typeof v === 'string') {
      addExact(k, v, exactOut);
    } else if (v && typeof v === 'object') {
      collectFromValue(v, exactOut, regexOut, seen);
    }
  }
}

function addExact(rawKey, rawVal, exactOut) {
  const k = rawKey.trim();
  const v = rawVal.trim();
  if (!k || !v || k === v) return;
  if (k.length > 260 || v.length > 260) return;
  if (!HAS_LATIN.test(k) || !HAS_CJK.test(v)) return;
  if (/^(https?:\/\/|file:\/\/|\/|[A-Z]:\\)/i.test(k)) return;
  exactOut[k] = v;
}

function addRegex(pattern, flags, replace, regexOut) {
  if (!pattern || typeof replace !== 'string') return;
  if (!HAS_CJK.test(replace)) return;
  try {
    const cleanFlags = (flags || '').replace(/[^imsgu]/g, '');
    new RegExp(pattern, cleanFlags);
    const key = `${pattern}:::${cleanFlags}`;
    regexOut.set(key, { pattern, flags: cleanFlags, replace });
  } catch {
    // 跳过无效正则
  }
}

function tryEvalJsFile(filePath, exactOut, regexOut) {
  const code = fs.readFileSync(filePath, 'utf8');
  // 尝试在隔离沙盒中执行 CommonJS / 简单 ESM 导出
  const transformed = code
    .replace(/^\s*export\s+default\s+/gm, 'module.exports = ')
    .replace(/^\s*export\s+(const|let|var)\s+(\w+)\s*=/gm, '$1 $2 = exports.$2 =')
    .replace(/^\s*export\s+function\s+(\w+)/gm, 'exports.$1 = function $1')
    .replace(/^\s*export\s*\{[^}]*\}\s*;?/gm, '');

  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    window: {},
    globalThis: {},
    console: { log() {}, warn() {}, error() {} }
  };

  try {
    vm.runInNewContext(transformed, sandbox, { timeout: 2000 });
    collectFromValue(mod.exports, exactOut, regexOut);
    collectFromValue(sandbox.exports, exactOut, regexOut);
    collectFromValue(sandbox.window, exactOut, regexOut);
  } catch {
    // 沙盒执行失败时交给字面量兜底解析
  }

  // 字面量兜底解析："English Key": "中文译文" 或 'English Key': '中文译文'
  const pairRe = /(['"])((?:\\.|(?!\1)[^\\\r\n]){2,200})\1\s*:\s*(['"])((?:\\.|(?!\3)[^\\\r\n]){1,200})\3/g;
  let match;
  while ((match = pairRe.exec(code)) !== null) {
    try {
      const k = JSON.parse(`"${match[2].replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`);
      const v = JSON.parse(`"${match[4].replace(/\\'/g, "'").replace(/(?<!\\)"/g, '\\"')}"`);
      addExact(k, v, exactOut);
    } catch {
      // 跳过转义异常条目
    }
  }
}

function main() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-upstream-'));
  const cloneDir = path.join(workDir, 'upstream');

  try {
    console.log('[同步] 正在克隆上游 MIT 开源词库...');
    execFileSync('git', ['clone', '--depth', '1', UPSTREAM_REPO, cloneDir], {
      stdio: 'inherit'
    });

    const upstreamExact = {};
    const upstreamRegex = new Map();

    const allFiles = walkFiles(cloneDir);

    // 1. 扫描 JSON 语料文件
    for (const file of allFiles) {
      const base = path.basename(file).toLowerCase();
      if (!base.endsWith('.json')) continue;
      if (base === 'package.json' || base === 'package-lock.json') continue;
      const data = readJsonSafe(file, null);
      if (data) collectFromValue(data, upstreamExact, upstreamRegex);
    }

    // 2. 扫描词典相关 JS 文件
    for (const file of allFiles) {
      const rel = path.relative(cloneDir, file).replace(/\\/g, '/').toLowerCase();
      if (!/\.(m|c)?js$/.test(rel)) continue;
      if (
        rel.includes('dict') ||
        rel.includes('translat') ||
        rel.includes('localiz') ||
        rel.startsWith('src/') ||
        rel.startsWith('extracted/')
      ) {
        tryEvalJsFile(file, upstreamExact, upstreamRegex);
      }
    }

    const upstreamExactCount = Object.keys(upstreamExact).length;
    if (upstreamExactCount < 100) {
      throw new Error(`仅提取到 ${upstreamExactCount} 条词条，可能上游文件结构已变化，已中止覆盖。`);
    }

    // 3. 与现有本地词典合并（上游覆盖基础词条，同时保留你独有的词条）
    const localExactPath = path.join(DICT_DIR, 'exact.json');
    const localRegexPath = path.join(DICT_DIR, 'regex.json');
    const localExact = readJsonSafe(localExactPath, {});
    const localRegex = readJsonSafe(localRegexPath, []);

    const mergedExact = Object.fromEntries(
      Object.entries({ ...localExact, ...upstreamExact }).sort(([a], [b]) =>
        a.localeCompare(b)
      )
    );

    const regexMap = new Map();
    for (const r of localRegex) {
      if (r?.pattern && typeof r.replace === 'string') {
        regexMap.set(`${r.pattern}:::${r.flags || ''}`, r);
      }
    }
    for (const [k, v] of upstreamRegex.entries()) {
      regexMap.set(k, v);
    }
    const mergedRegex = Array.from(regexMap.values());

    fs.writeFileSync(localExactPath, JSON.stringify(mergedExact, null, 2) + '\n', 'utf8');
    fs.writeFileSync(localRegexPath, JSON.stringify(mergedRegex, null, 2) + '\n', 'utf8');

    // 保留上游 MIT 许可证声明
    const upstreamLicense = path.join(cloneDir, 'LICENSE');
    if (fs.existsSync(upstreamLicense)) {
      fs.copyFileSync(upstreamLicense, path.join(DICT_DIR, 'UPSTREAM-LICENSE.txt'));
    }

    console.log(
      `[同步完成] 提取上游 ${upstreamExactCount} 条；合并后共 ${Object.keys(mergedExact).length} 条精确词条、${mergedRegex.length} 条正则规则。`
    );

    // 4. 自动递增 manifest.json 版本并生成 SHA-256
    const notes = `同步上游社区词库（精确 ${Object.keys(mergedExact).length} 条 / 正则 ${mergedRegex.length} 条）`;
    execFileSync(
      process.execPath,
      [path.join(ROOT, 'scripts', 'gen-manifest.mjs'), '--notes', notes],
      { stdio: 'inherit' }
    );
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

main();
