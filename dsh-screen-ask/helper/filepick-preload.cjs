'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => { try { callback(payload); } catch { /* renderer 异常不影响主进程 */ } };
  ipcRenderer.on(channel, listener);
  return () => { try { ipcRenderer.removeListener(channel, listener); } catch { /* ignore */ } };
}

contextBridge.exposeInMainWorld('filePick', {
  init: async () => {
    try { return await ipcRenderer.invoke('filepick:init'); } catch { return null; }
  },
  click: () => ipcRenderer.send('filepick:click'),
  cancel: () => ipcRenderer.send('filepick:cancel'),
  fallback: () => ipcRenderer.send('filepick:fallback'),
  onHint: (callback) => subscribe('filepick:hint', callback),
  onReset: (callback) => subscribe('filepick:reset', callback),
});
