const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('agApi', {
  getStatus: (asarPath) => ipcRenderer.invoke('ag:status', asarPath),
  browse: () => ipcRenderer.invoke('ag:browse'),
  patch: (asarPath) => ipcRenderer.invoke('ag:patch', asarPath),
  restore: (asarPath) => ipcRenderer.invoke('ag:restore', asarPath),
  launch: (asarPath) => ipcRenderer.invoke('ag:launch', asarPath),

  getDictInfo: () => ipcRenderer.invoke('ag:dict-info'),
  checkDictUpdate: (options) => ipcRenderer.invoke('ag:dict-check', options),
  updateDict: () => ipcRenderer.invoke('ag:dict-update'),
  resetDict: () => ipcRenderer.invoke('ag:dict-reset'),

  getDictEntries: () => ipcRenderer.invoke('ag:dict-entries'),
  setCustomDictEntry: (en, zh) => ipcRenderer.invoke('ag:dict-custom-set', { en, zh }),
  deleteCustomDictEntry: (en) => ipcRenderer.invoke('ag:dict-custom-delete', en),
  clearCustomDict: () => ipcRenderer.invoke('ag:dict-custom-clear'),

  getAppVersion: () => ipcRenderer.invoke('ag:app-version'),
  checkAppUpdate: () => ipcRenderer.invoke('ag:app-check-update'),
  openReleasesPage: () => ipcRenderer.invoke('ag:app-open-releases'),

  onLog: (callback) => {
    const listener = (_event, msg) => callback(msg);
    ipcRenderer.on('ag:log', listener);
    return () => ipcRenderer.removeListener('ag:log', listener);
  }
});
