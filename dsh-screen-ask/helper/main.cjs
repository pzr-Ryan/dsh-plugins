'use strict';
/**
 * dsh-screen-ask 桌面助手（独立 Electron 进程）。
 * - 透明置顶猫形浮窗（UI 在 renderer）
 * - 框选/全屏截图（desktopCapturer），本地 Windows.Media.Ocr 识别
 * - 与 DSH 宿主通信：stdout 输出协议 JSON；宿主经 127.0.0.1 随机端口带令牌回调（Electron 在 Windows 上读不到 piped stdin）
 */
const {
  app, BrowserWindow, ipcMain, screen, desktopCapturer, clipboard, shell, globalShortcut, nativeImage, dialog,
} = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { assessOcrText, prepareVisionImage, isMeaningfulOcrText } = require('./vision.cjs');
const {
  FileError, DEFAULT_FILE_LIMITS, normalizeFileLimits, classifyFile, statFile,
  readTextFile, readDocx, readXlsx, readPdfText, convertImageToPng, truncateChars,
} = require('./file-source.cjs');
const ReaderModel = require('./reader-model.cjs');
const FilePick = require('./file-pick.cjs');
const HandwritingOcr = require('./handwriting-ocr.cjs');

const BUBBLE_WIDTH = 512;
const BUBBLE_HEIGHT = 72;
const BUBBLE_MAX_HEIGHT = 760;
// 待机状态：窗口缩为装得下圆形星空泡泡 + 趴在上面的罗小黑。
const IDLE_WIDTH = 208;
const IDLE_HEIGHT = 220;
const OCR_LANGUAGE = 'zh-Hans-CN';
const OCR_TIMEOUT_MS = 30000;
// 系统文件选择框的“支持的文件”过滤器（旧版 Office 也列出，选中后给出“另存为”提示）。
const FILE_DIALOG_EXTENSIONS = [
  'txt', 'text', 'md', 'markdown', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'csv', 'tsv', 'log',
  'xml', 'yaml', 'yml', 'html', 'htm', 'css', 'scss', 'less', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go',
  'rs', 'rb', 'php', 'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'sql', 'ini', 'cfg', 'conf', 'toml', 'env',
  'properties', 'vue', 'svelte', 'kt', 'swift', 'lua', 'r', 'tex', 'rst', 'srt', 'vtt',
  'docx', 'xlsx', 'pdf',
  'png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'tif', 'tiff',
  'doc', 'xls', 'ppt',
];

function log(...args) {
  try { process.stderr.write('[screen-ask helper ' + new Date().toISOString().slice(11, 23) + '] ' + args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ') + '\n'); } catch { /* ignore */ }
}

class HelperError extends Error {
  constructor(code, message) { super(message); this.name = 'HelperError'; this.code = code; }
}
function normalizeError(error) {
  if (error instanceof HelperError) return error;
  if (error && error.code && typeof error.message === 'string') return new HelperError(String(error.code), error.message);
  return new HelperError('HELPER_ERROR', error && error.message ? String(error.message) : '助手内部错误');
}
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // 已有实例在运行：直接退出，避免双浮窗/双快捷键。
  log('已有助手实例在运行，本次启动退出');
  app.exit(0);
}

app.setName('dsh-screen-ask-helper');
if (process.platform === 'win32') app.setAppUserModelId('com.dsh.screenask.helper');
log('helper 启动', 'pid=' + process.pid, 'electron=' + process.versions.electron, 'lock=' + gotSingleInstanceLock);

// ------------------------------ 宿主协议 ------------------------------
let lastState = null;
let lastStateMessage = null;
let lastMode = 'frame';
// 最近一次选取保留的压缩截图（仅内存，不落盘）；ask 带 image:true 时由主进程附上。
let pendingImage = null;
// 最近一次成功读取的文件元信息（仅本地展示用，不发给模型、不写审计）；以及从宿主 state 同步的文件限额。
let pendingFile = null;
let lastFileLimits = { ...DEFAULT_FILE_LIMITS };
let registeredHotkey = null;
let registeredHotkeyOk = false;
let lastRollbackTarget = null;

function sendToHost(message) {
  try {
    if (process.stdout.writable) process.stdout.write(JSON.stringify(message) + '\n');
  } catch { /* 宿主已退出 */ }
}

function relayToRenderer(channel, payload) {
  if (bubble && !bubble.isDestroyed()) {
    try { bubble.webContents.send(channel, payload); } catch { /* ignore */ }
  }
}

function queueOrRelay(message) {
  if (!bubble || bubble.isDestroyed()) return;
  if (bubble.webContents.isLoading()) return; // 加载完成后重发 lastStateMessage
  relayToRenderer('host:message', message);
}

// 宿主经本地 HTTP 回调投递消息：Windows 上 Electron 主进程读不到 piped stdin（与 dsh-pet 同因）。
let hostCallbackUrl = '';
let hostCallbackToken = '';
let lastHostContact = 0;
const HOST_SILENCE_MS = 60000;

function onHostObject(message) {
  if (!message || typeof message !== 'object') return;
  lastHostContact = Date.now();
  if (message.type === 'ping') return;
  if (message.type === 'shutdown') { app.quit(); return; }
  onHostMessage(message);
}

function onHostMessage(message) {
  if (message.type === 'state') {
    lastState = message.state || null;
    lastStateMessage = message;
    if (lastState && typeof lastState.mode === 'string') lastMode = lastState.mode;
    if (lastState && typeof lastState.hotkey === 'string') applyHotkey(lastState.hotkey);
    if (message.configSummary && typeof message.configSummary === 'object' && message.configSummary.file) {
      lastFileLimits = normalizeFileLimits(message.configSummary.file);
    }
  }
  queueOrRelay(message);
}

function startHostCallbackServer() {
  const token = crypto.randomBytes(16).toString('hex');
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url || !req.url.startsWith('/message')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    if (req.headers['x-screen-ask-token'] !== token) {
      res.writeHead(403, { 'content-type': 'text/plain' });
      res.end('forbidden');
      return;
    }
    let raw = '';
    let tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 512 * 1024) { tooLarge = true; raw = ''; req.destroy(); }
    });
    req.on('end', () => {
      if (tooLarge) return;
      try {
        onHostObject(JSON.parse(raw));
        res.writeHead(204);
        res.end();
      } catch {
        try { res.writeHead(400, { 'content-type': 'text/plain' }); res.end('bad json'); } catch { /* ignore */ }
      }
    });
    req.on('error', () => { try { res.end(); } catch { /* ignore */ } });
  });
  server.on('error', (error) => { log('宿主回调服务器错误', error && error.message ? error.message : String(error)); });
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    hostCallbackUrl = 'http://127.0.0.1:' + port + '/message';
    hostCallbackToken = token;
    lastHostContact = Date.now();
    log('宿主回调服务器就绪', hostCallbackUrl);
    sendToHost({ type: 'host-ready', url: hostCallbackUrl, token });
  });
  const watchdog = setInterval(() => {
    if (lastHostContact > 0 && Date.now() - lastHostContact > HOST_SILENCE_MS) {
      log('宿主静默超时，助手退出');
      clearInterval(watchdog);
      app.quit();
    }
  }, 15000);
  watchdog.unref?.();
  app.on('will-quit', () => { try { clearInterval(watchdog); server.close(); } catch { /* ignore */ } });
}

startHostCallbackServer();

// ------------------------------ 浮窗 ------------------------------
let bubble = null;
let bubbleBottom = null;
let pendingRevealTimer = 0;
let windowMode = 'expanded'; // 'expanded' | 'idle'
let idleDrag = null; // { timer, startCursor, startBounds, moved, last }：待机悬浮球拖拽（主进程轮询全局光标，避免跨 DPI 坐标误差）
// 大屏阅读：打开期间 { fill, saved: { height, right, bottom, displayId } }；关闭时还原浮窗位置。
let reader = null;
let lastReaderBounds = null; // 上次关闭/还原前的大屏舒适窗口位置（仅本次运行有效）
let quitting = false;

function positionBubble(display, width = BUBBLE_WIDTH, height = BUBBLE_HEIGHT) {
  const area = (display || screen.getPrimaryDisplay()).workArea;
  // 调试/测试时可通过环境变量把浮窗移离右下角，避免与正在运行的插件窗口重叠。
  const offsetX = Number(process.env.DSH_SCREEN_ASK_TEST_OFFSET_X || 0) || 0;
  const offsetY = Number(process.env.DSH_SCREEN_ASK_TEST_OFFSET_Y || 0) || 0;
  const x = Math.round(area.x + area.width - width - 16) - offsetX;
  const y = Math.round(area.y + area.height - height - 16) - offsetY;
  bubbleBottom = y + height;
  return { x, y };
}

function createBubble() {
  const display = screen.getPrimaryDisplay();
  const { x, y } = positionBubble(display);
  bubble = new BrowserWindow({
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    x, y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    focusable: true,
    show: false,
    title: '识屏搜索',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  try { bubble.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
  try { bubble.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
  bubble.once('ready-to-show', () => {
    log('浮窗 ready-to-show');
    if (bubble && !bubble.isDestroyed()) {
      bubble.show();
      bubble.moveTop();
      sendToHost({ type: 'get-state' });
      setTimeout(async () => {
        try {
          if (!bubble || bubble.isDestroyed()) return;
          log('浮窗可见性', bubble.isVisible(), JSON.stringify(bubble.getBounds()));
          if (process.env.DSH_SCREEN_ASK_DEBUG_CAPTURE) {
            const shot = await bubble.webContents.capturePage();
            await fsp.writeFile(process.env.DSH_SCREEN_ASK_DEBUG_CAPTURE, shot.toPNG());
            log('已写调试截图', process.env.DSH_SCREEN_ASK_DEBUG_CAPTURE);
          }
        } catch (error) { log('调试截图失败', error && error.message ? error.message : String(error)); }
      }, 1500);
    }
  });
  bubble.webContents.on('did-finish-load', () => {
    log('浮窗 did-finish-load');
    if (lastStateMessage) relayToRenderer('host:message', lastStateMessage);
  });
  bubble.webContents.on('did-fail-load', (_e, code, desc, url) => { log('浮窗加载失败', code, desc, url); });
  bubble.webContents.on('render-process-gone', (_e, details) => { log('浮窗渲染进程退出', details && details.reason); });
  bubble.webContents.on('console-message', (event, ...rest) => {
    const level = event && typeof event === 'object' && 'level' in event ? event.level : rest[0];
    const message = event && typeof event === 'object' && 'message' in event ? event.message : rest[1];
    log('浮窗 console', String(level), String(message).slice(0, 300));
  });
  // 大屏阅读期间首次关闭（Alt+F4 等）先返回浮窗；应用真正退出（before-quit）时放行。
  bubble.on('close', (event) => {
    if (reader && !quitting) {
      event.preventDefault();
      closeReaderWindow();
    }
  });
  bubble.on('closed', () => { stopIdleDrag(); reader = null; bubble = null; });
  bubble.on('moved', () => {
    if (!bubble || bubble.isDestroyed()) return;
    if (reader) return; // 大屏阅读期间窗口移动不参与浮窗底部锚点
    const b = bubble.getBounds();
    bubbleBottom = b.y + b.height;
  });
  log('创建浮窗窗口', JSON.stringify({ x, y, width: BUBBLE_WIDTH, height: BUBBLE_HEIGHT }));
  bubble.loadURL(pathToFileURL(path.join(__dirname, 'index.html')).href).then(() => {
    log('浮窗 loadFile 完成');
  }).catch((error) => {
    log('浮窗 loadFile 失败', error && error.message ? error.message : String(error));
  });
}

function clearPendingReveal() {
  if (pendingRevealTimer) { clearTimeout(pendingRevealTimer); pendingRevealTimer = 0; }
}

function showBubble() {
  clearPendingReveal();
  if (!bubble || bubble.isDestroyed()) { createBubble(); return; }
  try { bubble.showInactive(); } catch { /* ignore */ }
}

// 隐藏状态下先把结果渲染进渲染层并同步好窗口高度，再由 app:ui-ready 显示；400ms 兜底防止渲染层异常时浮窗不出现。
function deferBubbleReveal() {
  clearPendingReveal();
  pendingRevealTimer = setTimeout(() => {
    pendingRevealTimer = 0;
    showBubble();
  }, 400);
}

function revealBubbleWhenReady() {
  if (!pendingRevealTimer) return;
  showBubble();
}

function resizeBubble(height) {
  if (!bubble || bubble.isDestroyed()) return;
  if (windowMode === 'idle') return;
  if (reader) return; // 大屏阅读期间不按浮窗内容调整窗口
  const h = Math.max(BUBBLE_HEIGHT, Math.min(BUBBLE_MAX_HEIGHT, Math.round(Number(height) || BUBBLE_HEIGHT)));
  const b = bubble.getBounds();
  const right = b.x + b.width;
  const bottom = bubbleBottom != null ? bubbleBottom : b.y + b.height;
  applyBubbleBounds(BUBBLE_WIDTH, h, right, bottom);
}

function applyBubbleBounds(width, height, right, bottom) {
  if (!bubble || bubble.isDestroyed()) return;
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const b = bubble.getBounds();
  const display = screen.getDisplayMatching(b);
  const area = display.workArea;
  let x = right - w;
  let y = bottom - h;
  if (x < area.x) x = area.x;
  if (x + w > area.x + area.width) x = Math.max(area.x, area.x + area.width - w);
  if (y < area.y) y = area.y;
  if (y + h > area.y + area.height) y = Math.max(area.y, area.y + area.height - h);
  const target = { x: Math.round(x), y: Math.round(y), width: w, height: h };
  try {
    if (b.x !== target.x || b.y !== target.y || b.width !== target.width || b.height !== target.height) {
      bubble.setBounds(target);
    }
  } catch { /* ignore */ }
  bubbleBottom = target.y + h;
}

function clampToWorkArea(x, y, width, height, display) {
  const area = (display || screen.getPrimaryDisplay()).workArea;
  const maxX = Math.max(area.x, area.x + area.width - width);
  const maxY = Math.max(area.y, area.y + area.height - height);
  return {
    x: Math.round(Math.min(maxX, Math.max(area.x, x))),
    y: Math.round(Math.min(maxY, Math.max(area.y, y))),
  };
}

function stopIdleDrag() {
  const drag = idleDrag;
  idleDrag = null;
  if (drag && drag.timer) { try { clearInterval(drag.timer); } catch { /* ignore */ } }
  return drag;
}

function beginIdleDrag() {
  if (!bubble || bubble.isDestroyed() || windowMode !== 'idle') return false;
  if (reader) return false;
  stopIdleDrag();
  const bounds = bubble.getBounds();
  const cursor = screen.getCursorScreenPoint();
  const drag = { timer: null, startCursor: cursor, startBounds: bounds, moved: false, last: { x: bounds.x, y: bounds.y } };
  idleDrag = drag;
  drag.timer = setInterval(() => {
    if (idleDrag !== drag || !bubble || bubble.isDestroyed() || windowMode !== 'idle') { stopIdleDrag(); return; }
    const now = screen.getCursorScreenPoint();
    const dx = now.x - drag.startCursor.x;
    const dy = now.y - drag.startCursor.y;
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    drag.moved = true;
    const display = screen.getDisplayNearestPoint(now);
    const pos = clampToWorkArea(drag.startBounds.x + dx, drag.startBounds.y + dy, IDLE_WIDTH, IDLE_HEIGHT, display);
    if (pos.x === drag.last.x && pos.y === drag.last.y) return;
    drag.last = pos;
    try {
      bubble.setBounds({ x: pos.x, y: pos.y, width: IDLE_WIDTH, height: IDLE_HEIGHT });
    } catch { /* ignore */ }
    bubbleBottom = pos.y + IDLE_HEIGHT;
  }, 10);
  return true;
}

function endIdleDrag() {
  const drag = stopIdleDrag();
  return { moved: !!(drag && drag.moved), x: drag ? drag.last.x : null, y: drag ? drag.last.y : null };
}

/** 切入/切出待机：切换窗口宽高但保持右下锚点，渲染层负责内容过渡动画。 */
function setBubbleWindowMode(idle) {
  if (!bubble || bubble.isDestroyed()) return;
  if (reader) return; // 大屏阅读期间不切入/切出待机
  stopIdleDrag();
  const mode = idle === true ? 'idle' : 'expanded';
  windowMode = mode;
  const b = bubble.getBounds();
  const right = b.x + b.width;
  const bottom = bubbleBottom != null ? bubbleBottom : b.y + b.height;
  if (mode === 'idle') {
    applyBubbleBounds(IDLE_WIDTH, IDLE_HEIGHT, right, bottom);
  } else {
    // 唤醒过渡期间保留足够高度显示正在淡出的待机画面，动画结束后渲染层会再按内容高度收缩。
    const h = Math.max(BUBBLE_HEIGHT, Math.min(BUBBLE_MAX_HEIGHT, b.height));
    applyBubbleBounds(BUBBLE_WIDTH, h, right, bottom);
  }
}

// ------------------------------ 大屏阅读窗口 ------------------------------
function readerDisplay(saved) {
  const all = screen.getAllDisplays();
  if (saved && saved.displayId !== undefined && saved.displayId !== null) {
    const match = all.find((d) => String(d.id) === String(saved.displayId));
    if (match) return match;
  }
  if (bubble && !bubble.isDestroyed()) return screen.getDisplayMatching(bubble.getBounds());
  return screen.getPrimaryDisplay();
}

/** 把大屏舒适窗口矩形限制在当前所在显示器的工作区内，尺寸超出时收缩到屏幕大小。 */
function fitReaderBounds(bounds) {
  const source = bounds && typeof bounds === 'object' ? bounds : {};
  const raw = {
    x: Math.round(Number(source.x) || 0),
    y: Math.round(Number(source.y) || 0),
    width: Math.max(1, Math.round(Number(source.width) || 1)),
    height: Math.max(1, Math.round(Number(source.height) || 1)),
  };
  const display = screen.getDisplayMatching(raw);
  const area = display.workArea;
  const width = Math.min(raw.width, Math.max(1, area.width));
  const height = Math.min(raw.height, Math.max(1, area.height));
  const x = Math.min(area.x + area.width - width, Math.max(area.x, raw.x));
  const y = Math.min(area.y + area.height - height, Math.max(area.y, raw.y));
  return { x: Math.round(x), y: Math.round(y), width, height };
}

function applyReaderBounds(fill) {
  if (!bubble || bubble.isDestroyed() || !reader) return null;
  const current = bubble.getBounds();
  let bounds;
  if (fill === true) {
    if (!reader.comfortBounds) reader.comfortBounds = fitReaderBounds(current);
    const display = screen.getDisplayMatching(current);
    bounds = ReaderModel.computeReaderBounds(display.workArea, { fill: true, pad: 16 });
  } else {
    const candidate = reader.comfortBounds || lastReaderBounds;
    if (candidate) bounds = fitReaderBounds(candidate);
    else {
      const display = readerDisplay(reader.saved);
      bounds = ReaderModel.computeReaderBounds(display.workArea, { fill: false, pad: 16 });
    }
    reader.comfortBounds = { ...bounds };
  }
  try { bubble.setBounds({ x: Math.round(bounds.x), y: Math.round(bounds.y), width: Math.round(bounds.width), height: Math.round(bounds.height) }); } catch { /* ignore */ }
  return bounds;
}

function openReaderWindow(options) {
  if (!bubble || bubble.isDestroyed()) return { ok: false };
  const fill = Boolean(options && options.fill === true);
  if (!reader) {
    const b = bubble.getBounds();
    const display = screen.getDisplayMatching(b);
    const comfortBounds = lastReaderBounds ? fitReaderBounds(lastReaderBounds) : ReaderModel.computeReaderBounds(display.workArea, { fill: false, pad: 16 });
    reader = {
      fill,
      comfortBounds,
      saved: {
        height: b.height,
        right: b.x + b.width,
        bottom: bubbleBottom != null ? bubbleBottom : b.y + b.height,
        displayId: display.id,
      },
    };
  } else {
    reader.fill = fill;
  }
  stopIdleDrag();
  if (windowMode === 'idle') windowMode = 'expanded';
  const bounds = applyReaderBounds(reader.fill);
  try { bubble.show(); bubble.focus(); } catch { /* ignore */ }
  relayToRenderer('reader:event', { type: 'reader:open', fill: reader.fill, bounds });
  return { ok: true, fill: reader.fill, bounds };
}

/** 关闭大屏阅读：还原浮窗位置/尺寸。由渲染层、窗口关闭拦截或宿主退出前调用。 */
function closeReaderWindow() {
  if (!reader) return { ok: false };
  const saved = reader.saved;
  if (bubble && !bubble.isDestroyed()) {
    if (!reader.fill) lastReaderBounds = fitReaderBounds(bubble.getBounds());
    else if (reader.comfortBounds) lastReaderBounds = fitReaderBounds(reader.comfortBounds);
  }
  reader = null;
  if (bubble && !bubble.isDestroyed()) {
    const restoreHeight = Math.max(BUBBLE_HEIGHT, Math.min(BUBBLE_MAX_HEIGHT, Math.round(Number(saved.height) || BUBBLE_HEIGHT)));
    applyBubbleBounds(BUBBLE_WIDTH, restoreHeight, saved.right, saved.bottom);
    try { bubble.showInactive(); } catch { /* ignore */ }
  }
  relayToRenderer('reader:event', { type: 'reader:close' });
  return { ok: true };
}

// ------------------------------ 全局快捷键 ------------------------------
function onHotkeyTriggered() {
  if (selecting) return;
  if (lastMode === 'file') {
    startFileSelection();
    return;
  }
  startSelection(lastMode);
}

function registerAccelerator(accel, handler) {
  try { return globalShortcut.register(accel, handler); } catch { return false; }
}

function applyHotkey(hotkey) {
  const accel = String(hotkey || '').trim();
  if (accel === '') return;
  if (registeredHotkeyOk && accel === registeredHotkey) return;
  if (registeredHotkeyOk && accel === lastRollbackTarget) { lastRollbackTarget = null; }
  const prev = registeredHotkeyOk ? registeredHotkey : null;
  if (registeredHotkey) {
    try { globalShortcut.unregister(registeredHotkey); } catch { /* ignore */ }
  }
  if (registerAccelerator(accel, onHotkeyTriggered)) {
    registeredHotkey = accel;
    registeredHotkeyOk = true;
    lastRollbackTarget = null;
    return;
  }
  // 注册失败：回滚到上一个可用快捷键，并请求宿主把状态改回去。
  registeredHotkey = null;
  registeredHotkeyOk = false;
  if (prev) {
    if (registerAccelerator(prev, onHotkeyTriggered)) {
      registeredHotkey = prev;
      registeredHotkeyOk = true;
      if (lastRollbackTarget !== accel) {
        lastRollbackTarget = accel;
        sendToHost({ type: 'save-hotkey', hotkey: prev });
      }
    }
  }
  relayToRenderer('host:message', {
    type: 'toast', kind: 'error',
    message: '快捷键 ' + accel + ' 注册失败（可能被其他程序占用），' + (prev ? '已恢复为 ' + prev : '请更换快捷键') + '。',
  });
}

// ------------------------------ 截图与选区 ------------------------------
let selecting = false;
let pendingOverlay = null;
let overlayWindow = null;
let overlayResolve = null;
// 点击选取文件浮层（全屏透明轻遮罩，接管首次点击）。
let filePickOverlay = null;
let filePickInit = null;
let filePickPending = null;

async function captureDisplay(display) {
  const scale = display.scaleFactor || 1;
  const size = {
    width: Math.max(1, Math.min(4096, Math.round(display.bounds.width * scale))),
    height: Math.max(1, Math.min(4096, Math.round(display.bounds.height * scale))),
  };
  let sources;
  try {
    sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size });
  } catch (error) {
    throw new HelperError('CAPTURE_FAILED', '无法截取屏幕：' + (error && error.message ? error.message : '未知错误'));
  }
  const source = sources.find((item) => String(item.display_id) === String(display.id)) || sources[0];
  if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
    throw new HelperError('CAPTURE_FAILED', '无法截取屏幕（独占全屏或受保护画面可能显示为黑色）。');
  }
  const image = source.thumbnail;
  const actual = image.getSize();
  if (!actual.width || !actual.height) throw new HelperError('CAPTURE_FAILED', '截取到的屏幕图像为空。');
  return { image, dataUrl: image.toDataURL(), width: actual.width, height: actual.height };
}

function openOverlay(display, dataUrl) {
  return new Promise((resolve) => {
    const bounds = display.bounds;
    pendingOverlay = { dataUrl, bounds };
    overlayResolve = resolve;
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: false,
      backgroundColor: '#0b0c0e',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      show: false,
      title: '框选区域',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    overlayWindow = win;
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return;
      win.setBounds(bounds);
      win.show();
      win.focus();
    });
    win.on('closed', () => {
      if (overlayWindow === win) overlayWindow = null;
      pendingOverlay = null;
      const resolveFn = overlayResolve;
      overlayResolve = null;
      if (resolveFn) resolveFn(null);
    });
    win.loadURL(pathToFileURL(path.join(__dirname, 'overlay.html')).href);
  });
}

function closeOverlay() {
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    try { overlayWindow.close(); } catch { /* ignore */ }
  }
  overlayWindow = null;
  pendingOverlay = null;
}

async function startSelection(mode) {
  const targetMode = mode === 'fullscreen' ? 'fullscreen' : 'frame';
  if (selecting) return { ok: false, busy: true };
  selecting = true;
  clearPendingReveal();
  pendingImage = null;
  if (bubble && !bubble.isDestroyed()) bubble.hide();
  try {
    await sleep(180); // 等浮窗从合成画面消失
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const shot = await captureDisplay(display);
    let rect;
    if (targetMode === 'fullscreen') {
      rect = { x: 0, y: 0, width: shot.width, height: shot.height };
    } else {
      const selection = await openOverlay(display, shot.dataUrl);
      closeOverlay();
      if (!selection) {
        showBubble();
        relayToRenderer('selection:event', { type: 'selection:cancel' });
        return { ok: false, canceled: true };
      }
      const sx = shot.width / display.bounds.width;
      const sy = shot.height / display.bounds.height;
      let x = Math.round(selection.x * sx);
      let y = Math.round(selection.y * sy);
      let w = Math.round(selection.width * sx);
      let h = Math.round(selection.height * sy);
      x = Math.max(0, Math.min(shot.width - 1, x));
      y = Math.max(0, Math.min(shot.height - 1, y));
      w = Math.max(1, Math.min(shot.width - x, w));
      h = Math.max(1, Math.min(shot.height - y, h));
      rect = { x, y, width: w, height: h };
    }
    let cropped;
    try { cropped = shot.image.crop(rect); } catch { throw new HelperError('CAPTURE_FAILED', '框选区域无效，请重新选取。'); }
    if (cropped.isEmpty()) throw new HelperError('CAPTURE_FAILED', '框选区域无法读取，请重新选取。');
    pendingImage = null;
    let text = '';
    let ocrCode = '';
    try {
      const recognized = await recognizeImage(cropped);
      text = recognized;
    } catch (error) {
      const err = normalizeError(error);
      if (err.code === 'CAPTURE_FAILED') throw err;
      // OCR 不可用/失败也视为“未识别到有效文字”，改由图像分析继续。
      ocrCode = err.code;
    }
    const assessment = assessOcrText(text);
    if (text !== '' && assessment.preferImage) ocrCode = 'OCR_NO_TEXT';
    // 无论文字多少都准备一份压缩截图，供用户选择“图像”方向或自动切换图像搜索时使用。
    let image = null;
    let prepareError = null;
    try {
      image = prepareVisionImage(cropped);
    } catch (error) {
      prepareError = error;
    }
    if (image) {
      pendingImage = { mimeType: image.mimeType, data: image.data };
    } else if (text === '') {
      throw new HelperError('IMAGE_PREPARE_FAILED', '未识别到有效文字，且截图无法用于图像分析：' + (prepareError && prepareError.message ? prepareError.message : '未知错误'));
    }
    if (assessment.preferImage || !image) {
      log('文字量少或无有效文字，准备改用图像搜索',
        'preferImage=' + assessment.preferImage, 'reason=' + assessment.reason,
        'chars=' + assessment.significantChars, 'signals=' + assessment.signals.join(','),
        'code=' + (ocrCode || 'NONE'), 'hasImage=' + Boolean(image),
        'bytes=' + (image ? image.bytes : 0));
    }
    relayToRenderer('selection:event', {
      type: 'selection:result', text, mode: targetMode,
      preferImage: Boolean(assessment.preferImage && image),
      hasImage: Boolean(image),
      imageOnly: Boolean(assessment.preferImage && image),
      ocrFailed: Boolean(ocrCode), ocrMeaningful: assessment.meaningful, lowText: assessment.lowText,
    });
    deferBubbleReveal();
    return { ok: true, chars: Array.from(text).length, preferImage: Boolean(assessment.preferImage && image), hasImage: Boolean(image) };
  } catch (error) {
    const err = normalizeError(error);
    relayToRenderer('selection:event', { type: 'selection:error', code: err.code, message: err.message });
    deferBubbleReveal();
    return { ok: false, code: err.code };
  } finally {
    selecting = false;
    closeOverlay();
  }
}

// ------------------------------ 文件读取 ------------------------------
function toHelperFileError(error) {
  if (error instanceof HelperError) return error;
  if (error instanceof FileError) return new HelperError(error.code, error.message);
  if (error && typeof error.code === 'string' && error.code.indexOf('FILE_') === 0) {
    return new HelperError(error.code, error.message || '读取文件失败，请重试。');
  }
  return new HelperError('FILE_READ_FAILED', '读取文件失败：' + (error && error.message ? String(error.message).slice(0, 160) : '未知错误'));
}

/**
 * 读取用户选中的本地文件并按类型提取文字/图像：
 * 文本/代码/Markdown、.docx、.xlsx、.pdf（前 N 页渲染 OCR）、图片（OCR + 视觉图）。
 * 返回 { text, file, image, preferImage, hasImage, imageOnly, ocrFailed, ocrMeaningful, lowText }。
 */
async function readFileSelection(filePath, tmpDir) {
  const limits = normalizeFileLimits(lastFileLimits);
  const info = classifyFile(filePath);
  if (info.kind === 'legacy') {
    throw new HelperError('FILE_UNSUPPORTED', '暂不支持旧版 Office 文件（.' + info.ext + '），请在 Office 中另存为 .docx / .xlsx 或 PDF 后重试。');
  }
  if (info.kind === 'unsupported') {
    throw new HelperError('FILE_UNSUPPORTED', '不支持读取该文件类型（.' + (info.ext || '无扩展名') + '）。支持文本/代码/Markdown、.docx、.xlsx、.pdf 与常见图片。');
  }
  let stat;
  try {
    stat = await statFile(filePath, limits);
  } catch (error) {
    throw toHelperFileError(error);
  }
  const bytes = stat.size;
  const base = { name: info.name, ext: info.ext, kind: info.kind, bytes };

  if (info.kind === 'text' || info.kind === 'docx' || info.kind === 'xlsx') {
    let raw;
    try {
      if (info.kind === 'text') raw = await readTextFile(filePath, { limits });
      else if (info.kind === 'docx') raw = await readDocx(filePath, { limits });
      else raw = await readXlsx(filePath, { limits });
    } catch (error) {
      throw toHelperFileError(error);
    }
    const truncated = truncateChars(raw, limits.maxTextChars);
    const assessment = assessOcrText(truncated.text);
    return {
      text: truncated.text,
      file: { ...base, chars: truncated.chars, truncated: truncated.truncated, charLimit: truncated.limit },
      image: null,
      preferImage: false,
      hasImage: false,
      imageOnly: false,
      ocrFailed: false,
      ocrMeaningful: isMeaningfulOcrText ? isMeaningfulOcrText(truncated.text) : assessment.meaningful,
      lowText: assessment.lowText,
    };
  }

  if (info.kind === 'pdf') {
    const pdfDir = path.join(tmpDir, 'pdf');
    let pdf;
    try {
      pdf = await readPdfText(filePath, {
        outDir: pdfDir,
        maxPages: limits.maxPdfPages,
        ocrPage: (pagePath) => runOcrFile(pagePath),
      });
    } catch (error) {
      throw toHelperFileError(error);
    }
    const truncated = truncateChars(pdf.text, limits.maxTextChars);
    const file = {
      ...base, chars: truncated.chars, truncated: truncated.truncated, charLimit: truncated.limit,
      pagesRead: pdf.pagesRead, pagesTotal: pdf.pagesTotal,
    };
    // 首页渲染图作为视觉分析素材；文字过少时自动走图像搜索。
    let image = null;
    const first = pdf.pages && pdf.pages[0];
    if (first && first.path) {
      try {
        const pageImage = nativeImage.createFromPath(first.path);
        if (pageImage && !pageImage.isEmpty()) image = prepareVisionImage(pageImage);
      } catch (error) {
        image = null;
        log('PDF 首页图像准备失败', error && error.message ? String(error.message).slice(0, 120) : 'unknown');
      }
    }
    if (truncated.text.trim() === '' && !image) {
      throw new HelperError('FILE_EMPTY', '未能从 PDF 中识别到文字（可能为扫描件且系统 OCR 不可用），请检查文件后重试。');
    }
    const assessment = assessOcrText(truncated.text);
    const preferImage = Boolean(assessment.preferImage && image);
    return {
      text: truncated.text,
      file,
      image,
      preferImage,
      hasImage: Boolean(image),
      imageOnly: preferImage,
      ocrFailed: false,
      ocrMeaningful: assessment.meaningful,
      lowText: assessment.lowText,
    };
  }

  // image
  const imgDir = path.join(tmpDir, 'img');
  let converted;
  try {
    converted = await convertImageToPng(filePath, { outDir: imgDir });
  } catch (error) {
    throw toHelperFileError(error);
  }
  let imageObj = null;
  try {
    imageObj = nativeImage.createFromPath(converted.pngPath);
  } catch {
    imageObj = null;
  }
  if (!imageObj || imageObj.isEmpty()) {
    throw new HelperError('FILE_PARSE_FAILED', '无法解码该图片文件，请换一张图片重试。');
  }
  let text = '';
  let ocrCode = '';
  try {
    text = await recognizeImage(imageObj);
  } catch (error) {
    const err = normalizeError(error);
    if (err.code === 'CAPTURE_FAILED') throw new HelperError('FILE_PARSE_FAILED', '无法读取该图片：' + err.message);
    ocrCode = err.code;
  }
  const assessment = assessOcrText(text);
  if (text !== '' && assessment.preferImage) ocrCode = 'OCR_NO_TEXT';
  let image = null;
  let prepareError = null;
  try {
    image = prepareVisionImage(imageObj);
  } catch (error) {
    prepareError = error;
  }
  if (!image && text.trim() === '') {
    throw new HelperError('FILE_PARSE_FAILED', '无法读取该图片：' + (prepareError && prepareError.message ? String(prepareError.message).slice(0, 120) : '图片无法用于文字识别或图像分析'));
  }
  const truncated = truncateChars(text, limits.maxTextChars);
  const preferImage = Boolean(assessment.preferImage && image);
  return {
    text: truncated.text,
    file: { ...base, chars: truncated.chars, truncated: truncated.truncated, charLimit: truncated.limit },
    image,
    preferImage,
    hasImage: Boolean(image),
    imageOnly: preferImage,
    ocrFailed: Boolean(ocrCode),
    ocrMeaningful: assessment.meaningful,
    lowText: assessment.lowText,
  };
}

const SYSTEM_FILE_DIALOG_OPTIONS = {
  title: '选择要读取的文件',
  buttonLabel: '读取',
  properties: ['openFile'],
  filters: [
    { name: '支持的文件', extensions: FILE_DIALOG_EXTENSIONS },
    { name: '所有文件', extensions: ['*'] },
  ],
};

/** 打开系统文件选择框（作为点击选取浮层不可用时的兜底 / 顶部“改用系统文件框”）。 */
async function openSystemFileDialog() {
  const owner = bubble && !bubble.isDestroyed() && bubble.isVisible() ? bubble : null;
  let picked;
  try {
    picked = owner ? await dialog.showOpenDialog(owner, SYSTEM_FILE_DIALOG_OPTIONS) : await dialog.showOpenDialog(SYSTEM_FILE_DIALOG_OPTIONS);
  } catch (error) {
    throw new HelperError('FILE_READ_FAILED', '无法打开文件选择框：' + (error && error.message ? String(error.message).slice(0, 160) : '未知错误'));
  }
  if (!picked || picked.canceled || !Array.isArray(picked.filePaths) || picked.filePaths.length === 0) return null;
  return picked.filePaths[0];
}

/** 读取指定文件并 relay selection:result；临时目录仅在读取期间存在。 */
async function readAndRelayPickedFile(filePath, inputSource) {
  let tmpDir = null;
  try {
    tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-screen-ask-file-'));
    const result = await readFileSelection(filePath, tmpDir);
    pendingImage = result.image ? { mimeType: result.image.mimeType, data: result.image.data } : null;
    pendingFile = result.file || null;
    log('文件读取完成', 'source=' + inputSource, 'kind=' + result.file.kind, 'bytes=' + result.file.bytes, 'chars=' + result.file.chars,
      'truncated=' + result.file.truncated, 'pages=' + (result.file.pagesRead || 0) + '/' + (result.file.pagesTotal || 0),
      'hasImage=' + result.hasImage);
    relayToRenderer('selection:event', {
      type: 'selection:result',
      source: 'file',
      text: result.text,
      mode: 'file',
      file: result.file,
      preferImage: result.preferImage,
      hasImage: result.hasImage,
      imageOnly: result.imageOnly,
      ocrFailed: result.ocrFailed,
      ocrMeaningful: result.ocrMeaningful,
      lowText: result.lowText,
    });
    deferBubbleReveal();
    return { ok: true, kind: result.file.kind, chars: result.file.chars };
  } catch (error) {
    const err = normalizeError(error);
    relayToRenderer('selection:event', { type: 'selection:error', code: err.code, message: err.message });
    deferBubbleReveal();
    return { ok: false, code: err.code };
  } finally {
    if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** 运行一次性的屏幕坐标解析脚本（点击选文件时，无后台常驻）。 */
function runPointResolver(point) {
  return new Promise((resolve) => {
    let args;
    try {
      args = FilePick.buildResolverArgs(path.join(__dirname, 'point-resolve.ps1'), point);
    } catch {
      resolve({ ok: false, reason: 'resolver-failed', message: FilePick.failureMessage('resolver-failed') });
      return;
    }
    execFile(powershellPath(), args, {
      windowsHide: true,
      timeout: FilePick.RESOLVE_TIMEOUT_MS,
      maxBuffer: 256 * 1024,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error) {
        log('点击位置解析失败', 'timeout=' + Boolean(error.killed), 'msg=' + String(error.message || stderr || '').slice(0, 160));
        resolve({ ok: false, reason: 'resolver-failed', message: FilePick.failureMessage('resolver-failed') });
        return;
      }
      const parsed = FilePick.parseResolverOutput(stdout);
      if (!parsed.ok) log('点击位置未命中文件', 'reason=' + parsed.reason, 'name=' + (parsed.name || ''));
      resolve(parsed);
    });
  });
}

function hideFilePickOverlay() {
  if (filePickOverlay && !filePickOverlay.isDestroyed()) {
    try { filePickOverlay.hide(); } catch { /* ignore */ }
  }
}

function closeFilePickOverlay() {
  const win = filePickOverlay;
  filePickOverlay = null;
  filePickInit = null;
  const pending = filePickPending;
  filePickPending = null;
  if (pending) {
    try { pending({ action: 'cancel' }); } catch { /* ignore */ }
  }
  if (win && !win.isDestroyed()) {
    try { win.close(); } catch { /* ignore */ }
  }
}

function ensureFilePickOverlay() {
  if (filePickOverlay && !filePickOverlay.isDestroyed()) return Promise.resolve(filePickOverlay);
  return new Promise((resolve, reject) => {
    let settled = false;
    const bounds = FilePick.virtualOverlayBounds(screen.getAllDisplays());
    const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    filePickInit = { bounds, ...FilePick.overlayBarLayout(bounds, cursorDisplay) };
    const win = new BrowserWindow({
      ...bounds,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      focusable: true,
      show: false,
      title: '点击选取文件',
      webPreferences: {
        preload: path.join(__dirname, 'filepick-preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });
    filePickOverlay = win;
    try { win.setAlwaysOnTop(true, 'screen-saver'); } catch { /* ignore */ }
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
    const fail = (error) => {
      if (settled) return;
      settled = true;
      if (filePickOverlay === win) filePickOverlay = null;
      if (!win.isDestroyed()) { try { win.close(); } catch { /* ignore */ } }
      reject(error instanceof Error ? error : new Error('file pick overlay failed'));
    };
    win.on('closed', () => {
      if (filePickOverlay === win) { filePickOverlay = null; filePickInit = null; }
      const pending = filePickPending;
      if (pending) {
        filePickPending = null;
        try { pending({ action: 'cancel' }); } catch { /* ignore */ }
      }
      if (!settled) { settled = true; reject(new Error('file pick overlay closed')); }
    });
    win.loadURL(pathToFileURL(path.join(__dirname, 'filepick.html')).href).then(() => {
      if (win.isDestroyed()) { fail(new Error('file pick overlay destroyed')); return; }
      if (settled) return;
      settled = true;
      try { win.setBounds(bounds); win.show(); win.focus(); } catch { /* ignore */ }
      resolve(win);
    }).catch(fail);
  });
}

async function showFilePickOverlay(hintMessage) {
  const win = await ensureFilePickOverlay();
  if (!win || win.isDestroyed()) throw new Error('file pick overlay unavailable');
  const bounds = FilePick.virtualOverlayBounds(screen.getAllDisplays());
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  filePickInit = { bounds, ...FilePick.overlayBarLayout(bounds, cursorDisplay) };
  try { win.setBounds(bounds); } catch { /* ignore */ }
  try { win.webContents.send('filepick:reset'); } catch { /* ignore */ }
  win.show();
  win.focus();
  if (hintMessage) {
    try { win.webContents.send('filepick:hint', { message: hintMessage }); } catch { /* ignore */ }
  }
  return win;
}

function waitFilePickAction() {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (!filePickPending) return;
      filePickPending = null;
      hideFilePickOverlay();
      resolve({ action: 'timeout' });
    }, FilePick.PICK_SESSION_TIMEOUT_MS);
    filePickPending = (payload) => {
      clearTimeout(timer);
      resolve(payload);
    };
  });
}

/** 进入点击选取循环；返回 {kind:'file', path,...}、{kind:'fallback'} 或 {kind:'cancel'}。 */
async function pickFileByPointing() {
  let hint = '';
  for (;;) {
    await showFilePickOverlay(hint);
    hint = '';
    const action = await waitFilePickAction();
    if (!action) return { kind: 'cancel' };
    if (action.action === 'cancel' || action.action === 'timeout') return { kind: 'cancel' };
    if (action.action === 'fallback') return { kind: 'fallback' };
    await sleep(120); // 等浮层隐藏后，再读取光标下的窗口
    if (!action.point) {
      hint = FilePick.failureMessage('resolver-failed');
      continue;
    }
    const resolved = await runPointResolver(action.point);
    if (resolved.ok) return { kind: 'file', path: resolved.path, source: resolved.source, name: resolved.name };
    hint = resolved.message || FilePick.failureMessage(resolved.reason);
  }
}

/**
 * 文件模式（v0.3.0）：
 * - 先在桌面 / 资源管理器上显示轻遮罩浮层，用户点击文件后一次性解析真实路径并读取；
 * - 无效位置提示后继续选取；右键 / Esc / 取消按钮退出；顶部可切回系统文件框兜底；
 * - 读取结果与旧流程一致，成功后 relayer selection:result 并自动触发解答；临时目录用后即删。
 */
async function startFileSelection() {
  if (selecting) return { ok: false, busy: true };
  selecting = true;
  clearPendingReveal();
  pendingImage = null;
  pendingFile = null;
  try {
    if (bubble && !bubble.isDestroyed()) {
      bubble.hide();
      await sleep(160); // 等浮窗从合成画面消失
    }
    let choice;
    try {
      choice = await pickFileByPointing();
    } catch (error) {
      log('点击选取浮层不可用，改用系统文件框', error && error.message ? String(error.message).slice(0, 160) : String(error));
      choice = { kind: 'fallback' };
    }
    closeFilePickOverlay();
    if (choice.kind === 'cancel') {
      showBubble();
      relayToRenderer('selection:event', { type: 'selection:cancel' });
      return { ok: false, canceled: true };
    }
    if (choice.kind === 'fallback') {
      showBubble();
      const pickedPath = await openSystemFileDialog();
      if (!pickedPath) {
        showBubble();
        relayToRenderer('selection:event', { type: 'selection:cancel' });
        return { ok: false, canceled: true };
      }
      return await readAndRelayPickedFile(pickedPath, 'dialog');
    }
    return await readAndRelayPickedFile(choice.path, choice.source || 'click');
  } catch (error) {
    const err = normalizeError(error);
    relayToRenderer('selection:event', { type: 'selection:error', code: err.code, message: err.message });
    deferBubbleReveal();
    return { ok: false, code: err.code };
  } finally {
    closeFilePickOverlay();
    selecting = false;
  }
}

// Windows OCR 会在汉字之间插入空格；清理后便于显示与组成搜索问句。
function cleanOcrLine(raw) {
  let s = String(raw || '')
    .replace(/[\u00a0\u3000]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return '';
  s = s.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1');
  s = s.replace(/([\u3400-\u9fff])\s+(?=[，。！？；：、（）【】《》「」『』“”‘’…—])/g, '$1');
  s = s.replace(/([，。！？；：、（）【】《》「」『』“”‘’…—])\s+(?=[\u3400-\u9fff])/g, '$1');
  return s;
}

// ------------------------------ 本地 OCR ------------------------------
function powershellPath() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const candidate = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(candidate) ? candidate : 'powershell.exe';
}

function runOcrFile(filePath) {
  return new Promise((resolve, reject) => {
    const script = path.join(__dirname, 'ocr.ps1');
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Path', filePath, '-Language', OCR_LANGUAGE];
    execFile(powershellPath(), args, { windowsHide: true, timeout: OCR_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error) {
        const msg = error.killed ? '本地 OCR 超时。' : ('本地 OCR 执行失败：' + String(error.message || stderr || '').slice(0, 160));
        reject(new HelperError('OCR_FAILED', msg));
        return;
      }
      let parsed = null;
      try {
        const text = String(stdout || '').replace(/^\uFEFF/, '').trim();
        const start = text.indexOf('{');
        const end = text.lastIndexOf('}');
        if (start >= 0 && end > start) parsed = JSON.parse(text.slice(start, end + 1));
      } catch { parsed = null; }
      if (!parsed || typeof parsed !== 'object') {
        reject(new HelperError('OCR_FAILED', '本地 OCR 返回了无法解析的结果。'));
        return;
      }
      if (parsed.ok !== true) {
        const code = parsed.code || 'OCR_FAILED';
        if (code === 'LANGUAGE_UNAVAILABLE') {
          reject(new HelperError('OCR_LANGUAGE_UNAVAILABLE', '系统缺少中文 OCR 语言包（zh-Hans-CN）：' + (parsed.message || '')));
        } else {
          reject(new HelperError('OCR_FAILED', '本地 OCR 失败：' + (parsed.message || '未知错误')));
        }
        return;
      }
      const lines = Array.isArray(parsed.lines) ? parsed.lines.map((l) => String(l)) : [];
      resolve({ lines });
    });
  });
}

async function recognizeWindowsOcr(image) {
  let img = image;
  let { width, height } = img.getSize();
  if (!width || !height) throw new HelperError('CAPTURE_FAILED', '图像为空，无法识别。');
  // 小区域放大以提升小字号识别率；限制总尺寸避免超出 OCR 引擎上限。
  const maxSide = Math.max(width, height);
  let factor = 1;
  if (maxSide < 380) factor = 2.5;
  else if (maxSide < 900) factor = 1.8;
  if (height < 70 && width >= 70) factor = Math.max(factor, 2.2);
  factor = Math.min(factor, 2400 / width, 2400 / height);
  if (factor > 1.05) {
    const nw = Math.max(1, Math.round(width * factor));
    const nh = Math.max(1, Math.round(height * factor));
    try {
      img = img.resize({ width: nw, height: nh, quality: 'good' });
      width = nw; height = nh;
    } catch { /* 放缩失败则按原图识别 */ }
  }
  const MAX_W = 2200;
  const MAX_H = 1800;
  const OVERLAP = 80;
  const tiles = [];
  if (width <= MAX_W && height <= MAX_H) {
    tiles.push({ x: 0, y: 0, width, height });
  } else {
    const xs = [];
    const stepX = MAX_W - OVERLAP;
    for (let x = 0; x < width; x += stepX) {
      const tw = Math.min(MAX_W, width - x);
      xs.push({ x, tw });
      if (x + tw >= width) break;
    }
    const ys = [];
    const stepY = MAX_H - OVERLAP;
    for (let y = 0; y < height; y += stepY) {
      const th = Math.min(MAX_H, height - y);
      ys.push({ y, th });
      if (y + th >= height) break;
    }
    for (const yy of ys) for (const xx of xs) tiles.push({ x: xx.x, y: yy.y, width: xx.tw, height: yy.th });
  }
  const lines = [];
  const recent = [];
  let any = false;
  for (const tile of tiles) {
    let tileImage;
    try {
      tileImage = tiles.length === 1 ? img : img.crop({ x: tile.x, y: tile.y, width: tile.width, height: tile.height });
    } catch { continue; }
    if (!tileImage || tileImage.isEmpty()) continue;
    const tmp = path.join(os.tmpdir(), 'dsh-screen-ask-' + process.pid + '-' + crypto.randomBytes(8).toString('hex') + '.png');
    try {
      await fsp.writeFile(tmp, tileImage.toPNG());
      const result = await runOcrFile(tmp);
      if (result.lines.length > 0) any = true;
      for (const raw of result.lines) {
        const line = cleanOcrLine(raw);
        if (!line) continue;
        if (recent.includes(line)) continue;
        lines.push(line);
        recent.push(line);
        if (recent.length > 10) recent.shift();
      }
    } finally {
      await fsp.rm(tmp, { force: true }).catch(() => {});
    }
  }
  if (!any) throw new HelperError('OCR_NO_TEXT', '未在所选区域识别到文字，请重新框选更清晰的区域。');
  return lines.join('\n');
}

async function recognizeImage(image) {
  let windowsText = '';
  let windowsError = null;
  try {
    windowsText = await recognizeWindowsOcr(image);
  } catch (error) {
    const err = normalizeError(error);
    if (err.code === 'CAPTURE_FAILED') throw err;
    windowsError = err;
  }
  if (HandwritingOcr.needsHandwritingFallback(windowsText, { ocrError: windowsError ? windowsError.code : '' })) {
    try {
      const hw = await HandwritingOcr.recognizeHandwriting(image);
      if (hw && hw.text && isMeaningfulOcrText(hw.text)) {
        log('本地手写识别回退成功', 'lines=' + hw.lines.length, 'chars=' + Array.from(hw.text.replace(/\s+/g, '')).length,
          'conf=' + hw.conf, 'ms=' + hw.totalMs, 'detMs=' + hw.detMs, 'windowsError=' + (windowsError ? windowsError.code : 'NONE'));
        return hw.text;
      }
      log('本地手写识别未得到有效文字', 'lines=' + (hw && hw.lines ? hw.lines.length : 0), 'comps=' + (hw ? hw.comps : 0),
        'ms=' + (hw ? hw.totalMs : 0), 'windowsError=' + (windowsError ? windowsError.code : 'NONE'));
    } catch (error) {
      const err = normalizeError(error);
      log('本地手写识别不可用', 'code=' + err.code, 'message=' + String(err.message).slice(0, 120));
    }
  }
  if (windowsError) throw windowsError;
  if (!windowsText.trim()) throw new HelperError('OCR_NO_TEXT', '未在所选区域识别到文字，请重新框选更清晰的区域。');
  return windowsText;
}

// ------------------------------ IPC ------------------------------
ipcMain.on('bridge:to-host', (_event, message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'ask' && message.image !== undefined) {
    // 只允许“图像分析”请求引用主进程最近一次选取的截图，渲染层不能伪造或注入图像数据。
    const wantsImage = message.image === true;
    delete message.image;
    if (wantsImage && pendingImage) message.image = pendingImage;
  }
  sendToHost(message);
});

ipcMain.handle('app:select', async (_event, mode) => {
  if (mode === 'file') return startFileSelection();
  return startSelection(mode);
});

ipcMain.handle('app:pick-file', async () => {
  return startFileSelection();
});

ipcMain.handle('filepick:init', () => filePickInit || null);

ipcMain.on('filepick:click', () => {
  const pending = filePickPending;
  if (!pending) return;
  filePickPending = null;
  let point = null;
  try { point = FilePick.toPhysicalPoint(screen); } catch { point = null; }
  hideFilePickOverlay();
  pending({ action: 'click', point });
});

ipcMain.on('filepick:cancel', () => {
  const pending = filePickPending;
  if (!pending) return;
  filePickPending = null;
  hideFilePickOverlay();
  pending({ action: 'cancel' });
});

ipcMain.on('filepick:fallback', () => {
  const pending = filePickPending;
  if (!pending) return;
  filePickPending = null;
  hideFilePickOverlay();
  pending({ action: 'fallback' });
});

ipcMain.on('app:resize', (event, height) => {
  resizeBubble(height);
  event.returnValue = true;
});

ipcMain.on('app:set-window-mode', (event, idle) => {
  setBubbleWindowMode(idle === true);
  event.returnValue = true;
});

ipcMain.on('app:ui-ready', () => {
  revealBubbleWhenReady();
});

ipcMain.handle('app:reader-open', (_event, options) => openReaderWindow(options || {}));

ipcMain.handle('app:reader-close', () => closeReaderWindow());

ipcMain.handle('app:reader-fill', (_event, fill) => {
  if (!bubble || bubble.isDestroyed() || !reader) return { ok: false };
  const nextFill = fill === true;
  if (nextFill && !reader.fill) reader.comfortBounds = fitReaderBounds(bubble.getBounds());
  reader.fill = nextFill;
  const bounds = applyReaderBounds(reader.fill);
  relayToRenderer('reader:event', { type: 'reader:fill', fill: reader.fill, bounds });
  return { ok: true, fill: reader.fill, bounds };
});

ipcMain.on('app:idle-drag-start', () => {
  beginIdleDrag();
});

ipcMain.on('app:idle-drag-end', (event) => {
  event.returnValue = endIdleDrag();
});

ipcMain.handle('app:copy', (_event, text) => {
  try { clipboard.writeText(String(text ?? '')); return { ok: true }; } catch { return { ok: false }; }
});

ipcMain.handle('app:open-external', async (_event, url) => {
  const value = String(url || '');
  let parsed;
  try { parsed = new URL(value); } catch { return { ok: false }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false };
  try { await shell.openExternal(parsed.href); return { ok: true }; } catch { return { ok: false }; }
});

ipcMain.handle('overlay:data', () => pendingOverlay);

ipcMain.on('overlay:confirm', (_event, rect) => {
  if (!overlayResolve) return;
  const resolveFn = overlayResolve;
  overlayResolve = null;
  if (!rect || typeof rect !== 'object') { resolveFn(null); return; }
  const x = Number(rect.x), y = Number(rect.y), width = Number(rect.width), height = Number(rect.height);
  if (![x, y, width, height].every(Number.isFinite) || width < 2 || height < 2) { resolveFn(null); return; }
  resolveFn({ x, y, width, height });
});

ipcMain.on('overlay:cancel', () => {
  if (!overlayResolve) return;
  const resolveFn = overlayResolve;
  overlayResolve = null;
  resolveFn(null);
});

// ------------------------------ 生命周期 ------------------------------
app.whenReady().then(() => {
  log('app ready，创建浮窗');
  screen.on('display-removed', () => { positionIfOffscreen(); });
  screen.on('display-metrics-changed', () => { positionIfOffscreen(); });
  createBubble();
}).catch((error) => { log('whenReady 失败', error && error.stack ? error.stack : String(error)); });

function positionIfOffscreen() {
  if (!bubble || bubble.isDestroyed()) return;
  if (reader) return; // 阅读器位置由自身逻辑处理
  const b = bubble.getBounds();
  const width = windowMode === 'idle' ? IDLE_WIDTH : BUBBLE_WIDTH;
  const height = windowMode === 'idle' ? IDLE_HEIGHT : b.height;
  const displays = screen.getAllDisplays();
  const visible = displays.some((d) => {
    const a = d.workArea;
    return b.x + b.width > a.x && b.x < a.x + a.width && b.y + b.height > a.y && b.y < a.y + a.height;
  });
  if (!visible) {
    const pos = positionBubble(screen.getPrimaryDisplay(), width, height);
    bubble.setBounds({ x: pos.x, y: pos.y, width, height });
  }
}

app.on('window-all-closed', () => { /* 保持助手进程存活，等待宿主 */ });
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => {
  try { globalShortcut.unregisterAll(); } catch { /* ignore */ }
});
app.on('activate', () => { if (!bubble || bubble.isDestroyed()) createBubble(); });
process.on('uncaughtException', (error) => { log('uncaughtException', error && error.stack ? error.stack : String(error)); });
process.on('unhandledRejection', (error) => { log('unhandledRejection', error && error.stack ? error.stack : String(error)); });
