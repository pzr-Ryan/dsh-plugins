'use strict';
/**
 * 大屏阅读纯逻辑（UMD）：Electron 渲染进程（window.ReaderModel）与 Node 单测（require）共用。
 * 不依赖 DOM / Electron / 网络，不读写文件，不产生任何费用。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReaderModel = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const READER_FONT_MIN = 13;
  const READER_FONT_MAX = 24;
  const READER_FONT_DEFAULT = 16;
  const READER_PAD = 16;
  const READER_MIN_WIDTH = 760;
  const READER_MIN_HEIGHT = 540;
  const READER_MAX_WIDTH = 1280;
  const READER_MAX_HEIGHT = 960;
  const READER_WIDTH_RATIO = 0.72;
  const READER_HEIGHT_RATIO = 0.84;
  const READER_MAX_CHARS = 6000;
  const READER_INITIAL_CHARS = 3000;

  /** 字号夹取到 13–24（非法值回落 16）。 */
  function clampReaderFont(value) {
    if (value === null || value === undefined || value === '' || typeof value === 'boolean') return READER_FONT_DEFAULT;
    const n = Number(value);
    if (!Number.isFinite(n)) return READER_FONT_DEFAULT;
    return Math.max(READER_FONT_MIN, Math.min(READER_FONT_MAX, Math.round(n)));
  }

  function normalizeWorkArea(workArea) {
    const a = workArea && typeof workArea === 'object' ? workArea : {};
    const x = Number.isFinite(Number(a.x)) ? Math.round(Number(a.x)) : 0;
    const y = Number.isFinite(Number(a.y)) ? Math.round(Number(a.y)) : 0;
    const width = Number.isFinite(Number(a.width)) && Number(a.width) > 0 ? Math.round(Number(a.width)) : 1280;
    const height = Number.isFinite(Number(a.height)) && Number(a.height) > 0 ? Math.round(Number(a.height)) : 800;
    return { x, y, width, height };
  }

  /**
   * 计算大屏阅读窗口位置：
   * - fill：占满 workArea；
   * - 默认舒适尺寸：约宽 72%、高 84%，最小 760x540、最大 1280x960，右下留 pad（默认 16px）；
   *   屏幕比最小值还小时收缩到 workArea - 2*pad，避免超出屏幕。
   */
  function computeReaderBounds(workArea, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const area = normalizeWorkArea(workArea);
    if (opts.fill === true) return { x: area.x, y: area.y, width: area.width, height: area.height };
    const pad = Number.isFinite(Number(opts.pad)) && Number(opts.pad) >= 0 ? Math.round(Number(opts.pad)) : READER_PAD;
    const availWidth = Math.max(1, area.width - pad * 2);
    const availHeight = Math.max(1, area.height - pad * 2);
    let width = Math.round(area.width * READER_WIDTH_RATIO);
    let height = Math.round(area.height * READER_HEIGHT_RATIO);
    width = Math.max(READER_MIN_WIDTH, Math.min(READER_MAX_WIDTH, width));
    height = Math.max(READER_MIN_HEIGHT, Math.min(READER_MAX_HEIGHT, height));
    width = Math.max(1, Math.min(width, availWidth));
    height = Math.max(1, Math.min(height, availHeight));
    const x = Math.round(area.x + area.width - pad - width);
    const y = Math.round(area.y + area.height - pad - height);
    return { x, y, width, height };
  }

  function charLength(text) { return Array.from(String(text)).length; }

  function normalizeLimit(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.max(1, Math.floor(n));
  }

  function headingMatch(line) {
    const m = /^(#{1,4})\s+(.*)$/.exec(line);
    if (!m) return null;
    return { level: m[1].length, title: m[2].replace(/\s+#+\s*$/, '').trim() };
  }

  /** 更新代码围栏状态：返回当前未闭合的围栏字符（'`' 或 '~'），关闭时返回 ''。 */
  function updateFence(line, openChar) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (!m) return openChar;
    const marker = m[1];
    const ch = marker[0];
    const rest = line.trim().slice(marker.length);
    if (!openChar) return ch;
    if (ch === openChar && rest === '') return '';
    return openChar;
  }

  /** 行首的展示公式起始（$$、\[、\( 或 \begin{env}）；用于避免大屏分块切断公式。 */
  function mathBlockInfo(line) {
    const trimmed = String(line || '').replace(/^\s+/, '');
    if (trimmed.startsWith('$$')) return { kind: '$$', text: trimmed.slice(2) };
    if (trimmed.startsWith('\\[')) return { kind: '\\[', text: trimmed.slice(2) };
    if (trimmed.startsWith('\\(')) return { kind: '\\(', text: trimmed.slice(2) };
    const m = /^\\begin\{([A-Za-z*]+)\}/.exec(trimmed);
    if (m) return { kind: 'env:' + m[1], text: trimmed.slice(m[0].length) };
    return null;
  }
  function isMathStartLine(line) { return mathBlockInfo(line) !== null; }
  function mathCloseToken(kind) {
    if (kind === '$$') return '$$';
    if (kind === '\\[') return '\\]';
    if (kind === '\\(') return '\\)';
    if (kind.indexOf('env:') === 0) return '\\end{' + kind.slice(4) + '}';
    return '';
  }
  /** 更新展示公式块状态：返回未闭合的块标记（如 $$、\[、env:aligned），关闭时返回 ''。 */
  function updateMathBlock(line, state) {
    const text = String(line || '');
    if (state) {
      const close = mathCloseToken(state);
      return close && text.includes(close) ? '' : state;
    }
    const info = mathBlockInfo(text);
    if (!info) return '';
    const close = mathCloseToken(info.kind);
    return close && info.text.includes(close) ? '' : info.kind;
  }

  function splitSections(markdown) {
    const lines = markdown.split('\n');
    const sections = [];
    let fence = '';
    let math = '';
    let current = { start: 0, title: null, level: 0 };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const wasInFence = fence !== '';
      const nextFence = updateFence(line, fence);
      const wasInMath = math !== '';
      const nextMath = updateMathBlock(line, math);
      fence = nextFence;
      math = nextMath;
      if (wasInFence || nextFence !== '' || wasInMath || nextMath !== '') continue;
      const h = headingMatch(line);
      if (!h) continue;
      if (i > current.start || current.title !== null) sections.push({ start: current.start, end: i, title: current.title, level: current.level });
      current = { start: i, title: h.title, level: h.level };
    }
    sections.push({ start: current.start, end: lines.length, title: current.title, level: current.level });
    return { lines, sections };
  }

  function sliceLines(lines, start, end) {
    if (end <= start) return '';
    const body = lines.slice(start, end).join('\n');
    return end < lines.length ? body + '\n' : body;
  }

  /** 把超长小节拆成若干块：优先空行、其次换行；代码围栏内绝不切分。 */
  function splitLongSection(text, maxChars) {
    if (text === '') return [];
    if (charLength(text) <= maxChars) return [text];
    const raw = text.match(/[^\n]*\n|[^\n]+$/g) || [text];
    const units = [];
    let fence = '';
    let math = '';
    for (const rawLine of raw) {
      const hasNewline = rawLine.endsWith('\n');
      const line = hasNewline ? rawLine.slice(0, -1) : rawLine;
      const wasInFence = fence !== '';
      const nextFence = updateFence(line, fence);
      const isFenceLine = /^\s*(`{3,}|~{3,})/.test(line);
      const inFenceRegion = wasInFence || nextFence !== '' || isFenceLine;
      const wasInMath = math !== '';
      const nextMath = updateMathBlock(line, math);
      const inMathRegion = wasInMath || nextMath !== '' || isMathStartLine(line);
      if (inFenceRegion || inMathRegion) {
        // 围栏行与围栏内代码整行保留，避免在代码块中间切开。
        units.push({ text: rawLine, fenceAfter: nextFence !== '' || nextMath !== '' });
      } else {
        const content = hasNewline ? rawLine.slice(0, -1) : rawLine;
        const cps = Array.from(content);
        if (cps.length <= maxChars) {
          units.push({ text: rawLine, fenceAfter: false });
        } else {
          for (let off = 0; off < cps.length; off += maxChars) {
            const piece = cps.slice(off, off + maxChars).join('');
            const isLast = off + maxChars >= cps.length;
            units.push({ text: piece + (isLast && hasNewline ? '\n' : ''), fenceAfter: false });
          }
        }
      }
      fence = nextFence;
      math = nextMath;
    }
    const pieces = [];
    let start = 0;
    const n = units.length;
    while (start < n) {
      let len = 0;
      let lastAllowed = -1;
      let lastBlank = -1;
      let cut = -1;
      let i = start;
      for (; i < n; i++) {
        const u = units[i];
        const nextLen = len + charLength(u.text);
        if (nextLen > maxChars) {
          if (lastBlank > start) { cut = lastBlank; break; }
          if (lastAllowed > start) { cut = lastAllowed; break; }
          // 预算内没有合法边界：只可能是超长代码围栏（不可切），继续消费到围栏结束后再切。
          len = nextLen;
          i += 1;
          while (i < n && units[i - 1].fenceAfter) { len += charLength(units[i].text); i += 1; }
          cut = i;
          break;
        }
        len = nextLen;
        if (!u.fenceAfter) {
          lastAllowed = i + 1;
          if (u.text.trim() === '') lastBlank = i + 1;
        }
        if (i === n - 1) cut = n;
      }
      if (cut === -1) cut = n;
      if (cut <= start) cut = Math.min(n, start + 1);
      pieces.push(units.slice(start, cut).map((u) => u.text).join(''));
      start = cut;
    }
    return pieces;
  }

  /**
   * 把 Markdown 答案切成适合大屏渐进阅读的分块：
   * - 按 #–#### 标题分节（代码围栏内的 # 不当作标题）；
   * - 每块尽量不超过 maxChars，长节优先按空行、其次按换行拆，围栏内不切；
   * - chunks.join('') === 原文（无损覆盖）；
   * - toc: [{ title, level, chunkIndex }]；
   * - initialCount: 累计字数达到 initialChars 所需的起始分块数（至少 1 块）。
   */
  function prepareReaderContent(markdown, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const maxChars = normalizeLimit(opts.maxChars, READER_MAX_CHARS);
    const initialChars = normalizeLimit(opts.initialChars, READER_INITIAL_CHARS);
    const raw = typeof markdown === 'string' ? markdown : String(markdown == null ? '' : markdown);
    if (raw === '') return { chunks: [], toc: [], initialCount: 0 };
    const { lines, sections } = splitSections(raw);
    const chunks = [];
    const toc = [];
    for (const section of sections) {
      const text = sliceLines(lines, section.start, section.end);
      if (text === '') continue;
      const chunkIndex = chunks.length;
      for (const piece of splitLongSection(text, maxChars)) chunks.push(piece);
      if (section.title !== null && section.title !== undefined) {
        toc.push({ title: section.title, level: section.level || 1, chunkIndex });
      }
    }
    let initialCount = 0;
    let acc = 0;
    for (const chunk of chunks) {
      initialCount += 1;
      acc += charLength(chunk);
      if (acc >= initialChars) break;
    }
    if (initialCount === 0 && chunks.length > 0) initialCount = 1;
    return { chunks, toc, initialCount };
  }

  return {
    READER_FONT_MIN, READER_FONT_MAX, READER_FONT_DEFAULT, READER_PAD,
    READER_MIN_WIDTH, READER_MIN_HEIGHT, READER_MAX_WIDTH, READER_MAX_HEIGHT,
    READER_WIDTH_RATIO, READER_HEIGHT_RATIO, READER_MAX_CHARS, READER_INITIAL_CHARS,
    clampReaderFont, computeReaderBounds, prepareReaderContent,
  };
});
