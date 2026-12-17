'use strict';
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, payload) => { try { callback(payload); } catch { /* renderer 异常不影响主进程 */ } };
  ipcRenderer.on(channel, listener);
  return () => { try { ipcRenderer.removeListener(channel, listener); } catch { /* ignore */ } };
}

contextBridge.exposeInMainWorld('screenAsk', {
  onHostMessage: (callback) => subscribe('host:message', callback),
  onSelectionEvent: (callback) => subscribe('selection:event', callback),
  onReaderEvent: (callback) => subscribe('reader:event', callback),
  sendToHost: (message) => ipcRenderer.send('bridge:to-host', message),
  select: (mode) => ipcRenderer.invoke('app:select', mode),
  pickFile: () => ipcRenderer.invoke('app:pick-file'),
  resize: (height) => ipcRenderer.sendSync('app:resize', height),
  setWindowMode: (idle) => ipcRenderer.sendSync('app:set-window-mode', idle === true),
  uiReady: (kind) => ipcRenderer.send('app:ui-ready', kind),
  readerOpen: (options) => ipcRenderer.invoke('app:reader-open', options && typeof options === 'object' ? options : {}),
  readerClose: () => ipcRenderer.invoke('app:reader-close'),
  readerFill: (fill) => ipcRenderer.invoke('app:reader-fill', fill === true),
  idleDragStart: () => ipcRenderer.send('app:idle-drag-start'),
  idleDragEnd: () => ipcRenderer.sendSync('app:idle-drag-end'),
  copyText: (text) => ipcRenderer.invoke('app:copy', text),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  overlayReady: () => ipcRenderer.invoke('overlay:data'),
  overlayConfirm: (rect) => ipcRenderer.send('overlay:confirm', rect),
  overlayCancel: () => ipcRenderer.send('overlay:cancel'),
});
