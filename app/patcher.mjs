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
    const files = asar.listPackage(asarPath);
    patched = files.some((f) => f.endsWith('ag-zh-translator.js'));
  } catch {
    // 忽略损坏包读取异常
  }

  const versionBackup = `${asarPath}.v${version}.bak`;
  const hasBackup = fs.existsSync(versionBackup) || fs.existsSync(`${asarPath}.bak`);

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

function findHtmlFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) findHtmlFiles(full, results);
    else if (entry.name.endsWith('.html')) results.push(full);
  }
  return results;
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
    const latestBackup = `${asarPath}.bak`;
    const sourceAsar = fs.existsSync(versionBackup) ? versionBackup : asarPath;

    if (!fs.existsSync(versionBackup)) {
      fs.copyFileSync(asarPath, versionBackup);
      fs.copyFileSync(asarPath, latestBackup);
      onLog(`已创建 v${info.version} 原版备份: ${path.basename(versionBackup)}`);
    } else {
      onLog(`检测到 v${info.version} 原版备份，将基于纯净原版重新构建。`);
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-zh-electron-'));
    const extractDir = path.join(workDir, 'app');
    const tmpAsar = path.join(workDir, 'app.patched.asar');

    try {
      onLog('正在解包 app.asar...');
      asar.extractAll(sourceAsar, extractDir);

      const baseExact = JSON.parse(fs.readFileSync(path.join(dictDir, 'exact.json'), 'utf8'));
      const customExact = loadCustomExact(customDictPath);
      const customCount = Object.keys(customExact).length;
      const exact = customCount > 0 ? { ...baseExact, ...customExact } : baseExact;

      const regex = JSON.parse(fs.readFileSync(path.join(dictDir, 'regex.json'), 'utf8'));
      const template = fs.readFileSync(path.join(runtimeDir, 'translator.js'), 'utf8');

      const compiled = template
        .replace('__EXACT_DICT__', JSON.stringify(exact))
        .replace('__REGEX_RULES__', JSON.stringify(regex));

      const translatorPath = path.join(extractDir, 'ag-zh-translator.js');
      fs.writeFileSync(translatorPath, compiled, 'utf8');
      verifyJsSyntax(translatorPath);

      const customSuffix = customCount > 0 ? `，含自定义 ${customCount} 条` : '';
      onLog(
        `翻译引擎语法校验通过（合并后精确词条 ${Object.keys(exact).length} 条${customSuffix}，正则 ${regex.length} 条）。`
      );

      const htmlFiles = findHtmlFiles(extractDir);
      let injectedCount = 0;
      for (const htmlFile of htmlFiles) {
        let html = fs.readFileSync(htmlFile, 'utf8');
        if (html.includes('ag-zh-translator.js')) continue;
        const rel = path.relative(path.dirname(htmlFile), translatorPath).replace(/\\/g, '/');
        const tag = `<script src="${rel.startsWith('.') ? rel : './' + rel}"></script>`;
        if (html.includes('</body>')) {
          html = html.replace('</body>', `${tag}\n</body>`);
          fs.writeFileSync(htmlFile, html, 'utf8');
          injectedCount++;
        }
      }
      onLog(`已向 ${injectedCount} 个界面入口注入汉化脚本。`);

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
            fs.writeFileSync(target, code, 'utf8');
            verifyJsSyntax(target);
            onLog(`主进程补丁完成并通过语法校验: ${item.file}`);
          }
        }
      }

      onLog('正在重新打包 app.asar...');
      await asar.createPackageWithOptions(extractDir, tmpAsar, { unpack: '*.node' });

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

    let sourceBackup = null;
    if (fs.existsSync(versionBackup)) {
      sourceBackup = versionBackup;
    } else if (fs.existsSync(fallbackBackup)) {
      const bakInfo = inspectAsarRaw(fallbackBackup);
      if (bakInfo.version !== info.version) {
        throw new Error(
          `版本不匹配拦截：当前客户端为 v${info.version}，备份为 v${bakInfo.version}，已阻止跨版本还原以防白屏。`
        );
      }
      sourceBackup = fallbackBackup;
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
