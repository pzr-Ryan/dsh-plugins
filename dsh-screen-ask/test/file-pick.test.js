import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const FilePick = require('../helper/file-pick.cjs');

const {
  RESOLVE_TIMEOUT_MS, PICK_SESSION_TIMEOUT_MS, HINT_MESSAGES,
  failureMessage, sanitizeHint, parseResolverOutput, buildResolverArgs,
  toPhysicalPoint, virtualOverlayBounds, overlayBarLayout,
} = FilePick;

test('file-pick exports documented constants and hint messages', () => {
  assert.equal(RESOLVE_TIMEOUT_MS, 8000);
  assert.equal(PICK_SESSION_TIMEOUT_MS, 120000);
  for (const key of ['blank', 'folder', 'shortcut', 'virtual', 'ambiguous', 'not-file', 'resolver-failed']) {
    assert.equal(typeof HINT_MESSAGES[key], 'string');
    assert.ok(HINT_MESSAGES[key].length > 0);
  }
  assert.equal(failureMessage('folder'), HINT_MESSAGES.folder);
  assert.equal(failureMessage('unknown-reason'), HINT_MESSAGES['resolver-failed']);
  assert.equal(failureMessage(undefined), HINT_MESSAGES['resolver-failed']);
});

test('sanitizeHint collapses whitespace, truncates to 160 chars and falls back', () => {
  assert.equal(sanitizeHint('  多个\n同名\t项目  ', 'ambiguous'), '多个 同名 项目');
  const long = '错'.repeat(300);
  assert.equal(Array.from(sanitizeHint(long, 'blank')).length, 160);
  assert.equal(sanitizeHint('', 'blank'), HINT_MESSAGES.blank);
  assert.equal(sanitizeHint('  ', 'blank'), HINT_MESSAGES.blank);
  assert.equal(sanitizeHint(null, 'virtual'), HINT_MESSAGES.virtual);
  assert.equal(sanitizeHint(42, 'folder'), HINT_MESSAGES.folder);
});

test('parseResolverOutput accepts valid explorer/desktop results with BOM or surrounding noise', () => {
  const explorer = JSON.stringify({ ok: true, path: 'C:\\Temp\\测试笔记.txt', name: '测试笔记.txt', source: 'explorer' });
  assert.deepEqual(parseResolverOutput('\uFEFF' + explorer + '\r\n'), { ok: true, path: 'C:\\Temp\\测试笔记.txt', name: '测试笔记.txt', source: 'explorer' });
  const desktop = JSON.stringify({ ok: true, path: 'C:\\Users\\a\\Desktop\\note.md', source: 'desktop' });
  const parsed = parseResolverOutput('[info] ' + desktop + ' [done]');
  assert.deepEqual(parsed, { ok: true, path: 'C:\\Users\\a\\Desktop\\note.md', name: 'note.md', source: 'desktop' });
  assert.equal(parseResolverOutput(JSON.stringify({ ok: true, path: 'C:\\a\\b.txt', source: 'other' })).source, 'explorer');
});

test('parseResolverOutput rejects dangerous or malformed paths and truncates names', () => {
  for (const bad of ['', ':: {20D04FE0-3AEA-1069-A2D8-08002B30309D}', 'C:\\a\0b', 'x'.repeat(4097)]) {
    const r = parseResolverOutput(JSON.stringify({ ok: true, path: bad, source: 'explorer' }));
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'resolver-failed');
  }
  const longName = parseResolverOutput(JSON.stringify({ ok: true, path: 'C:\\a\\x.txt', name: '名'.repeat(300), source: 'explorer' }));
  assert.equal(longName.ok, true);
  assert.equal(Array.from(longName.name).length, 200);
  const noName = parseResolverOutput(JSON.stringify({ ok: true, path: 'C:\\a\\x.txt', source: 'explorer' }));
  assert.equal(noName.name, 'x.txt');
});

test('parseResolverOutput maps failures through whitelist and sanitizes messages', () => {
  const folder = parseResolverOutput(JSON.stringify({ ok: false, reason: 'folder', message: '  这是  文件夹  ', name: '子文件夹' }));
  assert.deepEqual(folder, { ok: false, reason: 'folder', message: '这是 文件夹', name: '子文件夹' });
  const weird = parseResolverOutput(JSON.stringify({ ok: false, reason: 'boom', message: '  x  ' }));
  assert.equal(weird.reason, 'resolver-failed');
  assert.equal(weird.message, 'x');
  const emptyMsg = parseResolverOutput(JSON.stringify({ ok: false, reason: 'blank', message: '' }));
  assert.equal(emptyMsg.message, HINT_MESSAGES.blank);
  for (const badStdout of ['', '   ', 'not json', '{broken', '{"ok":true} trailing {']) {
    const r = parseResolverOutput(badStdout);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'resolver-failed');
  }
});

test('buildResolverArgs rounds coordinates and rejects non-finite points', () => {
  assert.deepEqual(buildResolverArgs('C:\\x\\point-resolve.ps1', { x: 123.6, y: 456.2 }), [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\x\\point-resolve.ps1', '-X', '124', '-Y', '456',
  ]);
  assert.throws(() => buildResolverArgs('s', { x: NaN, y: 1 }), TypeError);
  assert.throws(() => buildResolverArgs('s', null), TypeError);
  assert.throws(() => buildResolverArgs('s', { x: 'a', y: 1 }), TypeError);
});

test('toPhysicalPoint prefers dipToScreenPoint and falls back to display scale', () => {
  const calls = [];
  const screenApi = {
    getCursorScreenPoint: () => ({ x: 10, y: 20 }),
    dipToScreenPoint: (p) => { calls.push(p); return { x: p.x * 2, y: p.y * 2 }; },
    getDisplayNearestPoint: () => ({ scaleFactor: 2 }),
  };
  assert.deepEqual(toPhysicalPoint(screenApi, { x: 620.5, y: 534.2 }), { x: 1241, y: 1068 });
  assert.deepEqual(calls, [{ x: 620.5, y: 534.2 }]);
  assert.deepEqual(toPhysicalPoint(screenApi, null), { x: 20, y: 40 });
  const fallbackScreen = {
    getCursorScreenPoint: () => ({ x: 100, y: 50 }),
    getDisplayNearestPoint: () => ({ scaleFactor: 1.5 }),
  };
  assert.deepEqual(toPhysicalPoint(fallbackScreen, { x: 101.4, y: 50.2 }), { x: 152, y: 75 });
  const raw = { getDisplayNearestPoint: () => ({}) };
  assert.deepEqual(toPhysicalPoint(raw, { x: 3.2, y: 4.6 }), { x: 3, y: 5 });
  assert.throws(() => toPhysicalPoint(screenApi, { x: Infinity, y: 0 }), TypeError);
});

test('virtualOverlayBounds unions displays and tolerates empty/invalid input', () => {
  assert.deepEqual(virtualOverlayBounds([]), { x: 0, y: 0, width: 1, height: 1 });
  assert.deepEqual(virtualOverlayBounds(null), { x: 0, y: 0, width: 1, height: 1 });
  const displays = [
    { bounds: { x: 0, y: 0, width: 1440, height: 960 } },
    { bounds: { x: 1440, y: -120, width: 1280, height: 800 } },
    { bounds: null },
    null,
  ];
  assert.deepEqual(virtualOverlayBounds(displays), { x: 0, y: -120, width: 2720, height: 1080 });
  assert.deepEqual(virtualOverlayBounds([{ bounds: { x: -800, y: 100, width: 800, height: 600 } }]), { x: -800, y: 100, width: 800, height: 600 });
});

test('overlayBarLayout centers bar on current display and clamps max width', () => {
  const overlay = { x: 0, y: -120, width: 2720, height: 1080 };
  const display = { bounds: { x: 1440, y: -120, width: 1280, height: 800 } };
  const layout = overlayBarLayout(overlay, display);
  assert.deepEqual(layout, { x: 2080, y: 14, maxWidth: 1000 });
  const small = overlayBarLayout({ x: 0, y: 0, width: 800, height: 600 }, { bounds: { x: 0, y: 0, width: 200, height: 300 } });
  assert.equal(small.maxWidth, 280);
  const narrow = overlayBarLayout({ x: 0, y: 0, width: 800, height: 600 }, { bounds: { x: 0, y: 0, width: 500, height: 300 } });
  assert.equal(narrow.x, 250);
  assert.equal(narrow.maxWidth, 476);
  const noDisplay = overlayBarLayout({ x: 0, y: 0, width: 1440, height: 960 }, null);
  assert.deepEqual(noDisplay, { x: 720, y: 14, maxWidth: 1000 });
  const negative = overlayBarLayout({ x: -800, y: 0, width: 800, height: 600 }, { bounds: { x: -800, y: 0, width: 800, height: 600 } });
  assert.equal(negative.x, 400);
  assert.equal(negative.maxWidth, 776);
});