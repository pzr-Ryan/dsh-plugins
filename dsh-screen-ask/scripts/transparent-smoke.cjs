const { app, BrowserWindow, screen } = require('electron');
app.setPath('userData', require('node:path').join(__dirname, '..', 'design', 'shots', '.transparentdata'));
app.whenReady().then(() => {
  const d = screen.getPrimaryDisplay();
  console.log('display', JSON.stringify({ bounds: d.bounds, workArea: d.workArea, scaleFactor: d.scaleFactor }));
  const w = new BrowserWindow({ width: 412, height: 72, show: true, frame: false, x: 1012, y: 200, alwaysOnTop: true, transparent: true, backgroundColor: '#00000000', skipTaskbar: true, hasShadow: false, focusable: true, webPreferences: { contextIsolation: true, sandbox: false } });
  console.log('bounds', JSON.stringify(w.getBounds()));
  w.loadURL('data:text/html,<body style="margin:0;background:%2315171A;color:white;font-size:20px;display:flex;align-items:center;justify-content:center">bottom bubble</body>');
  setTimeout(() => { console.log('visible', w.isVisible(), w.isAlwaysOnTop(), JSON.stringify(w.getBounds())); }, 1500);
  setTimeout(() => app.quit(), 8000);
});
