'use strict';
(() => {
  const api = window.filePick;
  if (!api) return;
  const bar = document.getElementById('bar');
  const hintEl = document.getElementById('pickHint');
  const tip = document.getElementById('cursorTip');
  let hintTimer = 0;

  const placeBar = (init) => {
    if (!init || typeof init !== 'object') return;
    if (Number.isFinite(Number(init.barX))) bar.style.left = Number(init.barX) + 'px';
    if (Number.isFinite(Number(init.barY))) bar.style.top = Number(init.barY) + 'px';
    if (Number.isFinite(Number(init.maxWidth)) && Number(init.maxWidth) > 0) bar.style.maxWidth = Number(init.maxWidth) + 'px';
  };
  const hideHint = () => { hintEl.hidden = true; clearTimeout(hintTimer); hintTimer = 0; };
  const placeHint = () => {
    const rect = bar.getBoundingClientRect();
    hintEl.style.left = (rect.left + rect.width / 2) + 'px';
    hintEl.style.top = (rect.bottom + 10) + 'px';
  };

  try { Promise.resolve(api.init()).then(placeBar).catch(() => {}); } catch { /* ignore */ }

  window.addEventListener('mousemove', (e) => {
    tip.hidden = false;
    tip.style.transform = 'translate(' + (e.clientX + 16) + 'px, ' + (e.clientY + 20) + 'px)';
  });
  window.addEventListener('mouseleave', () => { tip.hidden = true; });

  window.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const target = e.target;
    if (target && typeof target.closest === 'function' && target.closest('#bar, button')) return;
    tip.hidden = true;
    api.click();
  });
  document.getElementById('fallback').addEventListener('click', (e) => { e.stopPropagation(); api.fallback(); });
  document.getElementById('cancel').addEventListener('click', (e) => { e.stopPropagation(); api.cancel(); });
  window.addEventListener('contextmenu', (e) => { e.preventDefault(); api.cancel(); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.preventDefault(); api.cancel(); }
  });
  api.onHint((payload) => {
    const message = payload && typeof payload.message === 'string' ? payload.message.trim() : '';
    if (!message) return;
    hintEl.textContent = message;
    hintEl.hidden = false;
    placeHint();
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hintEl.hidden = true; hintTimer = 0; }, 5000);
  });
  api.onReset(() => {
    hideHint();
    tip.hidden = true;
    try { Promise.resolve(api.init()).then(placeBar).catch(() => {}); } catch { /* ignore */ }
  });
  window.addEventListener('resize', () => { if (!hintEl.hidden) placeHint(); });
})();
