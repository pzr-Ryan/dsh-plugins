import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const refs = require('../helper/reference-collapse.cjs');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('reference collapse: trailing heading with list is split from answer body', () => {
  const text = '压敏电阻会随电压升高而导通。\n\n### 参考来源\n1. [压敏电阻原理](https://example.com/a)\n2. [选型指南](https://example.com/b)\n';
  const out = refs.splitReferences(text);
  assert.equal(out.body, '压敏电阻会随电压升高而导通。');
  assert.equal(out.count, 2);
  assert.equal(out.referencesText, '1. [压敏电阻原理](https://example.com/a)\n2. [选型指南](https://example.com/b)');
});

test('reference collapse: a single reference is also collapsed, including bold/colon forms', () => {
  const out = refs.splitReferences('结论如下。\n\n**参考来源：** [官方文档](https://example.com/doc)');
  assert.equal(out.body, '结论如下。');
  assert.equal(out.count, 1);
  assert.equal(out.referencesText, '[官方文档](https://example.com/doc)');

  const bullet = refs.splitReferences('正文\n\n参考来源：\n- https://example.com/a');
  assert.ok(bullet && bullet.count === 1);
  assert.equal(bullet.body, '正文');
  assert.equal(bullet.referencesText, '- https://example.com/a');

  const sourceLabel = refs.splitReferences('正文\n\n来源：https://example.com/a');
  assert.ok(sourceLabel && sourceLabel.count === 1);
  assert.equal(sourceLabel.body, '正文');
  assert.equal(sourceLabel.referencesText, 'https://example.com/a');
});

test('reference collapse: supports English labels, numbered variants and plain link lines', () => {
  const en = refs.splitReferences('Answer\n\n## References\n- Source A https://example.com/a\n- Source B https://example.com/b');
  assert.equal(en.body, 'Answer');
  assert.equal(en.count, 2);
  const numbered = refs.splitReferences('正文\n\n参考来源（2）\n[1] 标题一\n（2）标题二');
  assert.equal(numbered.count, 2);
  const linksOnly = refs.splitReferences('正文\n\n参考资料\nhttps://example.com/a\nhttps://example.com/b');
  assert.equal(linksOnly.count, 2);
  assert.equal(linksOnly.body, '正文');
  const inlineLinks = refs.splitReferences('正文\n\n参考来源：[链接一](https://example.com/a)、[链接二](https://example.com/b)');
  assert.equal(inlineLinks.count, 2);
  assert.equal(inlineLinks.body, '正文');
  const inlineUrls = refs.splitReferences('正文\n\n来源：https://example.com/a https://example.com/b');
  assert.equal(inlineUrls.count, 2);
});

test('reference collapse: ignores inline mentions, code fences and a header with no reference items', () => {
  assert.equal(refs.splitReferences('本文说明参考来源的重要性。'), null);
  assert.equal(refs.splitReferences('正文\n\n参考来源\n\n这里只是普通说明，没有引用条目。'), null);
  const fenced = '正文\n\n```\n参考来源\n- https://example.com/a\n```\n\n结尾说明。';
  assert.equal(refs.splitReferences(fenced), null);
  assert.equal(refs.splitReferences('正文\n\n参考来源：`inline` 说明文字'), null);
  assert.equal(refs.splitReferences(''), null);
  assert.equal(refs.splitReferences(null), null);
});

test('reference collapse: refuses to split when another heading follows the reference heading', () => {
  const text = '正文\n\n## 参考来源\n- https://example.com/a\n\n## 结论\n继续说明';
  assert.equal(refs.splitReferences(text), null);
});

test('reference collapse: reader-model chunks can be prepared from the body without references', () => {
  const ReaderModel = require('../helper/reader-model.cjs');
  const answer = '# 原理\n\n' + '正文说明'.repeat(20) + '\n\n## 参考来源\n- https://example.com/a\n- https://example.com/b';
  const split = refs.splitReferences(answer);
  const prepared = ReaderModel.prepareReaderContent(split.body, { maxChars: 40, initialChars: 1 });
  assert.ok(prepared.chunks.every((c) => !c.includes('参考来源') && !c.includes('example.com')));
  assert.equal(split.count, 2);
});

test('reference collapse: bubble renderer and page wiring use shared toggle styles and reset state', () => {
  const bubble = readFileSync(join(root, 'helper', 'bubble.js'), 'utf8');
  const html = readFileSync(join(root, 'helper', 'index.html'), 'utf8');
  const css = readFileSync(join(root, 'helper', 'bubble.css'), 'utf8');
  assert.ok(bubble.includes('window.ReferenceCollapse'));
  assert.ok(bubble.includes('ReferenceCollapse.splitReferences('));
  assert.ok(bubble.includes('function renderReferenceSources('));
  assert.ok(bubble.includes("'参考来源（' + split.count + '）'"));
  assert.ok(bubble.includes('refSourcesOpen'));
  assert.ok(bubble.includes("renderMarkdown(text, body, { refKey: opts.refKey || 'main' })"));
  assert.ok(bubble.includes("renderMarkdown(round.answer, body, { refKey: followUpSourcesKey(round) })"));
  assert.ok(bubble.includes("renderReferenceSources(refs, refSplit, 'reader')"));
  // Follow-up refs share the source key prefix so resetThreadState/submitFollowUp/clearRound clear them.
  assert.ok((bubble.match(/delete state\.refSourcesOpen\[followUpSourcesKey\(round\)\];/g) || []).length >= 2);
  assert.ok((bubble.match(/state\.refSourcesOpen = \{\};/g) || []).length >= 3);
  assert.ok(bubble.includes("delete state.refSourcesOpen.reader;"));
  const refIdx = html.indexOf('./reference-collapse.cjs');
  const bubbleIdx = html.indexOf('./bubble.js');
  assert.ok(refIdx >= 0 && bubbleIdx > refIdx);
  assert.ok(css.includes('.ref-sources'));
  assert.ok(css.includes('.reader-refs'));
});
