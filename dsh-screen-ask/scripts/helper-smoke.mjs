import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = process.env.DSH_SCREEN_ASK_ELECTRON_PATH || 'C:/Users/pwz-2/.dsh/electron/electron.exe';
const main = path.join(root, 'helper', 'main.cjs');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const kid = spawn(exe, ['--no-sandbox', '--user-data-dir=' + path.join(root, 'design', 'shots', '.helperdata'), main], { stdio: ['ignore', 'pipe', 'pipe'], env });
kid.stdout.setEncoding('utf8');
let outBuf = '';
kid.stdout.on('data', (d) => {
  outBuf += d;
  let idx;
  while ((idx = outBuf.indexOf('\n')) >= 0) {
    const line = outBuf.slice(0, idx).trim();
    outBuf = outBuf.slice(idx + 1);
    if (!line) continue;
    console.log('[helper-out] ' + line);
    let msg = null;
    try { msg = JSON.parse(line); } catch {}
    if (msg && msg.type === 'host-ready' && typeof msg.url === 'string') {
      const state = { type: 'state', state: { engine: 'official', mode: 'frame', hotkey: 'Control+Alt+S', direction: 'auto' }, hotkeyDisplay: 'Ctrl+Alt+S', configSummary: { currency: 'USD', maxCostPerSearch: 0.05, limitEnabled: true, defaultEngine: 'official', idleTimeoutSeconds: Number(process.env.DSH_SCREEN_ASK_SMOKE_IDLE || 3), idleAnimationIntervalSeconds: Number(process.env.DSH_SCREEN_ASK_SMOKE_ANIM_INTERVAL || 2) } };
      setTimeout(async () => {
        try {
          const r = await fetch(msg.url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-screen-ask-token': msg.token }, body: JSON.stringify(state) });
          console.log('[host-post] state -> ' + r.status);
        } catch (e) { console.log('[host-post-err] ' + String(e)); }
      }, 800);
    }
  }
});
kid.stderr.setEncoding('utf8');
kid.stderr.on('data', (d) => process.stdout.write('[helper-err] ' + d));
kid.on('exit', (c, s) => console.log('[exit]', c, s));
setTimeout(() => { try { kid.kill(); } catch {} }, Number(process.env.DSH_SCREEN_ASK_SMOKE_MS || 18000));
