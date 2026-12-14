'use strict';
(function () {
  const shot = document.getElementById('shot');
  const loading = document.getElementById('loading');
  const rectEl = document.getElementById('rect');
  const sizeEl = document.getElementById('size');
  const dimTop = document.getElementById('dim-top');
  const dimBottom = document.getElementById('dim-bottom');
  const dimLeft = document.getElementById('dim-left');
  const dimRight = document.getElementById('dim-right');
  const hint = document.getElementById('hint');

  let dragging = false;
  let startX = 0, startY = 0;
  let current = null;
  let finished = false;

  function clampPoint(x, y) {
    return {
      x: Math.max(0, Math.min(window.innerWidth, x)),
      y: Math.max(0, Math.min(window.innerHeight, y)),
    };
  }
  function normalize(x1, y1, x2, y2) {
    const x = Math.min(x1, x2), y = Math.min(y1, y2);
    return { x: Math.round(x), y: Math.round(y), width: Math.round(Math.abs(x2 - x1)), height: Math.round(Math.abs(y2 - y1)) };
  }
  function layout(rect) {
    const vw = window.innerWidth, vh = window.innerHeight;
    if (!rect) {
      rectEl.style.display = 'none'; sizeEl.style.display = 'none';
      dimTop.style.cssText = 'left:0;top:0;right:0;bottom:0';
      dimLeft.style.display = dimRight.style.display = dimBottom.style.display = 'none';
      dimTop.style.display = 'block';
      return;
    }
    dimTop.style.cssText = 'display:block;left:0;top:0;width:100%;height:' + rect.y + 'px';
    dimBottom.style.cssText = 'display:block;left:0;top:' + (rect.y + rect.height) + 'px;width:100%;bottom:0';
    dimLeft.style.cssText = 'display:block;left:0;top:' + rect.y + 'px;width:' + rect.x + 'px;height:' + rect.height + 'px';
    dimRight.style.cssText = 'display:block;left:' + (rect.x + rect.width) + 'px;top:' + rect.y + 'px;right:0;height:' + rect.height + 'px';
    rectEl.style.display = 'block';
    rectEl.style.left = rect.x + 'px';
    rectEl.style.top = rect.y + 'px';
    rectEl.style.width = rect.width + 'px';
    rectEl.style.height = rect.height + 'px';
    sizeEl.style.display = 'block';
    const label = rect.width + ' × ' + rect.height;
    sizeEl.textContent = label;
    const below = rect.y + rect.height + 8;
    sizeEl.style.left = Math.max(4, Math.min(vw - 90, rect.x)) + 'px';
    sizeEl.style.top = (below + 26 <= vh ? below : Math.max(4, rect.y - 28)) + 'px';
  }

  function cancel() {
    if (finished) return;
    finished = true;
    try { window.screenAsk.overlayCancel(); } catch { /* ignore */ }
  }
  function confirm(rect) {
    if (finished) return;
    finished = true;
    try { window.screenAsk.overlayConfirm(rect); } catch { /* ignore */ }
  }

  window.screenAsk.overlayReady().then((data) => {
    if (data && data.dataUrl) {
      shot.style.backgroundImage = 'url("' + data.dataUrl + '")';
      loading.style.display = 'none';
    } else {
      loading.textContent = '无法获取屏幕画面，请按 Esc 退出后重试。';
    }
  }).catch(() => { loading.textContent = '无法获取屏幕画面，请按 Esc 退出后重试。'; });

  document.addEventListener('pointerdown', (event) => {
    if (finished) return;
    if (event.button !== 0) return;
    event.preventDefault();
    dragging = true;
    const p = clampPoint(event.clientX, event.clientY);
    startX = p.x; startY = p.y;
    current = { x: Math.round(p.x), y: Math.round(p.y), width: 0, height: 0 };
    hint.style.opacity = '0.55';
    try { document.documentElement.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    layout(current);
  });

  document.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const p = clampPoint(event.clientX, event.clientY);
    current = normalize(startX, startY, p.x, p.y);
    layout(current);
  });

  document.addEventListener('pointerup', (event) => {
    if (!dragging) return;
    dragging = false;
    try { document.documentElement.releasePointerCapture(event.pointerId); } catch { /* ignore */ }
    const p = clampPoint(event.clientX, event.clientY);
    const rect = normalize(startX, startY, p.x, p.y);
    if (rect.width >= 6 && rect.height >= 6) {
      confirm(rect);
    } else {
      // 视为点击，重新开始框选。
      current = null;
      layout(null);
      hint.style.opacity = '1';
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); cancel(); }
  });
  document.addEventListener('contextmenu', (event) => { event.preventDefault(); cancel(); });
  window.addEventListener('blur', () => { if (dragging) { dragging = false; current = null; layout(null); hint.style.opacity = '1'; } });
  layout(null);
})();
