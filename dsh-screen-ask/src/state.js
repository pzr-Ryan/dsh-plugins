/** 浮窗状态持久化：engine / mode / hotkey / direction / readerFontSize。host 是唯一写入方。 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { statePath, ENGINES, ENGINE_OFFICIAL } from './config.js';
import { CHANNEL_ID_PATTERN, resolveChannel } from './channels.js';

export const DIRECTIONS = ['auto', 'text', 'image'];
export const READER_FONT_MIN = 13;
export const READER_FONT_MAX = 24;
export const READER_FONT_DEFAULT = 16;

/** 阅读器字号是否合法：13–24 的整数。 */
export function isValidReaderFont(value) {
  return Number.isInteger(value) && value >= READER_FONT_MIN && value <= READER_FONT_MAX;
}

/** 阅读器字号归一化：合法整数保留，否则回退到默认值。 */
export function normalizeReaderFont(value) {
  return isValidReaderFont(value) ? value : READER_FONT_DEFAULT;
}

export const DEFAULT_STATE = {
  engine: null, // null = 跟随 budget.defaultEngine；也可以是启用中的自定义渠道 id
  mode: 'frame', // 'frame' | 'fullscreen' | 'file'
  hotkey: 'Control+Alt+S',
  direction: 'auto', // 'auto' 综合（自动判断文字/图像）| 'text' 文字 | 'image' 图像
  readerFontSize: READER_FONT_DEFAULT, // 大屏阅读字号 13–24（默认 16）
};

export function normalizeState(raw) {
  const s = { ...DEFAULT_STATE };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    // 自定义渠道 id 在这里只做格式校验；是否仍启用/存在由读取配置时的 resolveEngine 判定。
    if (raw.engine === null || ENGINES.includes(raw.engine) || (typeof raw.engine === 'string' && CHANNEL_ID_PATTERN.test(raw.engine))) s.engine = raw.engine;
    if (raw.mode === 'frame' || raw.mode === 'fullscreen' || raw.mode === 'file') s.mode = raw.mode;
    if (typeof raw.hotkey === 'string' && raw.hotkey.trim() !== '' && raw.hotkey.length <= 80) s.hotkey = raw.hotkey.trim();
    if (DIRECTIONS.includes(raw.direction)) s.direction = raw.direction;
    if (isValidReaderFont(raw.readerFontSize)) s.readerFontSize = raw.readerFontSize;
  }
  return s;
}

export function readState(path = statePath()) {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    return normalizeState(raw);
  } catch {
    return normalizeState(null);
  }
}

export function writeState(state, path = statePath()) {
  const normalized = normalizeState(state);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
  return normalized;
}

/** 当前生效渠道：state.engine 优先，否则跟随后台 defaultEngine，最后回退 official；只认启用渠道。 */
export function resolveEngine(state, config) {
  return resolveChannel(config, state).id;
}

/** Electron accelerator → 展示文本（Control+Alt+S → Ctrl+Alt+S）。 */
export function displayHotkey(accelerator) {
  const parts = String(accelerator || DEFAULT_STATE.hotkey).split('+').map((p) => p.trim()).filter(Boolean);
  const display = parts.map((p) => {
    if (p === 'Control') return 'Ctrl';
    if (p === 'Super' || p === 'Meta') return 'Win';
    if (p === 'CommandOrControl' || p === 'CmdOrCtrl') return process.platform === 'darwin' ? 'Cmd' : 'Ctrl';
    return p;
  });
  return display.join('+');
}

export function createStore(path = statePath()) {
  const state = readState(path);
  return {
    get() { return { ...state }; },
    update(patch) {
      const next = normalizeState({ ...state, ...patch });
      Object.assign(state, next);
      writeState(state, path);
      return { ...state };
    },
  };
}
