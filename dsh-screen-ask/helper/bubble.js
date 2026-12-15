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

  const ENGINE_LABEL = { official: 'DeepSeek 官网', harness: 'DeepSeek Harness' };
  const ENGINE_SHORT = { official: 'DeepSeek 官网', harness: 'Harness' };
  const MODE_LABEL = { frame: '框选', fullscreen: '全屏' };
  const DIRECTION_LABEL = { auto: '综合', text: '文字', image: '图像' };
  const ERROR_TITLES = {
    BUDGET_EXCEEDED: '本次预估超过预算上限',
    PRICE_MISSING: '当前渠道尚未配置单价',
    CONFIG_INVALID: '预算配置无效',
    OFFICIAL_SEARCH_UNAVAILABLE: 'DeepSeek 官网搜索不可用',
    OFFICIAL_SEARCH_FAILED: 'DeepSeek 官网搜索失败',
    HARNESS_SEARCH_UNAVAILABLE: 'DeepSeek Harness 搜索不可用',
    HARNESS_SEARCH_FAILED: 'DeepSeek Harness 搜索失败',
    EMPTY_TEXT: '没有可用文字',
    IMAGE_MISSING: '没有可用的截图',
    INVALID_TEXT: '识别文字无效',
    IMAGE_INVALID: '图像分析失败',
    ABORTED: '已停止本次解答'
  };
  const SELECTION_TITLES = {
    OCR_NO_TEXT: '未识别到文字',
    OCR_LANGUAGE_UNAVAILABLE: '系统缺少中文 OCR 语言包',
    OCR_FAILED: '本地文字识别失败',
    CAPTURE_FAILED: '屏幕截取失败',
    HELPER_ERROR: '助手内部错误'
  };

  const state = {
    engine: 'official',
    mode: 'frame',
    direction: 'auto',
    hotkey: 'Control+Alt+S',
    hotkeyDisplay: 'Ctrl+Alt+S',
    configSummary: null,
    configError: null,
    menu: null,
    ocrText: '',
    imageOnly: false,
    preferImage: false,
    hasImage: false,
    textEdited: false,
    answerText: '',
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
  const IDLE_WINDOW_HEIGHT = 220;

  function activeId() { return state.active ? state.active.id : null; }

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
  function scheduleResize() {
    window.requestAnimationFrame(() => {
      try {
        if (state.idle || state.idleTransition) return;
        const h = Math.ceil(stackEl.getBoundingClientRect().height) + 16;
        if (h > 0) api.resize(h);
      } catch (e) { /* ignore */ }
    });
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
      !state.busySelect && !state.editing && !state.toast;
  }
  function clearIdleTimer() {
    if (idleTimer) { window.clearTimeout(idleTimer); idleTimer = 0; }
  }
  function resetIdleTimer() {
    clearIdleTimer();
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
      scheduleResize();
      resetIdleTimer();
    }, 420);
  }
  function noteActivity() {
    if (state.idle || state.idleTransition) return;
    const now = Date.now();
    if (now - lastActivityReset < 800) return;
    lastActivityReset = now;
    resetIdleTimer();
  }

  // ------------------------------ Markdown 安全渲染 ------------------------------
  function appendInline(parent, text) {
    let i = 0;
    let buf = '';
    const flush = () => { if (buf) { parent.appendChild(document.createTextNode(buf)); buf = ''; } };
    while (i < text.length) {
      const ch = text[i];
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

  function renderMarkdown(text, container) {
    container.textContent = '';
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    let i = 0;
    const isBlockStart = (line) => /^\s*(```|#{1,4}\s|>\s?|[-*+]\s+|\d+[.)]\s+)/.test(line) || /^\s*(-{3,}|\*{3,})\s*$/.test(line);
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
    const mode = state.mode === 'fullscreen' ? 'fullscreen' : 'frame';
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
    engineBtn.textContent = '';
    engineBtn.appendChild(make('span', 'engine-dot'));
    engineBtn.appendChild(make('span', 'label', ENGINE_SHORT[engine] || ENGINE_LABEL[engine] || engine));
    engineBtn.appendChild(make('span', 'caret'));
    engineBtn.title = '搜索渠道：' + (ENGINE_LABEL[engine] || engine) + '（点击切换，只影响下一次提问）';

    // 快捷键键帽
    hotkeyBtn.classList.toggle('recording', state.recording);
    hotkeyBtn.textContent = state.recording ? '按下快捷键…' : (state.hotkeyDisplay || displayFromAccel(state.hotkey));
    hotkeyBtn.title = state.recording ? '按下新的组合键（需含 Ctrl/Alt/Shift，Esc 取消）' : '当前快捷键 ' + (state.hotkey || '') + '，点击修改';

    selectBtn.disabled = state.busySelect || state.recording;
    selectBtn.textContent = state.busySelect ? '选取中…' : '选取';
    selectBtn.title = '开始选取屏幕区域（' + (MODE_LABEL[mode]) + '）';
  }

  // ------------------------------ 菜单 ------------------------------
  function renderMenu() {
    if (!state.menu) { menuEl.classList.add('hidden'); menuEl.textContent = ''; return; }
    menuEl.classList.remove('hidden');
    menuEl.textContent = '';
    if (state.menu === 'mode') {
      const title = make('div', 'menu-title');
      title.appendChild(make('span', '', '选取方式'));
      title.appendChild(make('span', 'hintline', '当前：' + MODE_LABEL[state.mode === 'fullscreen' ? 'fullscreen' : 'frame']));
      menuEl.appendChild(title);
      const options = [
        { value: 'frame', name: '框选', desc: '鼠标拖拽选择桌面区域（默认）' },
        { value: 'fullscreen', name: '全屏', desc: '识别光标所在显示器的整屏文字' }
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
      const title = make('div', 'menu-title');
      title.appendChild(make('span', '', '搜索渠道'));
      title.appendChild(make('span', 'hintline', '默认 DeepSeek 官网'));
      menuEl.appendChild(title);
      const options = [
        { value: 'official', name: 'DeepSeek 官网', desc: '默认 · 调用官方联网搜索并由官方模型解答' },
        { value: 'harness', name: 'DeepSeek Harness', desc: '使用 DSH 当前默认模型与联网搜索' }
      ];
      options.forEach((opt) => {
        const selected = state.engine === opt.value;
        const item = button('', 'menu-item' + (selected ? ' selected' : ''), () => setEngine(opt.value));
        item.dataset.value = opt.value;
        item.appendChild(make('span', 'menu-radio'));
        const texts = make('span', 'menu-texts');
        texts.appendChild(make('span', 'menu-name', opt.name));
        texts.appendChild(make('span', 'menu-desc', opt.desc));
        item.appendChild(texts);
        menuEl.appendChild(item);
      });
      menuEl.appendChild(make('div', 'menu-note', '切换只影响下一次提问；已有结果卡仍显示它所用的渠道。'));
    }
  }

  function setMode(mode) {
    state.menu = null;
    state.mode = mode === 'fullscreen' ? 'fullscreen' : 'frame';
    try { api.sendToHost({ type: 'set-mode', mode: state.mode }); } catch (e) { /* ignore */ }
    render();
  }
  function setEngine(engine) {
    const next = engine === 'harness' ? 'harness' : 'official';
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
    return state.ocrText.trim() !== state.answerText.trim();
  }
  function currentEngine() {
    if (state.active && state.active.engine) return state.active.engine;
    if (state.error && state.error.engine) return state.error.engine;
    if (state.needConfirm && state.needConfirm.engine) return state.needConfirm.engine;
    if (state.result && state.result.engine) return state.result.engine;
    return state.engine || 'official';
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
    scheduleResize();
  }
  function updateHeaderStaleTag() {
    const holder = document.getElementById('staleTagSlot');
    if (!holder) return;
    holder.textContent = '';
    if (isStale()) holder.appendChild(make('span', 'tag stale-tag', '基于旧文本'));
  }

  function renderOcr(container) {
    if (!state.ocrText && !state.editing && !state.imageOnly) return;
    const box = make('div', 'ocr-box');
    const head = make('div', 'ocr-head');
    const imageMode = state.imageOnly;
    head.appendChild(make('span', 'ocr-label', imageMode ? '图像分析' : '识别原文'));
    const editBtn = button(state.editing ? '完成' : '编辑', 'link-btn', () => {
      state.editing = !state.editing;
      render();
    }, state.editing ? '完成编辑' : (imageMode ? '输入要解答的问题' : '编辑识别到的文字'));
    head.appendChild(editBtn);
    box.appendChild(head);
    if (state.editing) {
      const ta = document.createElement('textarea');
      ta.id = 'ocrInput';
      ta.className = 'ocr-input';
      ta.value = state.ocrText;
      ta.placeholder = '输入要解答的问题…';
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
      const text = make('div', 'ocr-text' + (state.ocrText ? '' : ' empty'), state.ocrText || '已使用所选区域截图进行图像搜索分析。');
      if (imageMode) text.title = '将把所选区域截图发送给当前搜索渠道进行图像分析与联网搜索';
      box.appendChild(text);
    }
    container.appendChild(box);
    const staleSlot = make('div');
    staleSlot.id = 'staleSlot';
    if (isStale()) staleSlot.appendChild(make('div', 'stale', '已编辑识别文字：当前显示的答案基于旧文本，点击「重新解答」获取新答案。'));
    container.appendChild(staleSlot);
  }

  function renderSources(container, sources) {
    if (!Array.isArray(sources) || sources.length === 0) return;
    container.appendChild(make('div', 'section-label', '来源（' + sources.length + '）'));
    const list = make('div', 'sources');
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

  function renderCost(result) {
    const cost = result.cost || {};
    const wrap = make('div', 'cost');
    const engine = result.engine || 'official';
    wrap.appendChild(make('span', 'pill', '渠道 ' + (ENGINE_LABEL[engine] || engine)));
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

  function renderAnswerInto(container, text, streaming) {
    const body = make('div', 'answer');
    body.id = 'answerBody';
    renderMarkdown(text, body);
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
    const titles = selection ? SELECTION_TITLES : ERROR_TITLES;
    const title = titles[code] || (selection ? '识别失败' : '解答失败');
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
    if (selection) {
      actions.appendChild(button('重试选取', 'btn primary', () => requestSelect()));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    } else if (code === 'ABORTED') {
      actions.appendChild(button('重新解答', 'btn primary', () => startAsk(askCurrent())));
      actions.appendChild(button('重新选取', 'btn', () => requestSelect()));
      if (state.answer) actions.appendChild(button('复制已生成内容', 'btn', () => copyText(state.answer, '已复制已生成的内容')));
    } else if (code === 'EMPTY_TEXT') {
      actions.appendChild(button('重新选取', 'btn primary', () => requestSelect()));
      actions.appendChild(button('编辑文字', 'btn', () => { state.editing = true; render(); }));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    } else if (code === 'IMAGE_MISSING') {
      actions.appendChild(button('重新选取', 'btn primary', () => requestSelect()));
      if (state.ocrText.trim()) actions.appendChild(button('改用文字', 'btn lake', () => { setDirection('text'); startAsk(askCurrent({ text: state.ocrText })); }));
      actions.appendChild(button('收起', 'btn', () => dismissPanel()));
    } else {
      const canRetry = code === 'BUDGET_EXCEEDED' || code === 'PRICE_MISSING' || code === 'CONFIG_INVALID' || error.retryable !== false;
      if (canRetry) actions.appendChild(button('重试', 'btn primary', () => startAsk(askCurrent())));
      if (error.canSwitchEngine) {
        const other = error.engine === 'official' ? 'harness' : 'official';
        actions.appendChild(button('改用 ' + (ENGINE_LABEL[other] || other), 'btn lake', () => switchAndRetry(other)));
      }
      actions.appendChild(button('重新选取', 'btn', () => requestSelect()));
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
      if (detail.engine) parts.push('渠道 ' + (ENGINE_LABEL[detail.engine] || detail.engine));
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
    const stats = make('div', 'confirm-stats');
    stats.appendChild(make('span', 'pill', '渠道 ' + (ENGINE_LABEL[pending.engine] || pending.engine || 'Harness')));
    stats.appendChild(make('span', 'pill', '预估 ' + money(pending.estimated, pending.currency)));
    if (pending.limit !== null && pending.limit !== undefined) stats.appendChild(make('span', 'pill', '单次上限 ' + money(pending.limit, pending.currency)));
    else stats.appendChild(make('span', 'pill ghost', '未启用单次上限'));
    body.appendChild(stats);
    head.appendChild(body);
    card.appendChild(head);
    const actions = make('div', 'actions');
    actions.appendChild(button('继续解答', 'btn primary', () => {
      const text = state.ocrText.trim() ? state.ocrText : (pending.text || '');
      state.needConfirm = null;
      startAsk(askCurrent({ text, confirmHighReasoning: true }));
    }));
    actions.appendChild(button('取消', 'btn', () => {
      state.needConfirm = null;
      render();
      showToast('info', '已取消本次解答。');
    }));
    card.appendChild(actions);
    container.appendChild(card);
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
    mainEl.classList.remove('hidden');
    mainEl.textContent = '';

    // 仅选取/识别错误时，没有 OCR 文本与引擎标签。
    const selectionOnly = state.selectionError && !state.active && !state.result && !state.error && !state.needConfirm;
    const head = make('div', 'head');
    let titleText = '识屏解答';
    if (selectionOnly) titleText = '识别失败';
    else if (state.needConfirm) titleText = '确认解答';
    else if (state.error && state.error.code === 'ABORTED') titleText = '已停止解答';
    head.appendChild(make('span', 'title', titleText));
    head.appendChild(make('span', 'spacer'));
    if (!selectionOnly) {
      const engine = currentEngine();
      const tag = make('span', 'tag' + (engine === 'harness' ? ' harness' : ''));
      tag.appendChild(make('span', 'dot'));
      tag.appendChild(make('span', '', ENGINE_LABEL[engine] || engine));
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

    if (selectionOnly) {
      mainEl.appendChild(renderErrorCard(state.selectionError, true));
      restoreFocus(savedSelection);
      return;
    }

    renderOcr(mainEl);

    if (state.needConfirm) {
      renderConfirm(mainEl);
      restoreFocus(savedSelection);
      return;
    }

    if (state.error) {
      if (state.error.code === 'ABORTED' && !state.answer) {
        mainEl.appendChild(renderErrorCard(state.error, false));
        restoreFocus(savedSelection);
        return;
      }
      mainEl.appendChild(renderErrorCard(state.error, false));
      if (state.error.code === 'ABORTED' && state.answer) {
        mainEl.appendChild(make('div', 'section-label', '已生成的部分内容'));
        renderAnswerInto(mainEl, state.answer, false);
        if (state.sources.length) renderSources(mainEl, state.sources);
      }
      restoreFocus(savedSelection);
      return;
    }

    if (state.active) {
      renderStatus(mainEl);
      if (state.sources.length) renderSources(mainEl, state.sources);
      if (state.answer) {
        mainEl.appendChild(make('div', 'section-label', '回答（生成中）'));
        renderAnswerInto(mainEl, state.answer, true);
        const acts = make('div', 'actions');
        acts.appendChild(button('复制已生成', 'btn small', () => copyText(state.answer, '已复制已生成的内容')));
        acts.appendChild(button('重新选取', 'btn small', () => requestSelect()));
        mainEl.appendChild(acts);
      }
      restoreFocus(savedSelection);
      return;
    }

    const result = state.result;
    if (result) {
      if (result.answer && result.answer.trim()) {
        mainEl.appendChild(make('div', 'section-label', '回答'));
        renderAnswerInto(mainEl, result.answer, false);
      } else {
        mainEl.appendChild(make('div', 'empty-note', '模型没有返回文字答案，请查看下方来源或重新解答。'));
      }
      if (result.overLimit) {
        mainEl.appendChild(make('div', 'banner warn', '实际费用 ' + money(result.cost && result.cost.actual, result.cost && result.cost.currency) + ' 超过单次上限 ' + money(result.cost && result.cost.limit, result.cost && result.cost.currency) + '。本次已完成，已记录审计日志；下次请求会被上限拦截。'));
      } else if (result.cost && (result.cost.missing || result.cost.actual === null || result.cost.actual === undefined)) {
        mainEl.appendChild(make('div', 'banner info', '模型未返回用量信息，实际费用未知；仅记录了预估费用。'));
      }
      renderSources(mainEl, state.sources.length ? state.sources : (result.sources || []));
      mainEl.appendChild(renderCost(result));
      const actions = make('div', 'actions');
      const copyBtn = button('复制答案', 'btn primary', () => copyText(result.answer || '', '已复制答案'));
      copyBtn.disabled = !result.answer;
      actions.appendChild(copyBtn);
      const copyOcr = button('复制原文', 'btn', () => copyText(state.ocrText, '已复制识别原文'));
      if (!state.ocrText) copyOcr.disabled = true;
      actions.appendChild(copyOcr);
      actions.appendChild(button('重新选取', 'btn', () => requestSelect()));
      actions.appendChild(button('重新解答', isStale() ? 'btn primary' : 'btn', () => startAsk(askCurrent())));
      mainEl.appendChild(actions);
      if (result.query) {
        const queryLine = make('div', 'err-hint', '查询方向：' + result.query);
        queryLine.style.wordBreak = 'break-all';
        mainEl.appendChild(queryLine);
      }
    }
    restoreFocus(savedSelection);
  }

  function restoreFocus(savedSelection) {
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
    renderBubble();
    renderMenu();
    renderMain();
    renderToast();
    scheduleResize();
    resetIdleTimer();
  }

  // ------------------------------ 动作 ------------------------------
  function dismissPanel() {
    if (state.active) {
      try { api.sendToHost({ type: 'cancel', id: state.active.id }); } catch (e) { /* ignore */ }
    }
    state.active = null;
    state.answer = '';
    state.answerText = '';
    state.sources = [];
    state.result = null;
    state.error = null;
    state.needConfirm = null;
    state.selectionError = null;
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
    state.busySelect = true;
    state.recording = false;
    state.menu = null;
    state.editing = false;
    render();
    Promise.resolve(api.select(state.mode)).then((res) => {
      state.busySelect = false;
      if (res && res.busy === true) showToast('info', '正在进行上一次选取，请稍候。');
      else render();
    }).catch(() => {
      state.busySelect = false;
      state.selectionError = { code: 'HELPER_ERROR', message: '无法启动屏幕选取，请重试。' };
      state.error = null;
      state.result = null;
      render();
    });
  }

  function startAsk(options) {
    const opts = options || {};
    const text = typeof opts.text === 'string' ? opts.text : state.ocrText;
    const trimmed = text.trim();
    const direction = state.direction === 'text' || state.direction === 'image' ? state.direction : 'auto';
    let useImage;
    if (opts.image !== undefined) useImage = opts.image === true;
    else if (direction === 'image') useImage = true;
    else if (direction === 'text') useImage = false;
    else if (trimmed === '') useImage = state.hasImage;
    else useImage = !state.textEdited && state.preferImage && state.hasImage;
    if (useImage && !state.hasImage) {
      state.active = null;
      state.result = null;
      state.error = { code: 'IMAGE_MISSING', message: '搜索方向为图像，但没有可用的截图，请重新选取区域。', retryable: false, canSwitchEngine: false, engine: state.engine };
      state.selectionError = null;
      state.needConfirm = null;
      render();
      return;
    }
    if (!trimmed && !useImage) {
      state.active = null;
      state.result = null;
      state.error = { code: 'EMPTY_TEXT', message: '未识别到可用文字，请重新选取或编辑。', retryable: false, canSwitchEngine: false, engine: state.engine };
      state.selectionError = null;
      state.needConfirm = null;
      render();
      return;
    }
    state.seq += 1;
    const id = 'ask-' + Date.now().toString(36) + '-' + state.seq;
    state.ocrText = text;
    state.imageOnly = useImage;
    state.answerText = useImage ? '' : text;
    state.active = { id, engine: state.engine || 'official', phase: 'searching', stopping: false, text: useImage ? '' : text, image: useImage, direction };
    state.answer = '';
    state.sources = [];
    state.result = null;
    state.error = null;
    state.needConfirm = null;
    state.selectionError = null;
    state.editing = false;
    state.menu = null;
    state.recording = false;
    const message = { type: 'ask', id, text: useImage ? '' : text, direction };
    if (useImage) message.image = true;
    if (opts.confirmHighReasoning) message.confirmHighReasoning = true;
    try { api.sendToHost(message); } catch (e) {
      state.active = null;
      state.error = { code: 'HELPER_ERROR', message: '无法连接解答服务，请重试。', retryable: true, canSwitchEngine: false, engine: state.engine };
    }
    render();
  }

  function askCurrent(extra) {
    const opts = extra || {};
    return Object.assign({ text: state.ocrText }, opts);
  }

  function switchAndRetry(engine) {
    const next = engine === 'harness' ? 'harness' : 'official';
    state.engine = next;
    state.menu = null;
    try { api.sendToHost({ type: 'set-engine', engine: next }); } catch (e) { /* ignore */ }
    startAsk(askCurrent());
  }

  // ------------------------------ 流式回答局部更新 ------------------------------
  function updateStreaming() {
    const active = state.active;
    if (!active) { render(); return; }
    const answerEl = document.getElementById('answerBody');
    const statusEl = mainEl.querySelector('.status-text');
    catEl.dataset.state = 'thinking';
    if (statusEl) statusEl.textContent = '正在组织答案…';
    if (!answerEl) { render(); return; }
    renderMarkdown(state.answer, answerEl);
    if (!answerEl.querySelector('.stream-caret')) answerEl.appendChild(make('span', 'stream-caret'));
    scheduleResize();
  }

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
      if (message.state && typeof message.state === 'object') {
        if (message.state.engine === 'official' || message.state.engine === 'harness') state.engine = message.state.engine;
        if (message.state.mode === 'frame' || message.state.mode === 'fullscreen') state.mode = message.state.mode;
        if (message.state.direction === 'auto' || message.state.direction === 'text' || message.state.direction === 'image') state.direction = message.state.direction;
        if (typeof message.state.hotkey === 'string' && message.state.hotkey) state.hotkey = message.state.hotkey;
      }
      if (typeof message.hotkeyDisplay === 'string' && message.hotkeyDisplay) state.hotkeyDisplay = message.hotkeyDisplay;
      if (message.configSummary) {
        state.configSummary = message.configSummary;
        const idleSeconds = Number(message.configSummary.idleTimeoutSeconds);
        if (Number.isFinite(idleSeconds)) state.idleTimeoutSeconds = idleSeconds;
        const animSeconds = Number(message.configSummary.idleAnimationIntervalSeconds);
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
        render();
      }
      return;
    }
    if (type === 'sources') {
      if (state.active && message.id === state.active.id) {
        state.sources = Array.isArray(message.sources) ? message.sources : [];
        render();
      }
      return;
    }
    if (type === 'delta') {
      if (state.active && message.id === state.active.id) {
        state.answer += typeof message.text === 'string' ? message.text : '';
        state.active.phase = 'thinking';
        updateStreaming();
      }
      return;
    }
    if (type === 'done') {
      if (state.active && message.id === state.active.id) {
        state.result = {
          engine: message.engine || (state.active && state.active.engine) || state.engine,
          answer: typeof message.answer === 'string' ? message.answer : state.answer,
          sources: Array.isArray(message.sources) ? message.sources : state.sources,
          query: message.query || '',
          usage: message.usage || {},
          cost: message.cost || {},
          overLimit: Boolean(message.overLimit),
          inputKind: message.inputKind || 'text',
          direction: message.direction || (state.active && state.active.direction) || 'auto',
          model: message.model || ''
        };
        state.answer = state.result.answer;
        state.sources = state.result.sources;
        state.active = null;
        state.error = null;
        state.needConfirm = null;
        render();
      }
      return;
    }
    if (type === 'need-confirm') {
      if (state.active && message.id === state.active.id) {
        state.needConfirm = {
          id: message.id,
          effort: message.effort,
          estimated: message.estimated,
          currency: message.currency,
          limit: message.limit,
          engine: message.engine || (state.active && state.active.engine) || state.engine,
          text: state.answerText,
          image: Boolean(state.active && state.active.image)
        };
        state.active = null;
        state.answer = '';
        state.result = null;
        state.error = null;
        render();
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
      const aborted = message.code === 'ABORTED';
      state.active = null;
      state.error = {
        code: message.code || 'SEARCH_FAILED',
        message: message.message || '解答失败，请稍后重试。',
        detail: message.detail,
        engine: message.engine || state.engine,
        retryable: message.retryable,
        canSwitchEngine: message.canSwitchEngine
      };
      if (!aborted) {
        state.answer = '';
        state.sources = [];
      }
      state.result = null;
      state.needConfirm = null;
      render();
      return;
    }
  });

  api.onSelectionEvent((event) => {
    if (!event || typeof event !== 'object') return;
    const type = event.type;
    if (type === 'selection:result') {
      if (state.idle || state.idleTransition) wakeIdle(true);
      state.busySelect = false;
      state.preferImage = Boolean(event.preferImage !== undefined ? event.preferImage : event.imageOnly);
      state.hasImage = Boolean(event.hasImage !== undefined ? event.hasImage : event.imageOnly);
      state.imageOnly = state.preferImage;
      state.textEdited = false;
      state.ocrText = typeof event.text === 'string' ? event.text : '';
      state.answerText = '';
      state.editing = false;
      state.menu = null;
      state.active = null;
      state.answer = '';
      state.sources = [];
      state.result = null;
      state.error = null;
      state.needConfirm = null;
      state.selectionError = null;
      startAsk({ text: state.ocrText });
      return;
    }
    if (type === 'selection:cancel') {
      state.busySelect = false;
      render();
      return;
    }
    if (type === 'selection:error') {
      if (state.idle || state.idleTransition) wakeIdle(true);
      state.busySelect = false;
      state.imageOnly = false;
      state.preferImage = false;
      state.hasImage = false;
      state.textEdited = false;
      state.selectionError = { code: event.code || 'OCR_FAILED', message: event.message || '识别失败，请重试。' };
      state.active = null;
      state.answer = '';
      state.sources = [];
      state.result = null;
      state.error = null;
      state.needConfirm = null;
      render();
      return;
    }
    if (type === 'toast') { showToast(event.kind || 'info', event.message || ''); return; }
  });

  // 初始渲染并获取宿主状态。
  render();
  try { api.sendToHost({ type: 'get-state' }); } catch (e) { /* ignore */ }
})();
