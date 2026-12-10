const { contextBridge, ipcRenderer } = require('electron');

const invoke = (operation) => (...args) => ipcRenderer.invoke('nova:' + operation, ...args);
contextBridge.exposeInMainWorld('nova', Object.freeze({
  status: invoke('status'), initialize: invoke('initialize'), unlock: invoke('unlock'),
  lock: invoke('lock'), items: invoke('items'), protect: invoke('protect'),
  saveCopy: invoke('save-copy'), createNote: invoke('create-note'), readNote: invoke('read-note'),
  backup: invoke('backup'), restore: invoke('restore'), exportCapsula: invoke('capsula'),
  home: invoke('home'), pickFolder: invoke('pick-folder'), browse: invoke('browse'), showFile: invoke('show-file'),
  onLock: (fn) => { ipcRenderer.on('nova:locked', () => fn()); }
}));
