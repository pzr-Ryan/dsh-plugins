'use strict';
/**
 * 点击选取文件：纯函数工具（主进程与 node:test 共用）。
 * - 解析 point-resolve.ps1 的单行 JSON 输出并校验
 * - 生成 PowerShell 参数、物理坐标换算、多显示器浮层范围
 * - 无效位置提示文案
 */

const RESOLVE_TIMEOUT_MS = 8000;
const PICK_SESSION_TIMEOUT_MS = 120000;
const HINT_MESSAGES = {
  blank: '这个位置没有可读取的文件，请重新点击，或改用系统文件框。',
  folder: '选中的是文件夹，请点击一个文件，或改用系统文件框。',
  shortcut: '快捷方式和可执行文件暂不支持读取，请点击实际文件，或改用系统文件框。',
  virtual: '这是系统图标或虚拟位置，不是实际文件，请点击一个文档，或改用系统文件框。',
  ambiguous: '找到多个同名项目，无法确定要读取哪一个，请改用系统文件框。',
  'not-file': '请点击桌面或资源管理器中的文件，或改用系统文件框。',
  'resolver-failed': '无法识别点击位置的文件，请重试或改用系统文件框。',
};
const FAILURE_REASONS = new Set(Object.keys(HINT_MESSAGES));

function failureMessage(reason) {
  return HINT_MESSAGES[reason] || HINT_MESSAGES['resolver-failed'];
}

function sanitizeHint(message, reason) {
  const fallback = failureMessage(reason);
  if (typeof message !== 'string') return fallback;
  const text = message.replace(/\s+/g, ' ').trim();
  if (!text) return fallback;
  return Array.from(text).slice(0, 160).join('');
}

/**
 * 解析 point-resolve.ps1 的 stdout：单行 JSON（允许 BOM/前后空白）。
 * 返回统一结构：{ ok:true, path, name, source } 或 { ok:false, reason, message, name? }。
 */
function parseResolverOutput(stdout) {
  const raw = String(stdout == null ? '' : stdout).replace(/^\uFEFF/, '').trim();
  if (!raw) return { ok: false, reason: 'resolver-failed', message: failureMessage('resolver-failed') };
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return { ok: false, reason: 'resolver-failed', message: failureMessage('resolver-failed') };
  let obj;
  try { obj = JSON.parse(raw.slice(start, end + 1)); } catch {
    return { ok: false, reason: 'resolver-failed', message: failureMessage('resolver-failed') };
  }
  if (!obj || typeof obj !== 'object') return { ok: false, reason: 'resolver-failed', message: failureMessage('resolver-failed') };
  if (obj.ok === true) {
    const filePath = typeof obj.path === 'string' ? obj.path.trim() : '';
    if (!filePath || filePath.length > 4096 || filePath.includes('\0') || filePath.startsWith('::')) {
      return { ok: false, reason: 'resolver-failed', message: failureMessage('resolver-failed') };
    }
    const source = obj.source === 'desktop' ? 'desktop' : (obj.source === 'explorer' ? 'explorer' : 'explorer');
    const name = typeof obj.name === 'string' && obj.name.trim() ? Array.from(obj.name.trim()).slice(0, 200).join('') : filePath.split(/[\\/]/).pop();
    return { ok: true, path: filePath, name, source };
  }
  const reason = typeof obj.reason === 'string' && FAILURE_REASONS.has(obj.reason) ? obj.reason : 'resolver-failed';
  const out = { ok: false, reason, message: sanitizeHint(obj.message, reason) };
  if (typeof obj.name === 'string' && obj.name.trim()) out.name = Array.from(obj.name.trim()).slice(0, 200).join('');
  return out;
}

function buildResolverArgs(scriptPath, point) {
  if (!point || typeof point !== 'object') throw new TypeError('point must be an object');
  const x = Math.round(Number(point && point.x));
  const y = Math.round(Number(point && point.y));
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError('point must contain finite x/y');
  return ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', String(scriptPath), '-X', String(x), '-Y', String(y)];
}

/**
 * 把 Electron screen 的 DIP 光标点换算为物理屏幕坐标（point-resolve.ps1 使用物理像素）。
 * 优先使用 screen.dipToScreenPoint；不可用时按最近显示器 scaleFactor 换算。
 */
function toPhysicalPoint(screenApi, dipPoint) {
  let dip = dipPoint;
  if (!dip && screenApi && typeof screenApi.getCursorScreenPoint === 'function') dip = screenApi.getCursorScreenPoint();
  if (!dip || !Number.isFinite(Number(dip.x)) || !Number.isFinite(Number(dip.y))) throw new TypeError('invalid cursor point');
  if (screenApi && typeof screenApi.dipToScreenPoint === 'function') {
    const phys = screenApi.dipToScreenPoint({ x: Number(dip.x), y: Number(dip.y) });
    if (phys && Number.isFinite(Number(phys.x)) && Number.isFinite(Number(phys.y))) {
      return { x: Math.round(Number(phys.x)), y: Math.round(Number(phys.y)) };
    }
  }
  const display = screenApi && typeof screenApi.getDisplayNearestPoint === 'function'
    ? screenApi.getDisplayNearestPoint({ x: Number(dip.x), y: Number(dip.y) }) : null;
  const scale = display && Number(display.scaleFactor) > 0 ? Number(display.scaleFactor) : 1;
  return { x: Math.round(Number(dip.x) * scale), y: Math.round(Number(dip.y) * scale) };
}

/** 所有显示器的并集（DIP），用于全屏点击浮层。 */
function virtualOverlayBounds(displays) {
  const list = Array.isArray(displays) ? displays.filter((d) => d && d.bounds && Number.isFinite(d.bounds.x) && Number.isFinite(d.bounds.y) && Number.isFinite(d.bounds.width) && Number.isFinite(d.bounds.height)) : [];
  if (list.length === 0) return { x: 0, y: 0, width: 1, height: 1 };
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const d of list) {
    const b = d.bounds;
    left = Math.min(left, b.x); top = Math.min(top, b.y);
    right = Math.max(right, b.x + b.width); bottom = Math.max(bottom, b.y + b.height);
  }
  return { x: Math.round(left), y: Math.round(top), width: Math.max(1, Math.round(right - left)), height: Math.max(1, Math.round(bottom - top)) };
}

/** 顶部提示条位置（相对浮层窗口）：放在当前光标所在显示器的顶部居中。 */
function overlayBarLayout(overlayBounds, display) {
  const ob = overlayBounds || { x: 0, y: 0, width: 1, height: 1 };
  const db = display && display.bounds ? display.bounds : { x: 0, y: 0, width: 1440, height: 960 };
  const width = Math.max(280, Math.min(1000, db.width - 24));
  return {
    x: Math.round(db.x + db.width / 2 - ob.x),
    y: Math.round(Math.max(10, db.y + 14 - ob.y)),
    maxWidth: width,
  };
}

module.exports = {
  RESOLVE_TIMEOUT_MS, PICK_SESSION_TIMEOUT_MS, HINT_MESSAGES,
  failureMessage, sanitizeHint, parseResolverOutput, buildResolverArgs,
  toPhysicalPoint, virtualOverlayBounds, overlayBarLayout,
};
