const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData', path.join(__dirname, '..', 'design', 'shots', '.userdata3'));
app.whenReady().then(() => {
  const w = new BrowserWindow({
    width: 412, height: 72, x: 100, y: 100, frame: false, transparent: true, backgroundColor: '#00000000',
    resizable: false, movable: true, maximizable: false, minimizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true, hasShadow: false, focusable: true, show: false, title: 'test',
    webPreferences: { preload: path.join(__dirname, '..', 'helper', 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false, spellcheck: false },
  });
  w.webContents.on('preload-error', (_e, p, err) => console.log('PRELOAD-ERR', p, err.message));
  w.webContents.on('did-finish-load', () => console.log('FINISH'));
  w.webContents.on('did-fail-load', (_e, c, d, u) => console.log('FAIL', c, d, u));
  w.once('ready-to-show', () => console.log('READY-TO-SHOW'));
  const url = pathToFileURL(path.join(__dirname, '..', 'helper', 'index.html')).href;
  w.loadURL(url).then(() => console.log('resolved')).catch((e) => console.log('rejected', e.message));
  setTimeout(() => app.quit(), 4000);
});
