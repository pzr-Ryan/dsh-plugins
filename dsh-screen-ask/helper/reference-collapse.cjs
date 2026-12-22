'use strict';
/**
 * 回答正文末尾的「参考来源」识别（UMD）：渲染进程（window.ReferenceCollapse）与 Node 单测共用。
 * 只处理回答文本本身；插件自己的「来源（N）」卡片由 renderSources 负责。
 * 约定：只要有 1 条及以上参考来源就拆分出来由 UI 默认折叠；0 条或证据不足时不拆分。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReferenceCollapse = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const LABEL = '(?:参考来源|参考资料|参考链接|参考文献|引用来源|参考出处|参考网页|参考文章|sources?|references?)';
  const HEADER_RE = new RegExp('^' + LABEL + '(?:\\s*[（(]\\s*\\d+\\s*(?:条|个)?\\s*[）)])?\\s*(?:[:：]\\s*(.*))?$', 'i');
  const SOURCE_RE = /^来源(?:\s*[（(]\s*\d+\s*[）)])?\s*[:：]\s*(.*)$/;
  const FENCE_RE = /^\s*(```|~~~)/;
  const LIST_ITEM_RE = /^(?:[-*+]\s+|\d+[.)]\s+|\[\d+\]\s*|[（(]\d+[）)]\s*)/;
  /** 解析一行是否为参考来源标题/标签；返回剩余内容（可能为空字符串），否则返回 null。 */
  function parseReferenceHeader(line) {
    let text = String(line == null ? '' : line).trim();
    if (!text) return null;
    text = text.replace(/^>\s?/, '').trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(text);
    if (heading) text = heading[1].replace(/\s+#+\s*$/, '').trim();
    const plain = text.replace(/\*\*|__/g, '').trim();
    let m = HEADER_RE.exec(plain);
    if (!m) m = SOURCE_RE.exec(plain);
    if (!m) return null;
    return { rest: String(m[1] || '').trim() };
  }

  /** 只统计正文中的列表项或链接/URL 行；代码围栏内不算，找不到参考条目时不拆分。 */
  function countReferenceItems(lines) {
    let listItems = 0;
    let linkItems = 0;
    let inFence = false;
    for (const line of lines) {
      if (FENCE_RE.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const trimmed = String(line == null ? '' : line).trim();
      if (!trimmed) continue;
      if (LIST_ITEM_RE.test(trimmed)) listItems += 1;
      const markdownLinks = trimmed.match(/\[[^\]\n]+\]\([^)\n]+\)/g) || [];
      linkItems += markdownLinks.length;
      const withoutMarkdownLinks = trimmed.replace(/\[[^\]\n]+\]\([^)\n]+\)/g, ' ');
      const bareUrls = withoutMarkdownLinks.match(/https?:\/\/[^\s)）\]]+/gi) || [];
      linkItems += bareUrls.length;
    }
    if (listItems > 0) return listItems;
    return linkItems;
  }

  /**
   * 从回答文本末尾拆分「参考来源」段落。
   * 返回 { body, referencesText, count }；未找到合法标题、标题后没有可识别参考条目，
   * 或参考来源标题之后还有新的 Markdown 标题时返回 null（保留原文，避免误伤正文）。
   * 仅 1 条参考来源同样拆分（由调用方折叠显示）。
   */
  function splitReferences(text) {
    const source = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (!source.trim()) return null;
    const lines = source.split('\n');
    let inFence = false;
    let headerIndex = -1;
    let headerRest = '';
    const outsideFence = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (FENCE_RE.test(line)) { inFence = !inFence; outsideFence[i] = false; continue; }
      outsideFence[i] = !inFence;
      if (inFence) continue;
      const header = parseReferenceHeader(line);
      if (header) { headerIndex = i; headerRest = header.rest; }
    }
    if (headerIndex < 0) return null;
    const tail = lines.slice(headerIndex + 1);
    // 参考来源标题之后若还有新的 Markdown 标题，说明这里不是末尾参考来源段，不拆分。
    let tailFence = false;
    for (const line of tail) {
      if (FENCE_RE.test(line)) { tailFence = !tailFence; continue; }
      if (tailFence) continue;
      if (/^\s*#{1,6}\s+/.test(line)) return null;
    }
    const refLines = [];
    if (headerRest) refLines.push(headerRest);
    for (const line of tail) refLines.push(line);
    while (refLines.length && refLines[0].trim() === '') refLines.shift();
    while (refLines.length && refLines[refLines.length - 1].trim() === '') refLines.pop();
    const count = countReferenceItems(refLines);
    if (count <= 0) return null;
    const bodyLines = lines.slice(0, headerIndex);
    while (bodyLines.length && bodyLines[bodyLines.length - 1].trim() === '') bodyLines.pop();
    return {
      body: bodyLines.join('\n').replace(/\s+$/, ''),
      referencesText: refLines.join('\n'),
      count,
    };
  }

  return { splitReferences, parseReferenceHeader, countReferenceItems };
});
