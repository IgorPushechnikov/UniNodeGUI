const { contextBridge, ipcRenderer } = require('electron');

/** Мост для полосы вкладок: shell-страница не имеет доступа к Node напрямую. */
contextBridge.exposeInMainWorld('potok', {
  list: () => ipcRenderer.invoke('tabs:list'),
  newTab: (url) => ipcRenderer.invoke('tabs:new', { url }),
  closeTab: (id) => ipcRenderer.invoke('tabs:close', { id }),
  activate: (id) => ipcRenderer.invoke('tabs:activate', { id }),
  onChanged: (handler) => {
    const listener = (_event, tabs) => handler(tabs);
    ipcRenderer.on('tabs:changed', listener);
    return () => ipcRenderer.removeListener('tabs:changed', listener);
  }
});
