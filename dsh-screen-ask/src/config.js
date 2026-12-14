/**
 * 预算配置：唯一真源是 $DSH_HOME/screen-ask/budget.json。
 * 每次预检都重新读盘；非法 JSON / 字段一律拒绝，绝不沿用旧值。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { AppError } from './errors.js';

export const ENGINE_OFFICIAL = 'official';
export const ENGINE_HARNESS = 'harness';
export const ENGINES = [ENGINE_OFFICIAL, ENGINE_HARNESS];

export function dshHome() {
  return process.env.DSH_HOME || join(process.env.USERPROFILE || process.env.HOME || homedir(), '.dsh');
}
export function dataDir() {
  return join(dshHome(), 'screen-ask');
}
export function budgetPath() {
  return join(dataDir(), 'budget.json');
}
export function statePath() {
  return join(dataDir(), 'state.json');
}

/** 默认配置：价格缺省为 null —— 未在设置页填写价格前预检拒绝，不按 0 元放行。 */
export function defaultConfig() {
  return {
    version: 1,
    defaultEngine: ENGINE_OFFICIAL,
    limitEnabled: true,
    currency: 'USD',
    maxCostPerSearch: 0.05,
    maxOcrChars: 1500,
    maxAnswerTokens: 600,
    maxSources: 4,
    sourceSnippetChars: 300,
    idleTimeoutSeconds: 60,
    idleAnimationIntervalSeconds: 5,
    official: {
      baseUrl: '',
      model: 'deepseek-v4-flash',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      maxUses: 3,
      searchReserveTokens: 4000,
      extraFeePerSearch: 0,
    },
    harness: {
      baseUrl: '',
      model: '',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      inputPricePerMillion: null,
      outputPricePerMillion: null,
      searchReserveTokens: 0,
      searchCostPerSearch: 0,
    },
  };
}

function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function intIn(value, min, max) { return Number.isInteger(value) && value >= min && value <= max; }
function priceOrNull(value) { return value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0); }
function bad(message) { return new AppError('CONFIG_INVALID', '后台预算配置无效：' + message); }

function checkPrice(value, label) {
  if (!priceOrNull(value)) throw bad(label + ' 必须是 >= 0 的数字，或 null（未配置）');
}
function checkNonNeg(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw bad(label + ' 必须是 >= 0 的数字');
}
function checkUrl(value, label) {
  if (typeof value !== 'string') throw bad(label + ' 必须是字符串');
  let text = value.trim();
  if (text !== '' && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = 'https://' + text;
  if (text !== '') {
    let u;
    try { u = new URL(text); } catch { throw bad(label + ' 不是合法 URL'); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad(label + ' 必须是 http(s) URL');
  }
  return text;
}
function checkApiKeyEnv(value, label) {
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.trim())) {
    throw bad(label + ' 必须是合法的环境变量名（字母/数字/下划线，且不以数字开头）；请填写变量名，不要粘贴 Key 本身');
  }
}

/** 严格校验并返回规范化的配置（未知字段忽略）。 */
export function validateConfig(raw) {
  if (!isObj(raw)) throw bad('根节点必须是对象');
  const base = defaultConfig();
  const cfg = {
    version: 1,
    defaultEngine: raw.defaultEngine,
    limitEnabled: raw.limitEnabled,
    currency: raw.currency,
    maxCostPerSearch: raw.maxCostPerSearch,
    maxOcrChars: raw.maxOcrChars ?? base.maxOcrChars,
    maxAnswerTokens: raw.maxAnswerTokens ?? base.maxAnswerTokens,
    maxSources: raw.maxSources ?? base.maxSources,
    sourceSnippetChars: raw.sourceSnippetChars ?? base.sourceSnippetChars,
    idleTimeoutSeconds: raw.idleTimeoutSeconds ?? base.idleTimeoutSeconds,
    idleAnimationIntervalSeconds: raw.idleAnimationIntervalSeconds ?? base.idleAnimationIntervalSeconds,
    official: { ...base.official, ...(isObj(raw.official) ? raw.official : {}) },
    harness: { ...base.harness, ...(isObj(raw.harness) ? raw.harness : {}) },
  };
  if (!ENGINES.includes(cfg.defaultEngine)) throw bad('defaultEngine 只能是 official 或 harness');
  if (typeof cfg.limitEnabled !== 'boolean') throw bad('limitEnabled 必须是布尔值');
  if (typeof cfg.currency !== 'string' || cfg.currency.trim() === '' || cfg.currency.length > 16) throw bad('currency 必须是 1-16 个字符');
  cfg.currency = cfg.currency.trim();
  if (typeof cfg.maxCostPerSearch !== 'number' || !Number.isFinite(cfg.maxCostPerSearch) || cfg.maxCostPerSearch <= 0) throw bad('maxCostPerSearch 必须是 > 0 的数字');
  if (!intIn(cfg.maxOcrChars, 1, 100000)) throw bad('maxOcrChars 必须是 1-100000 的整数');
  if (!intIn(cfg.maxAnswerTokens, 1, 100000)) throw bad('maxAnswerTokens 必须是 1-100000 的整数');
  if (!intIn(cfg.maxSources, 1, 20)) throw bad('maxSources 必须是 1-20 的整数');
  if (!intIn(cfg.sourceSnippetChars, 1, 10000)) throw bad('sourceSnippetChars 必须是 1-10000 的整数');
  if (!intIn(cfg.idleTimeoutSeconds, 0, 86400)) throw bad('idleTimeoutSeconds 必须是 0-86400 的整数（0 表示不进入待机）');
  if (!intIn(cfg.idleAnimationIntervalSeconds, 1, 3600)) throw bad('idleAnimationIntervalSeconds 必须是 1-3600 的整数（待机动画基础间隔，秒）');
  if (typeof cfg.official.model !== 'string' || cfg.official.model.trim() === '') throw bad('official.model 不能为空');
  cfg.official.model = cfg.official.model.trim();
  cfg.official.baseUrl = checkUrl(cfg.official.baseUrl, 'official.baseUrl');
  checkApiKeyEnv(cfg.official.apiKeyEnv, 'official.apiKeyEnv');
  checkPrice(cfg.official.inputPricePerMillion, 'official.inputPricePerMillion');
  checkPrice(cfg.official.outputPricePerMillion, 'official.outputPricePerMillion');
  if (!intIn(cfg.official.maxUses, 1, 20)) throw bad('official.maxUses 必须是 1-20 的整数');
  if (!intIn(cfg.official.searchReserveTokens, 0, 200000)) throw bad('official.searchReserveTokens 必须是 0-200000 的整数');
  checkNonNeg(cfg.official.extraFeePerSearch, 'official.extraFeePerSearch');
  cfg.harness.baseUrl = checkUrl(cfg.harness.baseUrl, 'harness.baseUrl');
  if (typeof cfg.harness.model !== 'string') throw bad('harness.model 必须是字符串');
  cfg.harness.model = cfg.harness.model.trim();
  if (cfg.harness.model.length > 200) throw bad('harness.model 不能超过 200 个字符');
  checkApiKeyEnv(cfg.harness.apiKeyEnv, 'harness.apiKeyEnv');
  checkPrice(cfg.harness.inputPricePerMillion, 'harness.inputPricePerMillion');
  checkPrice(cfg.harness.outputPricePerMillion, 'harness.outputPricePerMillion');
  if (!intIn(cfg.harness.searchReserveTokens, 0, 200000)) throw bad('harness.searchReserveTokens 必须是 0-200000 的整数');
  checkNonNeg(cfg.harness.searchCostPerSearch, 'harness.searchCostPerSearch');
  return cfg;
}

export function readConfig(path = budgetPath()) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') throw bad('预算配置文件不存在');
    throw bad('读取预算配置失败：' + (error instanceof Error ? error.message : String(error)));
  }
  let raw;
  try { raw = JSON.parse(text); } catch { throw bad('JSON 解析失败'); }
  return validateConfig(raw);
}

/** 首次启动时写出默认配置（已存在则不动；内容损坏也保留，交给用户修复）。 */
export function ensureConfigFile(path = budgetPath()) {
  if (existsSync(path)) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(defaultConfig(), null, 2) + '\n', 'utf8');
  return true;
}

export function writeConfig(config, path = budgetPath()) {
  const normalized = validateConfig(config);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
  return normalized;
}

/** 要求当前渠道价格已填写，否则拒绝。 */
export function assertPrices(cfg, engine) {
  const table = engine === ENGINE_OFFICIAL ? cfg.official : cfg.harness;
  const missing = [];
  if (table.inputPricePerMillion === null) missing.push(engine + '.inputPricePerMillion');
  if (table.outputPricePerMillion === null) missing.push(engine + '.outputPricePerMillion');
  if (missing.length > 0) {
    throw new AppError('PRICE_MISSING', '所选搜索渠道尚未配置价格，请在 DSH 设置 → 识屏搜索 中填写单价后重试。', { engine, missing });
  }
}

/** 粗略 token 估算：中文约 1 token/字，其他非空白字符约 4 字符/token，再乘 1.15 并留 32 余量。 */
export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : '';
  let cjk = 0;
  let other = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0);
    if (cp === 0x20 || cp === 0x09 || cp === 0x0a || cp === 0x0d) { other += 0.25; continue; }
    if ((cp >= 0x2e80 && cp <= 0x9fff) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x3000 && cp <= 0x303f) || (cp >= 0xff00 && cp <= 0xffef)) cjk += 1;
    else other += 1;
  }
  return Math.ceil((cjk + other / 4) * 1.15) + 32;
}

export const OFFICIAL_INSTRUCTIONS = '请使用联网搜索查阅相关资料，然后用简洁、准确的中文回答下面从屏幕识别出的问题或文字。若文字不是完整问题，请推断用户想查询的内容并解答；给出关键结论与依据，并注明参考来源。';

/** 每张图片在预检中预留的输入 token（官方文档：按分辨率下采样，单图最多约 1024 token）。 */
export const IMAGE_INPUT_TOKENS = 1024;
/** Harness 图像分析先让视觉模型输出搜索查询与描述时的输出 token 上限。 */
export const IMAGE_QUERY_MAX_TOKENS = 320;

export const OFFICIAL_IMAGE_INSTRUCTIONS = '请先查看并理解这张屏幕截图的内容（界面、物体、人物、场景、图表或文字等），再使用联网搜索查阅相关资料，然后用简洁、准确的中文回答或分析。若截图里有明确的问题或需要识别的对象，请直接解答；给出关键结论与依据，并注明参考来源。';

/** Harness 图像分析最终回答的提示词：图片已由视觉模型概括为描述，不再重复传图。 */
export function harnessImageUserPrompt(description, query, sources, cfg) {
  const lines = [];
  lines.push('屏幕截图内容描述（由视觉模型分析截图得出）：');
  lines.push(description);
  lines.push('');
  lines.push('提取的查询：' + query);
  lines.push('');
  lines.push('联网搜索来源：');
  if (!sources || sources.length === 0) lines.push('（无可用来源）');
  else {
    sources.slice(0, cfg.maxSources).forEach((s, i) => {
      const snippet = typeof s.snippet === 'string' ? s.snippet.slice(0, cfg.sourceSnippetChars) : '';
      lines.push('[' + (i + 1) + '] ' + (s.title || '未命名来源') + ' — ' + s.url);
      if (snippet) lines.push('   摘要：' + snippet.replace(/\s+/g, ' ').trim());
    });
  }
  return lines.join('\n');
}

export function officialUserPrompt(text) { return text; }

export function harnessSystemPrompt() {
  return '你是识屏搜索助手。用户通过截取屏幕文字提问，系统已完成一次联网搜索并附上来源摘要。请结合来源与已有知识，用简洁、准确的中文解答问题，关键结论尽量标注来源编号；来源不足时请明确说明。不要编造引用。';
}

export function harnessUserPrompt(text, query, sources, cfg) {
  const lines = [];
  lines.push('屏幕识别文字（可能包含噪声，已截断）：');
  lines.push(text);
  lines.push('');
  lines.push('提取的查询：' + query);
  lines.push('');
  lines.push('联网搜索来源：');
  if (!sources || sources.length === 0) lines.push('（无可用来源）');
  else {
    sources.slice(0, cfg.maxSources).forEach((s, i) => {
      const snippet = typeof s.snippet === 'string' ? s.snippet.slice(0, cfg.sourceSnippetChars) : '';
      lines.push('[' + (i + 1) + '] ' + (s.title || '未命名来源') + ' — ' + s.url);
      if (snippet) lines.push('   摘要：' + snippet.replace(/\s+/g, ' ').trim());
    });
  }
  return lines.join('\n');
}

/** 预检预估费用（保守上限）。返回 { estimated, estimatedPromptTokens, estimatedOutputTokens, breakdown }。 */
export function estimateCost(cfg, engine, text, options = {}) {
  const withImage = Boolean(options && options.image);
  const priceIn = engine === ENGINE_OFFICIAL ? cfg.official.inputPricePerMillion : cfg.harness.inputPricePerMillion;
  const priceOut = engine === ENGINE_OFFICIAL ? cfg.official.outputPricePerMillion : cfg.harness.outputPricePerMillion;
  let promptTokens;
  let reserve = 0;
  let fee = 0;
  if (engine === ENGINE_OFFICIAL) {
    promptTokens = withImage
      ? estimateTokens(OFFICIAL_IMAGE_INSTRUCTIONS) + IMAGE_INPUT_TOKENS
      : estimateTokens(OFFICIAL_INSTRUCTIONS + '\n' + officialUserPrompt(text));
    reserve = cfg.official.searchReserveTokens;
    fee = cfg.official.extraFeePerSearch;
  } else {
    // 预检时还没有来源摘要：按后台允许的最大来源数与摘要长度预留上下文 token。
    const fakeSources = Array.from({ length: cfg.maxSources }, (_, i) => ({
      title: '来源标题预留 ' + i,
      url: 'https://example.invalid/source-' + i,
      snippet: '预'.repeat(cfg.sourceSnippetChars),
    }));
    const prompt = withImage
      ? harnessSystemPrompt() + '\n' + harnessImageUserPrompt('图'.repeat(IMAGE_QUERY_MAX_TOKENS), 'query', fakeSources, cfg)
      : harnessSystemPrompt() + '\n' + harnessUserPrompt(text, 'query', fakeSources, cfg);
    // 图像模式：第一次视觉调用输入图片 + 输出查询/描述；第二次回答只带描述文本。
    promptTokens = estimateTokens(prompt) + (withImage ? IMAGE_INPUT_TOKENS : 0);
    reserve = cfg.harness.searchReserveTokens;
    fee = cfg.harness.searchCostPerSearch;
  }
  const billableInputTokens = promptTokens + reserve;
  const outputTokens = cfg.maxAnswerTokens + (engine === ENGINE_OFFICIAL || !withImage ? 0 : IMAGE_QUERY_MAX_TOKENS);
  const estimated = roundMoney(fee + (billableInputTokens * priceIn + outputTokens * priceOut) / 1e6);
  return {
    estimated,
    estimatedPromptTokens: promptTokens,
    searchReserveTokens: reserve,
    billableInputTokens,
    estimatedOutputTokens: outputTokens,
    image: withImage,
  };
}

/** 按实际 usage 事后核算费用；usage 缺失或价格缺失时 actual 为 null。 */
export function actualCost(cfg, engine, usage) {
  const table = engine === ENGINE_OFFICIAL ? cfg.official : cfg.harness;
  const priceIn = table.inputPricePerMillion;
  const priceOut = table.outputPricePerMillion;
  if (!usage || usage.missing || !Number.isFinite(usage.inputTokens) || !Number.isFinite(usage.outputTokens)) {
    return { actual: null, currency: cfg.currency, missing: true };
  }
  if (priceIn === null || priceOut === null) {
    return { actual: null, currency: cfg.currency, missing: true };
  }
  const fee = engine === ENGINE_OFFICIAL ? cfg.official.extraFeePerSearch : cfg.harness.searchCostPerSearch;
  // 约定：usage.inputTokens 已含 cacheRead/cacheWrite（各渠道在 normalizeUsage 时归一）。
  const actual = roundMoney(fee + (usage.inputTokens * priceIn + usage.outputTokens * priceOut) / 1e6);
  return { actual, currency: cfg.currency, missing: false };
}

export function roundMoney(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return v;
  return Math.round(v * 1e8) / 1e8;
}

/** 预检：返回预估与上限对比；超限或价格缺失抛错。 */
export function preflight(cfg, engine, text, options = {}) {
  assertPrices(cfg, engine);
  const estimate = estimateCost(cfg, engine, text, options);
  const limit = cfg.limitEnabled ? cfg.maxCostPerSearch : null;
  rememberLastEstimate(estimate.estimated, cfg.currency, limit);
  if (cfg.limitEnabled && estimate.estimated > cfg.maxCostPerSearch) {
    throw new AppError('BUDGET_EXCEEDED', '预估花费 ' + formatMoney(estimate.estimated) + ' ' + cfg.currency + ' 超过单次上限 ' + formatMoney(cfg.maxCostPerSearch) + ' ' + cfg.currency + '，本次未发起搜索。', {
      estimated: estimate.estimated,
      limit: cfg.maxCostPerSearch,
      currency: cfg.currency,
      engine,
    });
  }
  return { ...estimate, limit, currency: cfg.currency, limitEnabled: cfg.limitEnabled };
}

export function formatMoney(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '未知';
  if (v === 0) return '0';
  if (Math.abs(v) < 0.0001) return v.toExponential(2);
  return String(Math.round(v * 1e6) / 1e6);
}

// 仅用于测试断言“预检发生在调用之前”的轻量记录，不落盘、不含任何用户文本。
let lastEstimate;
export function lastEstimateSnapshot() { return lastEstimate; }
export function rememberLastEstimate(estimated, currency, limit) {
  lastEstimate = { estimated, currency, limit, at: Date.now() };
}
