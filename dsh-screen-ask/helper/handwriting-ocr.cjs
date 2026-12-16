'use strict';
/**
 * 本地手写文字识别（离线回退）：
 * - 运行时：onnxruntime-web WASM（打包在 helper/hw-ocr/runtime）
 * - 模型：PP-OCRv5 移动版中文检测 + 识别（打包在 helper/hw-ocr/models）
 * - 流程：方向判断 → 倾斜校正 → 检测 → 行框紧裁（去点线）→ 识别 → 英文分词 → 保守纠错
 * - 仅在 Windows OCR 不可用/文字过少/疑似乱码时由主进程调用；纯本地，无网络请求。
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');
const { assessOcrText, isMeaningfulOcrText } = require('./vision.cjs');

const RESOURCE_DIR = path.join(__dirname, 'hw-ocr');
const RUNTIME_DIR = path.join(RESOURCE_DIR, 'runtime');
const MODEL_DIR = path.join(RESOURCE_DIR, 'models');
const DET_MODEL = 'PP-OCRv5_mobile_det.onnx';
const REC_MODEL = 'PP-OCRv5_mobile_rec.onnx';
const DICT_FILE = 'PP-OCRv5_mobile_rec.dict.json';
const COMMON_CHARS_FILE = path.join(RESOURCE_DIR, 'common-chars.txt');
const LEXICON_FILE = path.join(RESOURCE_DIR, 'lexicon.txt.gz');
const DEFAULTS = Object.freeze({
  maxSide: 1280, threshold: 0.2, minArea: 4, minConf: 0.35, targetHeight: 48,
  deskew: true, maxSkew: 10, refine: true, padX: 3, padY: 1, orientation: true, disableOrientation: false,
  lmWeight: 0.05, lengthBonus: 0.28, beam: true, beamWidth: 6, topK: 6, beamCandidates: 6,
  lineVariants: true, variantConf: 0.62,
});
const CN_PATTERN_FIXES = [
  // 手写常见错字/漏字（保守词级替换，避免破坏正常文本）
  [/玉敏电阻/g, '压敏电阻'],
  [/电[、，,.．]?[阻咀购阳阴限组]/g, '电阻'],
  [/电阻季/g, '电阻率'],
  [/接[、，,.．]?[规她楼]/g, '接地'],
  [/土[楼嚷]/g, '土壤'],
  [/电[厌医庆]/g, '电压'],
  [/[国闻阀]值/g, '阈值'],
  [/掌[报握]|堂握|等握/g, '掌握'],
  [/蒙会/g, '学会'],
  [/氢化(锌|铅)/g, '氧化$1'],
  [/氯化然/g, '氧化锌'],
  [/示波[婴器]?(?=[，。；、，\s]|$)/g, '示波器'],
  [/没计/g, '设计'], [/以尽/g, '以及'], [/主票/g, '主要'], [/处干/g, '处于'], [/平经/g, '平缓'],
  [/放申/g, '放电'], [/击亲/g, '击穿'],
  [/楼地(?!面)/g, '接地'], [/太地/g, '大地'], [/地奏/g, '地表'], [/闻隙/g, '间隙'], [/充极/g, '流极'],
  [/里压(?=极|时|表|值|源|波|器)/g, '电压'], [/中击(?=电压|实验|发生器)/g, '冲击'], [/击冲击/g, '冲击'],
  [/冲击惠压/g, '冲击电压'], [/破电实验/g, '放电实验'], [/冲击然验/g, '冲击实验'],
  [/高阳态/g, '高阻态'], [/高干阈值/g, '高于阈值'], [/低古[國国]?值/g, '低于阈值'],
  [/转换力低阻/g, '转换为低阻'], [/气[、，]体放电/g, '气体放电'], [/反应器件/g, '反映器件'],
  [/冲击电压发生更/g, '冲击电压发生器'], [/多细电、?容/g, '多组电容'],
];
let ortPromise = null;
let detSession = null;
let recSession = null;
let dictionary = null;
let commonSet = null;
let lexicon = null;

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
    const bytes = new Uint8Array(fs.readFileSync(path.join(MODEL_DIR, DET_MODEL)));
    detSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  }
  if (!recSession) {
    const bytes = new Uint8Array(fs.readFileSync(path.join(MODEL_DIR, REC_MODEL)));
    recSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  }
  if (!dictionary) {
    const raw = fs.readFileSync(path.join(MODEL_DIR, DICT_FILE), 'utf8').replace(/^\uFEFF/, '');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr) || arr.length < 1000) throw new Error('OCR 字典文件无效');
    dictionary = arr.slice();
    dictionary.push(' ');
  }
  return ort;
}

function loadCommonSet() {
  if (commonSet) return commonSet;
  try {
    const raw = fs.readFileSync(COMMON_CHARS_FILE, 'utf8').replace(/\s+/g, '');
    commonSet = new Set(Array.from(raw));
  } catch { commonSet = new Set(); }
  return commonSet;
}

function isHan(ch) {
  const cp = ch.codePointAt(0);
  return (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf);
}

/** Windows OCR 的文字结果是否需要本地手写模型再判断一次。 */
function needsHandwritingFallback(text, options = {}) {
  if (options && options.ocrError) return true;
  const raw = String(text ?? '').trim();
  if (!raw) return true;
  if (!isMeaningfulOcrText(raw)) return true;
  const assessment = assessOcrText(raw);
  if (assessment && assessment.preferImage) return true;
  const compact = raw.replace(/\s+/g, '');
  const chars = Array.from(compact);
  const han = chars.filter(isHan);
  if (han.length >= 4) {
    const set = loadCommonSet();
    if (set.size) {
      let rare = 0;
      for (const ch of han) if (!set.has(ch)) rare++;
      const ratio = rare / han.length;
      if ((rare >= 2 && ratio >= 0.08) || ratio >= 0.16) return true;
    }
  }
  return false;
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
  // PP-OCRv5 检测：BGR + ImageNet 归一化
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0, j = 0; i < area; i++, j += 3) {
    data[i] = ((rgb[j + 2] / 255) - mean[0]) / std[0];
    data[area + i] = ((rgb[j + 1] / 255) - mean[1]) / std[1];
    data[2 * area + i] = ((rgb[j] / 255) - mean[2]) / std[2];
  }
  return data;
}

function recInput(rgb, w, h) {
  const area = w * h;
  const data = new Float32Array(3 * area);
  for (let i = 0, j = 0; i < area; i++, j += 3) {
    data[i] = rgb[j + 2] / 255;
    data[area + i] = rgb[j + 1] / 255;
    data[2 * area + i] = rgb[j] / 255;
  }
  return data;
}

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
  let list = boxes.map((b) => ({ x0: b.x0 * scaleX, y0: b.y0 * scaleY, x1: b.x1 * scaleX, y1: b.y1 * scaleY, area: b.area || 0 }));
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
        // 保守合并：只合并同一行且高度接近的碎片，避免跨行粘连
        if (vOverlap >= 0.62 && hRatio >= 0.5 && hGap <= 0.9 * maxH) {
          cur.x0 = Math.min(cur.x0, o.x0); cur.y0 = Math.min(cur.y0, o.y0);
          cur.x1 = Math.max(cur.x1, o.x1); cur.y1 = Math.max(cur.y1, o.y1);
          cur.area += o.area || 0; used[j] = true; changed = true;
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

/** 过滤页面边缘/对页的孤立短碎片（如侧拍页混入的“兵站”“指导”“四”），保留与正文左对齐的短行。 */
function filterPageFragments(boxes, w, h) {
  if (!Array.isArray(boxes) || boxes.length < 4) return boxes;
  const widths = boxes.map((b) => b.x1 - b.x0).sort((a, b) => a - b);
  const top = boxes.slice().sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0)).slice(0, Math.max(2, Math.ceil(boxes.length * 0.4)));
  const refW = top[Math.floor(top.length / 2)].x1 - top[Math.floor(top.length / 2)].x0 || widths[widths.length - 1];
  const longOnes = boxes.filter((b) => (b.x1 - b.x0) >= refW * 0.55);
  const lefts = longOnes.map((b) => b.x0).sort((a, b) => a - b);
  const blockLeft = lefts.length ? lefts[Math.floor(lefts.length / 2)] : 0;
  const shortMax = Math.max(0.32 * refW, 0.18 * w);
  const margin = 0.06 * w;
  const kept = boxes.filter((b) => {
    const bw = b.x1 - b.x0;
    if (bw >= shortMax) return true;
    if (b.x0 < blockLeft - margin) return false;
    if (b.x0 > blockLeft + 0.30 * w) return false;
    return true;
  });
  return kept.length ? kept : boxes;
}

/** 在检测框未覆盖的垂直空隙中，用去点线后的全页墨迹投影补回漏检文本行。 */
function findMissedLineBoxes(rgb, w, h, boxes, opts = {}) {
  const lum = luminance(rgb, w, h);
  const bg = boxBlurLum(lum, w, h, Math.max(10, Math.round(Math.min(w, h) * 0.018)));
  const ink = new Uint8Array(w * h);
  let inkTotal = 0;
  for (let i = 0; i < w * h; i++) if (bg[i] - lum[i] > 22) { ink[i] = 1; inkTotal++; }
  if (inkTotal < 50) return [];
  const seen = new Uint8Array(w * h), clean = new Uint8Array(w * h);
  const stack = new Int32Array(w * h), pts = new Int32Array(w * h);
  for (let start = 0; start < w * h; start++) {
    if (!ink[start] || seen[start]) continue;
    let sp = 0, pn = 0; stack[sp++] = start; seen[start] = 1;
    while (sp > 0) {
      const p = stack[--sp]; pts[pn++] = p;
      const px = p % w, py = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) { const ny = py + dy; if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const nx = px + dx; if (nx < 0 || nx >= w) continue; const q = ny * w + nx; if (ink[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; } }
      }
    }
    if (pn >= 14) for (let k = 0; k < pn; k++) clean[pts[k]] = 1;
  }
  const rows = new Int32Array(h);
  for (let y = 0; y < h; y++) { let c = 0; const off = y * w; for (let x = 0; x < w; x++) if (clean[off + x]) c++; rows[y] = c; }
  const rowTh = Math.max(2, Math.round(w * 0.012));
  const bands = []; let s = -1, lastInk = -1;
  for (let y = 0; y <= h; y++) {
    const has = y < h && rows[y] >= rowTh;
    if (has) { if (s < 0) s = y; lastInk = y; }
    else if (s >= 0 && y - lastInk > 2) { bands.push([s, lastInk + 1]); s = -1; }
  }
  const out = [];
  const minH = 8, maxH = Math.max(40, Math.round(h * 0.22));
  const margin = typeof opts.margin === 'number' ? opts.margin : 0.04;
  for (const [by0, by1] of bands) {
    const bh = by1 - by0;
    if (bh < minH || bh > maxH) continue;
    // 页面顶/底边缘带多为页眉、页脚、装订边或对页杂墨，不当作漏行补检
    if (by0 < h * 0.04 || by1 > h * 0.96) continue;
    let overlap = 0;
    for (const b of boxes) overlap += Math.max(0, Math.min(by1, b.y1) - Math.max(by0, b.y0));
    if (overlap > bh * 0.3) continue;
    const cols = new Int32Array(w);
    for (let y = by0; y < by1; y++) { const off = y * w; for (let x = 0; x < w; x++) if (clean[off + x]) cols[x]++; }
    // 找最长连续墨迹列簇（允许小间隙），避免把远处孤立噪点框入
    const gapMax = Math.max(8, Math.round(w * 0.03));
    let best = null;
    let cs = -1, last = -1;
    for (let x = 0; x <= w; x++) {
      const has = x < w && cols[x] > 0;
      if (has) { if (cs < 0) cs = x; last = x; }
      else if (cs >= 0 && x - last > gapMax) { if (!best || last - cs > best[1] - best[0]) best = [cs, last]; cs = -1; }
    }
    if (!best) continue;
    const bw = best[1] - best[0] + 1;
    if (bw < Math.max(50, w * 0.06)) continue;
    if (best[0] < w * margin || best[1] > w * (1 - margin)) {
      // 允许正文靠边，但过窄的近边缘碎片不要补
      if (bw < w * 0.16) continue;
    }
    const px = 3;
    out.push({ x0: Math.max(0, best[0] - px), y0: Math.max(0, by0 - 1), x1: Math.min(w, best[1] + 1 + px), y1: Math.min(h, by1 + 1), area: bw * bh, recovered: true });
  }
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
  if (!out || !out.dims || out.dims.length < 3) return { text: '', conf: 0, logProb: -Infinity, T: 0 };
  const T = out.dims[1], C = out.dims[2];
  const data = out.data;
  let prev = 0, text = '';
  const probs = [];
  let logProb = 0;
  for (let t = 0; t < T; t++) {
    let best = 0, bi = 0;
    const baseIdx = t * C;
    for (let c = 0; c < C; c++) {
      const v = data[baseIdx + c];
      if (v > best) { best = v; bi = c; }
    }
    logProb += Math.log(Math.max(best, 1e-12));
    if (bi !== 0 && bi !== prev) {
      const ch = dict[bi - 1];
      if (ch !== undefined) { text += ch; probs.push(best); }
    }
    prev = bi;
  }
  const conf = probs.length ? probs.reduce((a, b) => a + b, 0) / probs.length : 0;
  return { text: text.trim(), conf, logProb, T };
}

function logAdd(a, b) {
  if (a === -Infinity) return b;
  if (b === -Infinity) return a;
  const m = Math.max(a, b);
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

/** CTC prefix beam search：保留多个候选文本，便于后续用词典/语言模型重排。 */
function decodeRecBeam(out, dict, options = {}) {
  if (!out || !out.dims || out.dims.length < 3) return [];
  const T = out.dims[1], C = out.dims[2], data = out.data;
  const beamWidth = Math.max(1, Math.min(24, options.beamWidth || 6));
  const topK = Math.max(1, Math.min(20, options.topK || 6));
  let beams = new Map([['', { b: 0, nb: -Infinity }]]);
  const idxBuf = new Int32Array(topK), probBuf = new Float32Array(topK);
  for (let t = 0; t < T; t++) {
    const base = t * C;
    let fill = 0;
    for (let c = 1; c < C; c++) {
      const v = data[base + c];
      if (fill < topK) { idxBuf[fill] = c; probBuf[fill] = v; fill++; }
      else {
        let worst = 0;
        for (let k = 1; k < topK; k++) if (probBuf[k] < probBuf[worst]) worst = k;
        if (v > probBuf[worst]) { idxBuf[worst] = c; probBuf[worst] = v; }
      }
    }
    const logBlank = Math.log(Math.max(data[base], 1e-12));
    const next = new Map();
    const merge = (pref, blank, non) => {
      let e = next.get(pref);
      if (!e) { e = { b: -Infinity, nb: -Infinity }; next.set(pref, e); }
      e.b = logAdd(e.b, blank); e.nb = logAdd(e.nb, non);
    };
    const topTokens = [];
    for (let k = 0; k < fill; k++) {
      const ch = dict[idxBuf[k] - 1];
      if (ch === undefined) continue;
      const lp = Math.log(Math.max(probBuf[k], 1e-12));
      topTokens.push({ ch, lp });
    }
    for (const [pref, e] of beams) {
      const total = logAdd(e.b, e.nb);
      merge(pref, total + logBlank, -Infinity);
      const lastCh = pref ? pref.slice(-1) : '';
      for (const { ch, lp } of topTokens) {
        if (ch === lastCh) {
          // 与前缀末字相同：非空白延续仍折叠为原前缀；空白后再出现则追加新字
          merge(pref, -Infinity, e.nb + lp);
          merge(pref + ch, -Infinity, e.b + lp);
        } else {
          merge(pref + ch, -Infinity, total + lp);
        }
      }
    }
    const arr = Array.from(next.entries()).map(([text, e]) => ({ text, e, score: logAdd(e.b, e.nb) }));
    arr.sort((a, b) => b.score - a.score);
    beams = new Map(arr.slice(0, beamWidth).map((x) => [x.text, x.e]));
  }
  const res = [];
  for (const [text, e] of beams) {
    const logProb = logAdd(e.b, e.nb);
    res.push({ text: text.trim(), logProb, conf: Math.exp(logProb / Math.max(1, T)), T });
  }
  res.sort((a, b) => b.logProb - a.logProb);
  return res;
}

function loadLexicon() {
  if (lexicon) return lexicon;
  try {
    const raw = zlib.gunzipSync(fs.readFileSync(LEXICON_FILE)).toString('utf8');
    const map = new Map();
    let total = 0, maxLen = 1;
    for (const line of raw.split('\n')) {
      const sp = line.lastIndexOf(' ');
      if (sp <= 0) continue;
      const w = line.slice(0, sp), f = Number(line.slice(sp + 1));
      if (!w || !Number.isFinite(f) || f <= 0) continue;
      map.set(w, f); total += f;
      if (Array.from(w).length > maxLen && Array.from(w).length <= 6) maxLen = Array.from(w).length;
    }
    const logTotal = Math.log(total + 1);
    const scores = new Map();
    for (const [w, f] of map) scores.set(w, Math.log(f) - logTotal);
    lexicon = { scores, maxLen: Math.min(maxLen, 4) };
  } catch { lexicon = { scores: new Map(), maxLen: 1 }; }
  return lexicon;
}

function lmScoreStats(text) {
  const lex = loadLexicon();
  if (!lex.scores.size) return { total: 0, avg: 0, chars: 0 };
  const runs = String(text || '').match(/[\u3400-\u9fff]+/g) || [];
  let total = 0, chars = 0;
  const OOV = -12;
  for (const run of runs) {
    const arr = Array.from(run), n = arr.length;
    const dp = new Float64Array(n + 1); dp.fill(-Infinity); dp[0] = 0;
    for (let i = 1; i <= n; i++) {
      for (let len = 1; len <= Math.min(lex.maxLen, i); len++) {
        const w = arr.slice(i - len, i).join('');
        let sc; let val = lex.scores.get(w);
        if (val !== undefined) sc = val; else if (len === 1) sc = OOV; else continue;
        if (dp[i - len] + sc > dp[i]) dp[i] = dp[i - len] + sc;
      }
      if (dp[i] === -Infinity) dp[i] = dp[i - 1] + OOV;
    }
    total += dp[n]; chars += n;
  }
  return { total, avg: chars ? total / chars : 0, chars };
}

function lmScoreText(text) {
  return lmScoreStats(text).avg;
}

/** 用识别置信度与语言模型均分对候选重排，返回最终文本、置信度和候选信息。 */
function chooseDecodeCandidate(candidates, options = {}) {
  if (!candidates.length) return { text: '', conf: 0 };
  const lmWeight = typeof options.lmWeight === 'number' ? options.lmWeight : 0.05;
  const lengthBonus = typeof options.lengthBonus === 'number' ? options.lengthBonus : 0.28;
  const best = candidates.map((c) => {
    const txt = c.text;
    const st = lmScoreStats(txt);
    const acoustic = typeof c.logProb === 'number' ? c.logProb : (typeof c.avgLog === 'number' ? c.avgLog : -10);
    return { ...c, lm: st.avg, lmTotal: st.total, lmChars: st.chars, finalScore: acoustic + lmWeight * st.total + lengthBonus * st.chars };
  });
  best.sort((a, b) => b.finalScore - a.finalScore);
  const top = best[0];
  return { text: top.text, conf: top.conf, lm: top.lm, finalScore: top.finalScore, source: top.source, alternatives: best.map((x) => ({ text: x.text, conf: x.conf, lm: x.lm, finalScore: x.finalScore })) };
}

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

function postProcessText(text) {
  if (!text) return '';
  const lines = String(text).split(/\r?\n/).map((ln) => {
    let s = ln.replace(/[ \t]+/g, ' ').trim();
    // 去掉汉字/数字与汉字之间误识别出的点号、多余空格
    s = s.replace(/([\u3400-\u9fff])[.．](?=[\u3400-\u9fff])/g, '$1');
    s = s.replace(/([A-Za-z0-9])[.．](?=[\u3400-\u9fff])/g, '$1');
    s = s.replace(/([\u3400-\u9fff])[ ]+/g, '$1').replace(/[ ]+([\u3400-\u9fff])/g, '$1');
    s = s.replace(/[ ]+([，。；：、！？）】》])/g, '$1').replace(/([，。；：、！？（【《])[ ]+/g, '$1');
    for (const [re, to] of CN_PATTERN_FIXES) s = s.replace(re, to);
    // 再次清理汉字间空格与标点前空格
    s = s.replace(/([\u3400-\u9fff])[ ]+(?=[\u3400-\u9fff])/g, '$1').replace(/[ ]+/g, ' ').trim();
    return s;
  });
  return lines.join('\n').trim();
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

function luminance(rgb, w, h) {
  const lum = new Float32Array(w * h);
  for (let i = 0, j = 0; i < w * h; i++, j += 3) lum[i] = 0.299 * rgb[j] + 0.587 * rgb[j + 1] + 0.114 * rgb[j + 2];
  return lum;
}

function boxBlurLum(lum, w, h, r) {
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    const base = (y + 1) * (w + 1);
    const prev = y * (w + 1);
    for (let x = 0; x < w; x++) { row += lum[y * w + x]; integral[base + x + 1] = integral[prev + x + 1] + row; }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h - 1, y + r);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w - 1, x + r);
      const sum = integral[(y1 + 1) * (w + 1) + (x1 + 1)] - integral[y0 * (w + 1) + (x1 + 1)] - integral[(y1 + 1) * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
      out[y * w + x] = sum / ((x1 - x0 + 1) * (y1 - y0 + 1));
    }
  }
  return out;
}

/** 估计图片需要顺时针/逆时针旋转的角度（度，PIL rotate 约定：正值逆时针）。 */
function estimateSkew(rgb, w, h, maxSkew = DEFAULTS.maxSkew) {
  const longest = Math.max(w, h);
  const scale = longest > 520 ? 520 / longest : 1;
  const sw = Math.max(8, Math.round(w * scale)), sh = Math.max(8, Math.round(h * scale));
  const small = scale === 1 ? rgb : resizeRGB(rgb, w, h, sw, sh);
  const lum = luminance(small, sw, sh);
  const bg = boxBlurLum(lum, sw, sh, Math.max(6, Math.round(Math.min(sw, sh) * 0.025)));
  const ink = new Float32Array(sw * sh);
  for (let y = 4; y < sh - 4; y++) {
    for (let x = 4; x < sw - 4; x++) {
      const v = (bg[y * sw + x] - lum[y * sw + x] - 15) / 40;
      if (v > 0) ink[y * sw + x] = v < 1 ? v : 1;
    }
  }
  const pts = [];
  for (let y = 4; y < sh - 4; y += 1) for (let x = 4; x < sw - 4; x += 1) {
    const v = ink[y * sw + x]; if (v > 0.02) pts.push(x - sw / 2, y - sh / 2, v);
  }
  if (pts.length / 3 < 80) return 0;
  const histLen = 2 * sh;
  const score = (angle) => {
    const rad = angle * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
    const hist = new Float32Array(histLen);
    for (let i = 0; i < pts.length; i += 3) {
      const yp = -s * pts[i] + c * pts[i + 1];
      const idx = Math.floor(yp + sh);
      if (idx >= 0 && idx < histLen) hist[idx] += pts[i + 2];
    }
    let sum = 0;
    for (let i = 0; i < histLen; i++) sum += hist[i] * hist[i];
    return sum;
  };
  let best = 0, bestScore = -1;
  for (let a = -maxSkew; a <= maxSkew + 0.001; a += 1) { const sc = score(a); if (sc > bestScore) { bestScore = sc; best = a; } }
  let fineBest = best, fineScore = bestScore;
  for (let a = Math.max(-maxSkew, best - 1); a <= Math.min(maxSkew, best + 1) + 0.001; a += 0.25) { const sc = score(a); if (sc > fineScore) { fineScore = sc; fineBest = a; } }
  return Math.abs(fineBest) < 0.5 ? 0 : Math.round(fineBest * 4) / 4;
}
/** 旋转 RGB 图像（角度为 PIL rotate 约定：正值逆时针），边缘用纸色填充。 */
function rotateRGB(rgb, sw, sh, angleDeg) {
  const rad = angleDeg * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  const dw = Math.max(1, Math.ceil(Math.abs(sw * c) + Math.abs(sh * s)));
  const dh = Math.max(1, Math.ceil(Math.abs(sw * s) + Math.abs(sh * c)));
  const dst = new Uint8Array(dw * dh * 3);
  // 估计纸色：取四个角 8x8 的平均
  let fr = 0, fg = 0, fb = 0, fn = 0;
  for (const [cx, cy] of [[0, 0], [sw - 8, 0], [0, sh - 8], [sw - 8, sh - 8]]) {
    for (let y = Math.max(0, cy); y < Math.min(sh, cy + 8); y += 2) for (let x = Math.max(0, cx); x < Math.min(sw, cx + 8); x += 2) {
      const i = (y * sw + x) * 3; fr += rgb[i]; fg += rgb[i + 1]; fb += rgb[i + 2]; fn++;
    }
  }
  const fillR = fn ? Math.round(fr / fn) : 235, fillG = fn ? Math.round(fg / fn) : 235, fillB = fn ? Math.round(fb / fn) : 235;
  for (let y = 0; y < dh; y++) {
    for (let x = 0; x < dw; x++) {
      const ox = x + 0.5 - dw / 2, oy = y + 0.5 - dh / 2;
      const sx = c * ox - s * oy + sw / 2 - 0.5;
      const sy = s * ox + c * oy + sh / 2 - 0.5;
      const o = (y * dw + x) * 3;
      if (sx < -0.5 || sy < -0.5 || sx > sw - 0.5 || sy > sh - 0.5) { dst[o] = fillR; dst[o + 1] = fillG; dst[o + 2] = fillB; continue; }
      const x0 = Math.max(0, Math.min(sw - 1, Math.floor(sx))), y0 = Math.max(0, Math.min(sh - 1, Math.floor(sy)));
      const x1 = Math.min(sw - 1, x0 + 1), y1 = Math.min(sh - 1, y0 + 1);
      const wx = Math.max(0, Math.min(1, sx - x0)), wy = Math.max(0, Math.min(1, sy - y0));
      const i00 = (y0 * sw + x0) * 3, i10 = (y0 * sw + x1) * 3, i01 = (y1 * sw + x0) * 3, i11 = (y1 * sw + x1) * 3;
      for (let k = 0; k < 3; k++) {
        const top = rgb[i00 + k] * (1 - wx) + rgb[i10 + k] * wx;
        const bot = rgb[i01 + k] * (1 - wx) + rgb[i11 + k] * wx;
        dst[o + k] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return { rgb: dst, width: dw, height: dh };
}

/** 旋转 90°：dir=1 顺时针，dir=-1 逆时针。 */
function rotateRGB90(rgb, w, h, dir) {
  if (dir === 2) {
    const dst = new Uint8Array(rgb.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 3, di = ((h - 1 - y) * w + (w - 1 - x)) * 3;
      dst[di] = rgb[si]; dst[di + 1] = rgb[si + 1]; dst[di + 2] = rgb[si + 2];
    }
    return { rgb: dst, width: w, height: h };
  }
  const dw = h, dh = w; const dst = new Uint8Array(dw * dh * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const nx = dir === 1 ? (h - 1 - y) : y, ny = dir === 1 ? x : (w - 1 - x);
    const si = (y * w + x) * 3, di = (ny * dw + nx) * 3;
    dst[di] = rgb[si]; dst[di + 1] = rgb[si + 1]; dst[di + 2] = rgb[si + 2];
  }
  return { rgb: dst, width: dw, height: dh };
}

/** 行图预处理变体：对比度拉伸或局部二值化，用于低置信度行重识别。 */
function lineVariant(rgb, w, h, mode) {
  const n = w * h;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[Math.max(0, Math.min(255, Math.round(lum[i])))]++;
  const out = new Uint8Array(n * 3);
  if (mode === 'contrast') {
    const pick = (frac) => { let target = n * frac, cum = 0; for (let k = 0; k < 256; k++) { cum += hist[k]; if (cum >= target) return k; } return 255; };
    const lo = pick(0.05), hi = pick(0.88);
    const span = Math.max(24, hi - lo);
    for (let i = 0; i < n; i++) {
      const g = Math.max(0, Math.min(255, Math.round(((lum[i] - lo) / span) * 255)));
      out[i * 3] = out[i * 3 + 1] = out[i * 3 + 2] = g;
    }
    return out;
  }
  // binary: local background threshold via integral image
  const iw = w + 1;
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += lum[y * w + x];
      integral[(y + 1) * iw + x + 1] = integral[y * iw + x + 1] + rowSum;
    }
  }
  const rad = Math.max(5, Math.round(h * 0.2));
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - rad), y1 = Math.min(h - 1, y + rad);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - rad), x1 = Math.min(w - 1, x + rad);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const bg = (integral[(y1 + 1) * iw + x1 + 1] - integral[y0 * iw + x1 + 1] - integral[(y1 + 1) * iw + x0] + integral[y0 * iw + x0]) / area;
      const dark = lum[y * w + x] < bg - 26;
      const v = dark ? 26 : 246;
      const o = (y * w + x) * 3; out[o] = out[o + 1] = out[o + 2] = v;
    }
  }
  return out;
}

function detectVertical(rgb, w, h) {
  const longest = Math.max(w, h); const scale = longest > 480 ? 480 / longest : 1;
  const sw = Math.max(32, Math.round(w * scale)), sh = Math.max(32, Math.round(h * scale));
  const small = scale === 1 ? rgb : resizeRGB(rgb, w, h, sw, sh);
  const lum = luminance(small, sw, sh);
  const bg = boxBlurLum(lum, sw, sh, Math.max(5, Math.round(Math.min(sw, sh) * 0.02)));
  // 去掉点状横线/噪点的小连通域，再比较行/列投影的集中度，避免空白页+侧边文字被误判
  const ink = new Uint8Array(sw * sh);
  for (let i = 0; i < sw * sh; i++) if (bg[i] - lum[i] > 20) ink[i] = 1;
  const seen = new Uint8Array(sw * sh), keep = new Uint8Array(sw * sh);
  const stack = new Int32Array(sw * sh), pts = new Int32Array(sw * sh);
  for (let start = 0; start < sw * sh; start++) {
    if (!ink[start] || seen[start]) continue;
    let sp = 0, pn = 0; stack[sp++] = start; seen[start] = 1;
    while (sp > 0) {
      const q = stack[--sp]; pts[pn++] = q;
      const qx = q % sw, qy = (q / sw) | 0;
      for (let dy = -1; dy <= 1; dy++) { const ny = qy + dy; if (ny < 0 || ny >= sh) continue;
        for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const nx = qx + dx; if (nx < 0 || nx >= sw) continue; const nq = ny * sw + nx; if (ink[nq] && !seen[nq]) { seen[nq] = 1; stack[sp++] = nq; } }
      }
    }
    if (pn >= 8) for (let k = 0; k < pn; k++) keep[pts[k]] = 1;
  }
  const rows = new Float32Array(sh), cols = new Float32Array(sw);
  for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (keep[y * sw + x]) { rows[y] += 1; cols[x] += 1; }
  let rs = 0, cs = 0;
  for (let y = 0; y < sh; y++) rs += rows[y] * rows[y];
  for (let x = 0; x < sw; x++) cs += cols[x] * cols[x];
  return cs > rs * 1.2;
}
/** 行框紧裁：局部背景去除 + 小连通域过滤（去点线）+ 墨迹行带选择 + 小 padding。 */
function refineLineBoxes(rgb, w, h, boxes, opts = {}) {
  const lum = luminance(rgb, w, h);
  const padX = opts.padX ?? DEFAULTS.padX, padY = opts.padY ?? DEFAULTS.padY;
  const out = [];
  for (const b of boxes) {
    const x0 = Math.max(0, Math.floor(b.x0)), x1 = Math.min(w, Math.ceil(b.x1));
    const rw = x1 - x0; if (rw < 8) continue;
    const h0 = b.y1 - b.y0, cy = (b.y0 + b.y1) / 2;
    const win = Math.max(34, h0 * 0.95);
    const yTop = Math.max(0, Math.floor(cy - win)), yBot = Math.min(h, Math.ceil(cy + win));
    const rh = yBot - yTop; if (rh < 4) continue;
    const ink = new Uint8Array(rw * rh);
    for (let yy = 0; yy < rh; yy++) {
      const hist = new Uint32Array(64);
      for (let xx = 0; xx < rw; xx += 2) hist[lum[(yTop + yy) * w + x0 + xx] >> 2]++;
      let total = 0; for (let k = 0; k < 64; k++) total += hist[k];
      const target = total * 0.72; let cum = 0, bin = 63;
      for (let k = 0; k < 64; k++) { cum += hist[k]; if (cum >= target) { bin = k; break; } }
      const cut = bin * 4 - 22;
      for (let xx = 0; xx < rw; xx++) if (lum[(yTop + yy) * w + x0 + xx] < cut) ink[yy * rw + xx] = 1;
    }
    // 8-邻域连通域，去掉面积 <14 的小点（点状横线）
    const seen = new Uint8Array(rw * rh), clean = new Uint8Array(rw * rh);
    const stack = new Int32Array(rw * rh), pts = new Int32Array(rw * rh);
    for (let start = 0; start < rw * rh; start++) {
      if (!ink[start] || seen[start]) continue;
      let sp = 0, pn = 0; stack[sp++] = start; seen[start] = 1;
      while (sp > 0) {
        const p = stack[--sp]; pts[pn++] = p;
        const px = p % rw, py = (p / rw) | 0;
        for (let dy = -1; dy <= 1; dy++) { const ny = py + dy; if (ny < 0 || ny >= rh) continue;
          for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const nx = px + dx; if (nx < 0 || nx >= rw) continue; const q = ny * rw + nx; if (ink[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; } }
        }
      }
      if (pn >= 14) for (let k = 0; k < pn; k++) clean[pts[k]] = 1;
    }
    const counts = new Int32Array(rh);
    for (let yy = 0; yy < rh; yy++) { let c = 0; const off = yy * rw; for (let xx = 0; xx < rw; xx++) if (clean[off + xx]) c++; counts[yy] = c; }
    const th = Math.max(2, Math.round(rw * 0.012));
    const bands = []; let s = -1, lastInk = -1;
    for (let yy = 0; yy <= rh; yy++) {
      const has = yy < rh && counts[yy] >= th;
      if (has) { if (s < 0) s = yy; lastInk = yy; }
      else if (s >= 0 && yy - lastInk > 2) { bands.push([s, lastInk + 1]); s = -1; }
    }
    let best = null, bestScore = -1;
    for (const band of bands) {
      const by0 = yTop + band[0], by1 = yTop + band[1];
      if (by1 - by0 < 4) continue;
      const overlap = Math.max(0, Math.min(by1, b.y1) - Math.max(by0, b.y0));
      let inkSum = 0; for (let yy = band[0]; yy < band[1]; yy++) inkSum += counts[yy];
      const score = (overlap + 0.2 * (by1 - by0)) * (1 + inkSum / Math.max(1, rw * (by1 - by0)));
      if (score > bestScore) { bestScore = score; best = [by0, by1]; }
    }
    const y0 = best ? best[0] : b.y0, y1 = best ? best[1] : b.y1;
    const ph = Math.max(4, y1 - y0);
    const px = Math.max(padX, Math.round(ph * 0.05));
    out.push({ x0: Math.max(0, b.x0 - px), y0: Math.max(0, y0 - padY), x1: Math.min(w, b.x1 + px), y1: Math.min(h, y1 + padY), area: b.area || 0 });
  }
  // 去重（IoU > 0.55）
  out.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0));
  const kept = [];
  for (const b of out) {
    let dup = false;
    for (const k of kept) {
      const ix = Math.max(0, Math.min(b.x1, k.x1) - Math.max(b.x0, k.x0));
      const iy = Math.max(0, Math.min(b.y1, k.y1) - Math.max(b.y0, k.y0));
      const inter = ix * iy;
      const area = (b.x1 - b.x0) * (b.y1 - b.y0) + (k.x1 - k.x0) * (k.y1 - k.y0) - inter;
      if (area > 0 && inter / area > 0.55) { dup = true; break; }
    }
    if (!dup) kept.push(b);
  }
  return kept;
}

async function recognizeLine(ort, rgb, sw, sh, box, targetH, opts = {}) {
  const recImg = cropResizeRGB(rgb, sw, sh, box, targetH);
  const runRec = async (img) => {
    const data = recInput(img.rgb, img.width, img.height);
    const ro = await recSession.run({ [recSession.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, img.height, img.width]) });
    return ro[recSession.outputNames[0]];
  };
  const out = await runRec(recImg);
  const dec = decodeRec(out, dictionary);
  const cands = [];
  const lineConf = dec.conf;
  const addCand = (rawText, logProb, avgLog, source) => {
    if (!rawText) return;
    const text = postProcessText(rawText);
    if (!text) return;
    const existing = cands.find((c) => c.text === text);
    if (!existing || logProb > existing.logProb) {
      if (existing) { existing.raw = rawText; existing.logProb = logProb; existing.avgLog = avgLog; existing.source = source; }
      else cands.push({ text, raw: rawText, conf: lineConf, logProb, avgLog, source });
    }
  };
  const evaluateOut = (recOutput, tag) => {
    const g = decodeRec(recOutput, dictionary);
    addCand(g.text, g.logProb, g.logProb / Math.max(1, g.T), 'greedy' + tag);
    if (opts.beam !== false && opts.lmWeight !== 0) {
      const beams = decodeRecBeam(recOutput, dictionary, { beamWidth: opts.beamWidth || 6, topK: opts.topK || 6 });
      for (const b of beams.slice(0, opts.beamCandidates || 6)) {
        addCand(b.text, b.logProb, b.logProb / Math.max(1, b.T), 'beam' + tag);
      }
    }
    return g;
  };
  evaluateOut(out, '');
  // 低置信度行：尝试局部二值化 / 对比度拉伸变体，重新识别并按声学+语言模型统一重排
  if (opts.lineVariants !== false && dec.conf < (typeof opts.variantConf === 'number' ? opts.variantConf : 0.86)) {
    for (const mode of ['binary', 'contrast']) {
      try {
        const vRgb = lineVariant(recImg.rgb, recImg.width, recImg.height, mode);
        const vOut = await runRec({ rgb: vRgb, width: recImg.width, height: recImg.height });
        evaluateOut(vOut, ':' + mode);
      } catch { /* 变体失败不影响主结果 */ }
    }
  }
  const pick = chooseDecodeCandidate(cands, opts);
  return { text: pick.text, conf: pick.conf, w: recImg.width, h: recImg.height, source: pick.source, alternatives: pick.alternatives };
}

async function runPipeline(ort, rgb, w, h, opts) {
  const t0 = Date.now();
  let curRgb = rgb, cw = w, ch = h, angle = 0, orientation = 0;
  if (opts.deskew) {
    angle = estimateSkew(curRgb, cw, ch, opts.maxSkew);
    if (angle !== 0) { const r = rotateRGB(curRgb, cw, ch, angle); curRgb = r.rgb; cw = r.width; ch = r.height; }
  }
  const { tw, th } = fitDims(cw, ch, opts.maxSide);
  const detRgb = resizeRGB(curRgb, cw, ch, tw, th);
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
  boxes = boxes.filter((b) => (b.x1 - b.x0) >= 18 && (b.y1 - b.y0) >= 12 && (b.x1 - b.x0) * (b.y1 - b.y0) >= 450);
  let refined = boxes;
  if (opts.refine !== false) {
    try { refined = refineLineBoxes(detRgb, tw, th, boxes, opts); } catch { refined = boxes; }
  } else {
    refined = boxes.map((b) => ({ x0: Math.max(0, b.x0 - opts.padX), y0: Math.max(0, b.y0 - opts.padY), x1: Math.min(tw, b.x1 + opts.padX), y1: Math.min(th, b.y1 + opts.padY) }));
  }
  refined = filterPageFragments(refined, tw, th);
  let recovered = [];
  if (opts.recoverMissed !== false) {
    try { recovered = findMissedLineBoxes(detRgb, tw, th, refined, opts); } catch { recovered = []; }
    if (recovered.length) {
      // 只接受符合页面正文对齐的补检框，避免把对页碎片加回来
      const combined = filterPageFragments(refined.concat(recovered), tw, th);
      recovered = combined.filter((b) => b.recovered);
      refined = combined;
    }
  }
  const sorted = rowSort(refined);
  const results = [];
  for (const box of sorted) {
    const t1 = Date.now();
    let dec = await recognizeLine(ort, detRgb, tw, th, box, opts.targetHeight, opts);
    let text = dec.text, conf = dec.conf;
    if (text && isAsciiWordless(text)) {
      const segs = findWordSegments(detRgb, tw, th, box);
      if (segs.length >= 2) {
        const parts = []; let csum = 0, cn = 0;
        for (const s of segs) {
          const sub = { x0: s.x0, y0: box.y0, x1: s.x1, y1: box.y1 };
          const r = await recognizeLine(ort, detRgb, tw, th, sub, opts.targetHeight, opts);
          if (!r.text) { parts.length = 0; break; }
          parts.push(r.text); csum += r.conf * r.text.length; cn += r.text.length;
        }
        if (parts.length >= 2) { text = parts.join(' ').trim(); if (cn > 0) conf = csum / cn; }
      }
    }
    text = postProcessText(text);
    const item = { text, conf: +conf.toFixed(3), box, w: dec.w, h: dec.h, ms: Date.now() - t1 };
    if (opts.debugCandidates && Array.isArray(dec.alternatives)) item.alts = dec.alternatives.slice(0, 6).map((a) => ({ t: a.text, c: +(+a.conf).toFixed(3), lm: +(+a.lm).toFixed(2), f: +(+a.finalScore).toFixed(3) }));
    results.push(item);
  }
  const lines = results.filter((r) => r.conf >= opts.minConf && r.text);
  let csum = 0, cn = 0, chars = 0;
  for (const r of lines) { const n = Array.from(r.text).length; csum += r.conf * n; cn += n; chars += n; }
  return {
    text: lines.map((r) => r.text).join('\n').trim(),
    lines,
    conf: cn > 0 ? +(csum / cn).toFixed(3) : 0,
    chars,
    angle,
    orientation,
    totalMs: Date.now() - t0,
    detMs: tDetEnd - tDet,
    comps: comps.length,
    boxes: boxes.length,
    refined: refined.length,
    recovered: recovered.length,
  };
}

/**
 * 识别 electron nativeImage 中的本地手写/印刷文字。
 * @returns {Promise<{text:string, lines:Array, conf:number, totalMs:number, detMs:number, comps:number, angle:number, orientation:number}>}
 */
function orientationScore(r) {
  const chars = r.chars || 0, conf = r.conf || 0;
  return chars * (0.4 + conf) + 12 * lmScoreText(r.text || '');
}

async function recognizeHandwriting(image, options = {}) {
  const opts = { ...DEFAULTS, ...(options || {}) };
  const ort = await ensureModels();
  const { rgb, width, height } = imageToRGB(image);
  const tryRotation = async (dir) => {
    try {
      const rot = rotateRGB90(rgb, width, height, dir);
      const res = await runPipeline(ort, rot.rgb, rot.width, rot.height, { ...opts, orientation: 0, deskew: true });
      return { ...res, orientation: dir === 1 ? 270 : dir === -1 ? 90 : 180, spinDir: dir };
    } catch (e) { return { text: '', conf: 0, chars: 0, lines: [], error: String(e && e.message || e) }; }
  };
  const tryBothSpins = async () => {
    const cands = [];
    for (const dir of [1, -1]) {
      cands.push(await tryRotation(dir));
    }
    cands.sort((a, b) => orientationScore(b) - orientationScore(a));
    return cands[0];
  };
  const allowOrient = opts.orientation !== false && !opts.disableOrientation;
  if (allowOrient && detectVertical(rgb, width, height)) {
    // 整体横拍侧转：分别尝试顺时针/逆时针旋转 90°，按识别出的有效字符量×置信度择优
    return tryBothSpins();
  }
  const first = await runPipeline(ort, rgb, width, height, opts);
  // 空白页/侧边残页可能只有少量侧向文字：首次结果字符很少时再尝试 ±90° 旋转并择优
  let best = first;
  if (allowOrient && first.chars < 16) {
    const spun = await tryBothSpins();
    if (orientationScore(spun) > orientationScore(best)) best = spun;
  }
  // 倒置拍摄：首次结果置信度偏低时尝试 180° 旋转并择优
  if (allowOrient && best.conf < 0.62) {
    const flipped = await tryRotation(2);
    if (orientationScore(flipped) > orientationScore(best)) best = flipped;
  }
  return best;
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
  logAdd,
  decodeRecBeam,
  loadLexicon,
  lmScoreStats,
  lmScoreText,
  chooseDecodeCandidate,
  lineVariant,
  filterPageFragments,
  findMissedLineBoxes,
  findWordSegments,
  isAsciiWordless,
  postProcessText,
  estimateSkew,
  rotateRGB,
  rotateRGB90,
  detectVertical,
  refineLineBoxes,
  imageToRGB,
  recognizeHandwriting,
};
