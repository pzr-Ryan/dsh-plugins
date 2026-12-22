'use strict';
(function () {
  const api = window.screenAsk;
  const $ = (id) => document.getElementById(id);
  const stage = $('stage');
  const stackEl = $('stack');
  const idleEl = $('idle');
  const idleCatEl = $('idleCat');
  const toastEl = $('toast');
  const menuEl = $('menu');
  const mainEl = $('mainPanel');
  const bubbleEl = $('bubble');
  const catEl = $('cat');
  const modeBtn = $('modeBtn');
  const directionBtn = $('directionBtn');
  const engineBtn = $('engineBtn');
  const hotkeyBtn = $('hotkeyBtn');
  const selectBtn = $('selectBtn');
  const readerEl = $('reader');
  const readerHeadEl = $('readerHead');
  const readerTocEl = $('readerToc');
  const readerScrollEl = $('readerScroll');
  const readerContentEl = $('readerContent');
  const ReaderModel = window.ReaderModel;
  const BubbleLayout = window.BubbleLayout;
  const Formula = window.Formula || {
    findInlineMath: () => null,
    extractDisplayBlock: () => null,
    isDisplayMathStart: () => false,
    latexToReadable: (value) => String(value == null ? '' : value),
  };
  const ReferenceCollapse = window.ReferenceCollapse || {
    splitReferences: () => null,
  };

  const ENGINE_LABEL = { official: 'DeepSeek 官网', harness: 'DeepSeek Harness' };
  const ENGINE_SHORT = { official: 'DeepSeek 官网', harness: 'Harness' };
  const BUILTIN_CHANNELS = [
    { id: 'official', name: 'DeepSeek 官网', protocol: 'anthropic', builtin: true },
    { id: 'harness', name: 'DeepSeek Harness', protocol: 'openai', builtin: true }
  ];
  const MODE_LABEL = { frame: '框选', fullscreen: '全屏', file: '文件' };
  const DIRECTION_LABEL = { auto: '综合', text: '文字', image: '图像' };
  const ERROR_TITLES = {
    BUDGET_EXCEEDED: '本次预估超过预算上限',
    PRICE_MISSING: '当前渠道尚未配置单价',
    CONFIG_INVALID: '预算配置无效',
    OFFICIAL_SEARCH_UNAVAILABLE: 'DeepSeek 官网搜索不可用',
    OFFICIAL_SEARCH_FAILED: 'DeepSeek 官网搜索失败',
    HARNESS_SEARCH_UNAVAILABLE: 'DeepSeek Harness 搜索不可用',
    HARNESS_SEARCH_FAILED: 'DeepSeek Harness 搜索失败',
    CUSTOM_SEARCH_UNAVAILABLE: '自定义搜索不可用',
    CUSTOM_SEARCH_FAILED: '自定义搜索失败',
    EMPTY_TEXT: '没有可用文字',
    IMAGE_MISSING: '没有可用的截图',
    INVALID_TEXT: '识别文字无效',
    IMAGE_INVALID: '图像分析失败',
    FOLLOW_UP_INVALID: '追问内容无效',
    ABORTED: '已停止本次解答'
  };
  const SELECTION_TITLES = {
    OCR_NO_TEXT: '未识别到文字',
    OCR_LANGUAGE_UNAVAILABLE: '系统缺少中文 OCR 语言包',
    OCR_FAILED: '本地文字识别失败',
    CAPTURE_FAILED: '屏幕截取失败',
    HELPER_ERROR: '助手内部错误',
    FILE_NOT_FOUND: '找不到所选文件',
    FILE_PERMISSION_DENIED: '没有读取文件的权限',
    FILE_BUSY: '文件正被其他程序占用',
    FILE_TOO_LARGE: '文件过大',
    FILE_EMPTY: '文件中没有可读取的文字',
    FILE_UNSUPPORTED: '不支持读取该文件',
    FILE_PARSE_FAILED: '文件解析失败',
    FILE_ENCRYPTED: '文件已加密',
    FILE_READ_FAILED: '读取文件失败'
  };

  const state = {
    engine: 'official',
    mode: 'frame',
    direction: 'auto',
    readerFontSize: 16,
    hotkey: 'Control+Alt+S',
    hotkeyDisplay: 'Ctrl+Alt+S',
    configSummary: null,
    configError: null,
    menu: null,
    source: 'screen',
    file: null,
    ocrText: '',
    imageOnly: false,
    preferImage: false,
    hasImage: false,
    textEdited: false,
    answerText: '',
    askedOcrText: '',
    editing: false,
    active: null,
    answer: '',
    sources: [],
    result: null,
    error: null,
    needConfirm: null,
    selectionError: null,
    toast: null,
    toastTimer: 0,
    busySelect: false,
    recording: false,
    idle: false,
    idleTransition: false,
    idleTimeoutSeconds: 60,
    idleAnimationIntervalSeconds: 5,
    // 大屏阅读仅驻留内存：不持久化答案与阅读位置；字号由 state.json 的 readerFontSize 保存。
    reader: {
      open: false,
      fill: false,
      chunks: [],
      toc: [],
      visibleCount: 0,
      preparedAnswer: null,
      streaming: false
    },
    thread: null,
    followUpDraft: '',
    followUpExpanded: {},
    sourcesOpen: {},
    refSourcesOpen: {},
    seq: 0
  };
  let lastConfigErrorShown = '';
  let menuOutsideHandlerAttached = false;
  let idleTimer = 0;
  let idleAnimTimer = 0;
  let idleFrameTimer = 0;
  let idleFrameResetTimer = 0;
  let lastActivityReset = 0;
  let idleDrag = null;
  let suppressIdleClick = false;
  let readerFrame = 0;
  const IDLE_WINDOW_HEIGHT = 220;
  const READER_MAX_CHARS = 6000;
  const READER_INITIAL_CHARS = 3000;
  const FOLLOW_UP_MAX_ROUNDS = 20;
  const FOLLOW_UP_DEFAULT_CHARS = 500;
  const FOLLOW_UP_STATUS_LABEL = { searching: '解答中', done: '已完成', aborted: '已停止', error: '失败', 'need-confirm': '待确认' };
  let followUpComposing = false;
  // 本次 render() 完成后的 main 滚动意图：新追问定位到轮次卡片，或新问题回到顶部；其余渲染保留当前位置。
  let pendingMainScroll = null;

  function activeId() { return state.active ? state.active.id : null; }

  // ------------------------------ 渠道列表（来自 configSummary.channels） ------------------------------
  // 没有渠道配置快照（例如配置损坏或旧宿主）时回退内置官方/Harness。
  function availableChannels() {
    const summary = state.configSummary;
    if (summary && Array.isArray(summary.channels)) {
      const list = summary.channels.filter((ch) => ch && typeof ch.id === 'string' && ch.id && ch.enabled !== false);
      if (list.length) return list;
    }
    return BUILTIN_CHANNELS.slice();
  }
  function findAvailableChannel(id) {
    return availableChannels().find((ch) => ch.id === id) || null;
  }
  function channelNameOf(id, fallbackName) {
    if (typeof fallbackName === 'string' && fallbackName.trim()) return fallbackName;
    if (!id) return ENGINE_LABEL.official;
    const visible = availableChannels().find((ch) => ch.id === id);
    if (visible && visible.name) return visible.name;
    if (ENGINE_LABEL[id]) return ENGINE_LABEL[id];
    const summary = state.configSummary;
    if (summary && Array.isArray(summary.channels)) {
      const hidden = summary.channels.find((ch) => ch && ch.id === id);
      if (hidden && hidden.name) return hidden.name;
    }
    return id;
  }
  function channelShortOf(id, fallbackName) {
    if (typeof fallbackName === 'string' && fallbackName.trim()) return fallbackName;
    if (ENGINE_SHORT[id]) return ENGINE_SHORT[id];
    return channelNameOf(id);
  }
  function otherChannels(currentId) {
    return availableChannels().filter((ch) => ch.id !== currentId);
  }

  // ------------------------------ 基础工具 ------------------------------
  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function button(label, className, onClick, title) {
    const b = make('button', className, label);
    b.type = 'button';
    if (title) b.title = title;
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function money(value, currency) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '未知';
    const n = Number(value);
    const cur = String(currency || '').toUpperCase();
    const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' || cur === 'CNH' ? '¥' : (cur ? cur + ' ' : ''));
    const digits = Math.abs(n) < 1 ? 4 : 2;
    return sym + n.toFixed(digits);
  }
  function displayFromAccel(accel) {
    return String(accel || '').split('+').map((part) => {
      const p = part.trim();
      if (p === 'Control') return 'Ctrl';
      if (p === 'Super' || p === 'Meta') return 'Win';
      return p;
    }).join('+');
  }
  // 同步测量并立即调整窗口高度：框选/OCR 期间窗口隐藏时 rAF 会暂停，不能把 resize 推迟到下一帧。
  function resizeNow() {
    try {
      if (state.idle || state.idleTransition || state.reader.open) return;
      // 每次从不受限的原始高度重新测量，避免和 ResizeObserver 反复触发。
      mainEl.style.maxHeight = '';
      // 用 offsetHeight 量未受 CSS transform 影响的布局高度：待机唤醒时 #stack 会有 scale(0.55→1) 过渡，
      // getBoundingClientRect() 在该过渡期间返回缩放过的高度，会把窗口设得过矮并裁切卡片顶部。
      let stackHeight = stackEl.offsetHeight;
      const mainVisible = !mainEl.classList.contains('hidden');
      if (BubbleLayout) {
        const cap = BubbleLayout.mainMaxHeightFor({
          stackHeight,
          mainHeight: mainVisible ? mainEl.offsetHeight : 0,
          mainVisible,
        });
        if (cap !== null) {
          mainEl.style.maxHeight = cap + 'px';
          stackHeight = stackEl.offsetHeight;
        }
      }
      const h = BubbleLayout ? BubbleLayout.windowHeightFor(stackHeight) : Math.ceil(stackHeight) + 16;
      if (h > 0) api.resize(h);
    } catch (e) { /* ignore */ }
  }
  // 结果已在隐藏状态下渲染并同步 resize，通知主进程可以显示窗口（避免先按旧高度闪一下）。
  function notifySelectionReady() {
    if (typeof api.uiReady !== 'function') return;
    try { api.uiReady('selection'); } catch (e) { /* ignore */ }
  }
  function showToast(kind, message) {
    if (state.idle || state.idleTransition) wakeIdle(true);
    state.toast = { kind: kind || 'ok', message: String(message || '') };
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
      state.toast = null;
      state.toastTimer = 0;
      render();
    }, 3800);
    render();
  }

  // ------------------------------ 待机泡泡 ------------------------------
  function canEnterIdle() {
    return !state.idle && !state.idleTransition && !state.recording && !state.menu && !state.active &&
      !state.result && !state.error && !state.needConfirm && !state.selectionError &&
      !state.busySelect && !state.editing && !state.toast && !state.reader.open;
  }
  function clearIdleTimer() {
    if (idleTimer) { window.clearTimeout(idleTimer); idleTimer = 0; }
  }
  function resetIdleTimer() {
    clearIdleTimer();
    // 大屏阅读期间暂停待机倒计时，退出后由 closeReaderFromHost 重新计时。
    if (state.reader.open) return;
    if (state.idle || state.idleTransition) return;
    if (!canEnterIdle()) return;
    const seconds = Number(state.idleTimeoutSeconds);
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    const ms = Math.min(86400, Math.max(1, seconds)) * 1000;
    idleTimer = window.setTimeout(() => {
      idleTimer = 0;
      enterIdle();
    }, ms);
  }
  function stopIdleAnimations() {
    if (idleFrameTimer) { window.clearTimeout(idleFrameTimer); idleFrameTimer = 0; }
    if (idleFrameResetTimer) { window.clearTimeout(idleFrameResetTimer); idleFrameResetTimer = 0; }
    if (idleCatEl) idleCatEl.dataset.frame = 'idle';
  }
  function playIdleFrame(kind) {
    if (!state.idle || !idleCatEl) return;
    idleCatEl.dataset.frame = kind;
    if (idleFrameResetTimer) window.clearTimeout(idleFrameResetTimer);
    const duration = kind === 'yawn' ? 1900 : 200;
    idleFrameResetTimer = window.setTimeout(() => {
      idleFrameResetTimer = 0;
      if (idleCatEl) idleCatEl.dataset.frame = 'idle';
      if (kind === 'blink' && state.idle && Math.random() < 0.28) {
        window.setTimeout(() => { if (state.idle) playIdleFrame('blink'); }, 180);
      }
    }, duration);
  }
  function idleAnimationBaseMs() {
    const configured = Number(state.idleAnimationIntervalSeconds);
    return (Number.isFinite(configured) && configured > 0 ? Math.min(3600, Math.max(1, configured)) : 5) * 1000;
  }
  function scheduleIdleFrame(delay) {
    if (idleFrameTimer) window.clearTimeout(idleFrameTimer);
    if (!state.idle) return;
    // 后台设置的是基础间隔；实际触发在此附近随机波动，保持待机动画“不定时”。
    const wait = typeof delay === 'number' ? delay : Math.round(idleAnimationBaseMs() * (0.75 + Math.random() * 0.5));
    idleFrameTimer = window.setTimeout(() => {
      idleFrameTimer = 0;
      if (!state.idle) return;
      playIdleFrame(Math.random() < 0.52 ? 'yawn' : 'blink');
      scheduleIdleFrame();
    }, wait);
  }
  function startIdleAnimations() {
    stopIdleAnimations();
    if (idleCatEl) idleCatEl.dataset.frame = 'idle';
    // 首次动画稍早出现，之后按后台配置的基础间隔（默认 5 秒，上下浮动 25%）随机眨眼或打哈欠。
    scheduleIdleFrame(Math.max(800, Math.round(idleAnimationBaseMs() * (0.35 + Math.random() * 0.3))));
  }
  function enterIdle() {
    if (!canEnterIdle()) { resetIdleTimer(); return; }
    clearIdleTimer();
    state.idle = true;
    state.idleTransition = true;
    try { api.resize(IDLE_WINDOW_HEIGHT); } catch (e) { /* ignore */ }
    document.body.classList.remove('is-idle', 'idle-visible', 'idle-wake');
    document.body.classList.add('idle-enter');
    try { void idleEl.offsetWidth; } catch (e) { /* ignore */ }
    window.requestAnimationFrame(() => {
      if (!state.idle) return;
      document.body.classList.add('idle-visible');
      startIdleAnimations();
    });
    if (idleAnimTimer) { window.clearTimeout(idleAnimTimer); idleAnimTimer = 0; }
    idleAnimTimer = window.setTimeout(() => {
      idleAnimTimer = 0;
      if (!state.idle) return;
      try { api.setWindowMode(true); } catch (e) { /* ignore */ }
      document.body.classList.remove('idle-enter');
      document.body.classList.add('is-idle');
      state.idleTransition = false;
    }, 460);
  }
  function wakeIdle(immediate) {
    if (!state.idle && !state.idleTransition) { resetIdleTimer(); return; }
    cancelIdleDrag();
    clearIdleTimer();
    if (idleAnimTimer) { window.clearTimeout(idleAnimTimer); idleAnimTimer = 0; }
    stopIdleAnimations();
    const fromIdle = state.idle;
    state.idle = false;
    try { api.setWindowMode(false); } catch (e) { /* ignore */ }
    if (immediate || !fromIdle) {
      state.idleTransition = false;
      document.body.classList.remove('is-idle', 'idle-enter', 'idle-visible', 'idle-wake');
      render();
      return;
    }
    state.idleTransition = true;
    document.body.classList.remove('is-idle', 'idle-enter', 'idle-visible');
    document.body.classList.add('idle-wake');
    idleAnimTimer = window.setTimeout(() => {
      idleAnimTimer = 0;
      document.body.classList.remove('idle-wake');
      state.idleTransition = false;
      resizeNow();
      resetIdleTimer();
    }, 420);
  }
  function noteActivity() {
    if (state.reader.open) return;
    if (state.idle || state.idleTransition) return;
    const now = Date.now();
    if (now - lastActivityReset < 800) return;
    lastActivityReset = now;
    resetIdleTimer();
  }

  // ------------------------------ Markdown 安全渲染 ------------------------------
  // 公式交给本地离线 KaTeX 排版；解析失败时回退到可读的 Unicode/纯文本，不显示裸 TeX 分隔符。
  const MATH_CACHE_LIMIT = 300;
  const mathCache = new Map();
  function mathRenderFor(display, tex) {
    const key = (display ? 'D' : 'I') + '\u0000' + tex;
    if (mathCache.has(key)) return mathCache.get(key);
    let value = { ok: false };
    if (window.katex && typeof window.katex.renderToString === 'function') {
      try {
        value = {
          ok: true,
          html: window.katex.renderToString(tex, {
            displayMode: !!display,
            throwOnError: true,
            strict: 'ignore',
            trust: false,
            output: 'html',
          }),
        };
      } catch (err) { value = { ok: false }; }
    }
    if (mathCache.size >= MATH_CACHE_LIMIT) mathCache.delete(mathCache.keys().next().value);
    mathCache.set(key, value);
    return value;
  }
  function appendMath(parent, display, tex) {
    const clean = String(tex == null ? '' : tex).trim();
    if (!clean) return;
    const rendered = mathRenderFor(!!display, clean);
    const el = document.createElement(display ? 'div' : 'span');
    el.className = display ? 'math-block' : 'math-inline';
    if (rendered.ok) {
      el.innerHTML = rendered.html;
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', Formula.latexToReadable(clean));
    } else {
      el.classList.add('math-fallback');
      el.textContent = Formula.latexToReadable(clean) || clean;
    }
    parent.appendChild(el);
  }

  function appendInline(parent, text) {
    let i = 0;
    let buf = '';
    const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; } };
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\\' && text[i + 1] === '$') { buf += '$'; i += 2; continue; }
      if (ch === '$' || (ch === '\\' && (text[i + 1] === '(' || text[i + 1] === '['))) {
        const math = Formula.findInlineMath(text, i);
        if (math) { flush(); appendMath(parent, false, math.tex); i = math.end; continue; }
      }
      if (ch === '`') {
        const end = text.indexOf('`', i + 1);
        if (end > i + 1) {
          flush();
          const code = document.createElement('code');
          code.textContent = text.slice(i + 1, end);
          parent.appendChild(code);
          i = end + 1;
          continue;
        }
      }
      if (ch === '*' && text[i + 1] === '*') {
        const end = text.indexOf('**', i + 2);
        if (end > i + 2) {
          flush();
          const strong = document.createElement('strong');
          appendInline(strong, text.slice(i + 2, end));
          parent.appendChild(strong);
          i = end + 2;
          continue;
        }
      }
      if (ch === '[') {
        const close = text.indexOf('](', i + 1);
        if (close > i + 1) {
          const endParen = text.indexOf(')', close + 2);
          if (endParen > close + 2) {
            const label = text.slice(i + 1, close);
            const url = text.slice(close + 2, endParen);
            if (/^https?:\/\//i.test(url)) {
              flush();
              const a = document.createElement('a');
              a.href = url;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              a.title = url;
              appendInline(a, label || url);
              a.addEventListener('click', (ev) => { ev.preventDefault(); api.openExternal(url); });
              parent.appendChild(a);
              i = endParen + 1;
              continue;
            }
          }
        }
      }
      buf += ch;
      i++;
    }
    flush();
  }

  function renderMarkdown(text, container, options) {
    container.textContent = '';
    const opts = options || {};
    let sourceText = String(text || '');
    let refSplit = null;
    if (!opts.noReferences && ReferenceCollapse && typeof ReferenceCollapse.splitReferences === 'function') {
      refSplit = ReferenceCollapse.splitReferences(sourceText);
      if (refSplit) sourceText = refSplit.body;
    }
    const lines = sourceText.replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    const isBlockStart = (line) => /^\s*(```|#{1,4}\s|>\s?|[-*+]\s+|\d+[.)]\s+)/.test(line) || /^\s*(-{3,}|\*{3,})\s*$/.test(line) || Formula.isDisplayMathStart(line);
    while (i < lines.length) {
      const line = lines[i];
      if (line.trim() === '') { i++; continue; }
      if (/^\s*```/.test(line)) {
        i++;
        const codeLines = [];
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i++; }
        if (i < lines.length) i++;
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.appendChild(code);
        container.appendChild(pre);
        continue;
      }
      const mathBlock = Formula.extractDisplayBlock(lines, i);
      if (mathBlock) {
        appendMath(container, true, mathBlock.tex);
        i = mathBlock.nextIndex;
        if (String(mathBlock.tail || '').trim() !== '') {
          const tail = document.createElement('p');
          appendInline(tail, mathBlock.tail);
          container.appendChild(tail);
        }
        continue;
      }
      if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
        const hr = document.createElement('hr');
        hr.style.border = 'none';
        hr.style.borderTop = '1.5px dashed rgba(10,11,12,.35)';
        hr.style.margin = '8px 0';
        container.appendChild(hr);
        i++;
        continue;
      }
      const heading = line.match(/^(#{1,4})\s+(.*)$/);
      if (heading) {
        const level = Math.min(3, heading[1].length);
        const h = document.createElement('h' + level);
        appendInline(h, heading[2].replace(/\s+#+\s*$/, ''));
        container.appendChild(h);
        i++;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const parts = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          parts.push(lines[i].replace(/^\s*>\s?/, ''));
          i++;
        }
        const quote = document.createElement('blockquote');
        parts.forEach((part, idx) => {
          if (idx > 0) quote.appendChild(document.createElement('br'));
          appendInline(quote, part);
        });
        container.appendChild(quote);
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        const ul = document.createElement('ul');
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInline(li, lines[i].replace(/^\s*[-*+]\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }
      if (/^\s*\d+[.)]\s+/.test(line)) {
        const ol = document.createElement('ol');
        while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInline(li, lines[i].replace(/^\s*\d+[.)]\s+/, ''));
          ol.appendChild(li);
          i++;
        }
        container.appendChild(ol);
        continue;
      }
      const para = document.createElement('p');
      let first = true;
      while (i < lines.length && lines[i].trim() !== '' && !isBlockStart(lines[i])) {
        if (!first) para.appendChild(document.createElement('br'));
        appendInline(para, lines[i]);
        first = false;
        i++;
      }
      if (first && i < lines.length && lines[i].trim() !== '') {
        // 防御：遇到无法识别的块起始行，按普通文本消费一行，避免死循环。
        appendInline(para, lines[i]);
        i++;
      }
      container.appendChild(para);
    }
    if (refSplit) renderReferenceSources(container, refSplit, opts.refKey || 'main');
  }

  // ------------------------------ 浮窗 ------------------------------
  function renderBubble() {
    let catState = 'idle';
    if (state.recording) catState = 'selecting';
    else if (state.active) catState = state.active.phase === 'thinking' ? 'thinking' : 'searching';
    else if (state.error || state.selectionError) catState = 'error';
    else if (state.result) catState = 'done';
    else if (state.busySelect) catState = 'selecting';
    catEl.dataset.state = catState;

    const engine = state.engine || 'official';
    const mode = state.mode === 'fullscreen' ? 'fullscreen' : (state.mode === 'file' ? 'file' : 'frame');
    const direction = state.direction === 'text' || state.direction === 'image' ? state.direction : 'auto';

    // 选取方式键
    modeBtn.dataset.mode = mode;
    modeBtn.textContent = '';
    modeBtn.appendChild(make('span', 'label', MODE_LABEL[mode]));
    modeBtn.appendChild(make('span', 'caret'));
    modeBtn.title = '选取方式：' + MODE_LABEL[mode] + '（点击切换）';

    // 搜索方向键
    directionBtn.dataset.direction = direction;
    directionBtn.textContent = '';
    directionBtn.appendChild(make('span', 'label', DIRECTION_LABEL[direction]));
    directionBtn.appendChild(make('span', 'caret'));
    directionBtn.title = '搜索方向：' + DIRECTION_LABEL[direction] + '（点击切换，只影响下一次提问）';

    // 搜索渠道键
    engineBtn.dataset.engine = engine;
    engineBtn.classList.toggle('custom', engine !== 'official' && engine !== 'harness');
    engineBtn.textContent = '';
    engineBtn.appendChild(make('span', 'engine-dot'));
    engineBtn.appendChild(make('span', 'label', channelShortOf(engine)));
    engineBtn.appendChild(make('span', 'caret'));
    engineBtn.title = '搜索渠道：' + channelNameOf(engine) + '（点击切换，只影响下一次提问）';

    // 快捷键键帽
    hotkeyBtn.classList.toggle('recording', state.recording);
    hotkeyBtn.textContent = state.recording ? '按下快捷键…' : (state.hotkeyDisplay || displayFromAccel(state.hotkey));
    hotkeyBtn.title = state.recording ? '按下新的组合键（需含 Ctrl/Alt/Shift，Esc 取消）' : '当前快捷键 ' + (state.hotkey || '') + '，点击修改';

    selectBtn.disabled = state.busySelect || state.recording;
    const fileMode = mode === 'file';
    selectBtn.textContent = state.busySelect ? (fileMode ? '读取中…' : '选取中…') : (fileMode ? '选文件' : '选取');
    selectBtn.title = fileMode ? '选择要读取的本地文件（文本、Office、PDF 或图片）' : '开始选取屏幕区域（' + (MODE_LABEL[mode]) + '）';
  }

  // ------------------------------ 菜单 ------------------------------
  function renderMenu() {
    if (!state.menu) { menuEl.classList.add('hidden'); menuEl.textContent = ''; return; }
    menuEl.classList.remove('hidden');
    menuEl.textContent = '';
    if (state.menu === 'mode') {
      const title = make('div', 'menu-title');
      title.appendChild(make('span', '', '选取方式'));
      const currentMode = state.mode === 'fullscreen' ? 'fullscreen' : (state.mode === 'file' ? 'file' : 'frame');
      title.appendChild(make('span', 'hintline', '当前：' + MODE_LABEL[currentMode]));
      menuEl.appendChild(title);
      const options = [
        { value: 'frame', name: '框选', desc: '鼠标拖拽选择桌面区域（默认）' },
        { value: 'fullscreen', name: '全屏', desc: '识别光标所在显示器的整屏文字' },
        { value: 'file', name: '文件', desc: '点击后选择本地文件（文本/代码/Markdown、Word、Excel、PDF 或图片），读取其中文字并自动解答' }
      ];
      options.forEach((opt) => {
        const selected = state.mode === opt.value;
        const item = button('', 'menu-item' + (selected ? ' selected' : ''), () => setMode(opt.value));
        item.dataset.value = opt.value;
        item.appendChild(make('span', 'menu-radio'));
        const texts = make('span', 'menu-texts');
        texts.appendChild(make('span', 'menu-name', opt.name));
        texts.appendChild(make('span', 'menu-desc', opt.desc));
        item.appendChild(texts);
        menuEl.appendChild(item);
      });
    } else if (state.menu === 'direction') {
      const current = state.direction === 'text' || state.direction === 'image' ? state.direction : 'auto';
      const title = make('div', 'menu-title');
      title.appendChild(make('span', '', '搜索方向'));
      title.appendChild(make('span', 'hintline', '当前：' + DIRECTION_LABEL[current]));
      menuEl.appendChild(title);
      const options = [
        { value: 'auto', name: '综合', desc: '默认 · 自动判断：文字有效用文字，字少无意义或无文字时用截图做图像搜索' },
        { value: 'text', name: '文字', desc: '只用识别到的文字搜索解答，不发送截图' },
        { value: 'image', name: '图像', desc: '只用所选区域截图做图像搜索分析，不发送识别文字' }
      ];
      options.forEach((opt) => {
        const selected = current === opt.value;
        const item = button('', 'menu-item' + (selected ? ' selected' : ''), () => setDirection(opt.value));
        item.dataset.value = opt.value;
        item.appendChild(make('span', 'menu-radio'));
        const texts = make('span', 'menu-texts');
        texts.appendChild(make('span', 'menu-name', opt.name));
        texts.appendChild(make('span', 'menu-desc', opt.desc));
        item.appendChild(texts);
        menuEl.appendChild(item);
      });
      menuEl.appendChild(make('div', 'menu-note', '切换只影响下一次提问；已有结果卡仍显示它所用的方向。'));
    } else {
      // 搜索渠道菜单：按 configSummary.channels 动态渲染（仅启用渠道，顺序 official/harness/custom）。
      const channels = availableChannels();
      const currentId = state.engine || 'official';
      const currentChannel = channels.find((ch) => ch.id === currentId);
      const defaultId = (state.configSummary && state.configSummary.defaultEngine) || 'official';
      const title = make('div', 'menu-title');
      title.appendChild(make('span', '', '搜索渠道'));
      title.appendChild(make('span', 'hintline', '当前：' + channelShortOf(currentId, currentChannel && currentChannel.name)));
      menuEl.appendChild(title);
      channels.forEach((ch) => {
        const selected = currentId === ch.id;
        const builtin = Boolean(ch.builtin) || ch.id === 'official' || ch.id === 'harness';
        const item = button('', 'menu-item' + (selected ? ' selected' : '') + (builtin ? '' : ' custom'), () => setEngine(ch.id));
        item.dataset.value = ch.id;
        item.appendChild(make('span', 'menu-radio'));
        const texts = make('span', 'menu-texts');
        const name = make('span', 'menu-name', ch.name || ch.id);
        name.title = ch.name || ch.id;
        texts.appendChild(name);
        let desc;
        if (ch.id === 'official') desc = '调用官方联网搜索并由官方模型解答';
        else if (ch.id === 'harness') desc = '使用 DSH 当前默认模型与联网搜索';
        else desc = '自定义 · ' + (ch.protocol === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容') + ' · 密钥仅读环境变量';
        if (defaultId === ch.id) desc = '默认 · ' + desc;
        texts.appendChild(make('span', 'menu-desc', desc));
        item.appendChild(texts);
        if (!builtin) item.appendChild(make('span', 'menu-badge', ch.protocol === 'openai' ? 'OpenAI' : 'Anthropic'));
        menuEl.appendChild(item);
      });
      if (channels.length === 0) menuEl.appendChild(make('div', 'menu-note', '没有启用的搜索渠道，请到 DSH 设置 → 识屏搜索 检查配置。'));
      menuEl.appendChild(make('div', 'menu-note', '切换只影响下一次提问；已有结果卡仍显示它所用的渠道。'));
    }
  }

  function setMode(mode) {
    state.menu = null;
    state.mode = mode === 'fullscreen' ? 'fullscreen' : (mode === 'file' ? 'file' : 'frame');
    try { api.sendToHost({ type: 'set-mode', mode: state.mode }); } catch (e) { /* ignore */ }
    render();
  }
  function setEngine(engine) {
    // 只接受当前启用的渠道；不存在/已停用时回退内置官方。
    const found = findAvailableChannel(engine);
    const next = found ? found.id : 'official';
    state.menu = null;
    state.engine = next;
    try { api.sendToHost({ type: 'set-engine', engine: next }); } catch (e) { /* ignore */ }
    render();
  }
  function setDirection(direction) {
    const next = direction === 'text' || direction === 'image' ? direction : 'auto';
    state.menu = null;
    state.direction = next;
    try { api.sendToHost({ type: 'set-direction', direction: next }); } catch (e) { /* ignore */ }
    render();
  }

  // ------------------------------ 渲染辅助 ------------------------------
  function hasAnswerShown() {
    if (state.result) return true;
    if (state.active && state.answer) return true;
    if (state.error && state.error.code === 'ABORTED' && state.answer) return true;
    return false;
  }
  function isStale() {
    if (!hasAnswerShown()) return false;
    // 图像模式的答案不基于文字（answerText 为空），用发起本轮时的 OCR 文本作为比较基准：
    // 这样「图像首轮」不会仅因识别文字非空就被判为 stale，只有 OCR 被改而未重新解答时才 stale。
    const basis = state.answerText || state.askedOcrText;
    return state.ocrText.trim() !== basis.trim();
  }
  function currentEngine() {
    if (state.active && state.active.engine) return state.active.engine;
    if (state.error && state.error.engine) return state.error.engine;
    if (state.needConfirm && state.needConfirm.engine) return state.needConfirm.engine;
    if (state.result && state.result.engine) return state.result.engine;
    return state.engine || 'official';
  }
  function currentEngineName() {
    // 事件里的 engineName 是权威展示名；缺失时用渠道列表/内置名称补齐。
    if (state.active && state.active.engineName) return state.active.engineName;
    if (state.error && state.error.engineName) return state.error.engineName;
    if (state.needConfirm && state.needConfirm.engineName) return state.needConfirm.engineName;
    if (state.result && state.result.engineName) return state.result.engineName;
    return channelNameOf(currentEngine());
  }
  function updateStaleSlot() {
    const slot = document.getElementById('staleSlot');
    if (!slot) return;
    slot.textContent = '';
    if (isStale()) {
      const div = make('div', 'stale', '已编辑识别文字：当前显示的答案基于旧文本，点击「重新解答」获取新答案。');
      slot.appendChild(div);
    }
    updateHeaderStaleTag();
    refreshFollowUpBar();
    resizeNow();
  }
  function updateHeaderStaleTag() {
    const holder = document.getElementById('staleTagSlot');
    if (!holder) return;
    holder.textContent = '';
    if (isStale()) holder.appendChild(make('span', 'tag stale-tag', '基于旧文本'));
  }

  const FILE_KIND_LABEL = { text: '文本', docx: 'Word 文档', xlsx: 'Excel 表格', pdf: 'PDF', image: '图片' };

  function formatFileBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    if (n < 1024) return Math.round(n) + ' B';
    const units = ['KB', 'MB', 'GB'];
    let v = n / 1024;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return (Math.round(v * 10) / 10) + ' ' + units[i];
  }

  // 文件信息行：仅在本地展示 basename 与统计信息；文件名/路径不发送给模型、不写审计。
  function renderFileInfo(container) {
    if (state.source !== 'file' || !state.file || typeof state.file !== 'object') return;
    const f = state.file;
    const box = make('div', 'file-info');
    box.title = '文件名与路径仅在本机展示，不会发送给模型，也不会写入审计日志';
    const row = make('div', 'file-info-main');
    row.appendChild(make('span', 'file-badge', FILE_KIND_LABEL[f.kind] || '文件'));
    row.appendChild(make('span', 'file-name', String(f.name || '未命名文件')));
    const bits = [];
    if (Number.isFinite(Number(f.bytes)) && Number(f.bytes) > 0) bits.push(formatFileBytes(f.bytes));
    if (Number.isFinite(Number(f.chars))) bits.push(Number(f.chars) + ' 字符');
    if (f.kind === 'pdf' && Number.isFinite(Number(f.pagesRead))) {
      bits.push('第 ' + Number(f.pagesRead) + '/' + Number(f.pagesTotal || f.pagesRead) + ' 页');
    }
    if (bits.length > 0) row.appendChild(make('span', 'file-meta', bits.join(' · ')));
    box.appendChild(row);
    const tips = [];
    if (f.truncated) {
      tips.push('文字较长，已截断为前 ' + (Number(f.charLimit) || 0) + ' 字符；实际发送仍按「识别文字上限」进一步截断。');
    }
    if (f.kind === 'pdf' && Number.isFinite(Number(f.pagesRead)) && Number.isFinite(Number(f.pagesTotal)) && Number(f.pagesRead) < Number(f.pagesTotal)) {
      tips.push('PDF 共 ' + Number(f.pagesTotal) + ' 页，仅读取前 ' + Number(f.pagesRead) + ' 页（可在设置中调整 PDF 页数上限）。');
    }
    if (tips.length > 0) box.appendChild(make('div', 'file-tip', tips.join(' ')));
    container.appendChild(box);
  }

  function renderOcr(container) {
    if (!state.ocrText && !state.editing && !state.imageOnly) return;
    const box = make('div', 'ocr-box');
    const head = make('div', 'ocr-head');
    const imageMode = state.imageOnly;
    const fromFile = state.source === 'file';
    const fileKind = fromFile && state.file && typeof state.file === 'object' ? state.file.kind : '';
    const imageHint = fromFile
      ? (fileKind === 'pdf' ? '已使用 PDF 首页渲染图进行图像搜索分析。' : '已使用所选图片进行图像搜索分析。')
      : '已使用所选区域截图进行图像搜索分析。';
    head.appendChild(make('span', 'ocr-label', imageMode ? '图像分析' : (fromFile ? '文件内容' : '识别原文')));
    const editBtn = button(state.editing ? '完成' : '编辑', 'link-btn', () => {
      state.editing = !state.editing;
      render();
    }, state.editing ? '完成编辑' : (imageMode ? '输入要解答的问题' : (fromFile ? '编辑读取到的文字' : '编辑识别到的文字')));
    head.appendChild(editBtn);
    box.appendChild(head);
    if (state.editing) {
      const ta = document.createElement('textarea');
      ta.id = 'ocrInput';
      ta.className = 'ocr-input';
      ta.value = state.ocrText;
      ta.placeholder = fromFile ? '编辑读取到的文字，或直接输入要解答的问题…' : '输入要解答的问题…';
      ta.setAttribute('spellcheck', 'false');
      ta.addEventListener('input', () => {
        state.ocrText = ta.value;
        state.textEdited = true;
        ta.style.height = 'auto';
        ta.style.height = Math.min(150, Math.max(66, ta.scrollHeight + 2)) + 'px';
        updateStaleSlot();
      });
      box.appendChild(ta);
    } else {
      const text = make('div', 'ocr-text' + (state.ocrText ? '' : ' empty'), state.ocrText || imageHint);
      if (imageMode) text.title = fromFile ? '将把所选文件/PDF 首页的渲染图发送给当前搜索渠道进行图像分析与联网搜索' : '将把所选区域截图发送给当前搜索渠道进行图像分析与联网搜索';
      box.appendChild(text);
    }
    container.appendChild(box);
    const staleSlot = make('div');
    staleSlot.id = 'staleSlot';
    if (isStale()) staleSlot.appendChild(make('div', 'stale', '已编辑识别文字：当前显示的答案基于旧文本，点击「重新解答」获取新答案。'));
    container.appendChild(staleSlot);
  }

  function renderSources(container, sources, key) {
    if (!Array.isArray(sources) || sources.length === 0) return;
    const stateKey = String(key || 'main');
    const expanded = Boolean(state.sourcesOpen[stateKey]);
    const toggle = button('', 'sources-toggle', null, expanded ? '收起来源' : '展开来源');
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    toggle.appendChild(make('span', 'src-chev'));
    toggle.appendChild(make('span', 'src-label', '来源（' + sources.length + '）'));
    const hint = make('span', 'src-hint', expanded ? '收起' : '展开');
    toggle.appendChild(hint);
    const list = make('div', 'sources');
    list.hidden = !expanded;
    toggle.addEventListener('click', () => {
      const next = !state.sourcesOpen[stateKey];
      state.sourcesOpen[stateKey] = next;
      list.hidden = !next;
      toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
      toggle.title = next ? '收起来源' : '展开来源';
      hint.textContent = next ? '收起' : '展开';
    });
    container.appendChild(toggle);
    sources.forEach((src, idx) => {
      if (!src || typeof src !== 'object') return;
      const item = make('div', 'source');
      item.appendChild(make('span', 'num', String(idx + 1)));
      const body = make('div', 'body');
      const url = typeof src.url === 'string' && /^https?:\/\//i.test(src.url) ? src.url : '';
      const title = typeof src.title === 'string' && src.title ? src.title : (url || '未命名来源');
      if (url) {
        const a = make('a', 's-title', title);
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.title = url;
        a.addEventListener('click', (ev) => { ev.preventDefault(); api.openExternal(url); });
        body.appendChild(a);
      } else {
        body.appendChild(make('span', 's-title', title));
      }
      if (url) body.appendChild(make('div', 's-url', url));
      if (typeof src.snippet === 'string' && src.snippet.trim()) body.appendChild(make('div', 's-snippet', src.snippet.trim()));
      item.appendChild(body);
      list.appendChild(item);
    });
    container.appendChild(list);
  }

  // 回答正文里的「参考来源」折叠行：样式与交互复用 renderSources 的 .sources-toggle。
  // 只要拆分出 1 条及以上参考来源就默认折叠；展开状态按主回答/追问 key 记忆。
  function renderReferenceSources(container, split, key) {
    if (!split || !split.referencesText) return;
    const stateKey = String(key || 'main');
    const expanded = Boolean(state.refSourcesOpen[stateKey]);
    const toggle = button('', 'sources-toggle', null, expanded ? '收起参考来源' : '展开参考来源');
    toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    toggle.appendChild(make('span', 'src-chev'));
    toggle.appendChild(make('span', 'src-label', '参考来源（' + split.count + '）'));
    const hint = make('span', 'src-hint', expanded ? '收起' : '展开');
    toggle.appendChild(hint);
    const list = make('div', 'ref-sources');
    list.hidden = !expanded;
    const body = make('div', 'answer ref-answer');
    renderMarkdown(split.referencesText, body, { noReferences: true });
    list.appendChild(body);
    toggle.addEventListener('click', () => {
      const next = !state.refSourcesOpen[stateKey];
      state.refSourcesOpen[stateKey] = next;
      list.hidden = !next;
      toggle.setAttribute('aria-expanded', next ? 'true' : 'false');
      toggle.title = next ? '收起参考来源' : '展开参考来源';
      hint.textContent = next ? '收起' : '展开';
    });
    container.appendChild(toggle);
    container.appendChild(list);
  }

  function renderCost(result) {
    const cost = result.cost || {};
    const wrap = make('div', 'cost');
    const engine = result.engine || 'official';
    wrap.appendChild(make('span', 'pill', '渠道 ' + channelNameOf(engine, result.engineName)));
    if (result.direction) wrap.appendChild(make('span', 'pill ghost', '方向 ' + (DIRECTION_LABEL[result.direction] || result.direction)));
    if (result.inputKind === 'image') wrap.appendChild(make('span', 'pill image-pill', '图像分析'));
    if (result.model) wrap.appendChild(make('span', 'pill ghost', '模型 ' + result.model));
    const est = make('span', 'pill', '预估 ' + money(cost.estimated, cost.currency));
    est.title = '发起请求前的保守预估（含预留 token 与搜索费）';
    wrap.appendChild(est);
    if (cost.missing || cost.actual === null || cost.actual === undefined) {
      const act = make('span', 'pill warn', '实际 未知');
      act.title = '模型未返回用量信息，无法核算实际费用';
      wrap.appendChild(act);
    } else {
      const over = cost.limitEnabled && cost.limit !== null && cost.limit !== undefined && cost.actual > cost.limit;
      const act = make('span', 'pill ' + (over ? 'bad' : 'ok'), '实际 ' + money(cost.actual, cost.currency));
      act.title = '根据模型返回的实际 token 用量核算';
      wrap.appendChild(act);
    }
    if (cost.limitEnabled && cost.limit !== null && cost.limit !== undefined) {
      wrap.appendChild(make('span', 'pill', '单次上限 ' + money(cost.limit, cost.currency)));
    } else {
      wrap.appendChild(make('span', 'pill ghost', '未启用单次上限'));
    }
    if (cost.searchRequests !== null && cost.searchRequests !== undefined) {
      wrap.appendChild(make('span', 'pill ghost', '联网搜索 ' + cost.searchRequests + ' 次'));
    }
    const usage = result.usage || {};
    if (usage.inputTokens !== null && usage.outputTokens !== null && usage.inputTokens !== undefined && usage.outputTokens !== undefined) {
      const tk = make('span', 'pill ghost', 'tokens ' + usage.inputTokens + '→' + usage.outputTokens);
      tk.title = '输入 tokens → 输出 tokens';
      wrap.appendChild(tk);
    }
    return wrap;
  }

  function renderAnswerInto(container, text, streaming, id, options) {
    const body = make('div', 'answer');
    body.id = id || 'answerBody';
    const opts = options || {};
    renderMarkdown(text, body, { refKey: opts.refKey || 'main' });
    if (streaming) body.appendChild(make('span', 'stream-caret'));
    container.appendChild(body);
  }

  function renderStatus(container) {
    const active = state.active;
    if (!active) return;
    const row = make('div', 'status-row');
    if (!active.stopping) row.appendChild(make('span', 'spinner'));
    const label = active.stopping ? '正在停止…' : (active.phase === 'thinking' ? '正在组织答案…' : '正在联网搜索…');
    const statusText = make('span', 'status-text', label);
    row.appendChild(statusText);
    const stop = button(active.stopping ? '停止中…' : '停止', 'btn small danger', () => {
      if (!state.active || state.active.id !== active.id) return;
      state.active.stopping = true;
      try { api.sendToHost({ type: 'cancel', id: active.id }); } catch (e) { /* ignore */ }
      render();
    }, '停止本次联网搜索与解答');
    stop.disabled = Boolean(active.stopping);
    row.appendChild(stop);
    container.appendChild(row);
  }

  function renderErrorCard(error, selection) {
    const wrap = make('div', 'err-card');
    const head = make('div', 'err-head');
    const code = error.code || 'ERROR';
    let markClass = 'err-mark';
    if (code === 'ABORTED') markClass += ' stop';
    else if (code === 'BUDGET_EXCEEDED' || code === 'PRICE_MISSING' || code === 'CONFIG_INVALID') markClass += ' warn';
    head.appendChild(make('span', markClass, code === 'ABORTED' ? '■' : '!'));
    const body = make('div', 'err-body');
    const fileError = /^FILE_/.test(String(code)) || (selection && (state.mode === 'file' || state.source === 'file'));
    const titles = selection ? SELECTION_TITLES : ERROR_TITLES;
    const title = titles[code] || (selection ? (fileError ? '文件读取失败' : '识别失败') : '解答失败');
    body.appendChild(make('div', 'err-title', title));
    body.appendChild(make('div', 'err-message', error.message || '请稍后重试。'));
    if (!selection) body.appendChild(renderErrorDetail(error));
    if (!selection) {
      if (code === 'BUDGET_EXCEEDED') body.appendChild(make('div', 'err-hint', '未调用搜索与模型，不产生费用。可在 DSH 设置 → 识屏搜索 中调整单次上限或单价配置后重试。'));
      else if (code === 'PRICE_MISSING' || code === 'CONFIG_INVALID') body.appendChild(make('div', 'err-hint', '请到 DSH 设置 → 识屏搜索 检查并保存价格与预算配置，然后重试。'));
      else if (code === 'ABORTED') body.appendChild(make('div', 'err-hint', '已停止本次联网搜索与模型生成。'));
    }
    head.appendChild(body);
    wrap.appendChild(head);
    const actions = make('div', 'actions');
    const reselectLabel = (selection ? fileError : state.source === 'file') ? '重新选择文件' : '重新选取';
    if (selection) {
      actions.appendChild(button(fileError ? '重新选择文件' : '重试选取', 'btn primary', () => requestSelect()));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    } else if (code === 'ABORTED') {
      actions.appendChild(button('重新解答', 'btn primary', () => startAsk(askCurrent())));
      actions.appendChild(button(reselectLabel, 'btn', () => requestSelect()));
      if (state.answer) actions.appendChild(button('复制已生成内容', 'btn', () => copyText(state.answer, '已复制已生成的内容')));
    } else if (code === 'EMPTY_TEXT') {
      actions.appendChild(button(reselectLabel, 'btn primary', () => requestSelect()));
      actions.appendChild(button('编辑文字', 'btn', () => { state.editing = true; render(); }));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    } else if (code === 'IMAGE_MISSING') {
      actions.appendChild(button(reselectLabel, 'btn primary', () => requestSelect()));
      if (state.ocrText.trim()) actions.appendChild(button('改用文字', 'btn lake', () => { setDirection('text'); startAsk(askCurrent({ text: state.ocrText })); }));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    } else {
      const canRetry = code === 'BUDGET_EXCEEDED' || code === 'PRICE_MISSING' || code === 'CONFIG_INVALID' || error.retryable !== false;
      if (canRetry) actions.appendChild(button('重试', 'btn primary', () => startAsk(askCurrent())));
      if (error.canSwitchEngine) {
        // 「改用其它渠道」按当前启用渠道动态生成；无其它可用渠道时不显示。
        otherChannels(error.engine || currentEngine()).forEach((ch) => {
          actions.appendChild(button('改用 ' + (ch.name || ch.id), 'btn lake', () => switchAndRetry(ch.id)));
        });
      }
      actions.appendChild(button(reselectLabel, 'btn', () => requestSelect()));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    }
    wrap.appendChild(actions);
    return wrap;
  }

  function renderErrorDetail(error) {
    const holder = make('div');
    const detail = error.detail;
    const parts = [];
    const currency = (detail && typeof detail === 'object' && detail.currency) || (state.configSummary && state.configSummary.currency) || 'USD';
    if (detail && typeof detail === 'object' && !Array.isArray(detail)) {
      if (detail.estimated !== null && detail.estimated !== undefined) parts.push('预估 ' + money(detail.estimated, currency));
      if (detail.limit !== null && detail.limit !== undefined) parts.push('单次上限 ' + money(detail.limit, currency));
      if (detail.engine) {
        const detailName = error.engine === detail.engine && error.engineName ? error.engineName : '';
        parts.push('渠道 ' + channelNameOf(detail.engine, detailName));
      }
      if (detail.code) parts.push('错误码 ' + detail.code);
      if (detail.reason) parts.push(String(detail.reason));
    } else if (typeof detail === 'string' && detail.trim()) {
      parts.push(detail.trim());
    }
    if (parts.length > 0) {
      const box = make('div', 'err-detail');
      const row = make('div', 'row');
      parts.forEach((p) => row.appendChild(make('span', '', p)));
      box.appendChild(row);
      holder.appendChild(box);
    }
    if (error.code === 'BUDGET_EXCEEDED' && parts.length > 0) {
      holder.appendChild(make('div', 'err-hint', '本次预估超过上限，已在发起搜索前拒绝。'));
    }
    return holder;
  }

  function renderConfirm(container) {
    const pending = state.needConfirm;
    if (!pending) return;
    const card = make('div', 'confirm-card');
    const head = make('div', 'err-head');
    head.appendChild(make('span', 'err-mark warn', '?'));
    const body = make('div', 'err-body');
    body.appendChild(make('div', 'err-title', '推理档位较高，是否继续？'));
    body.appendChild(make('div', 'confirm-text', 'DeepSeek Harness 当前模型的最低推理档位为「' + String(pending.effort || 'high') + '」，推理开销较高。继续后将发送一次联网搜索与模型请求。'));
    if (pending.followUp && pending.followUp.question) {
      body.appendChild(make('div', 'confirm-text', '本轮追问：' + pending.followUp.question + '（沿用首轮渠道，不重传截图）'));
    }
    const stats = make('div', 'confirm-stats');
    stats.appendChild(make('span', 'pill', '渠道 ' + channelNameOf(pending.engine || 'harness', pending.engineName)));
    stats.appendChild(make('span', 'pill', '预估 ' + money(pending.estimated, pending.currency)));
    if (pending.limit !== null && pending.limit !== undefined) stats.appendChild(make('span', 'pill', '单次上限 ' + money(pending.limit, pending.currency)));
    else stats.appendChild(make('span', 'pill ghost', '未启用单次上限'));
    body.appendChild(stats);
    head.appendChild(body);
    card.appendChild(head);
    const actions = make('div', 'actions');
    actions.appendChild(button('继续解答', 'btn primary', () => {
      state.needConfirm = null;
      if (pending.followUp) {
        // 追问的 need-confirm：去掉待确认轮次后重发同一个追问，并带上确认标记。
        if (state.thread) state.thread.rounds = state.thread.rounds.filter((r) => r.status !== 'need-confirm');
        submitFollowUp(pending.followUp.question, { confirmHighReasoning: true });
      } else {
        const text = state.ocrText.trim() ? state.ocrText : (pending.text || '');
        startAsk(askCurrent({ text, confirmHighReasoning: true }));
      }
    }));
    actions.appendChild(button('取消', 'btn', () => {
      state.needConfirm = null;
      if (pending.followUp) {
        if (state.thread) state.thread.rounds = state.thread.rounds.filter((r) => r.status !== 'need-confirm');
        state.followUpDraft = pending.followUp.question || '';
      }
      render();
      showToast('info', pending.followUp ? '已取消本轮追问，问题已放回输入框。' : '已取消本次解答。');
    }));
    card.appendChild(actions);
    container.appendChild(card);
  }

  // ------------------------------ 追问线程 ------------------------------
  function followUpMaxChars() {
    const v = state.configSummary && Number(state.configSummary.maxFollowUpChars);
    return Number.isFinite(v) && v >= 1 ? Math.floor(v) : FOLLOW_UP_DEFAULT_CHARS;
  }
  function followUpDoneRounds() {
    if (!state.thread) return [];
    return state.thread.rounds.filter((r) => r.status === 'done');
  }
  function followUpPendingRound() {
    if (!state.thread) return null;
    for (let i = state.thread.rounds.length - 1; i >= 0; i--) {
      if (state.thread.rounds[i].status !== 'done') return state.thread.rounds[i];
    }
    return null;
  }
  function roundExpanded(round, index) {
    if (Object.prototype.hasOwnProperty.call(state.followUpExpanded, String(round.round))) return Boolean(state.followUpExpanded[round.round]);
    if (!state.thread) return true;
    const total = state.thread.rounds.length;
    return total <= 2 || index >= total - 2;
  }
  function sanitizeThreadSources(sources) {
    if (!Array.isArray(sources)) return [];
    const out = [];
    sources.forEach((s) => {
      if (!s || typeof s !== 'object') return;
      const url = typeof s.url === 'string' ? s.url.trim() : '';
      const lower = url.toLowerCase();
      if (!lower.startsWith('http://') && !lower.startsWith('https://')) return;
      out.push({
        url,
        title: typeof s.title === 'string' ? s.title : '',
        snippet: typeof s.snippet === 'string' ? s.snippet : ''
      });
    });
    return out;
  }
  function resetThreadState() {
    state.thread = null;
    state.followUpDraft = '';
    state.followUpExpanded = {};
    Object.keys(state.sourcesOpen || {}).forEach((k) => { if (k.indexOf('fu:') === 0) delete state.sourcesOpen[k]; });
    Object.keys(state.refSourcesOpen || {}).forEach((k) => { if (k.indexOf('fu:') === 0) delete state.refSourcesOpen[k]; });
    followUpComposing = false;
  }
  function followUpSourcesKey(round) {
    return 'fu:' + (state.thread && state.thread.id ? state.thread.id : '') + ':' + (round && round.round !== undefined && round.round !== null ? round.round : '0');
  }
  function revealFollowUpRound(roundNumber) {
    const card = mainEl.querySelector('.fu-round[data-round="' + String(roundNumber) + '"]');
    if (!card) return;
    const head = mainEl.querySelector('.head');
    const headBottom = head ? head.getBoundingClientRect().bottom : mainEl.getBoundingClientRect().top;
    const next = BubbleLayout && typeof BubbleLayout.scrollTopForReveal === 'function'
      ? BubbleLayout.scrollTopForReveal({
          scrollTop: mainEl.scrollTop,
          cardTop: card.getBoundingClientRect().top,
          headBottom,
          scrollHeight: mainEl.scrollHeight,
          clientHeight: mainEl.clientHeight,
        })
      : null;
    if (next !== null) { mainEl.scrollTop = next; return; }
    const desired = mainEl.scrollTop + card.getBoundingClientRect().top - headBottom - 8;
    const max = Math.max(0, mainEl.scrollHeight - mainEl.clientHeight);
    mainEl.scrollTop = Math.min(max, Math.max(0, desired));
  }
  function cancelInFlight() {
    if (!state.active) return;
    const id = state.active.id;
    try { api.sendToHost({ type: 'cancel', id }); } catch (e) { /* ignore */ }
    state.active = null;
  }
  function followUpSendState() {
    const max = followUpMaxChars();
    const text = state.followUpDraft || '';
    const count = Array.from(text).length;
    const trimmedCount = Array.from(text.trim()).length;
    const over = trimmedCount > max;
    let hint = '';
    let disabled = false;
    if (isStale()) { disabled = true; hint = '识别文字已修改：请先重新解答，再继续追问。'; }
    else if (state.active) { disabled = true; hint = '正在解答中，请稍候…'; }
    else if (state.needConfirm) { disabled = true; hint = '请在确认卡中选择继续或取消。'; }
    else if (followUpPendingRound()) { disabled = true; hint = '请先重试或清空上一轮追问，再发送新的追问。'; }
    else if (followUpDoneRounds().length >= FOLLOW_UP_MAX_ROUNDS) { disabled = true; hint = '已达追问轮数上限（' + FOLLOW_UP_MAX_ROUNDS + ' 轮）。'; }
    else if (trimmedCount === 0) { disabled = true; }
    else if (over) { disabled = true; hint = '追问内容过长：最多 ' + max + ' 个字符（不会自动截断）。'; }
    return { max, count, over, disabled, hint, text };
  }
  function refreshFollowUpBar() {
    const st = followUpSendState();
    const counter = document.getElementById('followUpCount');
    if (counter) {
      counter.textContent = st.count + '/' + st.max;
      counter.className = 'fu-count' + (st.over ? ' over' : '');
    }
    const sendBtn = document.getElementById('followUpSend');
    if (sendBtn) sendBtn.disabled = st.disabled;
    const warn = document.getElementById('followUpWarn');
    if (warn) {
      warn.textContent = st.hint || '';
      warn.className = 'fu-warn' + (st.hint ? ' warn' : '');
    }
  }
  function updateFollowUpHeight(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(110, Math.max(36, ta.scrollHeight + 2)) + 'px';
  }
  function renderFollowUpError(round) {
    const error = round.error || {};
    const code = error.code || 'ERROR';
    const wrap = make('div', 'err-card fu-err');
    const head = make('div', 'err-head');
    let markClass = 'err-mark';
    if (code === 'ABORTED') markClass += ' stop';
    else if (code === 'BUDGET_EXCEEDED' || code === 'PRICE_MISSING' || code === 'CONFIG_INVALID' || code === 'FOLLOW_UP_INVALID') markClass += ' warn';
    head.appendChild(make('span', markClass, code === 'ABORTED' ? '■' : '!'));
    const body = make('div', 'err-body');
    body.appendChild(make('div', 'err-title', ERROR_TITLES[code] || '追问失败'));
    body.appendChild(make('div', 'err-message', error.message || '追问失败，请稍后重试。'));
    body.appendChild(renderErrorDetail(error));
    if (code === 'FOLLOW_UP_INVALID') body.appendChild(make('div', 'err-hint', '请点「清空」把问题放回输入框，修改后再发送（超长追问不会被自动截断）。'));
    else body.appendChild(make('div', 'err-hint', '本轮未完成，不会带入下一轮追问上下文。'));
    head.appendChild(body);
    wrap.appendChild(head);
    const actions = make('div', 'actions');
    const canRetry = code === 'BUDGET_EXCEEDED' || code === 'PRICE_MISSING' || code === 'CONFIG_INVALID' || (code !== 'FOLLOW_UP_INVALID' && error.retryable !== false);
    if (canRetry) actions.appendChild(button('重试', 'btn primary small', () => retryRound(round)));
    actions.appendChild(button('清空', 'btn small', () => clearRound(round), '清空本轮失败追问并把问题放回输入框'));
    wrap.appendChild(actions);
    return wrap;
  }
  function renderFollowUpRound(container, round, index) {
    const collapsed = round.status === 'done' && !roundExpanded(round, index);
    const card = make('div', 'fu-round' + (round.status === 'searching' ? ' fu-active' : '') + (collapsed ? ' collapsed' : ''));
    card.setAttribute('data-round', String(round.round));
    const head = make('div', 'fu-round-head');
    head.appendChild(make('span', 'fu-round-title', '追问 ' + round.round));
    head.appendChild(make('span', 'pill ghost fu-status-pill', FOLLOW_UP_STATUS_LABEL[round.status] || round.status));
    head.appendChild(make('span', 'spacer'));
    if (round.status === 'done') {
      head.appendChild(button(collapsed ? '展开' : '折叠', 'link-btn', () => {
        state.followUpExpanded[round.round] = collapsed;
        render();
      }, collapsed ? '展开本轮追问' : '折叠本轮追问'));
    }
    card.appendChild(head);
    card.appendChild(make('div', 'fu-question' + (collapsed ? ' collapsed' : ''), '问题：' + round.question));
    if (collapsed) {
      container.appendChild(card);
      return;
    }
    if (round.status === 'searching') {
      const active = state.active && state.active.followUp && state.active.followUp.round === round ? state.active : null;
      const phase = active ? active.phase : 'searching';
      const row = make('div', 'status-row');
      if (!active || !active.stopping) row.appendChild(make('span', 'spinner'));
      row.appendChild(make('span', 'status-text fu-status-text', phase === 'thinking' ? '正在组织答案…' : ((active && active.stopping) ? '正在停止…' : '正在联网搜索（沿用首轮渠道，不重传截图）…')));
      const stop = button(active && active.stopping ? '停止中…' : '停止', 'btn small danger', () => {
        if (!state.active || !state.active.followUp || state.active.followUp.round !== round) return;
        state.active.stopping = true;
        try { api.sendToHost({ type: 'cancel', id: state.active.id }); } catch (e) { /* ignore */ }
        render();
      }, '停止本轮追问');
      stop.disabled = Boolean(active && active.stopping);
      row.appendChild(stop);
      card.appendChild(row);
      if (round.answer) {
        const body = make('div', 'answer fu-answer');
        body.id = 'followUpAnswerBody';
        renderMarkdown(round.answer, body, { refKey: followUpSourcesKey(round) });
        body.appendChild(make('span', 'stream-caret'));
        card.appendChild(body);
      }
    } else if (round.status === 'done') {
      if (round.answer && round.answer.trim()) {
        const body = make('div', 'answer fu-answer');
        renderMarkdown(round.answer, body, { refKey: followUpSourcesKey(round) });
        card.appendChild(body);
      } else {
        card.appendChild(make('div', 'empty-note', '模型没有返回文字答案，请查看下方来源或重试。'));
      }
      if (round.sources && round.sources.length) {
        const srcWrap = make('div', 'fu-sources');
        renderSources(srcWrap, round.sources, followUpSourcesKey(round));
        card.appendChild(srcWrap);
      }
      if (round.result) {
        const cost = renderCost(round.result);
        cost.className = 'cost fu-cost';
        card.appendChild(cost);
      }
      const acts = make('div', 'actions');
      const copyBtn = button('复制回答', 'btn small', () => copyText(round.answer || '', '已复制追问回答'));
      copyBtn.disabled = !round.answer;
      acts.appendChild(copyBtn);
      card.appendChild(acts);
    } else if (round.status === 'aborted') {
      if (round.answer && round.answer.trim()) {
        card.appendChild(make('div', 'fu-note', '已停止：以下为已生成的部分内容，不会带入下一轮追问上下文。'));
        const body = make('div', 'answer fu-answer');
        renderMarkdown(round.answer, body, { refKey: followUpSourcesKey(round) });
        card.appendChild(body);
      } else {
        card.appendChild(make('div', 'fu-note', '已停止本次追问；本轮未完成，不会带入下一轮追问上下文。'));
      }
      const acts = make('div', 'actions');
      acts.appendChild(button('重试', 'btn primary small', () => retryRound(round)));
      acts.appendChild(button('清空', 'btn small', () => clearRound(round), '清空本轮已停止的追问并把问题放回输入框'));
      card.appendChild(acts);
    } else if (round.status === 'error') {
      card.appendChild(renderFollowUpError(round));
    }
    container.appendChild(card);
  }
  function renderFollowUpInput(container) {
    const bar = make('div', 'followup-bar');
    const row = make('div', 'fu-input-row');
    const ta = document.createElement('textarea');
    ta.id = 'followUpInput';
    ta.className = 'fu-input';
    ta.rows = 1;
    ta.placeholder = '就当前结果继续追问…（Enter 发送，Shift+Enter 换行）';
    ta.setAttribute('spellcheck', 'false');
    ta.value = state.followUpDraft || '';
    ta.addEventListener('input', () => {
      state.followUpDraft = ta.value;
      updateFollowUpHeight(ta);
      refreshFollowUpBar();
      resizeNow();
    });
    ta.addEventListener('compositionstart', () => { followUpComposing = true; });
    ta.addEventListener('compositionend', () => { followUpComposing = false; });
    ta.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter') return;
      if (ev.shiftKey) return; // Shift+Enter 换行
      if (ev.isComposing || followUpComposing || ev.keyCode === 229) return; // 输入法组合态不发送
      ev.preventDefault();
      if (!followUpSendState().disabled) submitFollowUp(ta.value);
    });
    row.appendChild(ta);
    const send = button('发送', 'btn primary small fu-send', () => {
      if (!followUpSendState().disabled) submitFollowUp(state.followUpDraft || '');
    }, '发送追问（Enter）');
    send.id = 'followUpSend';
    row.appendChild(send);
    bar.appendChild(row);
    const meta = make('div', 'fu-meta');
    meta.appendChild(make('span', 'fu-hint', '沿用首轮渠道，不重传截图 · Enter 发送，Shift+Enter 换行'));
    const warn = make('span', 'fu-warn');
    warn.id = 'followUpWarn';
    meta.appendChild(warn);
    const counter = make('span', 'fu-count');
    counter.id = 'followUpCount';
    meta.appendChild(counter);
    bar.appendChild(meta);
    container.appendChild(bar);
    updateFollowUpHeight(ta);
    refreshFollowUpBar();
  }
  function renderThreadSection(container, opts) {
    const thread = state.thread;
    if (!thread) return;
    const rounds = Array.isArray(thread.rounds) ? thread.rounds : [];
    if (rounds.length > 0) {
      const head = make('div', 'fu-thread-head');
      head.appendChild(make('div', 'section-label', '追问记录（' + rounds.length + ' 轮）'));
      head.appendChild(button('清空追问', 'link-btn', () => clearThread(), '取消在途追问并清空追问记录（首轮结果保留）'));
      container.appendChild(head);
      const list = make('div', 'fu-rounds');
      rounds.forEach((round, idx) => {
        if (!round || round.status === 'need-confirm') return;
        renderFollowUpRound(list, round, idx);
      });
      container.appendChild(list);
    }
    if (opts && opts.input === false) return;
    renderFollowUpInput(container);
  }
  function submitFollowUp(question, extra) {
    if (!state.thread) return;
    const opts = extra || {};
    const trimmed = typeof question === 'string' ? question.trim() : '';
    if (!trimmed) { showToast('error', '请输入追问内容。'); return; }
    if (state.active) { showToast('info', '正在解答中，请稍候。'); return; }
    if (state.needConfirm) return;
    if (isStale()) { showToast('error', '识别文字已修改，请先重新解答后再追问。'); return; }
    const maxChars = followUpMaxChars();
    if (Array.from(trimmed).length > maxChars) {
      showToast('error', '追问内容过长：最多 ' + maxChars + ' 个字符（不会自动截断），请精简后重试。');
      return;
    }
    const doneRounds = followUpDoneRounds();
    const roundNumber = doneRounds.length + 1;
    if (roundNumber > FOLLOW_UP_MAX_ROUNDS) { showToast('error', '已达追问轮数上限（' + FOLLOW_UP_MAX_ROUNDS + ' 轮）。'); return; }
    // 重试/确认/新追问：未完成的旧轮（错误/已停止/待确认）一律替换，不进入上下文。
    const round = { round: roundNumber, question: trimmed, status: 'searching', phase: 'searching', answer: '', sources: [], result: null, error: null };
    delete state.sourcesOpen[followUpSourcesKey(round)];
    delete state.refSourcesOpen[followUpSourcesKey(round)];
    state.thread.rounds = doneRounds.concat([round]);
    state.seq += 1;
    const id = 'ask-' + Date.now().toString(36) + '-' + state.seq;
    const followUp = {
      threadId: state.thread.id,
      round: roundNumber,
      question: trimmed,
      ocrText: state.thread.ocrText || '',
      base: {
        question: state.thread.base.question || '',
        answer: state.thread.base.answer || '',
        sources: sanitizeThreadSources(state.thread.base.sources)
      },
      history: doneRounds.map((r) => ({ question: r.question, answer: r.answer || '', sources: sanitizeThreadSources(r.sources) }))
    };
    const fuEngine = state.thread.base.engine || state.engine || 'official';
    state.active = {
      id, engine: fuEngine, engineName: state.thread.base.engineName || channelNameOf(fuEngine), phase: 'searching', stopping: false,
      followUp: { round, question: trimmed }, threadId: state.thread.id, image: false, direction: 'auto', text: trimmed,
      confirmHighReasoning: Boolean(opts.confirmHighReasoning)
    };
    state.error = null;
    state.needConfirm = null;
    state.editing = false;
    state.menu = null;
    state.recording = false;
    state.followUpDraft = '';
    state.followUpExpanded = {};
    const message = { type: 'ask', id, threadId: state.thread.id, followUp };
    if (opts.confirmHighReasoning) message.confirmHighReasoning = true;
    // 新问题提交后自动滚动到本轮追问（新问题解答）卡片。
    pendingMainScroll = { mode: 'round', round: roundNumber };
    try { api.sendToHost(message); } catch (e) {
      round.status = 'error';
      round.error = { code: 'HELPER_ERROR', message: '无法连接解答服务，请重试。', retryable: true, canSwitchEngine: false, engine: state.active ? state.active.engine : (state.engine || 'official') };
      state.active = null;
    }
    render();
  }
  function retryRound(round) {
    if (!round || !state.thread) return;
    submitFollowUp(round.question, {});
  }
  function clearRound(round) {
    if (!round || !state.thread) return;
    if (state.active && state.active.followUp && state.active.followUp.round === round) return;
    state.thread.rounds = state.thread.rounds.filter((r) => r !== round);
    delete state.sourcesOpen[followUpSourcesKey(round)];
    delete state.refSourcesOpen[followUpSourcesKey(round)];
    state.followUpDraft = round.question || '';
    state.error = null;
    state.needConfirm = null;
    render();
  }
  function clearThread() {
    cancelInFlight();
    resetThreadState();
    state.needConfirm = null;
    state.error = null;
    render();
    showToast('info', '已清空追问记录，首轮结果保留。');
  }
  function renderResultBlock(container, result) {
    const reselectLabel = state.source === 'file' ? '重新选择文件' : '重新选取';
    if (result.answer && result.answer.trim()) {
      container.appendChild(make('div', 'section-label', '回答'));
      renderAnswerInto(container, result.answer, false, 'baseAnswerBody');
    } else {
      container.appendChild(make('div', 'empty-note', '模型没有返回文字答案，请查看下方来源或重新解答。'));
    }
    if (result.overLimit) {
      container.appendChild(make('div', 'banner warn', '实际费用 ' + money(result.cost && result.cost.actual, result.cost && result.cost.currency) + ' 超过单次上限 ' + money(result.cost && result.cost.limit, result.cost && result.cost.currency) + '。本次已完成，已记录审计日志；下次请求会被上限拦截。'));
    } else if (result.cost && (result.cost.missing || result.cost.actual === null || result.cost.actual === undefined)) {
      container.appendChild(make('div', 'banner info', '模型未返回用量信息，实际费用未知；仅记录了预估费用。'));
    }
    const srcs = Array.isArray(result.sources) && result.sources.length ? result.sources : (state.sources || []);
    renderSources(container, srcs, 'main');
    container.appendChild(renderCost(result));
    const actions = make('div', 'actions');
    const copyBtn = button('复制答案', 'btn primary', () => copyText(result.answer || '', '已复制答案'));
    copyBtn.disabled = !result.answer;
    actions.appendChild(copyBtn);
    const copyOcr = button('复制原文', 'btn', () => copyText(state.ocrText, '已复制识别原文'));
    if (!state.ocrText) copyOcr.disabled = true;
    actions.appendChild(copyOcr);
    actions.appendChild(button(reselectLabel, 'btn', () => requestSelect()));
    actions.appendChild(button('重新解答', isStale() ? 'btn primary' : 'btn', () => startAsk(askCurrent())));
    container.appendChild(actions);
    if (result.query) {
      const queryLine = make('div', 'err-hint', '查询方向：' + result.query);
      queryLine.style.wordBreak = 'break-all';
      container.appendChild(queryLine);
    }
  }

  function renderMain() {
    const visible = Boolean(state.active || state.error || state.selectionError || state.needConfirm || state.result);
    if (!visible) {
      mainEl.classList.add('hidden');
      mainEl.textContent = '';
      return;
    }
    // 保留编辑框的焦点与光标位置。
    let savedSelection = null;
    const activeEl = document.activeElement;
    if (state.editing && activeEl && activeEl.id === 'ocrInput') {
      try { savedSelection = { start: activeEl.selectionStart, end: activeEl.selectionEnd }; } catch (e) { savedSelection = null; }
    }
    let savedFollowUp = null;
    if (activeEl && activeEl.id === 'followUpInput') {
      try { savedFollowUp = { start: activeEl.selectionStart, end: activeEl.selectionEnd }; } catch (e) { savedFollowUp = null; }
    }
    mainEl.classList.remove('hidden');
    mainEl.textContent = '';

    // 仅选取/识别错误时，没有 OCR 文本与引擎标签。
    const selectionOnly = state.selectionError && !state.active && !state.result && !state.error && !state.needConfirm;
    const fileSelectionError = Boolean(state.selectionError && (/^FILE_/.test(String(state.selectionError.code || '')) || state.mode === 'file' || state.source === 'file'));
    const reselectLabel = state.source === 'file' ? '重新选择文件' : '重新选取';
    // 顶部标题栏：大屏阅读入口与「识屏解答」收起键同一行，且固定在解答面板最顶部（滚动时吸顶）。
    const head = make('div', 'head');
    if (hasReaderContent()) {
      const entryBtn = button('大屏阅读', 'reader-entry-btn', () => openReader(), '进入大屏阅读（Ctrl+Shift+E）');
      entryBtn.setAttribute('aria-keyshortcuts', 'Control+Shift+E');
      head.appendChild(entryBtn);
    }
    let titleText = '识屏解答';
    if (selectionOnly) titleText = fileSelectionError ? '文件读取失败' : '识别失败';
    else if (state.needConfirm) titleText = '确认解答';
    else if (state.error && state.error.code === 'ABORTED') titleText = '已停止解答';
    head.appendChild(make('span', 'title', titleText));
    head.appendChild(make('span', 'spacer'));
    if (!selectionOnly) {
      const engine = currentEngine();
      const tag = make('span', 'tag' + (engine === 'harness' ? ' harness' : '') + (engine !== 'official' && engine !== 'harness' ? ' custom' : ''));
      tag.appendChild(make('span', 'dot'));
      tag.appendChild(make('span', '', currentEngineName()));
      if (state.result && state.result.model) tag.title = '模型：' + state.result.model;
      else if (state.active && state.active.model) tag.title = '模型：' + state.active.model;
      head.appendChild(tag);
      const staleSlot = make('span');
      staleSlot.id = 'staleTagSlot';
      if (isStale()) staleSlot.appendChild(make('span', 'tag stale-tag', '基于旧文本'));
      head.appendChild(staleSlot);
    }
    head.appendChild(button('×', 'icon-btn', () => dismissPanel(), '收起面板'));
    mainEl.appendChild(head);

    // 短词知识兜底：结果卡顶部轻提示（不显示空的来源卡片）。
    if (state.result && state.result.knowledgeFallback) {
      mainEl.appendChild(make('div', 'banner info fallback-note', '未检索到联网来源，以下基于模型知识回答'));
    }

    if (selectionOnly) {
      mainEl.appendChild(renderErrorCard(state.selectionError, true));
      restoreFocus(savedSelection, savedFollowUp);
      return;
    }

    renderFileInfo(mainEl);
    renderOcr(mainEl);

    if (state.needConfirm) {
      if (state.needConfirm.followUp && state.thread && state.result) {
        renderResultBlock(mainEl, state.result);
        renderThreadSection(mainEl, { input: false });
      }
      renderConfirm(mainEl);
      restoreFocus(savedSelection, savedFollowUp);
      return;
    }

    if (state.error) {
      if (state.error.code === 'ABORTED' && !state.answer) {
        mainEl.appendChild(renderErrorCard(state.error, false));
        restoreFocus(savedSelection, savedFollowUp);
        return;
      }
      mainEl.appendChild(renderErrorCard(state.error, false));
      if (state.error.code === 'ABORTED' && state.answer) {
        mainEl.appendChild(make('div', 'section-label', '已生成的部分内容'));
        renderAnswerInto(mainEl, state.answer, false);
        if (state.sources.length) renderSources(mainEl, state.sources, 'main');
      }
      restoreFocus(savedSelection, savedFollowUp);
      return;
    }

    if (state.active) {
      if (state.active.followUp && state.thread && state.result) {
        renderResultBlock(mainEl, state.result);
        renderThreadSection(mainEl, { input: true });
        restoreFocus(savedSelection, savedFollowUp);
        return;
      }
      renderStatus(mainEl);
      if (state.sources.length) renderSources(mainEl, state.sources, 'main');
      if (state.answer) {
        mainEl.appendChild(make('div', 'section-label', '回答（生成中）'));
        renderAnswerInto(mainEl, state.answer, true);
        const acts = make('div', 'actions');
        acts.appendChild(button('复制已生成', 'btn small', () => copyText(state.answer, '已复制已生成的内容')));
        acts.appendChild(button(reselectLabel, 'btn small', () => requestSelect()));
        mainEl.appendChild(acts);
      }
      restoreFocus(savedSelection, savedFollowUp);
      return;
    }

    const result = state.result;
    if (result) {
      renderResultBlock(mainEl, result);
      renderThreadSection(mainEl, { input: true });
    }
    restoreFocus(savedSelection, savedFollowUp);
  }

  function restoreFocus(savedSelection, savedFollowUp) {
    if (savedFollowUp) {
      const fu = document.getElementById('followUpInput');
      if (fu) {
        try { fu.focus(); fu.setSelectionRange(savedFollowUp.start, savedFollowUp.end); } catch (e) { /* ignore */ }
      }
      return;
    }
    if (!state.editing) return;
    const ta = document.getElementById('ocrInput');
    if (!ta) return;
    try {
      ta.focus();
      if (savedSelection) ta.setSelectionRange(savedSelection.start, savedSelection.end);
    } catch (e) { /* ignore */ }
  }

  function renderToast() {
    if (!state.toast) {
      toastEl.classList.add('hidden');
      toastEl.textContent = '';
      return;
    }
    toastEl.classList.remove('hidden');
    toastEl.className = 'toast ' + state.toast.kind;
    toastEl.textContent = '';
    const kind = state.toast.kind;
    const mark = kind === 'error' ? '!' : (kind === 'info' ? 'i' : '✓');
    toastEl.appendChild(make('span', 'mark', mark));
    toastEl.appendChild(make('span', 'toast-text', state.toast.message));
  }

  function render() {
    const prevMainScroll = mainEl.scrollTop;
    const scrollIntent = pendingMainScroll;
    pendingMainScroll = null;
    renderBubble();
    renderMenu();
    renderMain();
    renderToast();
    resizeNow();
    if (scrollIntent && scrollIntent.mode === 'round') {
      revealFollowUpRound(scrollIntent.round);
    } else if (scrollIntent && scrollIntent.mode === 'top') {
      mainEl.scrollTop = 0;
    } else if (prevMainScroll > 0) {
      const max = Math.max(0, mainEl.scrollHeight - mainEl.clientHeight);
      mainEl.scrollTop = Math.min(prevMainScroll, max);
    }
    resetIdleTimer();
  }

  // ------------------------------ 动作 ------------------------------
  function dismissPanel() {
    cancelInFlight();
    resetThreadState();
    state.sourcesOpen = {};
    state.refSourcesOpen = {};
    state.answer = '';
    state.answerText = '';
    state.askedOcrText = '';
    state.sources = [];
    state.result = null;
    state.error = null;
    state.needConfirm = null;
    state.selectionError = null;
    state.source = 'screen';
    state.file = null;
    state.editing = false;
    state.recording = false;
    state.menu = null;
    render();
  }

  function copyText(text, successMessage) {
    const value = String(text || '');
    if (!value) { showToast('error', '没有可复制的内容。'); return; }
    Promise.resolve(api.copyText(value)).then((res) => {
      if (res && res.ok === false) showToast('error', '复制失败，请重试。');
      else showToast('ok', successMessage || '已复制');
    }).catch(() => showToast('error', '复制失败，请重试。'));
  }

  function requestSelect() {
    if (state.busySelect) return;
    const fileMode = state.mode === 'file';
    cancelInFlight();
    resetThreadState();
    state.needConfirm = null;
    state.busySelect = true;
    state.recording = false;
    state.menu = null;
    state.editing = false;
    render();
    const start = fileMode
      ? (typeof api.pickFile === 'function' ? () => api.pickFile() : () => api.select(state.mode))
      : () => api.select(state.mode);
    Promise.resolve().then(start).then((res) => {
      state.busySelect = false;
      if (res && res.busy === true) showToast('info', fileMode ? '正在进行上一次文件读取，请稍候。' : '正在进行上一次选取，请稍候。');
      else render();
    }).catch(() => {
      state.busySelect = false;
      resetThreadState();
      state.selectionError = fileMode
        ? { code: 'FILE_READ_FAILED', message: '无法打开文件选择框，请重试。' }
        : { code: 'HELPER_ERROR', message: '无法启动屏幕选取，请重试。' };
      state.error = null;
      state.result = null;
      render();
    });
  }

  function startAsk(options) {
    const opts = options || {};
    pendingMainScroll = { mode: 'top' };
    cancelInFlight();
    resetThreadState();
    state.sourcesOpen = {};
    state.refSourcesOpen = {};
    const text = typeof opts.text === 'string' ? opts.text : state.ocrText;
    const trimmed = text.trim();
    const direction = state.direction === 'text' || state.direction === 'image' ? state.direction : 'auto';
    const fromFile = state.source === 'file' && state.file && typeof state.file === 'object';
    let useImage;
    if (opts.image !== undefined) useImage = opts.image === true;
    else if (direction === 'image') useImage = true;
    else if (direction === 'text') useImage = false;
    else if (trimmed === '') useImage = state.hasImage;
    else useImage = !state.textEdited && state.preferImage && state.hasImage;
    if (useImage && !state.hasImage) {
      state.active = null;
      state.result = null;
      state.error = { code: 'IMAGE_MISSING', message: fromFile ? '搜索方向为图像，但没有可用的文件图像，请重新选择文件。' : '搜索方向为图像，但没有可用的截图，请重新选取区域。', retryable: false, canSwitchEngine: false, engine: state.engine, engineName: channelNameOf(state.engine || 'official') };
      state.selectionError = null;
      state.needConfirm = null;
      render();
      return;
    }
    if (!trimmed && !useImage) {
      state.active = null;
      state.result = null;
      state.error = { code: 'EMPTY_TEXT', message: fromFile ? '未识别到可用文字，请重新选择文件或编辑。' : '未识别到可用文字，请重新选取或编辑。', retryable: false, canSwitchEngine: false, engine: state.engine, engineName: channelNameOf(state.engine || 'official') };
      state.selectionError = null;
      state.needConfirm = null;
      render();
      return;
    }
    state.seq += 1;
    const id = 'ask-' + Date.now().toString(36) + '-' + state.seq;
    const threadId = 'th-' + Date.now().toString(36) + '-' + state.seq;
    state.ocrText = text;
    state.imageOnly = useImage;
    state.answerText = useImage ? '' : text;
    state.askedOcrText = text;
    state.active = { id, engine: state.engine || 'official', engineName: channelNameOf(state.engine || 'official'), phase: 'searching', stopping: false, text: useImage ? '' : text, image: useImage, direction, threadId, followUp: null };
    state.answer = '';
    state.sources = [];
    state.result = null;
    state.error = null;
    state.needConfirm = null;
    state.selectionError = null;
    state.editing = false;
    state.menu = null;
    state.recording = false;
    const message = { type: 'ask', id, threadId, text: useImage ? '' : text, direction };
    message.source = fromFile ? 'file' : 'screen';
    if (fromFile) message.fileKind = state.file.kind;
    if (useImage) message.image = true;
    if (opts.confirmHighReasoning) message.confirmHighReasoning = true;
    try { api.sendToHost(message); } catch (e) {
      state.active = null;
      state.error = { code: 'HELPER_ERROR', message: '无法连接解答服务，请重试。', retryable: true, canSwitchEngine: false, engine: state.engine, engineName: channelNameOf(state.engine || 'official') };
    }
    render();
  }

  function askCurrent(extra) {
    const opts = extra || {};
    return Object.assign({ text: state.ocrText }, opts);
  }

  function switchAndRetry(engine) {
    // 只接受当前启用的渠道；不存在/已停用时回退内置官方。
    const found = findAvailableChannel(engine);
    const next = found ? found.id : 'official';
    state.engine = next;
    state.menu = null;
    try { api.sendToHost({ type: 'set-engine', engine: next }); } catch (e) { /* ignore */ }
    startAsk(askCurrent());
  }

  // ------------------------------ 流式回答局部更新 ------------------------------
  function updateStreaming() {
    const active = state.active;
    if (!active) { render(); return; }
    catEl.dataset.state = 'thinking';
    if (active.followUp) {
      const round = active.followUp.round;
      const fuStatus = mainEl.querySelector('.fu-active .fu-status-text');
      if (fuStatus) fuStatus.textContent = '正在组织答案…';
      const fuBody = document.getElementById('followUpAnswerBody');
      if (!fuBody) { render(); return; }
      renderMarkdown(round.answer || '', fuBody, { refKey: followUpSourcesKey(round) });
      if (!fuBody.querySelector('.stream-caret')) fuBody.appendChild(make('span', 'stream-caret'));
      resizeNow();
      return;
    }
    const answerEl = document.getElementById('answerBody');
    const statusEl = mainEl.querySelector('.status-text');
    if (statusEl) statusEl.textContent = '正在组织答案…';
    if (!answerEl) { render(); return; }
    renderMarkdown(state.answer, answerEl, { refKey: 'main' });
    if (!answerEl.querySelector('.stream-caret')) answerEl.appendChild(make('span', 'stream-caret'));
    resizeNow();
  }

  // ------------------------------ 大屏阅读 ------------------------------
  function readerCharCount(text) { return Array.from(String(text || '')).length; }
  function readerAnswerText() {
    if (state.result && typeof state.result.answer === 'string') return state.result.answer;
    return typeof state.answer === 'string' ? state.answer : '';
  }
  function splitReaderReferences() {
    const answer = readerAnswerText();
    if (!ReferenceCollapse || typeof ReferenceCollapse.splitReferences !== 'function') return { answer, body: answer, split: null };
    const split = ReferenceCollapse.splitReferences(answer);
    return split ? { answer, body: split.body, split } : { answer, body: answer, split: null };
  }
  function hasReaderContent() {
    if (state.active || state.result) return true;
    return Boolean(state.error && state.error.code === 'ABORTED' && state.answer);
  }
  function readerEngine() {
    return currentEngine();
  }
  function readerStatusLabel() {
    if (state.active) {
      if (state.active.stopping) return '正在停止…';
      return state.active.phase === 'thinking' ? '生成中 · 正在组织答案…' : '生成中 · 正在联网搜索…';
    }
    if (state.error && state.error.code === 'ABORTED') return '已停止';
    if (state.result) return '已完成';
    return '';
  }
  function applyReaderFont() {
    const font = ReaderModel ? ReaderModel.clampReaderFont(state.readerFontSize) : 16;
    readerContentEl.style.setProperty('--reader-font-size', font + 'px');
  }
  function applyReaderFillClass() {
    readerEl.classList.toggle('is-fill', Boolean(state.reader.fill));
  }
  function cancelReaderFrame() {
    if (readerFrame) { window.cancelAnimationFrame(readerFrame); readerFrame = 0; }
  }
  function resetReaderRuntime() {
    cancelReaderFrame();
    state.reader.chunks = [];
    state.reader.toc = [];
    state.reader.visibleCount = 0;
    state.reader.preparedAnswer = null;
    state.reader.streaming = false;
    state.reader.fill = false;
    if (state.refSourcesOpen) delete state.refSourcesOpen.reader;
  }
  function openReader() {
    if (state.reader.open) return;
    if (!hasReaderContent()) return;
    if (!ReaderModel) { showToast('error', '大屏阅读组件不可用，请重试。'); return; }
    if (state.idle || state.idleTransition) wakeIdle(true);
    clearIdleTimer();
    resetReaderRuntime();
    state.reader.open = true;
    state.reader.streaming = Boolean(state.active);
    document.body.classList.add('reader-open');
    readerEl.classList.remove('hidden');
    readerScrollEl.scrollTop = 0;
    renderReader(false);
    try {
      Promise.resolve(api.readerOpen({ fill: false })).then((res) => {
        if (res && res.ok === false && state.reader.open) closeReaderFromHost();
      }).catch(() => { if (state.reader.open) closeReaderFromHost(); });
    } catch (e) { closeReaderFromHost(); }
  }
  // 仅收起阅读视图（不再次调用 IPC）：用于渲染层主动关闭或主进程窗口关闭事件。
  function closeReaderFromHost() {
    if (!state.reader.open) return;
    state.reader.open = false;
    resetReaderRuntime();
    document.body.classList.remove('reader-open');
    readerEl.classList.add('hidden');
    readerHeadEl.textContent = '';
    readerTocEl.classList.add('hidden');
    readerTocEl.textContent = '';
    readerContentEl.textContent = '';
    readerScrollEl.scrollTop = 0;
    resetIdleTimer();
    render();
  }
  function closeReader() {
    if (!state.reader.open) return;
    closeReaderFromHost();
    try {
      Promise.resolve(api.readerClose()).then(() => { if (!state.reader.open) resizeNow(); }).catch(() => { resizeNow(); });
    } catch (e) { resizeNow(); }
  }
  function toggleReader() {
    if (state.reader.open) closeReader();
    else if (hasReaderContent()) openReader();
  }
  function renderReaderHeader() {
    if (!state.reader.open || !readerHeadEl) return;
    const engine = readerEngine();
    const minFont = ReaderModel ? ReaderModel.READER_FONT_MIN : 13;
    const maxFont = ReaderModel ? ReaderModel.READER_FONT_MAX : 24;
    const font = ReaderModel ? ReaderModel.clampReaderFont(state.readerFontSize) : 16;
    readerHeadEl.textContent = '';
    readerHeadEl.appendChild(button('返回浮窗', 'btn small reader-back', () => closeReader(), '返回浮窗卡片（Esc）'));
    const grip = make('span', 'reader-grip');
    grip.setAttribute('aria-hidden', 'true');
    grip.title = state.reader.fill ? '铺满模式下不可拖动，点击「还原」后可拖动' : '按住标题栏空白处拖动窗口';
    readerHeadEl.appendChild(grip);
    readerHeadEl.appendChild(make('span', 'reader-title', '大屏阅读'));
    const tag = make('span', 'tag' + (engine === 'harness' ? ' harness' : '') + (engine !== 'official' && engine !== 'harness' ? ' custom' : ''));
    tag.appendChild(make('span', 'dot'));
    tag.appendChild(make('span', '', currentEngineName()));
    readerHeadEl.appendChild(tag);
    const status = readerStatusLabel();
    if (status) readerHeadEl.appendChild(make('span', 'reader-status', status));
    readerHeadEl.appendChild(make('span', 'spacer'));
    const aMinus = button('A−', 'btn small reader-font-btn', () => changeReaderFont(-1), '减小字号');
    aMinus.disabled = font <= minFont;
    readerHeadEl.appendChild(aMinus);
    readerHeadEl.appendChild(make('span', 'reader-font-label', font + 'px'));
    const aPlus = button('A+', 'btn small reader-font-btn', () => changeReaderFont(1), '增大字号');
    aPlus.disabled = font >= maxFont;
    readerHeadEl.appendChild(aPlus);
    const copy = button('复制全文', 'btn small reader-copy-btn', () => copyText(readerAnswerText(), '已复制全文'), '复制当前答案全文');
    copy.disabled = readerAnswerText() === '';
    readerHeadEl.appendChild(copy);
    readerHeadEl.appendChild(button(state.reader.fill ? '还原' : '铺满', 'btn small reader-fill-btn', () => toggleReaderFill(), state.reader.fill ? '还原为舒适窗口尺寸' : '铺满整个屏幕工作区'));
  }
  function changeReaderFont(delta) {
    if (!ReaderModel) return;
    const current = ReaderModel.clampReaderFont(state.readerFontSize);
    const next = ReaderModel.clampReaderFont(current + delta);
    if (next === current) { renderReaderHeader(); return; }
    state.readerFontSize = next;
    applyReaderFont();
    renderReaderHeader();
    try { api.sendToHost({ type: 'set-reader-font', fontSize: next }); } catch (e) { /* ignore */ }
  }
  function toggleReaderFill() {
    if (!state.reader.open) return;
    const next = !state.reader.fill;
    state.reader.fill = next;
    applyReaderFillClass();
    renderReaderHeader();
    const revert = () => { state.reader.fill = !next; applyReaderFillClass(); renderReaderHeader(); };
    try {
      Promise.resolve(api.readerFill(next)).then((res) => {
        if (res && res.ok === false) { revert(); return; }
        if (res && typeof res.fill === 'boolean' && res.fill !== state.reader.fill) {
          state.reader.fill = res.fill;
          applyReaderFillClass();
          renderReaderHeader();
        }
      }).catch(revert);
    } catch (e) { revert(); }
  }
  function prepareReaderChunks(answer, visibleCount) {
    const refSplit = ReferenceCollapse && typeof ReferenceCollapse.splitReferences === 'function'
      ? ReferenceCollapse.splitReferences(answer)
      : null;
    const bodyText = refSplit ? refSplit.body : answer;
    const prepared = ReaderModel.prepareReaderContent(bodyText, { maxChars: READER_MAX_CHARS, initialChars: READER_INITIAL_CHARS });
    state.reader.chunks = prepared.chunks;
    state.reader.toc = prepared.toc;
    state.reader.preparedAnswer = answer;
    const total = prepared.chunks.length;
    let visible = typeof visibleCount === 'number' ? visibleCount : prepared.initialCount;
    visible = Math.max(1, Math.min(total, visible));
    state.reader.visibleCount = total === 0 ? 0 : visible;
    return prepared;
  }
  function renderReaderEmpty() {
    readerTocEl.classList.add('hidden');
    readerTocEl.textContent = '';
    readerContentEl.textContent = '';
    const ph = make('div', 'reader-placeholder');
    let msg = '正在等待答案…';
    if (state.error && state.error.code === 'ABORTED') msg = '已停止本次解答，没有已生成的内容。';
    else if (state.result) msg = '模型没有返回文字答案。';
    else if (state.active) msg = readerStatusLabel() || '正在等待答案…';
    ph.appendChild(make('span', '', msg));
    readerContentEl.appendChild(ph);
    readerScrollEl.scrollTop = 0;
  }
  // 生成中：整篇按 Markdown 重绘，rAF 合帧并保留 scrollTop（贴近底部时跟随流式滚动）。
  function renderReaderStreaming() {
    const scroll = readerScrollEl;
    const prevTop = scroll.scrollTop;
    const prevHeight = scroll.scrollHeight;
    const prevClient = scroll.clientHeight;
    const atBottom = prevHeight <= prevClient + 4 || (prevHeight - prevTop - prevClient) < 24;
    const { answer, body: bodyText, split: refSplit } = splitReaderReferences();
    readerTocEl.classList.add('hidden');
    readerTocEl.textContent = '';
    readerContentEl.textContent = '';
    applyReaderFont();
    const status = readerStatusLabel() || '正在生成…';
    if (!answer) {
      const ph = make('div', 'reader-placeholder');
      ph.appendChild(make('span', 'spinner'));
      ph.appendChild(make('span', '', status));
      readerContentEl.appendChild(ph);
    } else {
      const live = make('div', 'reader-live');
      live.appendChild(make('span', 'spinner'));
      live.appendChild(make('span', '', status));
      readerContentEl.appendChild(live);
      if (bodyText) {
        const body = make('div', 'answer reader-answer');
        renderMarkdown(bodyText, body, { noReferences: true, refKey: 'reader' });
        body.appendChild(make('span', 'stream-caret'));
        readerContentEl.appendChild(body);
      }
      if (refSplit) {
        const refs = make('div', 'reader-refs');
        renderReferenceSources(refs, refSplit, 'reader');
        readerContentEl.appendChild(refs);
      }
    }
    if (atBottom) scroll.scrollTop = scroll.scrollHeight;
    else scroll.scrollTop = prevTop;
  }
  function renderReaderToc() {
    const toc = state.reader.toc || [];
    readerTocEl.textContent = '';
    if (!state.reader.open || toc.length <= 1) { readerTocEl.classList.add('hidden'); return; }
    readerTocEl.classList.remove('hidden');
    readerTocEl.appendChild(make('div', 'reader-toc-label', '目录'));
    toc.forEach((entry, idx) => {
      const level = Math.max(1, Math.min(4, entry.level || 1));
      readerTocEl.appendChild(button(String(entry.title || '未命名小节'), 'reader-toc-item level-' + level, () => gotoReaderSection(idx), entry.title || ''));
    });
  }
  function gotoReaderSection(index) {
    const entry = state.reader.toc[index];
    if (!entry) return;
    if (entry.chunkIndex >= state.reader.visibleCount) {
      const keepTop = readerScrollEl.scrollTop;
      state.reader.visibleCount = Math.min(state.reader.chunks.length, entry.chunkIndex + 1);
      renderReaderChunked({ restoreScrollTop: keepTop });
    }
    const anchor = document.getElementById('readerSec' + index);
    if (anchor) {
      const top = anchor.getBoundingClientRect().top - readerScrollEl.getBoundingClientRect().top + readerScrollEl.scrollTop;
      readerScrollEl.scrollTop = Math.max(0, top - 10);
    }
  }
  function loadMoreReaderChunks() {
    const chunks = state.reader.chunks || [];
    if (state.reader.visibleCount >= chunks.length) return;
    let next = state.reader.visibleCount;
    let acc = 0;
    while (next < chunks.length && acc < READER_INITIAL_CHARS) { acc += readerCharCount(chunks[next]); next += 1; }
    const keepTop = readerScrollEl.scrollTop;
    state.reader.visibleCount = next;
    renderReaderChunked({ restoreScrollTop: keepTop });
  }
  function renderReaderChunked(options) {
    const opts = options || {};
    const scroll = readerScrollEl;
    const keepTop = typeof opts.restoreScrollTop === 'number' ? opts.restoreScrollTop : scroll.scrollTop;
    const followBottom = opts.followBottom === true;
    const chunks = state.reader.chunks || [];
    const visible = Math.max(0, Math.min(chunks.length, state.reader.visibleCount || 0));
    readerContentEl.textContent = '';
    applyReaderFont();
    if (state.result && state.result.knowledgeFallback) {
      readerContentEl.appendChild(make('div', 'banner info fallback-note', '未检索到联网来源，以下基于模型知识回答'));
    }
    const toc = state.reader.toc || [];
    for (let i = 0; i < visible; i++) {
      const chunkEl = make('div', 'answer reader-chunk');
      renderMarkdown(chunks[i], chunkEl, { noReferences: true, refKey: 'reader' });
      for (let t = 0; t < toc.length; t++) {
        if (toc[t].chunkIndex === i) {
          const heading = chunkEl.querySelector('h1, h2, h3, h4');
          if (heading) heading.id = 'readerSec' + t;
        }
      }
      readerContentEl.appendChild(chunkEl);
    }
    if (visible < chunks.length) {
      let remaining = 0;
      for (let i = visible; i < chunks.length; i++) remaining += readerCharCount(chunks[i]);
      const more = make('div', 'reader-more');
      more.appendChild(button('继续加载剩余内容（约 ' + remaining + ' 字）', 'btn reader-more-btn', () => loadMoreReaderChunks(), '加载尚未显示的分块'));
      readerContentEl.appendChild(more);
    }
    const refSplit = ReferenceCollapse && typeof ReferenceCollapse.splitReferences === 'function'
      ? ReferenceCollapse.splitReferences(readerAnswerText())
      : null;
    if (refSplit) {
      const refs = make('div', 'reader-refs');
      renderReferenceSources(refs, refSplit, 'reader');
      readerContentEl.appendChild(refs);
    }
    renderReaderToc();
    const maxScroll = Math.max(0, scroll.scrollHeight - scroll.clientHeight);
    if (followBottom) scroll.scrollTop = scroll.scrollHeight;
    else scroll.scrollTop = Math.min(Math.max(0, keepTop), maxScroll);
  }
  // 完成/取消后重建分块：按原滚动比例尽量保留阅读位置；原本在底部则继续停留在底部。
  function rebuildReaderAfterDone() {
    const answer = readerAnswerText();
    const scroll = readerScrollEl;
    const prevTop = scroll.scrollTop;
    const prevHeight = scroll.scrollHeight;
    const prevClient = scroll.clientHeight;
    const wasAtBottom = prevHeight > prevClient + 4 && (prevHeight - prevTop - prevClient) < 24;
    const prepared = prepareReaderChunks(answer, 1);
    const total = prepared.chunks.length;
    const initial = Math.max(1, Math.min(total, prepared.initialCount || 1));
    let visible = initial;
    let restoreTop = 0;
    let followBottom = false;
    if (wasAtBottom) {
      visible = total;
      followBottom = true;
    } else if (prevTop > 0 && prevHeight > 0) {
      const totalChars = prepared.chunks.reduce((n, c) => n + readerCharCount(c), 0);
      const targetChars = Math.ceil(((prevTop + prevClient) / prevHeight) * totalChars);
      let acc = 0;
      let count = 0;
      for (const chunk of prepared.chunks) { count += 1; acc += readerCharCount(chunk); if (acc >= targetChars) break; }
      visible = Math.max(initial, Math.min(total, count));
      restoreTop = prevTop;
    }
    state.reader.visibleCount = total === 0 ? 0 : Math.max(1, Math.min(total, visible));
    state.reader.streaming = false;
    renderReaderChunked({ restoreScrollTop: restoreTop, followBottom });
  }
  function renderReader(preserveScroll) {
    if (!state.reader.open) return;
    applyReaderFont();
    applyReaderFillClass();
    renderReaderHeader();
    if (state.active) { renderReaderStreaming(); return; }
    const answer = readerAnswerText();
    if (answer === '') { renderReaderEmpty(); return; }
    if (preserveScroll) { rebuildReaderAfterDone(); return; }
    prepareReaderChunks(answer);
    state.reader.streaming = false;
    renderReaderChunked({ restoreScrollTop: 0 });
  }
  function scheduleReaderStreamingRender() {
    if (!state.reader.open || readerFrame) return;
    readerFrame = window.requestAnimationFrame(() => {
      readerFrame = 0;
      if (!state.reader.open || !state.active) return;
      renderReaderStreaming();
      renderReaderHeader();
    });
  }
  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return target.isContentEditable === true;
  }
  // 本地快捷键：Ctrl+Shift+E 开关大屏阅读，Esc 返回浮窗；输入框/录制快捷键时不触发。
  window.addEventListener('keydown', (event) => {
    if (state.recording) return;
    if (isEditableTarget(event.target)) return;
    if (event.key === 'Escape') {
      if (!state.reader.open) return;
      event.preventDefault();
      event.stopPropagation();
      closeReader();
      return;
    }
    if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey && (event.code === 'KeyE' || String(event.key).toLowerCase() === 'e')) {
      event.preventDefault();
      event.stopPropagation();
      toggleReader();
    }
  });
  // 阅读到接近底部时自动加载下一批分块（也可点“继续加载”按钮）。
  readerScrollEl.addEventListener('scroll', () => {
    if (!state.reader.open || state.active) return;
    if (state.reader.visibleCount >= (state.reader.chunks || []).length) return;
    const s = readerScrollEl;
    if (s.scrollHeight - s.scrollTop - s.clientHeight < 64) loadMoreReaderChunks();
  }, { passive: true });

  // ------------------------------ 事件绑定 ------------------------------
  modeBtn.addEventListener('click', () => {
    if (state.recording) return;
    state.menu = state.menu === 'mode' ? null : 'mode';
    render();
  });
  directionBtn.addEventListener('click', () => {
    if (state.recording) return;
    state.menu = state.menu === 'direction' ? null : 'direction';
    render();
  });
  engineBtn.addEventListener('click', () => {
    if (state.recording) return;
    state.menu = state.menu === 'engine' ? null : 'engine';
    render();
  });
  hotkeyBtn.addEventListener('click', () => {
    state.recording = !state.recording;
    state.menu = null;
    render();
  });
  selectBtn.addEventListener('click', () => { requestSelect(); });
  function cancelIdleDrag() {
    if (!idleDrag) return;
    const drag = idleDrag;
    idleDrag = null;
    document.body.classList.remove('idle-dragging');
    try { if (idleEl.hasPointerCapture && idleEl.hasPointerCapture(drag.pointerId)) idleEl.releasePointerCapture(drag.pointerId); } catch (e) { /* ignore */ }
    try { api.idleDragEnd(); } catch (e) { /* ignore */ }
  }
  function endIdleDrag(event, cancelled) {
    if (!idleDrag) return;
    if (event && event.pointerId !== undefined && event.pointerId !== idleDrag.pointerId) return;
    const drag = idleDrag;
    idleDrag = null;
    document.body.classList.remove('idle-dragging');
    try { if (idleEl.hasPointerCapture && idleEl.hasPointerCapture(drag.pointerId)) idleEl.releasePointerCapture(drag.pointerId); } catch (e) { /* ignore */ }
    let moved = drag.moved;
    try { const res = api.idleDragEnd(); if (res && res.moved) moved = true; } catch (e) { /* ignore */ }
    if (moved || cancelled) {
      suppressIdleClick = true;
      window.setTimeout(() => { suppressIdleClick = false; }, 600);
    }
  }
  idleEl.addEventListener('pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (!state.idle || state.idleTransition) return;
    suppressIdleClick = false;
    idleDrag = { pointerId: event.pointerId, startX: event.screenX, startY: event.screenY, moved: false };
    document.body.classList.add('idle-dragging');
    try { idleEl.setPointerCapture(event.pointerId); } catch (e) { /* ignore */ }
    try { api.idleDragStart(); } catch (e) { /* ignore */ }
    event.preventDefault();
  });
  idleEl.addEventListener('pointermove', (event) => {
    if (!idleDrag || event.pointerId !== idleDrag.pointerId) return;
    if (Math.abs(event.screenX - idleDrag.startX) >= 4 || Math.abs(event.screenY - idleDrag.startY) >= 4) idleDrag.moved = true;
  });
  idleEl.addEventListener('pointerup', (event) => endIdleDrag(event, false));
  idleEl.addEventListener('pointercancel', (event) => endIdleDrag(event, true));
  idleEl.addEventListener('lostpointercapture', (event) => endIdleDrag(event, false));
  idleEl.addEventListener('click', (event) => {
    event.preventDefault();
    if (suppressIdleClick) { suppressIdleClick = false; return; }
    if (idleDrag) return;
    wakeIdle(false);
  });
  idleEl.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      wakeIdle(false);
    }
  });

  // 用户对浮窗的任何操作都重置待机计时；鼠标在窗口上移动时做节流处理。
  window.addEventListener('pointermove', noteActivity, { passive: true });
  window.addEventListener('pointerdown', noteActivity, true);
  window.addEventListener('wheel', noteActivity, { passive: true });
  window.addEventListener('keydown', noteActivity, true);

  document.addEventListener('pointerdown', (event) => {
    if (!state.menu) return;
    if (menuEl.contains(event.target) || modeBtn.contains(event.target) || directionBtn.contains(event.target) || engineBtn.contains(event.target)) return;
    state.menu = null;
    render();
  });

  window.addEventListener('keydown', (event) => {
    if (!state.recording) return;
    const key = event.key;
    const mods = [];
    if (event.ctrlKey) mods.push('Control');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    if (event.metaKey) mods.push('Super');
    if (key === 'Control' || key === 'Alt' || key === 'Shift' || key === 'Meta' || key === 'AltGraph' || key === 'CapsLock') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (key === 'Escape' && mods.length === 0) {
      event.preventDefault();
      event.stopPropagation();
      state.recording = false;
      render();
      return;
    }
    let accelKey = null;
    const code = event.code || '';
    if (/^Key[A-Z]$/.test(code)) accelKey = code.slice(3);
    else if (/^Digit[0-9]$/.test(code)) accelKey = code.slice(5);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) accelKey = key.toUpperCase();
    else {
      const map = {
        ' ': 'Space', 'ArrowUp': 'Up', 'ArrowDown': 'Down', 'ArrowLeft': 'Left', 'ArrowRight': 'Right',
        'Enter': 'Return', 'Tab': 'Tab', 'Backspace': 'Backspace', 'Delete': 'Delete', 'Insert': 'Insert',
        'Home': 'Home', 'End': 'End', 'PageUp': 'PageUp', 'PageDown': 'PageDown', 'Escape': 'Escape',
        'PrintScreen': 'PrintScreen', 'Pause': 'Pause'
      };
      if (Object.prototype.hasOwnProperty.call(map, key)) accelKey = map[key];
      else if (typeof key === 'string' && key.length === 1 && key.trim() !== '') accelKey = key.toUpperCase();
    }
    if (!accelKey) { event.preventDefault(); event.stopPropagation(); return; }
    const isFunctionKey = /^F[0-9]+$/.test(accelKey);
    if (mods.length === 0 && !isFunctionKey) {
      event.preventDefault();
      event.stopPropagation();
      showToast('error', '请同时按下 Ctrl / Alt / Shift 等修饰键（F1–F24 除外）。');
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const accel = mods.concat([accelKey]).join('+');
    state.recording = false;
    state.hotkey = accel;
    state.hotkeyDisplay = displayFromAccel(accel);
    try { api.sendToHost({ type: 'save-hotkey', hotkey: accel }); } catch (e) { /* ignore */ }
    render();
  }, true);

  // ------------------------------ 宿主消息 ------------------------------
  api.onHostMessage((message) => {
    if (!message || typeof message !== 'object') return;
    const type = message.type;
    if (type === 'state') {
      const summary = message.configSummary && typeof message.configSummary === 'object' ? message.configSummary : null;
      if (summary) state.configSummary = summary;
      if (message.state && typeof message.state === 'object') {
        const rawEngine = message.state.engine;
        const knownBuiltin = rawEngine === 'official' || rawEngine === 'harness';
        const knownCustom = Boolean(summary && Array.isArray(summary.channels) && summary.channels.some((ch) => ch && ch.id === rawEngine && ch.enabled !== false));
        if (typeof rawEngine === 'string' && rawEngine) {
          // 渠道已停用/删除/不存在（或配置损坏）时回退内置官方。
          state.engine = knownBuiltin || knownCustom ? rawEngine : 'official';
        }
        if (message.state.mode === 'frame' || message.state.mode === 'fullscreen' || message.state.mode === 'file') state.mode = message.state.mode;
        if (message.state.direction === 'auto' || message.state.direction === 'text' || message.state.direction === 'image') state.direction = message.state.direction;
        if (typeof message.state.hotkey === 'string' && message.state.hotkey) state.hotkey = message.state.hotkey;
        if (typeof message.state.readerFontSize === 'number' && Number.isFinite(message.state.readerFontSize)) {
          state.readerFontSize = ReaderModel ? ReaderModel.clampReaderFont(message.state.readerFontSize) : 16;
          if (state.reader.open) { applyReaderFont(); renderReaderHeader(); }
        }
      }
      if (typeof message.hotkeyDisplay === 'string' && message.hotkeyDisplay) state.hotkeyDisplay = message.hotkeyDisplay;
      if (summary) {
        const idleSeconds = Number(summary.idleTimeoutSeconds);
        if (Number.isFinite(idleSeconds)) state.idleTimeoutSeconds = idleSeconds;
        const animSeconds = Number(summary.idleAnimationIntervalSeconds);
        if (Number.isFinite(animSeconds) && animSeconds > 0) {
          const changed = state.idleAnimationIntervalSeconds !== animSeconds;
          state.idleAnimationIntervalSeconds = animSeconds;
          if (changed && state.idle) scheduleIdleFrame();
        }
      }
      state.configError = message.configError || null;
      if (state.configError) {
        const sig = String(state.configError.message || state.configError.code || '');
        if (sig && sig !== lastConfigErrorShown) {
          lastConfigErrorShown = sig;
          showToast('error', '预算配置有误：' + sig + '（请在 DSH 设置 → 识屏搜索 修正）');
          return;
        }
      } else {
        lastConfigErrorShown = '';
      }
      render();
      return;
    }
    if (type === 'toast') { showToast(message.kind || 'info', message.message || ''); return; }
    if (type === 'status') {
      if (state.active && message.id === state.active.id) {
        if (message.phase === 'thinking' || message.phase === 'searching') state.active.phase = message.phase;
        if (state.active.followUp) {
          const statusEl = mainEl.querySelector('.fu-active .fu-status-text');
          if (statusEl && !state.active.stopping) statusEl.textContent = state.active.phase === 'thinking' ? '正在组织答案…' : '正在联网搜索（沿用首轮渠道，不重传截图）…';
          return;
        }
        render();
        if (state.reader.open) scheduleReaderStreamingRender();
      }
      return;
    }
    if (type === 'sources') {
      if (state.active && message.id === state.active.id) {
        const list = Array.isArray(message.sources) ? message.sources : [];
        if (state.active.followUp) state.active.followUp.round.sources = list;
        else state.sources = list;
        render();
      }
      return;
    }
    if (type === 'delta') {
      if (state.active && message.id === state.active.id) {
        const chunk = typeof message.text === 'string' ? message.text : '';
        if (state.active.followUp) state.active.followUp.round.answer += chunk;
        else state.answer += chunk;
        state.active.phase = 'thinking';
        if (state.reader.open) scheduleReaderStreamingRender();
        else updateStreaming();
      }
      return;
    }
    if (type === 'done') {
      if (state.active && message.id === state.active.id) {
        const active = state.active;
        const fu = active.followUp || null;
        const fuRound = fu ? fu.round : null;
        const fallbackAnswer = fuRound ? (fuRound.answer || '') : state.answer;
        const fallbackSources = fuRound ? (fuRound.sources || []) : state.sources;
        const doneEngine = message.engine || active.engine || state.engine;
        const result = {
          engine: doneEngine,
          engineName: message.engineName || channelNameOf(doneEngine, active.engineName),
          answer: typeof message.answer === 'string' ? message.answer : fallbackAnswer,
          sources: Array.isArray(message.sources) ? message.sources : fallbackSources,
          query: message.query || '',
          usage: message.usage || {},
          cost: message.cost || {},
          overLimit: Boolean(message.overLimit),
          inputKind: message.inputKind || 'text',
          direction: message.direction || active.direction || 'auto',
          model: message.model || '',
          knowledgeFallback: Boolean(message.knowledgeFallback)
        };
        if (fu && fuRound) {
          fuRound.status = 'done';
          fuRound.phase = 'done';
          fuRound.answer = result.answer;
          fuRound.sources = result.sources;
          fuRound.result = result;
          fuRound.error = null;
          state.active = null;
          state.needConfirm = null;
          state.followUpExpanded = {};
          render();
          return;
        }
        state.result = result;
        state.answer = state.result.answer;
        state.sources = state.result.sources;
        state.active = null;
        state.error = null;
        state.needConfirm = null;
        state.thread = {
          id: active.threadId || ('th-' + Date.now().toString(36)),
          ocrText: state.ocrText,
          base: {
            question: result.query || '',
            answer: result.answer,
            sources: result.sources,
            engine: result.engine,
            engineName: result.engineName || channelNameOf(result.engine, active.engineName)
          },
          rounds: []
        };
        if (state.reader.open) { renderReader(true); render(); } else render();
      }
      return;
    }
    if (type === 'need-confirm') {
      if (state.active && message.id === state.active.id) {
        const active = state.active;
        const fu = active.followUp || null;
        if (fu) {
          const round = fu.round;
          round.status = 'need-confirm';
          round.phase = 'need-confirm';
          state.needConfirm = {
            id: message.id,
            effort: message.effort,
            estimated: message.estimated,
            currency: message.currency,
            limit: message.limit,
            engine: message.engine || active.engine || state.engine,
            text: fu.question || '',
            image: false,
            followUp: { round: round.round, question: fu.question || '' }
          };
          state.active = null;
          state.error = null;
          render();
          return;
        }
        state.needConfirm = {
          id: message.id,
          effort: message.effort,
          estimated: message.estimated,
          currency: message.currency,
          limit: message.limit,
          engine: message.engine || active.engine || state.engine,
          engineName: message.engineName || channelNameOf(message.engine || active.engine || state.engine, active.engineName),
          text: state.answerText,
          image: Boolean(active.image)
        };
        state.active = null;
        state.answer = '';
        state.result = null;
        state.error = null;
        if (state.reader.open) closeReader(); else render();
      }
      return;
    }
    if (type === 'error') {
      const id = message.id;
      if (id === null || id === undefined) {
        showToast('error', message.message || '操作失败。');
        return;
      }
      if (!state.active || id !== state.active.id) {
        // 旧请求的事件直接丢弃。
        return;
      }
      const active = state.active;
      const aborted = message.code === 'ABORTED';
      const fu = active.followUp || null;
      if (fu) {
        const round = fu.round;
        round.status = aborted ? 'aborted' : 'error';
        round.phase = round.status;
        round.error = {
          code: message.code || 'SEARCH_FAILED',
          message: message.message || '追问失败，请稍后重试。',
          detail: message.detail,
          engine: message.engine || active.engine || state.engine,
          retryable: message.retryable,
          canSwitchEngine: false
        };
        if (!aborted) {
          round.answer = '';
          round.sources = [];
        }
        state.active = null;
        state.error = null;
        state.needConfirm = null;
        render();
        return;
      }
      state.active = null;
      state.error = {
        code: message.code || 'SEARCH_FAILED',
        message: message.message || '解答失败，请稍后重试。',
        detail: message.detail,
        engine: message.engine || active.engine || state.engine,
        engineName: message.engineName || channelNameOf(message.engine || active.engine || state.engine, active.engineName),
        retryable: message.retryable,
        canSwitchEngine: message.canSwitchEngine
      };
      if (!aborted) {
        state.answer = '';
        state.sources = [];
      }
      state.result = null;
      state.needConfirm = null;
      if (state.reader.open) {
        if (aborted) { renderReader(true); render(); } else closeReader();
      } else render();
      return;
    }
  });

  api.onSelectionEvent((event) => {
    if (!event || typeof event !== 'object') return;
    const type = event.type;
    if (type === 'selection:result') {
      if (state.idle || state.idleTransition) wakeIdle(true);
      cancelInFlight();
      resetThreadState();
      state.busySelect = false;
      state.preferImage = Boolean(event.preferImage !== undefined ? event.preferImage : event.imageOnly);
      state.hasImage = Boolean(event.hasImage !== undefined ? event.hasImage : event.imageOnly);
      state.imageOnly = state.preferImage;
      state.textEdited = false;
      state.ocrText = typeof event.text === 'string' ? event.text : '';
      state.answerText = '';
      state.askedOcrText = '';
      state.editing = false;
      state.menu = null;
      state.active = null;
      state.answer = '';
      state.sources = [];
      state.sourcesOpen = {};
      state.refSourcesOpen = {};
      state.result = null;
      state.error = null;
      state.needConfirm = null;
      state.selectionError = null;
      state.source = event.source === 'file' ? 'file' : 'screen';
      state.file = state.source === 'file' && event.file && typeof event.file === 'object' ? event.file : null;
      startAsk({ text: state.ocrText });
      if (state.reader.open) {
        if (state.active) {
          readerScrollEl.scrollTop = 0;
          state.reader.streaming = true;
          renderReader(false);
        } else if (state.error && state.error.code !== 'ABORTED') {
          closeReader();
        } else {
          renderReader(false);
        }
      }
      notifySelectionReady();
      return;
    }
    if (type === 'selection:cancel') {
      state.busySelect = false;
      render();
      return;
    }
    if (type === 'selection:error') {
      if (state.idle || state.idleTransition) wakeIdle(true);
      cancelInFlight();
      resetThreadState();
      state.busySelect = false;
      state.imageOnly = false;
      state.preferImage = false;
      state.hasImage = false;
      state.textEdited = false;
      if (state.mode === 'file' || /^FILE_/.test(String(event.code || ''))) { state.source = 'file'; state.file = null; }
      state.askedOcrText = '';
      state.selectionError = { code: event.code || 'OCR_FAILED', message: event.message || '识别失败，请重试。' };
      state.active = null;
      state.answer = '';
      state.sources = [];
      state.result = null;
      state.error = null;
      state.needConfirm = null;
      if (state.reader.open) closeReader(); else render();
      notifySelectionReady();
      return;
    }
    if (type === 'toast') { showToast(event.kind || 'info', event.message || ''); return; }
  });

  // 初始渲染并获取宿主状态。
  if (typeof api.onReaderEvent === 'function') {
    api.onReaderEvent((event) => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'reader:close') {
        if (state.reader.open) closeReaderFromHost();
        return;
      }
      if (event.type === 'reader:fill' || event.type === 'reader:open') {
        if (!state.reader.open) return;
        state.reader.fill = event.fill === true;
        applyReaderFillClass();
        renderReaderHeader();
      }
    });
  }
  if (typeof ResizeObserver === 'function') {
    const stackObserver = new ResizeObserver(() => { resizeNow(); });
    stackObserver.observe(stackEl);
  }
  render();
  try { api.sendToHost({ type: 'get-state' }); } catch (e) { /* ignore */ }
})();
