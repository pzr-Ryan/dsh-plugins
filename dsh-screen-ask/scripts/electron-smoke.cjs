const { app, BrowserWindow } = require('electron');
const path = require('node:path');
app.commandLine.appendSwitch('disable-gpu');
app.setPath('userData', path.join(__dirname, '..', 'design', 'shots', '.userdata'));
console.log('electron-smoke start', process.versions.electron);
app.whenReady().then(() => {
  console.log('ready');
  const w = new BrowserWindow({ width: 300, height: 140, show: true, frame: false, x: 100, y: 100, alwaysOnTop: true });
  w.loadURL('data:text/html,<body style="margin:0;background:%235DBB8E;color:white;font-size:24px;display:flex;align-items:center;justify-content:center">hello bubble</body>').then(() => {
    console.log('loaded');
    setTimeout(() => app.quit(), 15000);
  }).catch((e) => { console.error('load fail', e); app.quit(); });
});
setTimeout(() => { console.log('hard timeout'); process.exit(0); }, 20000);
