import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron';
import {
  inspectAsar,
  launchAntigravity,
  runPatch,
  runRestore
} from './patcher.mjs';
import {
  checkDictUpdate,
  downloadDictUpdate,
  resetDictToBundled,
  resolveActiveDict
} from './dict-updater.mjs';
import {
  checkAppUpdate,
  getDefaultReleasesUrl,
  isAllowedReleaseUrl
} from './app-updater.mjs';
import {
  clearCustomEntries,
  deleteCustomEntry,
  getCustomCount,
  getCustomDictPath,
  getMergedDictEntries,
  setCustomEntry
} from './dict-custom.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow = null;
let latestReleaseUrl = getDefaultReleasesUrl();

function getResourceRoot() {
  return app.isPackaged ? process.resourcesPath : app.getAppPath();
}

function getDictDirs() {
  const resourceRoot = getResourceRoot();
  const userDataDir = app.getPath('userData');
  return {
    bundledDictDir: path.join(resourceRoot, 'dict'),
    runtimeDir: path.join(resourceRoot, 'runtime'),
    userDictDir: path.join(userDataDir, 'dict'),
    customDictPath: getCustomDictPath(userDataDir)
  };
}

function sendLog(message) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('ag:log', message);
  }
}

function createWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 680,
    height: 690,
    minWidth: 600,
    minHeight: 600,
    title: 'Antigravity 一键汉化助手',
    backgroundColor: '#f3f3f3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

function handleIpc(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      const data = await handler(event, ...args);
      return { ok: true, data };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
}

function registerIpcHandlers() {
  handleIpc('ag:status', (_e, asarPath) => inspectAsar(asarPath));

  handleIpc('ag:browse', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择 Antigravity 的 resources\\app.asar',
      properties: ['openFile'],
      filters: [
        { name: 'ASAR 归档', extensions: ['asar'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    return res.canceled || res.filePaths.length === 0 ? '' : res.filePaths[0];
  });

  handleIpc('ag:patch', (_e, asarPath) => {
    const { bundledDictDir, userDictDir, runtimeDir, customDictPath } = getDictDirs();
    const active = resolveActiveDict(bundledDictDir, userDictDir);
    const customCount = getCustomCount(customDictPath);
    const customTip = customCount > 0 ? ` + ${customCount} 条自定义覆盖` : '';
    sendLog(`使用${active.source === 'online' ? '在线' : '内置'}词典 v${active.version}${customTip}`);
    return runPatch(asarPath, { dictDir: active.dir, runtimeDir, customDictPath }, sendLog);
  });

  handleIpc('ag:restore', (_e, asarPath) => runRestore(asarPath, sendLog));

  handleIpc('ag:launch', (_e, asarPath) => {
    const exePath = launchAntigravity(asarPath);
    sendLog(`已启动客户端: ${exePath}`);
    return exePath;
  });

  handleIpc('ag:dict-info', () => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    const active = resolveActiveDict(bundledDictDir, userDictDir);
    return { ...active, customCount: getCustomCount(customDictPath) };
  });

  handleIpc('ag:dict-check', (_e, options = {}) => {
    const { bundledDictDir, userDictDir } = getDictDirs();
    const logger = options?.silent ? () => {} : sendLog;
    return checkDictUpdate(bundledDictDir, userDictDir, logger);
  });

  handleIpc('ag:dict-update', async () => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    const active = await downloadDictUpdate(bundledDictDir, userDictDir, sendLog);
    return { ...active, customCount: getCustomCount(customDictPath) };
  });

  handleIpc('ag:dict-reset', () => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    const active = resetDictToBundled(bundledDictDir, userDictDir, sendLog);
    return { ...active, customCount: getCustomCount(customDictPath) };
  });

  handleIpc('ag:dict-entries', () => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    const active = resolveActiveDict(bundledDictDir, userDictDir);
    return getMergedDictEntries(active.dir, customDictPath);
  });

  handleIpc('ag:dict-custom-set', (_e, { en, zh }) => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    const active = resolveActiveDict(bundledDictDir, userDictDir);
    const saved = setCustomEntry(active.dir, customDictPath, en, zh);
    sendLog(`已保存自定义词条: "${saved.en}" -> "${saved.zh}"`);
    return {
      saved,
      info: { ...active, customCount: getCustomCount(customDictPath) }
    };
  });

  handleIpc('ag:dict-custom-delete', (_e, en) => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    deleteCustomEntry(customDictPath, en);
    const active = resolveActiveDict(bundledDictDir, userDictDir);
    sendLog(`已移除自定义词条/覆盖: "${en}"`);
    return { ...active, customCount: getCustomCount(customDictPath) };
  });

  handleIpc('ag:dict-custom-clear', () => {
    const { bundledDictDir, userDictDir, customDictPath } = getDictDirs();
    clearCustomEntries(customDictPath);
    const active = resolveActiveDict(bundledDictDir, userDictDir);
    sendLog('已清空所有自定义翻译词条。');
    return { ...active, customCount: 0 };
  });

  handleIpc('ag:app-version', () => app.getVersion());

  handleIpc('ag:app-check-update', async () => {
    const info = await checkAppUpdate(app.getVersion());
    if (info.hasUpdate) {
      latestReleaseUrl = info.releaseUrl;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setTitle(`Antigravity 一键汉化助手（发现程序新版 v${info.latestVersion}）`);
      }
    }
    return info;
  });

  handleIpc('ag:app-open-releases', async () => {
    const targetUrl = isAllowedReleaseUrl(latestReleaseUrl)
      ? latestReleaseUrl
      : getDefaultReleasesUrl();
    await shell.openExternal(targetUrl);
    return targetUrl;
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    registerIpcHandlers();
    createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
