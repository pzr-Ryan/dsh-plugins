import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ReaderModel = require('../helper/reader-model.cjs');
const FENCE = '```';

const {
  READER_FONT_MIN, READER_FONT_MAX, READER_FONT_DEFAULT, READER_PAD,
  READER_MIN_WIDTH, READER_MIN_HEIGHT, READER_MAX_WIDTH, READER_MAX_HEIGHT,
  clampReaderFont, computeReaderBounds, prepareReaderContent,
} = ReaderModel;

test('reader-model exports the documented constants', () => {
  assert.equal(READER_FONT_MIN, 13);
  assert.equal(READER_FONT_MAX, 24);
  assert.equal(READER_FONT_DEFAULT, 16);
  assert.equal(READER_PAD, 16);
  assert.equal(READER_MIN_WIDTH, 760);
  assert.equal(READER_MIN_HEIGHT, 540);
  assert.equal(READER_MAX_WIDTH, 1280);
  assert.equal(READER_MAX_HEIGHT, 960);
});

test('clampReaderFont clamps 13..24 and falls back to 16 for invalid values', () => {
  assert.equal(clampReaderFont(13), 13);
  assert.equal(clampReaderFont(24), 24);
  assert.equal(clampReaderFont(16), 16);
  assert.equal(clampReaderFont(12), 13);
  assert.equal(clampReaderFont(25), 24);
  assert.equal(clampReaderFont(-3), 13);
  assert.equal(clampReaderFont(16.4), 16);
  assert.equal(clampReaderFont(16.5), 17);
  assert.equal(clampReaderFont('18'), 18);
  assert.equal(clampReaderFont('abc'), 16);
  assert.equal(clampReaderFont(''), 16);
  assert.equal(clampReaderFont(NaN), 16);
  assert.equal(clampReaderFont(Infinity), 16);
  assert.equal(clampReaderFont(undefined), 16);
  assert.equal(clampReaderFont(null), 16);
  assert.equal(clampReaderFont(true), 16);
});

test('computeReaderBounds comfort mode uses ~72% width, ~84% height, right-bottom 16px padding', () => {
  // 1920x1040：72% = 1382.4 超出最大宽 1280 被封顶；84% = 873.6 -> 874；右下留 16px。
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 1920, height: 1040 }), { x: 624, y: 150, width: 1280, height: 874 });
  // 带偏移的 workArea（多显示器）：同样右下留 16px。
  assert.deepEqual(computeReaderBounds({ x: 100, y: 40, width: 1600, height: 900 }), { x: 532, y: 168, width: 1152, height: 756 });
  // 自定义 pad=0：右下不留空，但最小宽 760 仍生效。
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 1000, height: 800 }, { pad: 0 }), { x: 240, y: 128, width: 760, height: 672 });
  // 缺省/非法 workArea 回落 1280x800。
  assert.deepEqual(computeReaderBounds(null), { x: 342, y: 112, width: 922, height: 672 });
  assert.deepEqual(computeReaderBounds(undefined, {}), { x: 342, y: 112, width: 922, height: 672 });
});

test('computeReaderBounds enforces min/max sizes, shrinks on tiny screens and fills workArea', () => {
  // 4K：封顶 1280x960。
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 3840, height: 2160 }), { x: 2544, y: 1184, width: 1280, height: 960 });
  // 800x600：最小 760x540 仍放得下（workArea - 2*pad = 768x568）。
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 800, height: 600 }), { x: 24, y: 44, width: 760, height: 540 });
  // 极小屏 500x400：先取最小值再收缩到 workArea - 2*pad，不超出屏幕。
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 500, height: 400 }), { x: 16, y: 16, width: 468, height: 368 });
  // fill：占满 workArea（含偏移）。
  assert.deepEqual(computeReaderBounds({ x: 100, y: 40, width: 2560, height: 1400 }, { fill: true }), { x: 100, y: 40, width: 2560, height: 1400 });
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 800, height: 600 }, { fill: true }), { x: 0, y: 0, width: 800, height: 600 });
  // 非 true 的 fill 走舒适尺寸。
  assert.deepEqual(computeReaderBounds({ x: 0, y: 0, width: 800, height: 600 }, { fill: 'yes' }), { x: 24, y: 44, width: 760, height: 540 });
});

test('prepareReaderContent splits by #-#### headings, skips headings in fences, builds toc', () => {
  const md = [
    '前言内容',
    '',
    '# 标题一',
    '内容一',
    '',
    '## 标题二 ###',
    FENCE,
    '# 围栏里的井号不是标题',
    FENCE,
    '### 标题三',
    '结尾',
    '',
  ].join('\n');
  const r = prepareReaderContent(md);
  assert.equal(r.chunks.join(''), md);
  assert.equal(r.chunks.length, 4);
  assert.equal(r.chunks[0], '前言内容\n\n');
  assert.equal(r.chunks[1], '# 标题一\n内容一\n\n');
  assert.ok(r.chunks[2].startsWith('## 标题二 ###\n'));
  assert.ok(r.chunks[2].includes('# 围栏里的井号不是标题'));
  assert.equal(r.chunks[3], '### 标题三\n结尾\n');
  assert.deepEqual(r.toc, [
    { title: '标题一', level: 1, chunkIndex: 1 },
    { title: '标题二', level: 2, chunkIndex: 2 },
    { title: '标题三', level: 3, chunkIndex: 3 },
  ]);
  assert.equal(r.initialCount, 4);

  // ##### 不是分节标题；#### 是。
  const md2 = '# H1\na\n#### H4\nb\n##### H5\nc\n';
  const r2 = prepareReaderContent(md2);
  assert.equal(r2.chunks.join(''), md2);
  assert.equal(r2.chunks.length, 2);
  assert.deepEqual(r2.toc, [
    { title: 'H1', level: 1, chunkIndex: 0 },
    { title: 'H4', level: 4, chunkIndex: 1 },
  ]);
  assert.ok(r2.chunks[1].includes('##### H5'));
});

test('prepareReaderContent splits long sections at blank-line then line boundaries', () => {
  const para = 'a'.repeat(30);
  const md = [para, para, para, para].join('\n\n') + '\n';
  const r = prepareReaderContent(md, { maxChars: 70 });
  assert.equal(r.chunks.join(''), md);
  assert.equal(r.chunks.length, 2);
  assert.equal(r.chunks[0], para + '\n\n' + para + '\n\n');
  assert.equal(r.chunks[1], para + '\n\n' + para + '\n');
  for (const chunk of r.chunks) assert.ok(chunk.length <= 70);
  assert.equal(r.toc.length, 0);
  assert.equal(r.initialCount, 2);

  // 没有空行可切时，按换行切，不把一行拆开。
  const linesMd = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6'].map((s) => s + '!'.repeat(8)).join('\n') + '\n';
  const byLine = prepareReaderContent(linesMd, { maxChars: 25 });
  assert.equal(byLine.chunks.join(''), linesMd);
  assert.equal(byLine.chunks.length, 3);
  assert.equal(byLine.chunks[0], 'l1!!!!!!!!\nl2!!!!!!!!\n');
  assert.equal(byLine.chunks[1], 'l3!!!!!!!!\nl4!!!!!!!!\n');
  assert.equal(byLine.chunks[2], 'l5!!!!!!!!\nl6!!!!!!!!\n');

  // 单行超过上限时按码点硬拆。
  const longLine = 'x'.repeat(150);
  const hard = prepareReaderContent(longLine, { maxChars: 60 });
  assert.deepEqual(hard.chunks.map((c) => c.length), [60, 60, 30]);
  assert.equal(hard.chunks.join(''), longLine);
});

test('prepareReaderContent never splits inside fenced code blocks', () => {
  const md = '# Code\nbefore\n' + FENCE + '\n' + ('x'.repeat(40) + '\n').repeat(5) + FENCE + '\nafter\n';
  const r = prepareReaderContent(md, { maxChars: 60 });
  assert.equal(r.chunks.join(''), md);
  assert.equal(r.chunks.length, 3);
  assert.equal(r.chunks[0], '# Code\nbefore\n');
  assert.equal(r.chunks[2], 'after\n');
  const fenceBlock = r.chunks[1];
  assert.equal(fenceBlock.startsWith(FENCE + '\n'), true);
  assert.equal(fenceBlock.endsWith(FENCE + '\n'), true);
  assert.equal(fenceBlock.split('x'.repeat(40)).length - 1, 5);
  assert.equal(fenceBlock.split(FENCE).length - 1, 2);
  assert.equal(r.toc.length, 1);
  assert.equal(r.toc[0].chunkIndex, 0);
  assert.ok(r.chunks[1].length > 60);

  // 未闭合的围栏一直持续到结尾：不能把后续行当作标题，也不能在行间切开。
  const unclosed = FENCE + '\n# not-heading\n' + 'y'.repeat(50) + '\n';
  const r2 = prepareReaderContent(unclosed, { maxChars: 20 });
  assert.equal(r2.chunks.join(''), unclosed);
  assert.equal(r2.toc.length, 0);
  assert.equal(r2.chunks.length, 1);

  // 波浪线围栏同样生效。
  const tilde = '~~~\n# not-heading\n~~~\n# Real\nbody\n';
  const r3 = prepareReaderContent(tilde);
  assert.equal(r3.chunks.join(''), tilde);
  assert.deepEqual(r3.toc, [{ title: 'Real', level: 1, chunkIndex: 1 }]);
});

test('prepareReaderContent keeps lossless chunks and computes initialCount from initialChars', () => {
  const md = '# A\n' + 'a'.repeat(120) + '\n## B\n' + 'b'.repeat(120) + '\n### C\n' + 'c'.repeat(120) + '\n';
  const r = prepareReaderContent(md);
  assert.equal(r.chunks.join(''), md);
  assert.equal(r.chunks.length, 3);
  assert.equal(r.chunks[0].length, 125);
  assert.equal(r.chunks[1].length, 126);
  assert.equal(r.chunks[2].length, 127);
  assert.deepEqual(r.toc, [
    { title: 'A', level: 1, chunkIndex: 0 },
    { title: 'B', level: 2, chunkIndex: 1 },
    { title: 'C', level: 3, chunkIndex: 2 },
  ]);
  // 默认 initialChars=3000：全文不足 3000，全部铺开。
  assert.equal(r.initialCount, 3);
  // 累计字数达到 initialChars 的块数。
  assert.equal(prepareReaderContent(md, { initialChars: 100 }).initialCount, 1);
  assert.equal(prepareReaderContent(md, { initialChars: 125 }).initialCount, 1);
  assert.equal(prepareReaderContent(md, { initialChars: 126 }).initialCount, 2);
  assert.equal(prepareReaderContent(md, { initialChars: 251 }).initialCount, 2);
  assert.equal(prepareReaderContent(md, { initialChars: 252 }).initialCount, 3);

  // 覆盖 maxChars：每个小节被拆成多块，toc.chunkIndex 指向该节第一块。
  const split = prepareReaderContent(md, { maxChars: 60 });
  assert.equal(split.chunks.join(''), md);
  assert.equal(split.chunks.length, 9);
  assert.deepEqual(split.toc, [
    { title: 'A', level: 1, chunkIndex: 0 },
    { title: 'B', level: 2, chunkIndex: 3 },
    { title: 'C', level: 3, chunkIndex: 6 },
  ]);
  for (const chunk of split.chunks) assert.ok(chunk.length <= 61);
});

test('prepareReaderContent handles empty input and heading-less text', () => {
  assert.deepEqual(prepareReaderContent(''), { chunks: [], toc: [], initialCount: 0 });
  assert.deepEqual(prepareReaderContent(null), { chunks: [], toc: [], initialCount: 0 });
  assert.deepEqual(prepareReaderContent(undefined), { chunks: [], toc: [], initialCount: 0 });
  const plain = prepareReaderContent('just text\n');
  assert.equal(plain.chunks.join(''), 'just text\n');
  assert.deepEqual(plain.toc, []);
  assert.equal(plain.initialCount, 1);
  const onlyHeading = prepareReaderContent('# 标题\n');
  assert.deepEqual(onlyHeading.toc, [{ title: '标题', level: 1, chunkIndex: 0 }]);
  assert.equal(onlyHeading.chunks.join(''), '# 标题\n');
  // 只有标题没有正文的相邻标题也保留。
  const adjacent = prepareReaderContent('# A\n## B\n');
  assert.equal(adjacent.chunks.join(''), '# A\n## B\n');
  assert.deepEqual(adjacent.toc, [
    { title: 'A', level: 1, chunkIndex: 0 },
    { title: 'B', level: 2, chunkIndex: 1 },
  ]);
});
