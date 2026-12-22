const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('office', { run: input => ipcRenderer.invoke('office', input) })
