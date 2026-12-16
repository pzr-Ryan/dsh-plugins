import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __dirname = require('node:path').dirname(fileURLToPath(import.meta.url));
const fs = require('node:fs');
const path = require('node:path');
const Hw = require('../helper/handwriting-ocr.cjs');

test('handwriting fallback: empty, cryptic or errored Windows OCR triggers fallback; normal text does not', () => {
  assert.equal(Hw.needsHandwritingFallback(''), true);
  assert.equal(Hw.needsHandwritingFallback('   '), true);
  assert.equal(Hw.needsHandwritingFallback('12'), true);
  assert.equal(Hw.needsHandwritingFallback('口匕'), true);
  assert.equal(Hw.needsHandwritingFallback('你好'), false);
  assert.equal(Hw.needsHandwritingFallback('这是一段可以正常阅读的印刷文字，无需手写回退。'), false);
  assert.equal(Hw.needsHandwritingFallback('这是一段可以正常阅读的印刷文字，无需手写回退。', { ocrError: 'OCR_NO_TEXT' }), true);
});

test('handwriting OCR resources are bundled in helper/hw-ocr', () => {
  const base = path.join(__dirname, '..', 'helper', 'hw-ocr');
  const files = [
    ['runtime/ort.wasm.min.mjs', 10000],
    ['runtime/ort-wasm-simd-threaded.mjs', 5000],
    ['runtime/ort-wasm-simd-threaded.wasm', 1000000],
    ['models/PP-OCRv5_mobile_det.onnx', 1000000],
    ['models/PP-OCRv5_mobile_rec.onnx', 1000000],
    ['models/PP-OCRv5_mobile_rec.dict.json', 50000],
    ['common-chars.txt', 5000],
  ];
  for (const [rel, minBytes] of files) {
    const full = path.join(base, rel);
    assert.equal(fs.existsSync(full), true, rel + ' missing');
    assert.ok(fs.statSync(full).size > minBytes, rel + ' too small');
  }
});

test('fitDims keeps dimensions multiples of 32 and bounded by maxSide', () => {
  assert.deepEqual(Hw.fitDims(1000, 382, 960), { tw: 960, th: 352 });
  assert.deepEqual(Hw.fitDims(100, 100, 960), { tw: 256, th: 256 });
  assert.deepEqual(Hw.fitDims(2000, 1000, 960), { tw: 960, th: 480 });
  for (const [w, h] of [[33, 17], [640, 480], [3840, 2160], [1, 1]]) {
    const d = Hw.fitDims(w, h, 960);
    assert.equal(d.tw % 32, 0);
    assert.equal(d.th % 32, 0);
    assert.ok(d.tw >= 32 && d.th >= 32 && d.tw <= 960 && d.th <= 960);
  }
});

test('componentsFromProb extracts 8-connected components and ignores tiny specks', () => {
  const W = 10, H = 6;
  const prob = new Float32Array(W * H);
  const set = (x, y, v) => { prob[y * W + x] = v; };
  for (const [x, y] of [[1, 1], [2, 1], [1, 2], [2, 2]]) set(x, y, 0.8);
  set(7, 4, 0.9); // single pixel below minArea
  for (const [x, y] of [[5, 1], [6, 2]]) set(x, y, 0.1); // below threshold
  const boxes = Hw.componentsFromProb(prob, W, H, 0.3, 4);
  assert.equal(boxes.length, 1);
  assert.deepEqual(boxes[0], { x0: 1, y0: 1, x1: 3, y1: 3, area: 4 });
});

test('mergeBoxes joins close horizontally-aligned boxes and respects scale', () => {
  const a = { x0: 0, y0: 0, x1: 5, y1: 5, area: 25 };
  const b = { x0: 8, y0: 0, x1: 13, y1: 5, area: 25 };
  const c = { x0: 50, y0: 0, x1: 55, y1: 5, area: 25 };
  const merged = Hw.mergeBoxes([a, b, c], 2, 2);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].x0, 0);
  assert.equal(merged[0].x1, 26);
  assert.equal(merged[0].y1, 10);
  assert.equal(merged[1].x0, 100);
  assert.equal(merged[1].x1, 110);
  const differentRows = [
    { x0: 0, y0: 0, x1: 5, y1: 5, area: 25 },
    { x0: 8, y0: 30, x1: 13, y1: 35, area: 25 },
  ];
  assert.equal(Hw.mergeBoxes(differentRows, 1, 1).length, 2);
});

test('rowSort orders lines by row then left to right', () => {
  const boxes = [
    { x0: 0, y0: 30, x1: 20, y1: 40 },
    { x0: 30, y0: 1, x1: 50, y1: 11 },
    { x0: 0, y0: 0, x1: 20, y1: 10 },
  ];
  const sorted = Hw.rowSort(boxes);
  assert.deepEqual(sorted.map((b) => [b.x0, b.y0]), [[0, 0], [30, 1], [0, 30]]);
});

test('decodeRec implements CTC greedy decode with blank skip, dedupe and confidence', () => {
  const T = 6, C = 5;
  const data = new Float32Array(T * C).fill(0.01);
  const put = (t, cls, prob) => { data[t * C + cls] = prob; };
  put(0, 1, 0.9); put(1, 1, 0.8); put(2, 0, 0.95); put(3, 2, 0.7); put(4, 4, 0.6); put(5, 3, 0.9);
  const out = Hw.decodeRec({ dims: [1, T, C], data }, ['a', 'b', 'c', ' ']);
  assert.equal(out.text, 'ab c');
  assert.ok(Math.abs(out.conf - (0.9 + 0.7 + 0.6 + 0.9) / 4) < 1e-6);
  assert.deepEqual(Hw.decodeRec(null, ['a']), { text: '', conf: 0 });
});

test('cropResizeRGB clamps crop bounds and outputs target height', () => {
  const sw = 100, sh = 50;
  const rgb = new Uint8Array(sw * sh * 3).fill(200);
  const out = Hw.cropResizeRGB(rgb, sw, sh, { x0: -5, y0: -5, x1: 120, y1: 60 }, 48);
  assert.equal(out.height, 48);
  assert.equal(out.width, 96);
  assert.equal(out.rgb.length, 96 * 48 * 3);
  assert.equal(out.rgb[0], 200);
  const narrow = Hw.cropResizeRGB(rgb, sw, sh, { x0: 0, y0: 0, x1: 10, y1: 40 }, 48);
  assert.equal(narrow.height, 48);
  assert.ok(narrow.width >= 8);
});

test('findWordSegments splits a line with wide blank gaps into word boxes', () => {
  const sw = 40, sh = 20;
  const rgb = new Uint8Array(sw * sh * 3).fill(240);
  const ink = (x0, x1) => {
    for (let y = 3; y <= 16; y++) for (let x = x0; x <= x1; x++) {
      const i = (y * sw + x) * 3; rgb[i] = 20; rgb[i + 1] = 20; rgb[i + 2] = 20;
    }
  };
  ink(2, 8); ink(20, 30);
  const segs = Hw.findWordSegments(rgb, sw, sh, { x0: 0, y0: 0, x1: sw, y1: sh });
  assert.equal(segs.length, 2);
  assert.equal(segs[0].x0, 2);
  assert.equal(segs[1].x0, 20);
  assert.ok(segs[0].x1 < 20);
  assert.ok(segs[1].x1 >= 31);
  const single = new Uint8Array(sw * sh * 3).fill(240);
  for (let y = 3; y <= 16; y++) for (let x = 2; x <= 8; x++) {
    const i = (y * sw + x) * 3; single[i] = 20; single[i + 1] = 20; single[i + 2] = 20;
  }
  assert.deepEqual(Hw.findWordSegments(single, sw, sh, { x0: 0, y0: 0, x1: sw, y1: sh }), []);
});

test('isAsciiWordless detects unspaced Latin lines only', () => {
  assert.equal(Hw.isAsciiWordless('Thevoltage'), true);
  assert.equal(Hw.isAsciiWordless('abc-123'), true);
  assert.equal(Hw.isAsciiWordless('hello world'), false);
  assert.equal(Hw.isAsciiWordless('实验abc'), false);
  assert.equal(Hw.isAsciiWordless('42'), false);
  assert.equal(Hw.isAsciiWordless(''), false);
});

test('handwriting fallback detects garbled Windows OCR via rare-character ratio', () => {
  // 真实样本的 Windows OCR 输出：大量罕见字/乱码但“有效字符数”很多
  const garbled = '实 验 日 期 ： 亠 年 一 ． 坌 月 一 」 一 日';
  assert.equal(Hw.needsHandwritingFallback(garbled), true);
  assert.equal(Hw.needsHandwritingFallback('压敏电阻冲击实验的测试方法与波形观测，记录不同冲击电压下的电流波形。'), false);
  assert.equal(Hw.needsHandwritingFallback('实验目的：了解压敏电阻的结构特征与基本特性。'), false);
});

test('postProcessText cleans spacing, stray dots and common handwriting confusions', () => {
  assert.equal(Hw.postProcessText('电、阻'), '电阻');
  assert.equal(Hw.postProcessText('压敏电、咀冲击实验'), '压敏电阻冲击实验');
  assert.equal(Hw.postProcessText('土壤电阻季为27Ω·m'), '土壤电阻率为27Ω·m');
  assert.equal(Hw.postProcessText('氢化锌压敏电阻以氢化锌为主要材料'), '氧化锌压敏电阻以氧化锌为主要材料');
  assert.equal(Hw.postProcessText('接规电阻测试原理'), '接地电阻测试原理');
  assert.equal(Hw.postProcessText('电医极处干平经的区'), '电压极处于平缓的区');
  assert.equal(Hw.postProcessText('地奏到约3a.深度范围内.的土壤'), '地奏到约3a深度范围内的土壤');
  assert.equal(Hw.postProcessText('实验 名称   压敏电阻'), '实验名称压敏电阻');
  assert.equal(Hw.postProcessText('这是正常的印刷文字，不需要修改。'), '这是正常的印刷文字，不需要修改。');
  assert.equal(Hw.postProcessText('第一行\n第二行'), '第一行\n第二行');
  assert.equal(Hw.postProcessText(''), '');
});

test('rotateRGB90 rotates pixels clockwise/counter-clockwise and swaps dimensions', () => {
  // 3x2: [R G B / C M Y]
  const rgb = new Uint8Array([255,0,0, 0,255,0, 0,0,255,  0,255,255, 255,0,255, 255,255,0]);
  const cw = Hw.rotateRGB90(rgb, 3, 2, 1);
  assert.equal(cw.width, 2); assert.equal(cw.height, 3);
  // 顺时针后左上角来自原图左下角 (C M Y)
  assert.deepEqual(Array.from(cw.rgb.slice(0, 3)), [0,255,255]);
  // 右上角来自原图左上角 (R G B)
  assert.deepEqual(Array.from(cw.rgb.slice(3, 6)), [255,0,0]);
  const ccw = Hw.rotateRGB90(cw.rgb, cw.width, cw.height, -1);
  assert.equal(ccw.width, 3); assert.equal(ccw.height, 2);
  assert.deepEqual(Array.from(ccw.rgb), Array.from(rgb));
});

test('detectVertical distinguishes vertical columns from horizontal rows', () => {
  const make = (vertical) => {
    const w = 400, h = 240; const rgb = new Uint8Array(w * h * 3).fill(240);
    const rect = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * w + x) * 3; rgb[i] = 25; rgb[i + 1] = 25; rgb[i + 2] = 25; } };
    if (vertical) { for (let k = 0; k < 6; k++) rect(40 + k * 26, 20, 54 + k * 26, 225); }
    else { for (let k = 0; k < 6; k++) rect(20, 16 + k * 32, 380, 32 + k * 32); }
    return rgb;
  };
  assert.equal(Hw.detectVertical(make(true), 400, 240), true);
  assert.equal(Hw.detectVertical(make(false), 400, 240), false);
});

test('refineLineBoxes trims loose detection box to the ink band and ignores dot noise', () => {
  const w = 200, h = 90; const rgb = new Uint8Array(w * h * 3).fill(235);
  const put = (x, y, v) => { const i = (y * w + x) * 3; rgb[i] = v; rgb[i + 1] = v; rgb[i + 2] = v; };
  // 文本行 y=22..35（竖笔画模拟，每行约一半像素为墨迹，背景分位仍为纸色）
  for (let y = 22; y <= 35; y++) for (let x = 20; x < 180; x++) if (x % 4 < 2) put(x, y, 20);
  // 点状横线 y=44（面积 4，应被剔除）
  for (let x = 10; x < 190; x += 10) { put(x, 44, 40); put(x + 1, 44, 40); put(x, 45, 40); put(x + 1, 45, 40); }
  const refined = Hw.refineLineBoxes(rgb, w, h, [{ x0: 12, y0: 14, x1: 190, y1: 50 }]);
  assert.equal(refined.length, 1);
  assert.ok(refined[0].y0 >= 18 && refined[0].y0 <= 22, 'y0=' + refined[0].y0);
  assert.ok(refined[0].y1 >= 35 && refined[0].y1 <= 37, 'y1=' + refined[0].y1);
  assert.ok(refined[0].x0 <= 17 && refined[0].x1 >= 183);
});

test('mergeBoxes does not merge vertically-overlapping different lines', () => {
  const a = { x0: 0, y0: 0, x1: 100, y1: 40, area: 4000 };
  const b = { x0: 0, y0: 20, x1: 200, y1: 80, area: 12000 };
  assert.equal(Hw.mergeBoxes([a, b], 1, 1).length, 2);
});
