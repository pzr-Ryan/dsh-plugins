/** 宿主侧 Electron 助手进程管理：助手→宿主走 stdout NDJSON，宿主→助手走助手开的 127.0.0.1 回调（Windows 上 Electron 读不到 piped stdin）。 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { dshHome, dataDir } from './config.js';

const PLAT = process.platform;
const ELECTRON_REL = PLAT === 'win32' ? 'electron.exe' : PLAT === 'darwin' ? join('Electron.app', 'Contents', 'MacOS', 'Electron') : 'electron';

export function resolveElectronPath(env = process.env) {
  const custom = env.DSH_SCREEN_ASK_ELECTRON_PATH || env.DSH_PET_ELECTRON_PATH;
  if (custom && existsSync(custom)) return custom;
  const home = env.DSH_HOME || process.env.DSH_HOME;
  return join(home || dshHome(), 'electron', ELECTRON_REL);
}

/**
 * 启动并托管助手进程。
 * options: { helperMain, electronPath, service, emitLog, onState }
 */
export function createHelperHost({ helperMain, electronPath, service, logger = console, env = process.env }) {
  let child = null;
  let disposed = false;
  let restartTimer = null;
  let restartDelay = 1000;
  let stableTimer = null;
  let stdoutBuffer = '';
  let lastSpawnAt = 0;
  let callbackUrl = '';
  let callbackToken = '';
  let outbox = [];
  let draining = false;
  let pingTimer = null;

  function log(message) {
    try { logger.info?.('[dsh-screen-ask] ' + message); } catch { /* ignore */ }
  }
  function warn(message) {
    try { logger.warn?.('[dsh-screen-ask] ' + message); } catch { /* ignore */ }
  }

  function resetChannel() {
    callbackUrl = '';
    callbackToken = '';
    outbox = [];
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
  }

  function startPing() {
    if (pingTimer) clearInterval(pingTimer);
    pingTimer = setInterval(() => { send({ type: 'ping' }); }, 15000);
    pingTimer.unref?.();
  }

  async function drain() {
    if (draining) return;
    draining = true;
    try {
      while (outbox.length > 0 && callbackUrl) {
        const line = outbox[0];
        const url = callbackUrl;
        const token = callbackToken;
        let response;
        try {
          const headers = { 'content-type': 'application/json' };
          if (token) headers['x-screen-ask-token'] = token;
          response = await fetch(url, {
            method: 'POST', headers, body: line, signal: AbortSignal.timeout(10000),
          });
        } catch (error) {
          warn('向助手投递消息失败：' + (error && error.message ? error.message : String(error)));
          outbox.shift();
          continue;
        }
        if (response.status !== 204 && response.status !== 200) {
          warn('助手回调返回状态 ' + response.status);
        }
        outbox.shift();
      }
    } finally {
      draining = false;
    }
    if (outbox.length > 0 && callbackUrl) kick();
  }

  function kick() {
    if (callbackUrl && !draining) void drain();
  }

  function send(message) {
    if (disposed || !child) return false;
    let line;
    try { line = JSON.stringify(message); } catch { return false; }
    if (typeof line !== 'string') return false;
    if (outbox.length >= 2000) outbox.shift();
    outbox.push(line);
    kick();
    return true;
  }

  function handleLine(line) {
    const text = line.trim();
    if (text === '') return;
    let message;
    try { message = JSON.parse(text); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (message.type === 'host-ready' && typeof message.url === 'string' && message.url.startsWith('http://127.0.0.1:')) {
      resetChannel();
      callbackUrl = message.url;
      callbackToken = typeof message.token === 'string' ? message.token : '';
      startPing();
      kick();
      return;
    }
    const emit = (payload) => send(payload);
    // 除 ask 外都很快；统一异步处理，保证 cancel 可在 ask 进行中到达。
    Promise.resolve(service.handleMessage(message, emit)).catch((error) => {
      warn('消息处理失败：' + (error && error.message ? error.message : String(error)));
    });
  }

  function attach(kid) {
    let stderrLines = 0;
    let stderrBytes = 0;
    kid.stdout.setEncoding('utf8');
    kid.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk;
      let idx;
      while ((idx = stdoutBuffer.indexOf('\n')) >= 0) {
        const line = stdoutBuffer.slice(0, idx);
        stdoutBuffer = stdoutBuffer.slice(idx + 1);
        handleLine(line);
      }
      if (stdoutBuffer.length > 1024 * 1024) stdoutBuffer = '';
    });
    kid.stderr.setEncoding('utf8');
    kid.stderr.on('data', (chunk) => {
      if (stderrLines >= 30 || stderrBytes >= 8192) return;
      stderrLines += 1;
      stderrBytes += chunk.length;
      const firstLine = String(chunk).split(/\r?\n/).find((l) => l.trim() !== '');
      if (firstLine) warn('helper stderr: ' + firstLine.slice(0, 300));
    });
    kid.on('error', (error) => {
      warn('helper 启动/运行错误：' + (error && error.message ? error.message : String(error)));
    });
    kid.on('exit', (code, signal) => {
      if (child !== kid) return;
      child = null;
      stdoutBuffer = '';
      resetChannel();
      if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
      if (disposed) return;
      warn('helper 已退出（code=' + code + ', signal=' + signal + '），' + Math.round(restartDelay / 1000) + 's 后重启');
      scheduleRestart();
    });
  }

  function scheduleRestart() {
    if (disposed || restartTimer) return;
    restartTimer = setTimeout(() => {
      restartTimer = null;
      start();
      restartDelay = Math.min(restartDelay * 2, 30000);
    }, restartDelay);
    restartTimer.unref?.();
  }

  function start() {
    if (disposed) return () => {};
    if (child) return stop;
    if (!helperMain || !existsSync(helperMain)) {
      warn('找不到助手入口：' + helperMain);
      return stop;
    }
    const exe = electronPath || resolveElectronPath(env);
    if (!exe || !existsSync(exe)) {
      warn('找不到 Electron 运行时（' + exe + '）。可设置环境变量 DSH_SCREEN_ASK_ELECTRON_PATH 指向 electron.exe；浮窗暂不可用。');
      return stop;
    }
    try { mkdirSync(dataDir(), { recursive: true }); } catch { /* ignore */ }
    const spawnEnv = { ...process.env, ...env };
    delete spawnEnv.ELECTRON_RUN_AS_NODE;
    lastSpawnAt = Date.now();
    let kid;
    try {
      const userDataDir = join(dataDir(), 'electron-profile');
      try { mkdirSync(userDataDir, { recursive: true }); } catch { /* ignore */ }
      kid = spawn(exe, ['--no-sandbox', '--user-data-dir=' + userDataDir, helperMain], {
        cwd: dshHome(),
        env: spawnEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: false,
      });
    } catch (error) {
      warn('无法启动 Electron 助手：' + (error && error.message ? error.message : String(error)));
      scheduleRestart();
      return stop;
    }
    child = kid;
    attach(kid);
    stableTimer = setTimeout(() => {
      stableTimer = null;
      if (child === kid) restartDelay = 1000;
    }, 15000);
    stableTimer.unref?.();
    log('Electron 助手已启动：' + exe);
    return stop;
  }

  function stop() {
    if (disposed) return;
    disposed = true;
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    if (stableTimer) { clearTimeout(stableTimer); stableTimer = null; }
    const kid = child;
    child = null;
    resetChannel();
    if (kid) {
      try { kid.kill(); } catch { /* ignore */ }
    }
  }

  return { start, stop, send, get pid() { return child ? child.pid : null; } };
}
