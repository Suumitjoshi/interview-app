const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  onCommand: (fn) => ipcRenderer.on('command', (event, name, value) => fn(name, value)),
  hide: () => ipcRenderer.send('hide')
});
