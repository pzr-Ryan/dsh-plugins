import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const layout = require('../helper/bubble-layout.cjs');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('bubble layout: window height follows content and clamps to [72, 760]', () => {
  assert.equal(layout.WINDOW_MIN_HEIGHT, 72);
  assert.equal(layout.WINDOW_MAX_HEIGHT, 760);
  assert.equal(layout.WINDOW_VERTICAL_MARGIN, 16);
  assert.equal(layout.windowHeightFor(56), 72);
  assert.equal(layout.windowHeightFor(300), 316);
  assert.equal(layout.windowHeightFor(743.2), 760);
  assert.equal(layout.windowHeightFor(2000), 760);
  assert.equal(layout.windowHeightFor(120, { margin: 20 }), 140);
  assert.equal(layout.windowHeightFor(NaN), 72);
});

test('bubble layout: main keeps natural height when stack fits the window', () => {
  assert.equal(layout.mainMaxHeightFor({ stackHeight: 300, mainHeight: 200, mainVisible: true }), null);
  // exactly 760 - 16 = 744 is still complete.
  assert.equal(layout.mainMaxHeightFor({ stackHeight: 744, mainHeight: 470, mainVisible: true }), null);
});

test('bubble layout: overflowing stack compresses scrollable main so frame stays complete', () => {
  // menu(300) + gap + main(470) + gap + bubble(56) = 842, limit 744.
  const cap = layout.mainMaxHeightFor({ stackHeight: 842, mainHeight: 470, mainVisible: true });
  assert.equal(cap, 470 - (842 - 744));
  const stackAfter = 842 - (470 - cap);
  assert.ok(stackAfter <= layout.WINDOW_MAX_HEIGHT - layout.WINDOW_VERTICAL_MARGIN + 0.01);
  assert.equal(layout.windowHeightFor(stackAfter), 760);
  // fractional measurement floors the cap, never exceeding the window.
  const fractional = layout.mainMaxHeightFor({ stackHeight: 800.6, mainHeight: 470.9, mainVisible: true });
  assert.ok(Number.isInteger(fractional));
  assert.ok(fractional < 470.9);
});

test('bubble layout: main compression respects minimum height, hidden and invalid input', () => {
  assert.equal(layout.mainMaxHeightFor({ stackHeight: 10000, mainHeight: 470, mainVisible: true }), layout.MAIN_MIN_HEIGHT);
  // main is already shorter than the minimum: do not force it larger or return a cap.
  assert.equal(layout.mainMaxHeightFor({ stackHeight: 5000, mainHeight: 100, mainVisible: true }), null);
  assert.equal(layout.mainMaxHeightFor({ stackHeight: 5000, mainHeight: 470, mainVisible: false }), null);
  assert.equal(layout.mainMaxHeightFor({ stackHeight: NaN, mainHeight: 470, mainVisible: true }), null);
  assert.equal(layout.mainMaxHeightFor({ stackHeight: 5000, mainHeight: 0, mainVisible: true }), null);
  assert.equal(layout.mainMaxHeightFor(null), null);
});

test('bubble layout: follow-up reveal aligns new round under sticky header and clamps', () => {
  // card is 500px below viewport top, sticky head ends at 60px; align card top 8px below head.
  assert.equal(layout.scrollTopForReveal({ scrollTop: 0, cardTop: 500, headBottom: 60, scrollHeight: 1200, clientHeight: 470, gap: 8 }), 432);
  assert.equal(layout.scrollTopForReveal({ scrollTop: 200, cardTop: 500, headBottom: 60, scrollHeight: 1200, clientHeight: 470, gap: 8 }), 632);
  // never scrolls beyond available range, above top, or when card is already above the header.
  assert.equal(layout.scrollTopForReveal({ scrollTop: 0, cardTop: 2000, headBottom: 60, scrollHeight: 1200, clientHeight: 470 }), 730);
  assert.equal(layout.scrollTopForReveal({ scrollTop: 0, cardTop: 20, headBottom: 60, scrollHeight: 1200, clientHeight: 470 }), 0);
  assert.equal(layout.scrollTopForReveal({ scrollTop: 0, cardTop: 200, headBottom: 60, scrollHeight: 300, clientHeight: 470 }), 0);
  assert.equal(layout.scrollTopForReveal(null), null);
  assert.equal(layout.scrollTopForReveal({ scrollTop: 0, cardTop: NaN, headBottom: 60, scrollHeight: 1200, clientHeight: 470 }), null);
  assert.equal(layout.scrollTopForReveal({ scrollTop: 0, cardTop: 500, headBottom: 60, scrollHeight: 1200 }), null);
});

test('bubble follow-up: submitting a new question targets its round and other renders keep scroll', () => {
  const bubble = readFileSync(join(root, 'helper', 'bubble.js'), 'utf8');
  assert.ok(bubble.includes("pendingMainScroll = { mode: 'round', round: roundNumber };"));
  assert.ok(bubble.includes('revealFollowUpRound(scrollIntent.round);'));
  assert.ok(bubble.includes("pendingMainScroll = { mode: 'top' };"));
  assert.ok(bubble.includes('BubbleLayout.scrollTopForReveal({'));
  assert.ok(bubble.includes('mainEl.scrollTop = Math.min(prevMainScroll, max);'));
  assert.ok(bubble.includes('.fu-round[data-round="'));
});

test('bubble window resize is synchronous and reveal waits for renderer readiness', () => {
  const preload = readFileSync(join(root, 'helper', 'preload.cjs'), 'utf8');
  assert.ok(preload.includes("resize: (height) => ipcRenderer.sendSync('app:resize', height)"));
  assert.ok(preload.includes("setWindowMode: (idle) => ipcRenderer.sendSync('app:set-window-mode', idle === true)"));
  assert.ok(preload.includes("uiReady: (kind) => ipcRenderer.send('app:ui-ready', kind)"));

  const html = readFileSync(join(root, 'helper', 'index.html'), 'utf8');
  const layoutIdx = html.indexOf('./bubble-layout.cjs');
  const bubbleIdx = html.indexOf('./bubble.js');
  assert.ok(layoutIdx >= 0 && bubbleIdx > layoutIdx);

  const bubble = readFileSync(join(root, 'helper', 'bubble.js'), 'utf8');
  assert.ok(!bubble.includes('scheduleResize'));
  assert.ok(bubble.includes('window.BubbleLayout'));
  assert.ok(bubble.includes('BubbleLayout.mainMaxHeightFor('));
  assert.ok(bubble.includes('ResizeObserver'));
  assert.ok(bubble.includes('notifySelectionReady();'));
  // selection result/error notify reveal after rendering; resize is immediate (not rAF).
  assert.ok(bubble.includes("api.uiReady('selection')"));
  // Size from untransformed layout (offsetHeight): during idle wake the #stack scale(0.55→1)
  // transition would otherwise make getBoundingClientRect() report a too-short height and clip the card.
  assert.ok(bubble.includes('stackEl.offsetHeight'));
  assert.ok(bubble.includes('mainEl.offsetHeight'));
  assert.ok(!bubble.includes('stackEl.getBoundingClientRect().height'));
  assert.ok(!bubble.includes('mainEl.getBoundingClientRect().height'));

  const main = readFileSync(join(root, 'helper', 'main.cjs'), 'utf8');
  assert.ok(main.includes('function deferBubbleReveal()'));
  assert.ok(main.includes("ipcMain.on('app:ui-ready'"));
  assert.ok(main.includes('revealBubbleWhenReady();'));
  assert.ok(/ipcMain\.on\('app:resize', \(event, height\) => \{\s*resizeBubble\(height\);\s*event\.returnValue = true;\s*\}\)/.test(main));
  assert.ok(/ipcMain\.on\('app:set-window-mode', \(event, idle\) => \{\s*setBubbleWindowMode\(idle === true\);\s*event\.returnValue = true;\s*\}\)/.test(main));
  assert.ok((main.match(/deferBubbleReveal\(\);/g) || []).length >= 4);
  // selection result path relays before deferred reveal, not immediate showBubble().
  const resultBlock = main.slice(main.indexOf("type: 'selection:result', text, mode: targetMode"), main.indexOf("type: 'selection:error', code: err.code", main.indexOf("type: 'selection:result', text, mode: targetMode")));
  assert.ok(resultBlock.includes('deferBubbleReveal();'));
  assert.ok(!resultBlock.includes('showBubble();'));
});
