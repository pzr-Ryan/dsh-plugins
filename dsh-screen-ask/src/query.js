/** OCR 文本规范化与本地查询提取（不调用模型）。 */
export function normalizeText(text) {
  return String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\t\u00a0\u3000]+/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .split('\n')
    .map((line) => line.trim())
    .filter((line, i, arr) => line !== '' || (i > 0 && arr[i - 1] !== ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function truncateText(text, maxChars) {
  if (typeof maxChars !== 'number' || maxChars <= 0) return '';
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return chars.slice(0, maxChars).join('');
}

const QUESTION_HINTS = ['?', '？', '请问', '如何', '怎么', '怎样', '为什么', '为何', '是什么', '什么是', '哪个', '哪些', '是否', '能否', '可以吗', '多少', '区别', '意思', '含义', '求解', '答案', '翻译', '解释', '怎么理解', '怎么办', '如何解决'];

/** 提取用于搜索的查询（≤120 字符）：优先问句行，其次第一个非空行。 */
export function extractQuery(text, maxChars = 120) {
  const normalized = normalizeText(text);
  if (normalized === '') return '';
  const lines = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
  const hinted = lines.filter((line) => QUESTION_HINTS.some((h) => line.includes(h)));
  const picked = hinted.length > 0 ? hinted.join(' ') : lines[0];
  return truncateText(picked.replace(/\s+/g, ' ').trim(), maxChars);
}

export function extractQueryFromText(text) { return extractQuery(text, 120); }
