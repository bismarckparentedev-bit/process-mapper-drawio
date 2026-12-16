const { contextBridge, ipcRenderer, shell } = require('electron');

contextBridge.exposeInMainWorld('electronDialogAPI', {
  save:         (data) => ipcRenderer.send('settings:save', data),
  getConfig:    ()     => ipcRenderer.invoke('ai:get-config'),
  openExternal: (url)  => shell.openExternal(url),
});
