import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import asar from '@electron/asar';
import { loadCustomExact } from './dict-custom.mjs';

let isWorking = false;

export function defaultAsarPath() {
  return path.join(
    process.env.LOCALAPPDATA || '',
    'Programs',
    'antigravity',
    'resources',
    'app.asar'
  );
}

function withNoAsarSync(fn) {
  const prev = process.noAsar;
  process.noAsar = true;
  try {
    return fn();
  } finally {
    process.noAsar = prev;
  }
}

async function withExclusiveNoAsar(fn) {
  if (isWorking) {
    throw new Error('已有汉化或还原任务正在执行，请稍候。');
  }
  isWorking = true;
  const prev = process.noAsar;
  process.noAsar = true;
  try {
    return await fn();
  } finally {
    process.noAsar = prev;
    isWorking = false;
  }
}

function verifyJsSyntax(filePath) {
  execFileSync(process.execPath, ['--check', filePath], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true
  });
}

function isAntigravityRunning() {
  if (process.platform !== 'win32') return false;
  try {
    const out = execFileSync(
      'tasklist',
      ['/FI', 'IMAGENAME eq Antigravity.exe', '/NH'],
      { encoding: 'utf8', windowsHide: true }
    );
    return out.toLowerCase().includes('antigravity.exe');
  } catch {
    return false;
  }
}

async function ensureAppClosed(onLog) {
  if (!isAntigravityRunning()) return;
  onLog('检测到 Antigravity 正在运行，正在自动结束进程以解除文件占用...');
  try {
    execFileSync('taskkill', ['/F', '/IM', 'Antigravity.exe'], { windowsHide: true });
  } catch {
    // 进程可能已自行退出
  }
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 300));
    if (!isAntigravityRunning()) {
      onLog('客户端进程已退出。');
      return;
    }
  }
  throw new Error('无法自动关闭 Antigravity.exe，请手动退出后重试。');
}

function inspectAsarRaw(asarPath) {
  const exists = Boolean(asarPath) && fs.existsSync(asarPath);
  if (!exists) {
    return {
      asarPath,
      exists: false,
      version: '-',
      patched: false,
      hasBackup: false,
      running: isAntigravityRunning()
    };
  }

  let version = 'unknown';
  let patched = false;
  try {
    const pkg = JSON.parse(asar.extractFile(asarPath, 'package.json').toString('utf8'));
    version = pkg.version || 'unknown';
  } catch {
    // 忽略版本读取异常
  }

  try {
    const files = asar.listPackage(asarPath);
    patched = files.some(
      (f) => f.endsWith('.ag-zh-patched') || f.endsWith('ag-zh-translator.js')
    );
  } catch {
    // 忽略包列表读取异常
  }

  const versionBackup = `${asarPath}.v${version}.bak`;
  const hasBackup =
    fs.existsSync(versionBackup) ||
    fs.existsSync(`${asarPath}.vunknown.bak`) ||
    fs.existsSync(`${asarPath}.bak`);

  return {
    asarPath,
    exists: true,
    version,
    patched,
    hasBackup,
    running: isAntigravityRunning()
  };
}

export function inspectAsar(asarPath) {
  return withNoAsarSync(() => inspectAsarRaw(asarPath || defaultAsarPath()));
}

function collectFiles(dir, predicate, baseDir = dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, predicate, baseDir, results);
    } else {
      const rel = path.relative(baseDir, full).replace(/\\/g, '/');
      if (predicate(rel, entry.name)) results.push({ full, rel });
    }
  }
  return results;
}

function buildUnpackDirGlob(asarPath) {
  const unpackedRoot = `${asarPath}.unpacked`;
  if (!fs.existsSync(unpackedRoot)) return undefined;
  const dirs = [];
  for (const entry of fs.readdirSync(unpackedRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === 'node_modules') {
      const nmDir = path.join(unpackedRoot, 'node_modules');
      for (const pkg of fs.readdirSync(nmDir, { withFileTypes: true })) {
        if (pkg.isDirectory()) dirs.push(`node_modules/${pkg.name}`);
      }
    } else {
      dirs.push(entry.name);
    }
  }
  if (dirs.length === 0) return undefined;
  return dirs.length === 1 ? dirs[0] : `{${dirs.join(',')}}`;
}

export async function runPatch(
  targetPath,
  { dictDir, runtimeDir, customDictPath },
  onLog = () => {}
) {
  const asarPath = targetPath || defaultAsarPath();

  return withExclusiveNoAsar(async () => {
    if (!fs.existsSync(asarPath)) {
      throw new Error(`找不到目标文件: ${asarPath}`);
    }

    await ensureAppClosed(onLog);

    const info = inspectAsarRaw(asarPath);
    const versionBackup = `${asarPath}.v${info.version}.bak`;
    const fallbackBackup = `${asarPath}.bak`;
    const unknownBackup = `${asarPath}.vunknown.bak`;

    let sourceAsar = asarPath;
    if (fs.existsSync(versionBackup)) {
      sourceAsar = versionBackup;
      onLog(`检测到 v${info.version} 原版备份，将基于纯净原版重新构建。`);
    } else if (info.patched && fs.existsSync(fallbackBackup)) {
      sourceAsar = fallbackBackup;
      onLog('检测到已有原版备份 app.asar.bak，将基于纯净原版重新构建。');
    } else if (info.patched && fs.existsSync(unknownBackup)) {
      sourceAsar = unknownBackup;
      onLog('检测到已有原版备份 app.asar.vunknown.bak，将基于纯净原版重新构建。');
    } else {
      fs.copyFileSync(asarPath, versionBackup);
      fs.copyFileSync(asarPath, fallbackBackup);
      onLog(`已创建 v${info.version} 原版备份: ${path.basename(versionBackup)}`);
    }

    if (sourceAsar !== asarPath) {
      const restoreTmp = `${asarPath}.tmp`;
      fs.copyFileSync(sourceAsar, restoreTmp);
      fs.renameSync(restoreTmp, asarPath);
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-zh-electron-'));
    const extractDir = path.join(workDir, 'app');
    const tmpAsar = path.join(workDir, 'app.patched.asar');

    try {
      onLog('正在解包 app.asar...');
      asar.extractAll(asarPath, extractDir);

      const baseExact = JSON.parse(fs.readFileSync(path.join(dictDir, 'exact.json'), 'utf8'));
      const customExact = loadCustomExact(customDictPath);
      const customCount = Object.keys(customExact).length;
      const exact = customCount > 0 ? { ...baseExact, ...customExact } : baseExact;

      const regex = JSON.parse(fs.readFileSync(path.join(dictDir, 'regex.json'), 'utf8'));
      const template = fs.readFileSync(path.join(runtimeDir, 'translator.js'), 'utf8');

      // 使用函数返回值，防止词典中的 $& / $' / $` 触发字符串替换误解析
      const compiled = template
        .replace('__EXACT_DICT__', () => JSON.stringify(exact))
        .replace('__REGEX_RULES__', () => JSON.stringify(regex));

      const translatorPath = path.join(extractDir, 'ag-zh-translator.js');
      fs.writeFileSync(translatorPath, compiled, 'utf8');
      verifyJsSyntax(translatorPath);

      const customSuffix = customCount > 0 ? `，含自定义 ${customCount} 条` : '';
      onLog(
        `翻译引擎语法校验通过（合并后精确词条 ${Object.keys(exact).length} 条${customSuffix}，正则 ${regex.length} 条）。`
      );

      // 通道 1：向 Preload 脚本注入（单个文件不兼容时自动还原并跳过，不中断主流程）
      const preloadFiles = collectFiles(
        extractDir,
        (rel, name) =>
          /\.(c?js)$/i.test(name) &&
          (/(^|\/)[^/]*preload[^/]*\.(c?js)$/i.test(rel) || /(^|\/)preload\//i.test(rel))
      );

      let injectedPreloadCount = 0;
      for (const { full, rel } of preloadFiles) {
        const original = fs.readFileSync(full, 'utf8');
        if (original.includes('__MY_AG_ZH_BOOTED__')) continue;
        const patchedCode = `${original}\n;/* __AG_ZH_TRANSLATOR_START__ */\n${compiled}\n;/* __AG_ZH_TRANSLATOR_END__ */\n`;
        try {
          fs.writeFileSync(full, patchedCode, 'utf8');
          verifyJsSyntax(full);
          injectedPreloadCount++;
          onLog(`已向 Preload 注入汉化引擎: ${rel}`);
        } catch {
          fs.writeFileSync(full, original, 'utf8');
          onLog(`已跳过不兼容的辅助 Preload: ${rel}`);
        }
      }

      // 通道 2：兼容包含静态 HTML 入口的页面
      const htmlFiles = collectFiles(extractDir, (_rel, name) => name.endsWith('.html'));
      let injectedHtmlCount = 0;
      for (const { full } of htmlFiles) {
        let html = fs.readFileSync(full, 'utf8');
        if (html.includes('ag-zh-translator.js')) continue;
        const rel = path.relative(path.dirname(full), translatorPath).replace(/\\/g, '/');
        const tag = `<script src="${rel.startsWith('.') ? rel : './' + rel}"></script>`;
        if (html.includes('</body>')) {
          html = html.replace('</body>', `${tag}\n</body>`);
          fs.writeFileSync(full, html, 'utf8');
          injectedHtmlCount++;
        }
      }

      if (injectedPreloadCount === 0 && injectedHtmlCount === 0) {
        const sampleJs = collectFiles(extractDir, (_rel, name) => /\.(c|m)?js$/i.test(name))
          .slice(0, 12)
          .map((f) => f.rel)
          .join(', ');
        throw new Error(`未找到可注入的 Preload 或 HTML 入口。包内部分 JS 文件: ${sampleJs || '无'}`);
      }

      onLog(`注入汇总：Preload ${injectedPreloadCount} 个，HTML ${injectedHtmlCount} 个。`);
      fs.writeFileSync(path.join(extractDir, '.ag-zh-patched'), '1\n', 'utf8');

      // 通道 3：主进程补丁
      const mainPatchPath = path.join(dictDir, 'main-patches.json');
      if (fs.existsSync(mainPatchPath)) {
        const patches = JSON.parse(fs.readFileSync(mainPatchPath, 'utf8'));
        for (const item of patches) {
          const target = path.join(extractDir, item.file);
          if (!fs.existsSync(target)) continue;
          let code = fs.readFileSync(target, 'utf8');
          let changed = false;
          for (const r of item.replacements || []) {
            if (code.includes(r.from)) {
              code = code.replaceAll(r.from, r.to);
              changed = true;
            }
          }
          if (changed) {
            const backupCode = fs.readFileSync(target, 'utf8');
            try {
              fs.writeFileSync(target, code, 'utf8');
              verifyJsSyntax(target);
              onLog(`主进程补丁完成并通过语法校验: ${item.file}`);
            } catch {
              fs.writeFileSync(target, backupCode, 'utf8');
              onLog(`已跳过不兼容的主进程补丁: ${item.file}`);
            }
          }
        }
      }

      onLog('正在重新打包 app.asar...');
      const unpackDir = buildUnpackDirGlob(asarPath);
      await asar.createPackageWithOptions(extractDir, tmpAsar, {
        unpack: '*.node',
        ...(unpackDir ? { unpackDir } : {})
      });

      const staging = `${asarPath}.tmp`;
      fs.copyFileSync(tmpAsar, staging);
      fs.renameSync(staging, asarPath);
      onLog(`汉化完成！已部署至 ${asarPath}`);

      return inspectAsarRaw(asarPath);
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  });
}

export async function runRestore(targetPath, onLog = () => {}) {
  const asarPath = targetPath || defaultAsarPath();

  return withExclusiveNoAsar(async () => {
    if (!fs.existsSync(asarPath)) {
      throw new Error(`找不到目标文件: ${asarPath}`);
    }

    await ensureAppClosed(onLog);

    const info = inspectAsarRaw(asarPath);
    const versionBackup = `${asarPath}.v${info.version}.bak`;
    const fallbackBackup = `${asarPath}.bak`;
    const unknownBackup = `${asarPath}.vunknown.bak`;

    let sourceBackup = null;
    if (fs.existsSync(versionBackup)) {
      sourceBackup = versionBackup;
    } else if (fs.existsSync(fallbackBackup)) {
      sourceBackup = fallbackBackup;
    } else if (fs.existsSync(unknownBackup)) {
      sourceBackup = unknownBackup;
    } else {
      throw new Error('未找到可用的原版备份文件。');
    }

    const staging = `${asarPath}.tmp`;
    fs.copyFileSync(sourceBackup, staging);
    fs.renameSync(staging, asarPath);
    onLog(`已使用 ${path.basename(sourceBackup)} 还原原版。`);

    return inspectAsarRaw(asarPath);
  });
}

export function launchAntigravity(targetPath) {
  const asarPath = targetPath || defaultAsarPath();
  const exePath = path.resolve(asarPath, '..', '..', 'Antigravity.exe');
  return withNoAsarSync(() => {
    if (!fs.existsSync(exePath)) {
      throw new Error(`未找到主程序: ${exePath}`);
    }
    const child = spawn(exePath, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return exePath;
  });
}
