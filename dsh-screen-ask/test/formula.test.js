import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  FORMULA_STYLE_INSTRUCTIONS, OFFICIAL_INSTRUCTIONS, OFFICIAL_IMAGE_INSTRUCTIONS,
  OFFICIAL_SHORT_WORD_INSTRUCTIONS, FOLLOW_UP_INTRO, harnessSystemPrompt,
} from '../src/config.js';

const require = createRequire(import.meta.url);
const Formula = require('../helper/formula.cjs');
const ReaderModel = require('../helper/reader-model.cjs');

test('formula parser extracts inline math and ignores currency dollars', () => {
  const tokens = Formula.tokenizeInline('价格 $5 和 $10，公式 $x^2$ 与 \\(\\alpha\\)，转义 \\$ 保留');
  assert.deepEqual(tokens, [
    { type: 'text', value: '价格 $5 和 $10，公式 ' },
    { type: 'math', tex: 'x^2', display: false, raw: '$x^2$' },
    { type: 'text', value: ' 与 ' },
    { type: 'math', tex: '\\alpha', display: false, raw: '\\(\\alpha\\)' },
    { type: 'text', value: '，转义 $ 保留' },
  ]);
  assert.equal(Formula.findInlineMath('价格 $5。', 3), null);
  assert.equal(Formula.findInlineMath('$5 和 $10', 0), null);
});

test('formula parser extracts display blocks in $$, \\[\\] and environments', () => {
  const linesA = ['前文', '$$', 'a^2+b^2=c^2', '$$', '后文'];
  const a = Formula.extractDisplayBlock(linesA, 1);
  assert.equal(a.tex, 'a^2+b^2=c^2');
  assert.equal(a.nextIndex, 4);
  assert.equal(a.tail, '');
  const b = Formula.extractDisplayBlock(['\\[x^2\\] 后续'], 0);
  assert.equal(b.tex, 'x^2');
  assert.equal(b.tail, ' 后续');
  assert.equal(b.nextIndex, 1);
  const c = Formula.extractDisplayBlock(['\\begin{aligned}', 'a &= b', '\\end{aligned}', '后'], 0);
  assert.equal(c.tex, '\\begin{aligned}\na &= b\n\\end{aligned}');
  assert.equal(c.nextIndex, 3);
  assert.equal(Formula.extractDisplayBlock(['$$', 'a^2', '未闭合'], 0), null);
});

test('latexToReadable gives readable fallback text without raw TeX delimiters', () => {
  const text = Formula.latexToReadable('\\frac{\\alpha}{2} \\times \\sqrt{x^2+1} \\le \\infty');
  assert.equal(text, 'α/2 × √(x²+1) ≤ ∞');
  const sum = Formula.latexToReadable('\\sum_{i=1}^{n} x^2');
  assert.equal(sum, 'Σ_(i=1)^(n) x²');
  assert.ok(!sum.includes('\\'));
});

test('reader-model keeps display math blocks intact when splitting long sections', () => {
  const md = ['# 标题', '', '$$', 'a^2+b^2=c^2', '$$', '', '长文本'.repeat(12)].join('\n');
  const out = ReaderModel.prepareReaderContent(md, { maxChars: 10, initialChars: 1 });
  assert.equal(out.chunks.join(''), md);
  assert.equal(out.chunks.filter((c) => c.includes('a^2+b^2=c^2')).length, 1);
  const md2 = ['# T', '', '\\begin{aligned}', 'a &= b', '\\end{aligned}', '', '# U', '', 'x'.repeat(40)].join('\n');
  const out2 = ReaderModel.prepareReaderContent(md2, { maxChars: 12, initialChars: 1 });
  assert.equal(out2.chunks.join(''), md2);
  const envHit = out2.chunks.find((c) => c.includes('a &= b'));
  assert.ok(envHit.includes('\\begin{aligned}') && envHit.includes('\\end{aligned}'));
});

test('answer prompts request readable LaTeX formulas with plain-language explanations', () => {
  const prompts = [
    OFFICIAL_INSTRUCTIONS, OFFICIAL_IMAGE_INSTRUCTIONS, OFFICIAL_SHORT_WORD_INSTRUCTIONS,
    FOLLOW_UP_INTRO, harnessSystemPrompt(), harnessSystemPrompt({ noSources: true }),
  ];
  for (const prompt of prompts) assert.ok(prompt.includes(FORMULA_STYLE_INSTRUCTIONS));
  assert.ok(FORMULA_STYLE_INSTRUCTIONS.includes('通俗中文'));
  assert.ok(FORMULA_STYLE_INSTRUCTIONS.includes('$$...$$'));
});
