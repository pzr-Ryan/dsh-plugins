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

const EFFECTIVE_CHAR_RE = /[\p{L}\p{N}]/u;
const PURE_DIGITS_RE = /^\d{1,4}$/;
const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;

/** 有效字符：去掉空白与标点后统计汉字 / 字母 / 数字的个数。 */
export function effectiveCharCount(text) {
  const normalized = normalizeText(text);
  let count = 0;
  for (const ch of normalized) {
    if (EFFECTIVE_CHAR_RE.test(ch)) count += 1;
  }
  return count;
}

/** 去掉空白与标点后的紧凑文本（用于短词判定与宽泛查询）。 */
export function compactText(text) {
  const normalized = normalizeText(text);
  let out = '';
  for (const ch of normalized) {
    if (EFFECTIVE_CHAR_RE.test(ch)) out += ch;
  }
  return out;
}

/**
 * 短词判定：去空白标点后有效汉字/字母/数字为 1–2 个（如 猫 / 视频 / 水 / AI），
 * 或 1–4 位纯数字（如 404）。超过 2 个有效字符的普通文本不触发。
 */
export function isShortQuery(text) {
  const compact = compactText(text);
  if (compact === '') return false;
  if (PURE_DIGITS_RE.test(compact)) return true;
  const count = Array.from(compact).length;
  return count >= 1 && count <= 2;
}

function shortBase(shortWord) {
  return compactText(shortWord);
}

function isAsciiWord(base) {
  return !CJK_RE.test(base);
}

/**
 * 宽泛语境查询：不把短词放进引号做精确匹配，而是补充“是什么/含义/用途/怎么用”等语境。
 * 英文与数字同样补充“常见含义/原因”等语境词。
 */
export function buildBroadQuery(shortWord) {
  const base = shortBase(shortWord);
  if (base === '') return '';
  const suffix = isAsciiWord(base)
    ? ' 是什么 常见含义 原因 用途 相关介绍'
    : ' 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍';
  return (base + suffix).replace(/\s+/g, ' ').trim();
}

/** 首次搜索不足时的同义 / 上位 / 相关词重试查询候选（均不带引号精确匹配）。 */
export function buildBroadQueries(shortWord) {
  const base = shortBase(shortWord);
  if (base === '') return [];
  const ascii = isAsciiWord(base);
  const variants = ascii
    ? [
        ' 是什么 常见含义 原因 用途 相关介绍',
        ' 常见含义 原因 用途 介绍',
        ' 相关 是什么 怎么用 区别',
        ' 是什么 意思 怎么用',
      ]
    : [
        ' 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍',
        ' 含义 用途 相关介绍',
        ' 相关 是什么 怎么用 区别',
        ' 是什么 意思 怎么用',
      ];
  const seen = new Set();
  const out = [];
  for (const suffix of variants) {
    const q = (base + suffix).replace(/\s+/g, ' ').trim();
    if (!seen.has(q)) { seen.add(q); out.push(q); }
  }
  return out;
}

/** 短词语境说明：补充歧义提示与宽泛检索/重试要求，供提示词使用。 */
export function buildShortContextNote(shortWord) {
  const base = shortBase(shortWord) || '该短词';
  return [
    '用户只输入了短词或编号「' + base + '」，含义不明确，可能指常见事物、品牌、作品、术语、缩写或数字编号等。',
    '请先按最常见、最通用的含义理解并结合语境给出简明介绍；如存在明显歧义，请说明可能的含义与不确定性。',
    '联网搜索请使用宽泛语境（例如补充“是什么/什么意思/含义/用途/怎么做/怎么用/相关介绍”等语境词），不要只对原短词做引号精确匹配；',
    '若首次搜索结果不足，可用剩余的搜索次数改换同义词、上位词或相关词重试。',
    '若仍找不到联网来源，请基于已有知识给出非空回答，并明确注明“未找到联网来源”。',
  ].join('');
}

/** 预算预检使用的补语境后文本：保留原短词并附上语境说明。 */
export function buildShortPromptText(text) {
  const original = normalizeText(text);
  if (original === '') return '';
  return original + '\n\n' + buildShortContextNote(original);
}
