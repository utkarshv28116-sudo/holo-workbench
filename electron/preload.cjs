const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('holoDesktop', {
  isDesktop: true,
  openDisplayMonitor: () => ipcRenderer.invoke('holo:open-display'),
  closeDisplayMonitor: () => ipcRenderer.invoke('holo:close-display'),
  getMonitorsInfo: () => ipcRenderer.invoke('holo:get-monitors'),
  getInitialModelFile: () => ipcRenderer.invoke('holo:get-initial-file'),
  listOllamaModels: () => ipcRenderer.invoke('holo:list-ollama-models'),
  transcribeWav: (wavBytes) => ipcRenderer.invoke('holo:transcribe-wav', wavBytes),
  generate3DModel: (payload) => ipcRenderer.invoke('holo:generate-3d', payload),
  saveExportFile: (payload) => ipcRenderer.invoke('holo:save-export', payload),
});
