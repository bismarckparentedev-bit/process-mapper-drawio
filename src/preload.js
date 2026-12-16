const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  notifyDrawioReady: (id) => ipcRenderer.send('drawio:ready', id),

  callAI:          (history)   => ipcRenderer.invoke('ai:call', history),
  hasApiKey:       ()          => ipcRenderer.invoke('ai:has-key'),
  getProvider:     ()          => ipcRenderer.invoke('ai:get-provider'),
  openApiKeyDialog:()          => ipcRenderer.invoke('ai:open-settings'),

  onExecuteTool:   (cb) => ipcRenderer.on('tool:execute', (_, data) => cb(data)),
  sendToolResult:  (data)      => ipcRenderer.send('tool:result', data),

  onToggleChat:    (cb) => ipcRenderer.on('chat:toggle', () => cb()),
  onShowPane:      (cb) => ipcRenderer.on('pane:show', (_, tab) => cb(tab)),
  requestSave:     (saveAs)    => ipcRenderer.send('file:save', saveAs),
  notifyChanged:   ()          => ipcRenderer.send('file:changed'),

  // Histórico de versões
  historyList:        ()         => ipcRenderer.invoke('history:list'),
  historyRead:        (id)       => ipcRenderer.invoke('history:read', id),
  historyRestore:     (id)       => ipcRenderer.invoke('history:restore', id),
  historyRename:      (id, name) => ipcRenderer.invoke('history:rename', { id, name }),
  historySaveVersion: (name)     => ipcRenderer.invoke('history:save-version', name),
  onHistoryChanged:   (cb) => ipcRenderer.on('history:changed', () => cb()),
});
