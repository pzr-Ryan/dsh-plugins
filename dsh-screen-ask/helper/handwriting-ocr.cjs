'use strict';
/**
 * 本地手写文字识别（离线回退）：
 * - 运行时：onnxruntime-web WASM（打包在 helper/hw-ocr/runtime）
 * - 模型：PP-OCRv4 中文检测 + 识别（打包在 helper/hw-ocr/models）
 * - 仅在 Windows OCR 不可用/文字过少时由主进程调用；纯本地，无网络请求。
 */
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { assessOcrText, isMeaningfulOcrText } = require('./vision.cjs');

const RESOURCE_DIR = path.join(__dirname, 'hw-ocr');
const RUNTIME_DIR = path.join(RESOURCE_DIR, 'runtime');
const MODEL_DIR = path.join(RESOURCE_DIR, 'models');
const DEFAULTS = Object.freeze({ maxSide: 1280, threshold: 0.3, padFactor: 0.75, minConf: 0.4, minArea: 4, targetHeight: 48 });

let ortPromise = null;
let detSession = null;
let recSession = null;
let dictionary = null;

function loadOrt() {
  if (!ortPromise) {
    ortPromise = (async () => {
      const ort = await import(pathToFileURL(path.join(RUNTIME_DIR, 'ort.wasm.min.mjs')).href);
      ort.env.wasm.wasmPaths = pathToFileURL(RUNTIME_DIR + path.sep).href;
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.logLevel = 'error';
      return ort;
    })().catch((error) => { ortPromise = null; throw error; });
  }
  return ortPromise;
}

async function ensureModels() {
  const ort = await loadOrt();
  if (!detSession) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(MODEL_DIR, 'ch_PP-OCRv4_det_infer.onnx')));
    detSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  }
  if (!recSession) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(MODEL_DIR, 'ch_PP-OCRv4_rec_infer.onnx')));
    recSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  }
  if (!dictionary) {
    const raw = fs.readFileSync(path.join(MODEL_DIR, 'ppocr_keys_v1.txt'), 'utf8').replace(/^\uFEFF/, '');
    dictionary = raw.split(/\r?\n/);
    if (dictionary.length && dictionary[dictionary.length - 1] === '') dictionary.pop();
    dictionary.push(' ');
  }
  return ort;
}

/** Windows OCR 的文字结果是否需要本地手写模型再判断一次。 */
function needsHandwritingFallback(text, options = {}) {
  if (options && options.ocrError) return true;
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  if (!isMeaningfulOcrText(raw)) return true;
  const assessment = assessOcrText(raw);
  return Boolean(assessment && assessment.preferImage);
}

/** 图像尺寸规整为 32 的倍数（检测模型输入要求）。 */
function fitDims(w, h, maxSide) {
  const limit = maxSide || DEFAULTS.maxSide;
  const longest = Math.max(w, h);
  let scale = Math.min(1, limit / longest);
  if (longest < 380) scale = Math.min(limit / longest, 2.5);
  let tw = Math.max(32, Math.round((w * scale) / 32) * 32);
  let th = Math.max(32, Math.round((h * scale) / 32) * 32);
  if (tw > limit) tw = Math.max(32, Math.floor(tw / 32) * 32);
  if (th > limit) th = Math.max(32, Math.floor(th / 32) * 32);
  return { tw, th };
}

function resizeRGB(src, sw, sh, dw, dh) {
  const dst = new Uint8Array(dw * dh * 3);
  if (sw === dw && sh === dh) { dst.set(src); return dst; }
  const xRatio = sw / dw, yRatio = sh / dh;
  for (let y = 0; y < dh; y++) {
    const fy = (y + 0.5) * yRatio - 0.5;
    let y0 = Math.floor(fy); const wy = fy - y0;
    if (y0 < 0) y0 = 0; if (y0 > sh - 1) y0 = sh - 1;
    const y1 = Math.min(sh - 1, y0 + 1);
    for (let x = 0; x < dw; x++) {
      const fx = (x + 0.5) * xRatio - 0.5;
      let x0 = Math.floor(fx); const wx = fx - x0;
      if (x0 < 0) x0 = 0; if (x0 > sw - 1) x0 = sw - 1;
      const x1 = Math.min(sw - 1, x0 + 1);
      const i00 = (y0 * sw + x0) * 3, i10 = (y0 * sw + x1) * 3, i01 = (y1 * sw + x0) * 3, i11 = (y1 * sw + x1) * 3;
      const o = (y * dw + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] * (1 - wx) + src[i10 + c] * wx;
        const bot = src[i01 + c] * (1 - wx) + src[i11 + c] * wx;
        dst[o + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return dst;
}

function detInput(rgb, w, h) {
  const area = w * h;
  const data = new Float32Array(3 * area);
  for (let i = 0, j = 0; i < area; i++, j += 3) {
    data[i] = rgb[j + 2] / 255;
    data[area + i] = rgb[j + 1] / 255;
    data[2 * area + i] = rgb[j] / 255;
  }
  return data;
}

const recInput = detInput;

/** 把检测概率图二值化并做 8 邻域连通域拆分。 */
function componentsFromProb(prob, W, H, threshold = DEFAULTS.threshold, minArea = DEFAULTS.minArea) {
  const size = W * H;
  const mask = new Uint8Array(size);
  for (let i = 0; i < size; i++) mask[i] = prob[i] >= threshold ? 1 : 0;
  const seen = new Uint8Array(size);
  const boxes = [];
  const stack = new Int32Array(size);
  for (let start = 0; start < size; start++) {
    if (!mask[start] || seen[start]) continue;
    let sp = 0; stack[sp++] = start; seen[start] = 1;
    let x0 = W, y0 = H, x1 = 0, y1 = 0, area = 0;
    while (sp > 0) {
      const p = stack[--sp];
      const x = p % W, y = (p / W) | 0;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy; if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue;
          const nx = x + dx; if (nx < 0 || nx >= W) continue;
          const q = ny * W + nx;
          if (mask[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (area >= minArea && bw >= 2 && bh >= 2) boxes.push({ x0, y0, x1: x1 + 1, y1: y1 + 1, area });
  }
  return boxes;
}

function mergeBoxes(boxes, scaleX = 1, scaleY = 1) {
  let list = boxes.map((b) => ({ x0: b.x0 * scaleX, y0: b.y0 * scaleY, x1: b.x1 * scaleX, y1: b.y1 * scaleY, area: b.area }));
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 50) {
    changed = false;
    list.sort((a, b) => a.x0 - b.x0 || a.y0 - b.y0);
    const out = [];
    const used = new Array(list.length).fill(false);
    for (let i = 0; i < list.length; i++) {
      if (used[i]) continue;
      const cur = { ...list[i] };
      for (let j = i + 1; j < list.length; j++) {
        if (used[j]) continue;
        const o = list[j];
        const hA = cur.y1 - cur.y0, hB = o.y1 - o.y0;
        const overlap = Math.min(cur.y1, o.y1) - Math.max(cur.y0, o.y0);
        const minH = Math.min(hA, hB), maxH = Math.max(hA, hB);
        if (minH <= 0) continue;
        const vOverlap = overlap / minH;
        const hGap = Math.max(0, Math.max(cur.x0, o.x0) - Math.min(cur.x1, o.x1));
        const hRatio = minH / maxH;
        if (vOverlap >= 0.45 && hRatio >= 0.4 && hGap <= 1.25 * maxH) {
          cur.x0 = Math.min(cur.x0, o.x0); cur.y0 = Math.min(cur.y0, o.y0);
          cur.x1 = Math.max(cur.x1, o.x1); cur.y1 = Math.max(cur.y1, o.y1);
          cur.area += o.area; used[j] = true; changed = true;
        }
      }
      out.push(cur);
    }
    list = out;
  }
  return list;
}

function rowSort(lines) {
  const sorted = lines.slice().sort((a, b) => ((a.y0 + a.y1) / 2) - ((b.y0 + b.y1) / 2));
  const rows = [];
  for (const ln of sorted) {
    const cy = (ln.y0 + ln.y1) / 2, h = ln.y1 - ln.y0;
    const row = rows.length ? rows[rows.length - 1] : null;
    if (row && Math.abs(cy - row.cy) <= Math.max(h, row.h) * 0.55) {
      row.items.push(ln); row.cy = (row.cy * row.n + cy) / (row.n + 1); row.n++; row.h = Math.max(row.h, h);
    } else rows.push({ cy, h, n: 1, items: [ln] });
  }
  const out = [];
  for (const r of rows) { r.items.sort((a, b) => a.x0 - b.x0); out.push(...r.items); }
  return out;
}

function cropResizeRGB(src, sw, sh, box, targetH) {
  const x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(sw, Math.ceil(box.x1)), y1 = Math.min(sh, Math.ceil(box.y1));
  const cw = Math.max(1, x1 - x0), ch = Math.max(1, y1 - y0);
  const dw = Math.max(8, Math.round(cw * targetH / ch)), dh = targetH;
  const dst = new Uint8Array(dw * dh * 3);
  for (let y = 0; y < dh; y++) {
    const fy = y0 + (y + 0.5) * ch / dh - 0.5;
    let iy = Math.floor(fy); let wy = fy - iy;
    if (iy < 0) { iy = 0; wy = 0; } if (iy >= sh - 1) { iy = Math.max(0, sh - 1); wy = 0; }
    const iy1 = Math.min(sh - 1, iy + 1);
    for (let x = 0; x < dw; x++) {
      const fx = x0 + (x + 0.5) * cw / dw - 0.5;
      let ix = Math.floor(fx); let wx = fx - ix;
      if (ix < 0) { ix = 0; wx = 0; } if (ix >= sw - 1) { ix = Math.max(0, sw - 1); wx = 0; }
      const ix1 = Math.min(sw - 1, ix + 1);
      const i00 = (iy * sw + ix) * 3, i10 = (iy * sw + ix1) * 3, i01 = (iy1 * sw + ix) * 3, i11 = (iy1 * sw + ix1) * 3;
      const o = (y * dw + x) * 3;
      for (let c = 0; c < 3; c++) {
        const top = src[i00 + c] * (1 - wx) + src[i10 + c] * wx;
        const bot = src[i01 + c] * (1 - wx) + src[i11 + c] * wx;
        dst[o + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return { rgb: dst, width: dw, height: dh };
}

/** CTC 贪心解码（忽略空白 token 与连续重复）。 */
function decodeRec(out, dict) {
  if (!out || !out.dims || out.dims.length < 3) return { text: '', conf: 0 };
  const T = out.dims[1], C = out.dims[2];
  const data = out.data;
  let prev = 0, text = '';
  const probs = [];
  for (let t = 0; t < T; t++) {
    let best = 0, bi = 0;
    const baseIdx = t * C;
    for (let c = 0; c < C; c++) {
      const v = data[baseIdx + c];
      if (v > best) { best = v; bi = c; }
    }
    if (bi !== 0 && bi !== prev) {
      const ch = dict[bi - 1];
      if (ch !== undefined) { text += ch; probs.push(best); }
    }
    prev = bi;
  }
  const conf = probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : 0;
  return { text: text.trim(), conf };
}

/**
 * 英文行按空白列切词：PP-OCRv4 的中文识别模型不输出空格，对纯英文行按词间空白分段重识别后补空格。
 * 返回相对行框的绝对子框列表；空白不足或切分过碎时返回 []。
 */
function findWordSegments(rgb, sw, sh, box) {
  const x0 = Math.max(0, Math.floor(box.x0)), y0 = Math.max(0, Math.floor(box.y0));
  const x1 = Math.min(sw, Math.ceil(box.x1)), y1 = Math.min(sh, Math.ceil(box.y1));
  const cw = x1 - x0, ch = y1 - y0;
  if (cw < 16 || ch < 8) return [];
  const border = [];
  const addPix = (x, y) => {
    const i = (y * sw + x) * 3;
    border.push(Math.round(0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2]));
  };
  for (let x = x0; x < x1; x++) { addPix(x, y0); addPix(x, y1 - 1); }
  for (let y = y0 + 1; y < y1 - 1; y++) { addPix(x0, y); addPix(x1 - 1, y); }
  border.sort((a, b) => a - b);
  const bg = border[Math.floor(border.length / 2)];
  const colInk = new Uint8Array(cw);
  for (let x = 0; x < cw; x++) {
    for (let y = 0; y < ch; y++) {
      const i = ((y0 + y) * sw + (x0 + x)) * 3;
      const lum = 0.299 * rgb[i] + 0.587 * rgb[i + 1] + 0.114 * rgb[i + 2];
      if (Math.abs(lum - bg) > 55) { colInk[x] = 1; break; }
    }
  }
  const gapMin = Math.max(4, Math.round(ch * 0.22));
  const segs = [];
  let start = -1, runStart = -1;
  for (let x = 0; x <= cw; x++) {
    const ink = x < cw ? colInk[x] : 0;
    if (ink) {
      if (start < 0) start = x;
      runStart = -1;
    } else {
      if (runStart < 0) runStart = x;
      const blankLen = x - runStart + 1;
      if (start >= 0 && x - start + 1 >= gapMin && (x === cw || blankLen >= gapMin)) {
        if (x - start >= 4) segs.push({ x0: x0 + start, x1: x0 + x });
        start = -1;
      }
    }
  }
  return segs.length >= 2 ? segs : [];
}

function isAsciiWordless(text) {
  return /^[\x20-\x7E]+$/.test(text) && !text.includes(' ') && /[A-Za-z]{2}/.test(text);
}

function imageToRGB(img) {
  if (!img || typeof img.getSize !== 'function' || typeof img.toBitmap !== 'function') {
    throw new Error('手写识别需要有效的图像');
  }
  const { width, height } = img.getSize();
  if (!width || !height) throw new Error('图像为空，无法进行手写识别');
  const bmp = img.toBitmap();
  if (!bmp || bmp.length < width * height * 4) throw new Error('图像位图数据不完整');
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, j = 0; i < bmp.length && j + 2 < rgb.length; i += 4, j += 3) {
    rgb[j] = bmp[i + 2]; rgb[j + 1] = bmp[i + 1]; rgb[j + 2] = bmp[i];
  }
  return { rgb, width, height };
}

async function recognizeLine(ort, rgb, sw, sh, box, targetH) {
  const recImg = cropResizeRGB(rgb, sw, sh, box, targetH);
  const recData = recInput(recImg.rgb, recImg.width, recImg.height);
  const recOut = await recSession.run({
    [recSession.inputNames[0]]: new ort.Tensor('float32', recData, [1, 3, recImg.height, recImg.width]),
  });
  const dec = decodeRec(recOut[recSession.outputNames[0]], dictionary);
  return { text: dec.text, conf: dec.conf, w: recImg.width, h: recImg.height };
}

/**
 * 识别 electron nativeImage 中的本地手写/印刷文字。
 * @returns {Promise<{text:string, lines:Array, conf:number, totalMs:number, detMs:number, comps:number}>}
 */
async function recognizeHandwriting(image, options = {}) {
  const opts = { ...DEFAULTS, ...(options || {}) };
  const t0 = Date.now();
  const ort = await ensureModels();
  const { rgb, width, height } = imageToRGB(image);
  const { tw, th } = fitDims(width, height, opts.maxSide);
  const detRgb = resizeRGB(rgb, width, height, tw, th);
  const detTensor = new ort.Tensor('float32', detInput(detRgb, tw, th), [1, 3, th, tw]);
  const tDet = Date.now();
  const detOut = await detSession.run({ [detSession.inputNames[0]]: detTensor });
  const out = detOut[detSession.outputNames[0]];
  const dims = out.dims || [];
  const mh = dims[2], mw = dims[3];
  if (!mh || !mw) throw new Error('检测模型输出无效');
  const tDetEnd = Date.now();
  const comps = componentsFromProb(out.data, mw, mh, opts.threshold, opts.minArea);
  const sx = tw / mw, sy = th / mh;
  let boxes = mergeBoxes(comps, sx, sy);
  boxes = boxes.filter((b) => {
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    return w >= 6 && h >= 8;
  }).map((b) => {
    const h = b.y1 - b.y0;
    const px = Math.max(2, Math.round(h * opts.padFactor));
    const py = Math.max(2, Math.round(h * opts.padFactor));
    return { x0: Math.max(0, b.x0 - px), y0: Math.max(0, b.y0 - py), x1: Math.min(tw, b.x1 + px), y1: Math.min(th, b.y1 + py) };
  });
  boxes = rowSort(boxes);
  const results = [];
  for (const box of boxes) {
    const t1 = Date.now();
    let dec = await recognizeLine(ort, detRgb, tw, th, box, opts.targetHeight);
    let text = dec.text, conf = dec.conf;
    if (text && isAsciiWordless(text)) {
      const segs = findWordSegments(detRgb, tw, th, box);
      if (segs.length >= 2) {
        const parts = [];
        let csum = 0, cn = 0;
        for (const s of segs) {
          const sub = { x0: s.x0, y0: box.y0, x1: s.x1, y1: box.y1 };
          const r = await recognizeLine(ort, detRgb, tw, th, sub, opts.targetHeight);
          if (!r.text) { parts.length = 0; break; }
          parts.push(r.text);
          csum += r.conf * r.text.length;
          cn += r.text.length;
        }
        if (parts.length >= 2) {
          text = parts.join(' ').trim();
          if (cn > 0) conf = csum / cn;
        }
      }
    }
    results.push({ text, conf: +conf.toFixed(3), box, w: dec.w, h: dec.h, ms: Date.now() - t1 });
  }
  const lines = results.filter((r) => r.conf >= opts.minConf && r.text);
  let csum = 0, cn = 0;
  for (const r of lines) { csum += r.conf * r.text.length; cn += r.text.length; }
  return {
    text: lines.map((r) => r.text).join('\n').trim(),
    lines,
    conf: cn > 0 ? +(csum / cn).toFixed(3) : 0,
    totalMs: Date.now() - t0,
    detMs: tDetEnd - tDet,
    comps: comps.length,
  };
}

module.exports = {
  DEFAULTS,
  needsHandwritingFallback,
  fitDims,
  resizeRGB,
  componentsFromProb,
  mergeBoxes,
  rowSort,
  cropResizeRGB,
  decodeRec,
  findWordSegments,
  isAsciiWordless,
  recognizeHandwriting,
};
