/**
 * 预算配置：唯一真源是 $DSH_HOME/screen-ask/budget.json。
 * 每次预检都重新读盘；非法 JSON / 字段一律拒绝，绝不沿用旧值。
 * version 1 的旧配置读取时归一为 version 2（下次保存写回 customChannels: []）。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { AppError } from './errors.js';
import {
  ENGINE_OFFICIAL, ENGINE_HARNESS, BUILTIN_CHANNELS, CHANNEL_ID_PATTERN, channelBudget,
} from './channels.js';
import { buildShortContextNote, normalizeText } from './query.js';

export { ENGINE_OFFICIAL, ENGINE_HARNESS };
export const ENGINES = [ENGINE_OFFICIAL, ENGINE_HARNESS];
export const CONFIG_VERSION = 2;
export const MAX_CUSTOM_CHANNELS = 20;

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
    version: CONFIG_VERSION,
    defaultEngine: ENGINE_OFFICIAL,
    limitEnabled: true,
    currency: 'USD',
    maxCostPerSearch: 0.05,
    maxOcrChars: 1500,
    maxAnswerTokens: 600,
    maxSources: 4,
    sourceSnippetChars: 300,
    maxFollowUpChars: 500,
    maxFollowUpContextChars: 3000,
    maxFollowUpRounds: 6,
    idleTimeoutSeconds: 60,
    idleAnimationIntervalSeconds: 5,
    file: {
      maxFileBytes: 10485760,
      maxTextChars: 20000,
      maxPdfPages: 5,
    },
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
    customChannels: [],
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

/** 自定义渠道 baseUrl：必填 http(s)，不允许 userinfo / query / hash。 */
function checkCustomBaseUrl(value, label) {
  if (typeof value !== 'string') throw bad(label + ' 必须是字符串');
  let text = value.trim();
  if (text === '') throw bad(label + ' 不能为空');
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = 'https://' + text;
  let u;
  try { u = new URL(text); } catch { throw bad(label + ' 不是合法 URL'); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad(label + ' 必须是 http(s) URL');
  if (u.username !== '' || u.password !== '') throw bad(label + ' 不能包含用户名或密码');
  if (u.search !== '' || text.includes('?')) throw bad(label + ' 不能包含查询参数（?）');
  if (u.hash !== '' || text.includes('#')) throw bad(label + ' 不能包含片段（#）');
  return text;
}

const OFFICIAL_KEYS = ['baseUrl', 'model', 'apiKeyEnv', 'inputPricePerMillion', 'outputPricePerMillion', 'maxUses', 'searchReserveTokens', 'extraFeePerSearch'];
const HARNESS_KEYS = ['baseUrl', 'model', 'apiKeyEnv', 'inputPricePerMillion', 'outputPricePerMillion', 'searchReserveTokens', 'searchCostPerSearch'];

/** 只保留已知字段（未知字段忽略）；显式 undefined 仍按原语义覆盖为 undefined 以触发校验。 */
function pickKnown(src, base, keys) {
  const out = {};
  for (const key of keys) out[key] = Object.prototype.hasOwnProperty.call(src, key) ? src[key] : base[key];
  return out;
}

function validateCustomChannels(raw) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw bad('customChannels 必须是数组');
  if (raw.length > MAX_CUSTOM_CHANNELS) throw bad('customChannels 最多 ' + MAX_CUSTOM_CHANNELS + ' 个');
  const seenIds = new Set(BUILTIN_CHANNELS.map((c) => c.id));
  const seenNames = new Set(BUILTIN_CHANNELS.map((c) => c.name));
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    const label = 'customChannels[' + i + ']';
    if (!isObj(item)) throw bad(label + ' 必须是对象');

    if (typeof item.id !== 'string' || !CHANNEL_ID_PATTERN.test(item.id)) {
      throw bad(label + '.id 必须是 3-32 位小写字母/数字/连字符，且以字母开头');
    }
    const id = item.id;
    if (BUILTIN_CHANNELS.some((c) => c.id === id)) throw bad(label + '.id 不能使用保留值 official 或 harness');
    if (seenIds.has(id)) throw bad(label + '.id 与已有渠道重复');

    if (typeof item.name !== 'string' || item.name.trim() === '') throw bad(label + '.name 不能为空');
    const name = item.name.trim();
    if (Array.from(name).length > 40) throw bad(label + '.name 不能超过 40 个字符');
    if (seenNames.has(name)) throw bad(label + '.name 与已有渠道重复');

    if (item.protocol !== 'anthropic' && item.protocol !== 'openai') throw bad(label + '.protocol 只能是 anthropic 或 openai');
    const protocol = item.protocol;

    const enabled = item.enabled === undefined ? true : item.enabled;
    if (typeof enabled !== 'boolean') throw bad(label + '.enabled 必须是布尔值');

    const baseUrl = checkCustomBaseUrl(item.baseUrl, label + '.baseUrl');

    if (typeof item.model !== 'string' || item.model.trim() === '') throw bad(label + '.model 不能为空');
    const model = item.model.trim();
    if (Array.from(model).length > 200) throw bad(label + '.model 不能超过 200 个字符');

    let apiKeyEnv = item.apiKeyEnv === undefined || item.apiKeyEnv === null ? '' : item.apiKeyEnv;
    if (typeof apiKeyEnv !== 'string') throw bad(label + '.apiKeyEnv 必须是字符串（环境变量名，可留空）');
    apiKeyEnv = apiKeyEnv.trim();
    if (apiKeyEnv !== '' && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv)) {
      throw bad(label + '.apiKeyEnv 必须是合法的环境变量名（字母/数字/下划线，且不以数字开头）；请填写变量名，不要粘贴 Key 本身');
    }

    if (typeof item.inputPricePerMillion !== 'number' || !Number.isFinite(item.inputPricePerMillion) || item.inputPricePerMillion < 0) {
      throw bad(label + '.inputPricePerMillion 必须是 >= 0 的数字（必填，不能留空）');
    }
    if (typeof item.outputPricePerMillion !== 'number' || !Number.isFinite(item.outputPricePerMillion) || item.outputPricePerMillion < 0) {
      throw bad(label + '.outputPricePerMillion 必须是 >= 0 的数字（必填，不能留空）');
    }

    const searchReserveTokens = item.searchReserveTokens === undefined ? (protocol === 'anthropic' ? 4000 : 0) : item.searchReserveTokens;
    if (!intIn(searchReserveTokens, 0, 200000)) throw bad(label + '.searchReserveTokens 必须是 0-200000 的整数');
    const searchCostPerSearch = item.searchCostPerSearch === undefined ? 0 : item.searchCostPerSearch;
    checkNonNeg(searchCostPerSearch, label + '.searchCostPerSearch');
    const maxUses = item.maxUses === undefined ? 3 : item.maxUses;
    if (!intIn(maxUses, 1, 20)) throw bad(label + '.maxUses 必须是 1-20 的整数');
    const timeoutMs = item.timeoutMs === undefined ? 60000 : item.timeoutMs;
    if (!intIn(timeoutMs, 1000, 120000)) throw bad(label + '.timeoutMs 必须是 1000-120000 的整数');

    seenIds.add(id);
    seenNames.add(name);
    out.push({
      id,
      name,
      protocol,
      enabled,
      baseUrl,
      model,
      apiKeyEnv,
      inputPricePerMillion: item.inputPricePerMillion,
      outputPricePerMillion: item.outputPricePerMillion,
      searchReserveTokens,
      searchCostPerSearch,
      maxUses,
      timeoutMs,
    });
  }
  return out;
}

/** 严格校验并返回规范化的配置（未知字段忽略；v1 归一为 v2）。 */
export function validateConfig(raw) {
  if (!isObj(raw)) throw bad('根节点必须是对象');
  const base = defaultConfig();
  const version = raw.version === undefined ? CONFIG_VERSION : raw.version;
  if (version !== 1 && version !== 2) throw bad('version 只能是 1 或 2');
  const cfg = {
    version: CONFIG_VERSION,
    defaultEngine: raw.defaultEngine,
    limitEnabled: raw.limitEnabled,
    currency: raw.currency,
    maxCostPerSearch: raw.maxCostPerSearch,
    maxOcrChars: raw.maxOcrChars ?? base.maxOcrChars,
    maxAnswerTokens: raw.maxAnswerTokens ?? base.maxAnswerTokens,
    maxSources: raw.maxSources ?? base.maxSources,
    sourceSnippetChars: raw.sourceSnippetChars ?? base.sourceSnippetChars,
    maxFollowUpChars: raw.maxFollowUpChars ?? base.maxFollowUpChars,
    maxFollowUpContextChars: raw.maxFollowUpContextChars ?? base.maxFollowUpContextChars,
    maxFollowUpRounds: raw.maxFollowUpRounds ?? base.maxFollowUpRounds,
    idleTimeoutSeconds: raw.idleTimeoutSeconds ?? base.idleTimeoutSeconds,
    idleAnimationIntervalSeconds: raw.idleAnimationIntervalSeconds ?? base.idleAnimationIntervalSeconds,
    file: pickKnown(isObj(raw.file) ? raw.file : {}, base.file, ['maxFileBytes', 'maxTextChars', 'maxPdfPages']),
    official: pickKnown(isObj(raw.official) ? raw.official : {}, base.official, OFFICIAL_KEYS),
    harness: pickKnown(isObj(raw.harness) ? raw.harness : {}, base.harness, HARNESS_KEYS),
    customChannels: validateCustomChannels(raw.customChannels),
  };
  const enabledCustom = new Set(cfg.customChannels.filter((c) => c.enabled).map((c) => c.id));
  if (typeof cfg.defaultEngine !== 'string' || !(ENGINES.includes(cfg.defaultEngine) || enabledCustom.has(cfg.defaultEngine))) {
    throw bad('defaultEngine 必须是已启用的搜索渠道（official、harness 或已启用的自定义渠道）');
  }
  if (typeof cfg.limitEnabled !== 'boolean') throw bad('limitEnabled 必须是布尔值');
  if (typeof cfg.currency !== 'string' || cfg.currency.trim() === '' || cfg.currency.length > 16) throw bad('currency 必须是 1-16 个字符');
  cfg.currency = cfg.currency.trim();
  if (typeof cfg.maxCostPerSearch !== 'number' || !Number.isFinite(cfg.maxCostPerSearch) || cfg.maxCostPerSearch <= 0) throw bad('maxCostPerSearch 必须是 > 0 的数字');
  if (!intIn(cfg.maxOcrChars, 1, 100000)) throw bad('maxOcrChars 必须是 1-100000 的整数');
  if (!intIn(cfg.maxAnswerTokens, 1, 100000)) throw bad('maxAnswerTokens 必须是 1-100000 的整数');
  if (!intIn(cfg.maxSources, 1, 20)) throw bad('maxSources 必须是 1-20 的整数');
  if (!intIn(cfg.sourceSnippetChars, 1, 10000)) throw bad('sourceSnippetChars 必须是 1-10000 的整数');
  if (!intIn(cfg.maxFollowUpChars, 1, 2000)) throw bad('maxFollowUpChars 必须是 1-2000 的整数（追问字数上限）');
  if (!intIn(cfg.maxFollowUpContextChars, 200, 20000)) throw bad('maxFollowUpContextChars 必须是 200-20000 的整数（追问上下文上限）');
  if (!intIn(cfg.maxFollowUpRounds, 1, 20)) throw bad('maxFollowUpRounds 必须是 1-20 的整数（追问上下文保留的历史轮数上限）');
  if (!intIn(cfg.idleTimeoutSeconds, 0, 86400)) throw bad('idleTimeoutSeconds 必须是 0-86400 的整数（0 表示不进入待机）');
  if (!intIn(cfg.idleAnimationIntervalSeconds, 1, 3600)) throw bad('idleAnimationIntervalSeconds 必须是 1-3600 的整数（待机动画基础间隔，秒）');
  if (!intIn(cfg.file.maxFileBytes, 65536, 52428800)) throw bad('file.maxFileBytes 必须是 65536-52428800 的整数（字节）');
  if (!intIn(cfg.file.maxTextChars, 500, 50000)) throw bad('file.maxTextChars 必须是 500-50000 的整数');
  if (!intIn(cfg.file.maxPdfPages, 1, 20)) throw bad('file.maxPdfPages 必须是 1-20 的整数');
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
  const budget = channelBudget(cfg, engine);
  if (!budget) throw bad('未知的搜索渠道 ' + engine);
  const missing = [];
  if (budget.inputPricePerMillion === null) missing.push(engine + '.inputPricePerMillion');
  if (budget.outputPricePerMillion === null) missing.push(engine + '.outputPricePerMillion');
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

/** 公式与可读性规范：所有回答渠道共用；渲染层会把公式排版成数学式。 */
export const FORMULA_STYLE_INSTRUCTIONS = '如果回答涉及公式，请使用 LaTeX 数学写法：行内公式用 $...$，独立公式用 $$...$$ 并单独成行；公式后紧接用通俗中文说明符号含义、单位和结论，不要只堆砌公式或输出未经排版的机器代码。';

export const OFFICIAL_INSTRUCTIONS = '请使用联网搜索查阅相关资料，然后用简洁、准确的中文回答下面从屏幕识别出的问题或文字。若文字不是完整问题，请推断用户想查询的内容并解答；给出关键结论与依据，并注明参考来源。 ' + FORMULA_STYLE_INSTRUCTIONS;

/** 每张图片在预检中预留的输入 token（官方文档：按分辨率下采样，单图最多约 1024 token）。 */
export const IMAGE_INPUT_TOKENS = 1024;
/** Harness 图像分析先让视觉模型输出搜索查询与描述时的输出 token 上限。 */
export const IMAGE_QUERY_MAX_TOKENS = 320;

export const OFFICIAL_IMAGE_INSTRUCTIONS = '请先查看并理解这张屏幕截图的内容（界面、物体、人物、场景、图表或文字等），再使用联网搜索查阅相关资料，然后用简洁、准确的中文回答或分析。若截图里有明确的问题或需要识别的对象，请直接解答；给出关键结论与依据，并注明参考来源。 ' + FORMULA_STYLE_INSTRUCTIONS;

/** Harness / OpenAI 兼容自定义渠道图像分析最终回答的提示词：图片已由视觉模型概括为描述，不再重复传图。 */
/** 短词提问（文字路径）的补充指令：宽泛语境搜索 + 首次不足时用剩余次数换同义/上位/相关词重试 + 无来源时知识兜底。 */
export const OFFICIAL_SHORT_WORD_INSTRUCTIONS = '用户只输入了很短或含义不明确的文字/编号。请按最常见、最通用的含义理解，并用宽泛语境进行联网搜索（补充“是什么/什么意思/含义/用途/怎么做/怎么用/相关介绍”等语境词），不要只对原短词做引号精确匹配；若首次搜索结果不足，请用剩余的搜索次数改换同义词、上位词或相关词重试；若仍找不到联网来源，请基于已有知识给出非空回答，并明确注明“未找到联网来源”。回答中请说明可能存在的歧义与不确定性，不要编造来源。 ' + FORMULA_STYLE_INSTRUCTIONS;

/** Harness/自定义渠道短词无来源时的补充说明：知识兜底、说明歧义与不确定性、不伪造引用。 */
export const HARNESS_NO_SOURCE_NOTE = '本次联网搜索未检索到可用来源。请基于已有知识给出非空回答，明确注明“未找到联网来源”，说明可能的歧义与不确定性，不要编造引用或来源编号。';

/** Harness / OpenAI 兼容自定义渠道图像分析最终回答的提示词：图片已由视觉模型概括为描述，不再重复传图。 */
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

export function harnessSystemPrompt(options = {}) {
  if (options && options.noSources) {
    return '你是识屏搜索助手。用户通过截取屏幕文字提问。本次联网搜索没有检索到可用来源，请基于已有知识给出非空回答，明确注明“未找到联网来源”，说明可能的歧义与不确定性，不要编造引用或来源编号。 ' + FORMULA_STYLE_INSTRUCTIONS;
  }
  return '你是识屏搜索助手。用户通过截取屏幕文字提问，系统已完成一次联网搜索并附上来源摘要。请结合来源与已有知识，用简洁、准确的中文解答问题，关键结论尽量标注来源编号；来源不足时请明确说明。不要编造引用。 ' + FORMULA_STYLE_INSTRUCTIONS;
}

export function harnessUserPrompt(text, query, sources, cfg, options = {}) {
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
  if (options && options.shortWord) {
    lines.push('');
    lines.push('短词语境说明：' + buildShortContextNote(text));
  }
  if (options && options.noSources) {
    lines.push('');
    lines.push(HARNESS_NO_SOURCE_NOTE);
  }
  return lines.join('\n');
}

/** 追问上下文固定小标题（不随用户输入变化；标题由本模块拼接，正文里的换行已在清洗时压平）。 */
export const FOLLOW_UP_HEADINGS = Object.freeze({
  baseQuestion: '【首轮问题】',
  baseAnswer: '【首轮回答】',
  baseSources: '【首轮来源】',
  history: '【历史追问】',
  ocrText: '【屏幕识别原文】',
  question: '【当前追问】',
});

/** 追问上下文固定导语：强调沿用首轮渠道重新联网搜索、保留引用编号、不编造引用。 */
export const FOLLOW_UP_INTRO = '这是一次结果内继续追问。请结合首轮问答、历史追问与来源，重新联网搜索并回答当前追问；引用来源时保留编号，不要编造引用。 ' + FORMULA_STYLE_INSTRUCTIONS;

/** 追问轮数的硬上限（与配置 maxFollowUpRounds 的校验上限一致）。 */
export const FOLLOW_UP_MAX_ROUNDS = 20;
const FOLLOW_UP_MAX_TITLE_CHARS = 200;
const FOLLOW_UP_MAX_THREAD_ID_CHARS = 200;

function charsLen(text) {
  return Array.from(typeof text === 'string' ? text : '').length;
}

function clipChars(text, maxChars) {
  const chars = Array.from(typeof text === 'string' ? text : '');
  if (chars.length <= maxChars) return chars.join('');
  return chars.slice(0, Math.max(0, maxChars)).join('');
}

function truncateWithEllipsis(text, maxChars) {
  const chars = Array.from(typeof text === 'string' ? text : '');
  if (chars.length <= maxChars) return chars.join('');
  if (maxChars <= 1) return '';
  return chars.slice(0, maxChars - 1).join('') + '…';
}

function followUpInt(value, min, max, fallback) {
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function cleanSourceTitle(value) {
  if (typeof value !== 'string') return '';
  return clipChars(value.replace(/\s+/g, ' ').trim(), FOLLOW_UP_MAX_TITLE_CHARS);
}

function cleanSourceSnippet(value, maxChars) {
  if (typeof value !== 'string') return '';
  const limit = followUpInt(maxChars, 1, 10000, 300);
  return clipChars(value.replace(/\s+/g, ' ').trim(), limit);
}

/**
 * 清洗追问携带的首轮/历史来源：仅保留 http(s) URL、按 URL 去重、至多 maxSources 条；
 * title 压平空白后 ≤200 字符，snippet 压平空白后 ≤sourceSnippetChars。只输出 {url,title,snippet}。
 */
export function sanitizeFollowUpSources(sources, cfg) {
  const config = isObj(cfg) ? cfg : defaultConfig();
  const maxSources = followUpInt(config.maxSources, 1, 20, 4);
  const snippetChars = followUpInt(config.sourceSnippetChars, 1, 10000, 300);
  if (!Array.isArray(sources)) return [];
  const seen = new Set();
  const out = [];
  for (const item of sources) {
    if (out.length >= maxSources) break;
    if (!isObj(item) || typeof item.url !== 'string') continue;
    const rawUrl = item.url.trim();
    if (rawUrl === '') continue;
    let parsed;
    try { parsed = new URL(rawUrl); } catch { continue; }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
    const key = parsed.href;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ url: rawUrl, title: cleanSourceTitle(item.title), snippet: cleanSourceSnippet(item.snippet, snippetChars) });
  }
  return out;
}

/** 把来源格式化为提示词行：`[i] 标题 — URL` + 可选 `   摘要：…`；空时返回固定占位。 */
export function formatSourcesForPrompt(sources, cfg) {
  const list = cfg ? sanitizeFollowUpSources(sources, cfg) : (Array.isArray(sources) ? sources.filter(isObj) : []);
  if (list.length === 0) return '（无可用来源）';
  const lines = [];
  list.forEach((s, i) => {
    lines.push('[' + (i + 1) + '] ' + (s.title || '未命名来源') + ' — ' + s.url);
    if (typeof s.snippet === 'string' && s.snippet !== '') lines.push('   摘要：' + s.snippet);
  });
  return lines.join('\n');
}

function followUpSourceList(sources, cfg) {
  return sanitizeFollowUpSources(sources, cfg);
}

function buildFollowUpPromptFromState(state) {
  const blocks = [];
  if (state.includeIntro) blocks.push(FOLLOW_UP_INTRO);
  if (state.baseQuestion !== '') blocks.push(FOLLOW_UP_HEADINGS.baseQuestion + '\n' + state.baseQuestion);
  if (state.baseAnswer !== '') blocks.push(FOLLOW_UP_HEADINGS.baseAnswer + '\n' + state.baseAnswer);
  if (state.sources.length > 0) blocks.push(FOLLOW_UP_HEADINGS.baseSources + '\n' + formatSourcesForPrompt(state.sources, state.cfg));
  if (state.history.length > 0) {
    const rounds = state.history.map((round, i) => {
      const lines = ['[历史追问 ' + (i + 1) + ']', '问题：' + round.question, '回答：' + round.answer];
      const formatted = formatSourcesForPrompt(round.sources, state.cfg);
      if (formatted === '（无可用来源）') lines.push('来源：（无可用来源）');
      else { lines.push('来源：'); lines.push(formatted); }
      return lines.join('\n');
    });
    blocks.push(FOLLOW_UP_HEADINGS.history + '\n' + rounds.join('\n\n'));
  }
  if (state.ocrText !== '') blocks.push(FOLLOW_UP_HEADINGS.ocrText + '\n' + state.ocrText);
  blocks.push(FOLLOW_UP_HEADINGS.question + '\n' + state.question);
  return blocks.join('\n\n');
}

function shrinkFollowUpTextField(state, prompt, budget, field) {
  let current = state[field];
  let text = prompt;
  let guard = 0;
  while (charsLen(text) > budget && current !== '' && guard < 64) {
    guard += 1;
    const overflow = charsLen(text) - budget;
    const allowed = charsLen(current) - overflow;
    current = allowed <= 1 ? '' : truncateWithEllipsis(current, allowed);
    state[field] = current;
    text = buildFollowUpPromptFromState(state);
  }
  return text;
}

/**
 * 组装追问上下文并按 maxFollowUpContextChars 裁剪。裁剪顺序固定：
 * 最旧历史轮（逐轮丢弃）→ base.sources 整体清空 → 截 OCR → 截首轮回答 → 截首轮问题 → 去导语兜底；
 * 当前追问始终完整保留（不截断）。
 */
function composeFollowUpContext(followUp, cfg) {
  const config = isObj(cfg) ? cfg : defaultConfig();
  const source = isObj(followUp) ? followUp : {};
  const base = isObj(source.base) ? source.base : {};
  const budget = followUpInt(config.maxFollowUpContextChars, 1, 1000000, 3000);
  const state = {
    cfg: config,
    includeIntro: true,
    question: typeof source.question === 'string' ? source.question : '',
    ocrText: typeof source.ocrText === 'string' ? source.ocrText : '',
    baseQuestion: typeof base.question === 'string' ? base.question : '',
    baseAnswer: typeof base.answer === 'string' ? base.answer : '',
    sources: followUpSourceList(base.sources, config),
    history: Array.isArray(source.history)
      ? source.history.filter(isObj).map((round) => ({
        question: typeof round.question === 'string' ? round.question : '',
        answer: typeof round.answer === 'string' ? round.answer : '',
        sources: followUpSourceList(round.sources, config),
      }))
      : [],
  };
  let prompt = buildFollowUpPromptFromState(state);
  // 1) 最旧历史轮逐轮丢弃，直到装入预算或没有历史轮。
  while (charsLen(prompt) > budget && state.history.length > 0) {
    state.history.shift();
    prompt = buildFollowUpPromptFromState(state);
  }
  // 2) 清空首轮来源。
  if (charsLen(prompt) > budget && state.sources.length > 0) {
    state.sources = [];
    prompt = buildFollowUpPromptFromState(state);
  }
  // 3) 截断 OCR 原文；4) 截断首轮回答；5) 截断首轮问题。
  if (charsLen(prompt) > budget) prompt = shrinkFollowUpTextField(state, prompt, budget, 'ocrText');
  if (charsLen(prompt) > budget) prompt = shrinkFollowUpTextField(state, prompt, budget, 'baseAnswer');
  if (charsLen(prompt) > budget) prompt = shrinkFollowUpTextField(state, prompt, budget, 'baseQuestion');
  // 6) 兜底：去掉导语，当前追问仍完整保留。
  if (charsLen(prompt) > budget && state.includeIntro) {
    state.includeIntro = false;
    prompt = buildFollowUpPromptFromState(state);
  }
  return {
    prompt,
    contextChars: charsLen(prompt),
    history: state.history,
    base: { question: state.baseQuestion, answer: state.baseAnswer, sources: state.sources },
    ocrText: state.ocrText,
  };
}

/** 组装追问提示词（供 official 直接作为 text 发送）；输入应是 normalizeFollowUp 的结果。 */
export function buildFollowUpUserPrompt(followUp, cfg) {
  let fu = followUp;
  let config = cfg;
  if (isObj(fu) && isObj(fu.official) && isObj(fu.harness)) { config = fu; fu = cfg; }
  return composeFollowUpContext(fu, config).prompt;
}

function followUpPromptFor(followUp, cfg) {
  if (isObj(followUp) && typeof followUp.prompt === 'string' && followUp.prompt !== '') return followUp.prompt;
  return buildFollowUpUserPrompt(followUp, cfg);
}

/**
 * 校验并规范化追问请求。任何无效输入抛 FOLLOW_UP_INVALID（不截断追问问题本身）。
 * 返回 { threadId, round, question, ocrText, base:{question,answer,sources}, history, prompt, contextChars, historyRounds, droppedRounds }。
 */
export function normalizeFollowUp(cfgOrRaw, rawOrCfg, messageThreadId) {
  let cfg;
  let raw;
  if (isObj(cfgOrRaw) && isObj(cfgOrRaw.official) && isObj(cfgOrRaw.harness)) {
    cfg = cfgOrRaw;
    raw = rawOrCfg;
  } else {
    raw = cfgOrRaw;
    cfg = rawOrCfg;
  }
  if (!isObj(cfg) || !isObj(cfg.official)) cfg = defaultConfig();
  const fail = (message) => new AppError('FOLLOW_UP_INVALID', '追问内容无效：' + message + '（请清空追问后重试）');
  if (!isObj(raw)) throw fail('缺少追问数据');
  const maxQuestionChars = followUpInt(cfg.maxFollowUpChars, 1, 100000, 500);
  const maxRounds = followUpInt(cfg.maxFollowUpRounds, 1, FOLLOW_UP_MAX_ROUNDS, 6);

  const readThreadId = (value, label) => {
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') throw fail(label + ' 必须是字符串');
    return value.trim();
  };
  const ownThreadId = readThreadId(raw.threadId, 'threadId');
  const msgThreadId = readThreadId(messageThreadId, 'threadId');
  if (ownThreadId !== '' && msgThreadId !== '' && ownThreadId !== msgThreadId) throw fail('threadId 与消息中的 threadId 不一致');
  const threadId = ownThreadId || msgThreadId;
  if (threadId === '') throw fail('缺少 threadId');
  if (charsLen(threadId) > FOLLOW_UP_MAX_THREAD_ID_CHARS) throw fail('threadId 不能超过 ' + FOLLOW_UP_MAX_THREAD_ID_CHARS + ' 个字符');

  const round = raw.round;
  if (!Number.isInteger(round) || round < 1 || round > FOLLOW_UP_MAX_ROUNDS) {
    throw fail('round 必须是 1-' + FOLLOW_UP_MAX_ROUNDS + ' 的整数');
  }

  if (typeof raw.question !== 'string') throw fail('question 必须是字符串');
  const question = normalizeText(raw.question);
  if (question === '') throw fail('追问内容不能为空');
  if (charsLen(question) > maxQuestionChars) {
    throw fail('追问内容过长：最多 ' + maxQuestionChars + ' 个字符，当前 ' + charsLen(question) + ' 个字符（不会自动截断，请精简后重试）');
  }

  if (raw.ocrText !== undefined && raw.ocrText !== null && typeof raw.ocrText !== 'string') throw fail('ocrText 必须是字符串');
  const ocrText = typeof raw.ocrText === 'string' ? normalizeText(raw.ocrText) : '';

  if (!isObj(raw.base)) throw fail('缺少首轮问答（base）');
  if (raw.base.question !== undefined && raw.base.question !== null && typeof raw.base.question !== 'string') throw fail('base.question 必须是字符串');
  if (raw.base.answer !== undefined && raw.base.answer !== null && typeof raw.base.answer !== 'string') throw fail('base.answer 必须是字符串');
  const baseQuestion = typeof raw.base.question === 'string' ? normalizeText(raw.base.question) : '';
  const baseAnswer = typeof raw.base.answer === 'string' ? normalizeText(raw.base.answer) : '';
  if (baseAnswer === '') throw fail('缺少首轮回答（base.answer）');
  const baseSources = sanitizeFollowUpSources(raw.base.sources, cfg);

  const rawHistory = raw.history === undefined || raw.history === null ? [] : raw.history;
  if (!Array.isArray(rawHistory)) throw fail('history 必须是数组');
  const doneRounds = [];
  for (const item of rawHistory) {
    if (!isObj(item)) throw fail('历史追问轮次格式无效');
    // 仅 done 轮进入上下文：非 done 状态、被停止/出错、或没有回答的轮次一律跳过。
    if (item.status !== undefined && item.status !== 'done') continue;
    if (item.done === false || item.aborted === true || item.error) continue;
    const itemQuestion = typeof item.question === 'string' ? normalizeText(item.question) : '';
    const itemAnswer = typeof item.answer === 'string' ? normalizeText(item.answer) : '';
    if (itemAnswer === '') continue;
    doneRounds.push({ question: itemQuestion, answer: itemAnswer, sources: sanitizeFollowUpSources(item.sources, cfg) });
  }
  const boundedHistory = doneRounds.slice(-maxRounds);

  const composed = composeFollowUpContext({
    question,
    ocrText,
    base: { question: baseQuestion, answer: baseAnswer, sources: baseSources },
    history: boundedHistory,
  }, cfg);
  const historyRounds = composed.history.length;
  const droppedRounds = doneRounds.length - historyRounds;
  return {
    threadId,
    round,
    question,
    ocrText: composed.ocrText,
    base: composed.base,
    history: composed.history,
    prompt: composed.prompt,
    contextChars: composed.contextChars,
    historyRounds,
    droppedRounds,
  };
}


/** 预检预估费用（保守上限）。返回 { estimated, estimatedPromptTokens, estimatedOutputTokens, breakdown }。 */
export function estimateCost(cfg, engine, text, options = {}) {
  const followUp = options && isObj(options.followUp) ? options.followUp : null;
  const withImage = !followUp && Boolean(options && options.image);
  const budget = channelBudget(cfg, engine);
  if (!budget) throw bad('未知的搜索渠道 ' + engine);
  const anthropic = budget.protocol === 'anthropic';
  const priceIn = budget.inputPricePerMillion;
  const priceOut = budget.outputPricePerMillion;
  let promptTokens;
  let reserve = 0;
  let fee = 0;
  if (anthropic) {
    promptTokens = followUp
      ? estimateTokens(OFFICIAL_INSTRUCTIONS + '\n' + followUpPromptFor(options.followUp, cfg))
      : (withImage
        ? estimateTokens(OFFICIAL_IMAGE_INSTRUCTIONS) + IMAGE_INPUT_TOKENS
        : estimateTokens(OFFICIAL_INSTRUCTIONS + '\n' + officialUserPrompt(text)));
    reserve = budget.searchReserveTokens;
    fee = budget.fee;
  } else {
    // 预检时还没有来源摘要：按后台允许的最大来源数与摘要长度预留上下文 token。
    const fakeSources = Array.from({ length: cfg.maxSources }, (_, i) => ({
      title: '来源标题预留 ' + i,
      url: 'https://example.invalid/source-' + i,
      snippet: '预'.repeat(cfg.sourceSnippetChars),
    }));
    const prompt = withImage
      ? harnessSystemPrompt() + '\n' + harnessImageUserPrompt('图'.repeat(IMAGE_QUERY_MAX_TOKENS), 'query', fakeSources, cfg)
      : (followUp
        ? harnessSystemPrompt() + '\n' + harnessUserPrompt(followUpPromptFor(options.followUp, cfg), 'query', fakeSources, cfg)
        : harnessSystemPrompt() + '\n' + harnessUserPrompt(text, 'query', fakeSources, cfg));
    // 图像模式：第一次视觉调用输入图片 + 输出查询/描述；第二次回答只带描述文本。
    promptTokens = estimateTokens(prompt) + (withImage ? IMAGE_INPUT_TOKENS : 0);
    reserve = budget.searchReserveTokens;
    fee = budget.fee;
  }
  const billableInputTokens = promptTokens + reserve;
  const outputTokens = cfg.maxAnswerTokens + (anthropic || !withImage ? 0 : IMAGE_QUERY_MAX_TOKENS);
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

/** 按实际 usage 事后核算费用；usage 缺失、价格缺失或渠道不存在时 actual 为 null。 */
export function actualCost(cfg, engine, usage) {
  const budget = channelBudget(cfg, engine);
  if (!budget) return { actual: null, currency: cfg.currency, missing: true };
  const priceIn = budget.inputPricePerMillion;
  const priceOut = budget.outputPricePerMillion;
  if (!usage || usage.missing || !Number.isFinite(usage.inputTokens) || !Number.isFinite(usage.outputTokens)) {
    return { actual: null, currency: cfg.currency, missing: true };
  }
  if (priceIn === null || priceOut === null) {
    return { actual: null, currency: cfg.currency, missing: true };
  }
  const fee = budget.fee;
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
