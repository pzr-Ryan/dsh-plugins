/**
 * DeepSeek Harness 渠道：先用 ctx.web.search 联网取来源，再用一次 ctx.llm.stream 基于来源生成答案。
 * 使用 DSH 当前默认模型；推理档尽量设为 off/最低档，最低档仍高于 low 时由调用方先请用户确认。
 *
 * 本文件同时承载自定义 OpenAI 兼容渠道的通用执行路径：runHarnessSearch 支持注入
 * envOnly / searchAccountFallback:false / label / errorCode / unavailableCode / errorMeta /
 * endpoint / apiKeyEnv / channelModel / missingModelMessage。内置默认值逐字保持原有行为与文案。
 */
import { randomUUID } from 'node:crypto';
import { AppError } from './errors.js';
import {
  harnessSystemPrompt, harnessUserPrompt, harnessImageUserPrompt,
  IMAGE_QUERY_MAX_TOKENS,
} from './config.js';
import { officialBaseUrl } from './official.js';

const LOW_EFFORTS = new Set(['off', 'none', 'minimal', 'low']);
const EFFORT_RANK = { off: 0, none: 0, minimal: 1, low: 2, medium: 3, high: 4 };

export const DEFAULT_HARNESS_LABEL = 'DeepSeek Harness';
export const HARNESS_ERROR_CODE = 'HARNESS_SEARCH_FAILED';
export const HARNESS_UNAVAILABLE_CODE = 'HARNESS_SEARCH_UNAVAILABLE';
const DEFAULT_CREDENTIAL_HINT = 'DSH 凭据或 API Key 环境变量';

const IMAGE_ANALYZE_SYSTEM = '你是屏幕截图分析助手。请理解截图内容，判断用户想查询或解答的问题，并输出用于联网搜索的关键词和截图内容描述。只输出一个 JSON 对象，格式为 {"description":"对截图内容的简洁中文描述","query":"用于联网搜索的中文查询，不超过120字"}，不要输出其他文字或代码块标记。';
const IMAGE_ANALYZE_USER = '请分析这张屏幕截图，给出截图内容描述和用于联网搜索的查询。如果截图中有文字或问题，请据此提炼查询；如果是人物、物体、场景或图表，请给出便于搜索识别的名称或描述。';

/** Harness 自定义模型 API 地址：兼容 OpenAI Chat Completions；留空表示跟随 DSH 当前模型。 */
export function harnessEndpoint(config) {
  const base = typeof config?.harness?.baseUrl === 'string' ? config.harness.baseUrl.trim() : '';
  if (base === '') return '';
  const normalized = base.replace(/\/+$/, '');
  return /\/chat\/completions$/.test(normalized) ? normalized : normalized + '/chat/completions';
}

/** 合并错误 detail：内置（errorMeta 为空且无额外字段）时返回 undefined，文案与结构保持不变。 */
function withDetail(meta, extra) {
  if (!meta && !extra) return undefined;
  return { ...(meta && typeof meta === 'object' ? meta : {}), ...(extra && typeof extra === 'object' ? extra : {}) };
}

/**
 * 解析模型接口密钥：内置默认先 DSH credentials 再环境变量；
 * envOnly=true 时只读 process.env[apiKeyEnv]，绝不读 credentials/deepseekAccount，apiKeyEnv 为空则不发鉴权。
 */
async function resolveHarnessApiKey(ctx, config, credentialRefFactory, options = {}) {
  const explicitEnv = typeof options.apiKeyEnv === 'string';
  if (options.envOnly) {
    const name = explicitEnv ? options.apiKeyEnv.trim() : 'DEEPSEEK_API_KEY';
    if (name === '') return undefined;
    const envKey = (process.env[name] || '').trim();
    return envKey || undefined;
  }
  const envName = (explicitEnv && options.apiKeyEnv.trim() !== '')
    ? options.apiKeyEnv.trim()
    : (typeof config?.harness?.apiKeyEnv === 'string' && config.harness.apiKeyEnv.trim() !== ''
      ? config.harness.apiKeyEnv.trim() : 'DEEPSEEK_API_KEY');
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials', false) : ctx.credentials;
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const ref = typeof credentialRefFactory === 'function' ? credentialRefFactory(envName) : envName;
      const hit = await credentials.resolve(ref);
      const value = typeof hit === 'string' ? hit : (hit && typeof hit.value === 'string' ? hit.value : '');
      if (value !== '') return value;
    } catch {
      /* 继续尝试环境变量 */
    }
  }
  const envKey = (process.env[envName] || '').trim();
  return envKey || undefined;
}

function directErrorDetail(bodyText) {
  if (!bodyText) return '';
  try {
    const parsed = JSON.parse(bodyText);
    if (typeof parsed?.error?.message === 'string') return parsed.error.message.slice(0, 300);
    if (typeof parsed?.error === 'string') return parsed.error.slice(0, 300);
    if (typeof parsed?.message === 'string') return parsed.message.slice(0, 300);
  } catch { /* ignore */ }
  return '';
}

function extractChatContent(payload) {
  const message = payload?.choices?.[0]?.message;
  if (!message) return '';
  if (typeof message.content === 'string') return message.content;
  if (Array.isArray(message.content)) {
    return message.content
      .map((part) => {
        if (typeof part === 'string') return part;
        return part && (part.type === 'text' || part.type === 'output_text') && typeof part.text === 'string' ? part.text : '';
      })
      .join('');
  }
  return '';
}

function normalizeDirectUsage(rawUsage, searchRequests = 1) {
  if (!rawUsage || !Number.isFinite(rawUsage.prompt_tokens) || !Number.isFinite(rawUsage.completion_tokens)) {
    return { missing: true, searchRequests };
  }
  // OpenAI 兼容格式的 prompt_tokens 已包含缓存命中 token，不再二次相加。
  return {
    inputTokens: rawUsage.prompt_tokens,
    outputTokens: rawUsage.completion_tokens,
    totalTokens: rawUsage.prompt_tokens + rawUsage.completion_tokens,
    searchRequests,
    missing: false,
  };
}

/** 合并两次模型调用的 usage（图像分析 + 最终回答）；任一缺失则整体标记缺失。 */
function addUsage(a, b) {
  if (!a || !b || a.missing || b.missing) return { missing: true, searchRequests: 1 };
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: (a.cacheReadTokens || 0) + (b.cacheReadTokens || 0),
    cacheWriteTokens: (a.cacheWriteTokens || 0) + (b.cacheWriteTokens || 0),
    totalTokens: a.totalTokens + b.totalTokens,
    searchRequests: 1,
    missing: false,
  };
}

/**
 * 调一次 OpenAI 兼容 /chat/completions。
 * label / errorCode / credentialHint / errorMeta 仅用于自定义渠道复用；内置默认逐字保持原文案。
 */
async function callDirectChat({
  endpoint, model, apiKey, messages, maxTokens, signal, fetchImpl,
  label = DEFAULT_HARNESS_LABEL,
  errorCode = HARNESS_ERROR_CODE,
  credentialHint = DEFAULT_CREDENTIAL_HINT,
  errorMeta,
}) {
  if (signal?.aborted) throw abortError();
  const fail = (message, extra) => new AppError(errorCode, message, withDetail(errorMeta, extra));
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        max_tokens: maxTokens,
        temperature: 1,
        stream: false,
      }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    throw fail('无法连接 ' + label + ' 模型接口，请检查 API 地址与网络或稍后重试。');
  }
  if (!response.ok) {
    let detail = '';
    try { detail = directErrorDetail(await response.text()); } catch { /* ignore */ }
    if (response.status === 401 || response.status === 403) {
      throw fail(label + ' 模型接口鉴权失败（HTTP ' + response.status + '），请检查 ' + credentialHint + '。', { status: response.status });
    }
    if (response.status === 429) {
      throw fail(label + ' 模型接口请求过于频繁或额度不足（HTTP 429），请稍后重试。', { status: response.status });
    }
    throw fail(label + ' 模型接口返回错误（HTTP ' + response.status + '）' + (detail ? '：' + detail : ''), { status: response.status });
  }
  let payload;
  try { payload = await response.json(); } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    throw fail(label + ' 模型接口返回了无法解析的响应。');
  }
  if (signal?.aborted) throw abortError();
  return { content: extractChatContent(payload), rawUsage: payload?.usage };
}

/** 自定义 API 地址模式：联网来源仍由 ctx.web.search 取得，模型答案直接调用兼容 OpenAI 的模型接口。 */
async function runDirectHarnessAnswer({
  ctx, config, text, query, sources, image, description, followUp, signal, fetchImpl, credentialRef,
  endpoint, model, policy, shortWord = false, noSources = false,
}) {
  const configuredModel = typeof config?.harness?.model === 'string' ? config.harness.model.trim() : '';
  const callModel = policy.requireConfiguredModel ? configuredModel : model;
  if (endpoint === '' || callModel === '') {
    throw new AppError(policy.unavailableCode, policy.missingModelMessage || (policy.label + ' 渠道已填写 API 地址，但未填写模型。请在 DSH 设置 → 识屏搜索 中补充。'), withDetail(policy.errorMeta));
  }
  const apiKey = await resolveHarnessApiKey(ctx, config, credentialRef, { envOnly: policy.envOnly, apiKeyEnv: policy.apiKeyEnv });
  // 追问固定沿用首轮渠道并重新联网：不重传截图、不做图像分析，直接把追问上下文与本次新来源交给模型。
  const follow = followUp && typeof followUp === 'object' ? followUp : null;
  const content = image && !follow
    ? harnessImageUserPrompt(description, query, sources, config)
    : harnessUserPrompt(text, query, sources, config, { shortWord, noSources });
  const result = await callDirectChat({
    endpoint,
    model: callModel,
    apiKey,
    messages: [
      { role: 'system', content: harnessSystemPrompt({ noSources }) },
      { role: 'user', content },
    ],
    maxTokens: config.maxAnswerTokens,
    signal,
    fetchImpl,
    label: policy.label,
    errorCode: policy.errorCode,
    credentialHint: policy.credentialHint,
    errorMeta: policy.errorMeta,
  });
  const answer = result.content.trim();
  if (answer === '') {
    throw new AppError(policy.errorCode, policy.label + ' 模型未返回答案文本。', withDetail(policy.errorMeta));
  }
  return { answer, usage: normalizeDirectUsage(result.rawUsage) };
}

async function resolveModelInfo(ctx, provider, model, signal) {
  try {
    const resolver = typeof ctx.llm.resolveModelInfo === 'function' ? ctx.llm.resolveModelInfo.bind(ctx.llm) : (typeof ctx.llm.resolveModel === 'function' ? ctx.llm.resolveModel.bind(ctx.llm) : undefined);
    if (!resolver) return undefined;
    return await resolver(provider, model, signal);
  } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    return undefined;
  }
}

function modelSupportsImage(info) {
  const modalities = info && Array.isArray(info.inputModalities) ? info.inputModalities : null;
  if (!modalities || modalities.length === 0) return true;
  return modalities.includes('image');
}

/** 解析图像分析模型输出：优先 JSON {description, query}，解析失败时回退为整段文本。 */
export function parseImageAnalysis(raw) {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed === '') return { query: '', description: '' };
  let obj = null;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { obj = JSON.parse(trimmed.slice(start, end + 1)); } catch { obj = null; }
  }
  const pick = (key) => (obj && typeof obj[key] === 'string' ? obj[key].trim() : '');
  let query = pick('query') || pick('search_query') || pick('q');
  let description = pick('description') || pick('analysis') || pick('content') || pick('summary');
  if (query === '' && description === '') {
    const cleaned = trimmed.replace(/```(?:json)?/gi, '').trim();
    description = cleaned.slice(0, 2000);
    const lines = cleaned.split(/\r?\n/).map((line) => line.replace(/^[-*\d.、\s]+/, '').trim()).filter(Boolean);
    const qLine = lines.find((line) => /[?？]/.test(line)) || lines.find((line) => line.length >= 2) || cleaned;
    query = qLine;
  }
  if (query === '') query = (description || trimmed).slice(0, 120);
  query = query.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (description === '') description = trimmed.slice(0, 2000);
  return { query, description };
}

/** 默认模式：把截图经 DSH 附件服务准入后交给当前模型分析，输出查询与描述。 */
async function analyzeImageWithStream({ ctx, config, image, provider, model, reasoningEffort, signal, streamImpl }) {
  if (!ctx.llm || typeof ctx.llm.stream !== 'function') {
    throw new AppError('HARNESS_SEARCH_UNAVAILABLE', 'DeepSeek Harness 模型服务不可用。');
  }
  const info = await resolveModelInfo(ctx, provider, model, signal);
  if (info && !modelSupportsImage(info)) {
    throw new AppError('HARNESS_SEARCH_FAILED', '当前 DeepSeek Harness 模型不支持图像输入，请切换到 DeepSeek 官网渠道，或在 DSH 中换用支持图像输入的模型后重试。');
  }
  const attachments = typeof ctx.get === 'function' ? ctx.get('attachments', false) : ctx.attachments;
  if (!attachments || typeof attachments.admitPromptContent !== 'function') {
    throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 附件服务不可用，无法进行图像分析，请改用 DeepSeek 官网渠道。');
  }
  let content;
  try {
    content = await attachments.admitPromptContent([
      { type: 'image', mediaType: image.mimeType, data: image.data },
      { type: 'text', text: IMAGE_ANALYZE_USER },
    ]);
  } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 无法接收截图图像：' + (error instanceof Error ? error.message.slice(0, 200) : '未知错误'));
  }
  if (signal?.aborted) throw abortError();
  const messages = [{
    id: randomUUID(),
    role: 'user',
    content,
    source: { kind: 'user' },
  }];
  const options = {
    provider,
    model: (typeof config?.harness?.model === 'string' && config.harness.model.trim() !== '') ? config.harness.model.trim() : model,
    sessionId: 'dsh-screen-ask-image',
    messages,
    system: IMAGE_ANALYZE_SYSTEM,
    temperature: 1,
    maxTokens: IMAGE_QUERY_MAX_TOKENS,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(signal ? { signal } : {}),
  };
  let raw = '';
  let usage;
  let finishReason;
  try {
    const stream = streamImpl ? streamImpl(options) : ctx.llm.stream(options);
    for await (const chunk of stream) {
      if (signal?.aborted) throw abortError();
      if (!chunk || typeof chunk !== 'object') continue;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text;
      else if (chunk.type === 'usage') usage = chunk.usage;
      else if (chunk.type === 'finish') {
        finishReason = chunk.reason;
        if (chunk.reason === 'error') throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 图像分析失败，请稍后重试。');
      }
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isAbort(error, signal)) throw abortError();
    throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 图像分析失败：' + (error instanceof Error ? error.message.slice(0, 200) : '未知错误'));
  }
  if (signal?.aborted) throw abortError();
  if (finishReason === 'aborted') throw abortError();
  if (raw.trim() === '') {
    throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 模型未返回图像分析结果。');
  }
  return { text: raw, usage: normalizeUsage(usage, 0) };
}

/** 自定义 API 地址模式：直接调用 OpenAI 兼容接口分析截图（image_url data URL）。 */
async function analyzeImageDirect({
  ctx, config, image, model, signal, fetchImpl, credentialRef,
  endpoint, policy,
}) {
  if (endpoint === '' || !model) {
    throw new AppError(policy.unavailableCode, policy.missingModelMessage || (policy.label + ' 渠道已填写 API 地址，但未填写模型。请在 DSH 设置 → 识屏搜索 中补充。'), withDetail(policy.errorMeta));
  }
  const apiKey = await resolveHarnessApiKey(ctx, config, credentialRef, { envOnly: policy.envOnly, apiKeyEnv: policy.apiKeyEnv });
  const result = await callDirectChat({
    endpoint,
    model,
    apiKey,
    messages: [
      { role: 'system', content: IMAGE_ANALYZE_SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text: IMAGE_ANALYZE_USER },
          { type: 'image_url', image_url: { url: image.dataUrl } },
        ],
      },
    ],
    maxTokens: IMAGE_QUERY_MAX_TOKENS,
    signal,
    fetchImpl,
    label: policy.label,
    errorCode: policy.errorCode,
    credentialHint: policy.credentialHint,
    errorMeta: policy.errorMeta,
  });
  if (result.content.trim() === '') {
    throw new AppError(policy.errorCode, policy.label + ' 模型未返回图像分析结果。', withDetail(policy.errorMeta));
  }
  return { text: result.content, usage: normalizeDirectUsage(result.rawUsage, 0) };
}

function abortError() {
  return new AppError('ABORTED', '已停止本次解答。');
}

function isAbort(error, signal) {
  return signal?.aborted === true || (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'));
}

/** DeepSeek Search API 端点：与登录账号同源（默认 https://api.deepseek.com/v1/tools/search）。 */
export function deepseekSearchEndpoint(config) {
  try {
    const origin = new URL(officialBaseUrl(config)).origin;
    return origin.replace(/\/+$/, '') + '/v1/tools/search';
  } catch {
    return 'https://api.deepseek.com/v1/tools/search';
  }
}

function isSearchAuthError(error) {
  const status = error?.status ?? error?.statusCode ?? error?.cause?.status;
  if (status === 401 || status === 403) return true;
  const message = error instanceof Error ? error.message : '';
  return /HTTP\s*401|HTTP\s*403|Authentication Fails|invalid api key/i.test(message);
}

async function resolveAccountService(ctx) {
  try {
    return typeof ctx.get === 'function' ? ctx.get('deepseekAccount', false) : ctx.deepseekAccount;
  } catch {
    return undefined;
  }
}

/**
 * DSH 后台调用旧版 deepseek-official 搜索时没有会话，只能退回 DEEPSEEK_API_KEY；
 * Key 失效会得到 401。此时改由已登录的 DeepSeek 账号调同源 Search API 取来源，
 * 仍在 Harness 渠道内，不切换渠道，也不影响 DSH 的全局搜索设置。
 * 自定义渠道通过 searchAccountFallback:false / envOnly:true 禁用本兜底。
 * @returns {Promise<{sources:Array}|undefined>} 无账号凭据或响应无有效来源时返回 undefined。
 */
async function searchWithDeepSeekAccount({ ctx, config, query, signal, fetchImpl }) {
  const svc = await resolveAccountService(ctx);
  if (!svc || typeof svc.resolveToken !== 'function') return undefined;
  const endpoint = deepseekSearchEndpoint(config);
  let token;
  try { token = await svc.resolveToken(endpoint); } catch { return undefined; }
  if (typeof token !== 'string' || token === '') return undefined;
  if (signal?.aborted) throw abortError();
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'x-dsh-auth-token': token,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({
        query,
        count: Math.max(1, Math.min(Number(config.maxSources) || 10, 50)),
        need_content: false,
      }),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    return undefined;
  }
  if (signal?.aborted) throw abortError();
  if (!response.ok) {
    if (response.status === 401 && typeof svc.rejectToken === 'function') {
      try { await svc.rejectToken(token); } catch { /* ignore */ }
    }
    return undefined;
  }
  let payload;
  try { payload = await response.json(); } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    return undefined;
  }
  if (!Array.isArray(payload?.results)) return undefined;
  return {
    sources: payload.results.map((item) => ({
      url: item?.url,
      ...(typeof item?.title === 'string' && item.title !== '' ? { title: item.title } : {}),
      ...(typeof item?.snippet === 'string' && item.snippet !== '' ? { snippet: item.snippet } : {}),
      ...(typeof item?.summary === 'string' && item.summary !== '' ? { summary: item.summary } : {}),
      ...(typeof item?.date === 'string' && item.date !== '' ? { publishedAt: item.date } : {}),
    })),
  };
}

/**
 * 探测模型的推理档，并选出可用的最低档。
 * @returns {Promise<{effort?:string, confirmRequired:boolean, efforts:string[]}>}
 */
export async function resolveHarnessReasoning(ctx, provider, model, signal) {
  const info = await resolveModelInfo(ctx, provider, model, signal);
  const list = info && info.reasoning && Array.isArray(info.reasoning.efforts) ? info.reasoning.efforts : [];
  const efforts = list.map((entry) => (typeof entry === 'string' ? entry : entry && entry.id)).filter((id) => typeof id === 'string' && id !== '');
  if (efforts.length === 0) return { effort: undefined, confirmRequired: false, efforts };
  const off = efforts.find((id) => id === 'off' || id === 'none');
  if (off) return { effort: off, confirmRequired: false, efforts };
  const low = efforts.find((id) => LOW_EFFORTS.has(id));
  if (low) return { effort: low, confirmRequired: false, efforts };
  // 仅剩高推理档：取最低的一档，并要求用户确认。
  const sorted = [...efforts].sort((a, b) => (EFFORT_RANK[a] ?? 99) - (EFFORT_RANK[b] ?? 99));
  const lowest = sorted[0];
  return { effort: lowest, confirmRequired: true, effortId: lowest, efforts };
}

function normalizeHarnessSources(rawSources, config) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(rawSources) ? rawSources : []) {
    if (!item || typeof item.url !== 'string') continue;
    const url = item.url.trim();
    if (url === '' || seen.has(url)) continue;
    seen.add(url);
    const source = { url };
    if (typeof item.title === 'string' && item.title !== '') source.title = item.title;
    if (typeof item.snippet === 'string' && item.snippet !== '') source.snippet = item.snippet.slice(0, config.sourceSnippetChars);
    if (typeof item.publishedAt === 'string' && item.publishedAt !== '') source.publishedAt = item.publishedAt;
    out.push(source);
    if (out.length >= config.maxSources) break;
  }
  return out;
}

function normalizeUsage(usage, fallbackSearchRequests) {
  if (!usage || !Number.isFinite(usage.inputTokens) || !Number.isFinite(usage.outputTokens)) {
    return { missing: true, searchRequests: fallbackSearchRequests };
  }
  const cacheRead = Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0;
  const cacheWrite = Number.isFinite(usage.cacheWriteTokens) ? usage.cacheWriteTokens : 0;
  const inputTokens = usage.inputTokens + cacheRead + cacheWrite;
  const outputTokens = usage.outputTokens;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens: cacheRead,
    cacheWriteTokens: cacheWrite,
    totalTokens: inputTokens + outputTokens,
    searchRequests: fallbackSearchRequests,
    missing: false,
  };
}

function defaultPolicy(overrides = {}) {
  const label = overrides.label || DEFAULT_HARNESS_LABEL;
  return {
    envOnly: false,
    searchAccountFallback: true,
    label,
    errorCode: HARNESS_ERROR_CODE,
    unavailableCode: HARNESS_UNAVAILABLE_CODE,
    credentialHint: DEFAULT_CREDENTIAL_HINT,
    errorMeta: undefined,
    apiKeyEnv: undefined,
    missingModelMessage: undefined,
    requireConfiguredModel: true,
    ...overrides,
  };
}

/**
 * 执行一次 Harness 渠道搜索解答。
 * 传入 image 时：先让视觉模型分析截图得到查询与描述，再联网搜索，最后基于描述和来源生成答案。
 *
 * 可选（自定义 OpenAI 兼容渠道复用；缺省值保持内置行为逐字不变）：
 * envOnly / searchAccountFallback / label / errorCode / unavailableCode / credentialHint / errorMeta /
 * endpoint / apiKeyEnv / channelModel / missingModelMessage。
 * @returns {Promise<{answer:string,sources:Array,usage:object,finishReason?:string,query:string}>}
 */
export async function runHarnessSearch({
  ctx, config, text, query, image, provider, model, reasoningEffort,
  maxTokens, signal, onSources, onDelta, streamImpl, fetchImpl = globalThis.fetch, credentialRef, shortWord = false, followUp,
  envOnly = false, searchAccountFallback = true, label = DEFAULT_HARNESS_LABEL,
  errorCode = HARNESS_ERROR_CODE, unavailableCode = HARNESS_UNAVAILABLE_CODE,
  credentialHint = DEFAULT_CREDENTIAL_HINT, errorMeta, endpoint: endpointOption,
  apiKeyEnv, channelModel, missingModelMessage,
}) {
  const policy = defaultPolicy({
    envOnly, searchAccountFallback, label, errorCode, unavailableCode, credentialHint, errorMeta,
    apiKeyEnv, missingModelMessage,
    requireConfiguredModel: !(typeof channelModel === 'string' && channelModel.trim() !== ''),
  });
  const fail = (message, extra) => new AppError(errorCode, message, withDetail(errorMeta, extra));
  const unavailable = (message, extra) => new AppError(unavailableCode, message, withDetail(errorMeta, extra));
  if (signal?.aborted) throw abortError();
  if (!ctx?.web || typeof ctx.web.search !== 'function') {
    throw unavailable(label + ' 联网搜索不可用：未配置 Web 搜索服务。');
  }
  // 自定义渠道严格 env-only：配置了变量名但当前环境未设置时，直接报不可用，不尝试任何 DSH 凭据/账号回退。
  if (envOnly && typeof apiKeyEnv === 'string' && apiKeyEnv.trim() !== '' && (process.env[apiKeyEnv.trim()] || '').trim() === '') {
    throw unavailable(label + ' 已配置 API Key 环境变量「' + apiKeyEnv.trim() + '」，但当前环境未设置该变量，请设置后重试。', { apiKeyEnv: apiKeyEnv.trim() });
  }
  const directEndpoint = typeof endpointOption === 'string' ? endpointOption : harnessEndpoint(config);
  const direct = directEndpoint !== '';
  if (!direct && (!ctx.llm || typeof ctx.llm.stream !== 'function')) {
    throw unavailable(label + ' 模型服务不可用。');
  }
  if (typeof ctx.web.searchReady === 'function') {
    let ready = true;
    try { ready = await ctx.web.searchReady(provider); } catch { ready = true; }
    if (ready === false) {
      throw unavailable(label + ' 联网搜索不可用：Web 搜索服务未就绪。');
    }
  }
  if (signal?.aborted) throw abortError();

  const follow = followUp && typeof followUp === 'object' ? followUp : null;
  let workingQuery = typeof query === 'string' ? query : '';
  if (follow && typeof follow.question === 'string' && follow.question.trim() !== '') {
    // 追问：检索词就是当前追问问题本身，按 fresh sources 重新联网搜索。
    workingQuery = follow.question.trim();
  }
  let analysis = null;
  let analysisUsage = null;
  const harnessModel = (typeof channelModel === 'string' && channelModel.trim() !== '')
    ? channelModel.trim()
    : ((typeof config?.harness?.model === 'string' && config.harness.model.trim() !== '') ? config.harness.model.trim() : model);
  if (image && !follow) {
    const rawAnalysis = direct
      ? await analyzeImageDirect({ ctx, config, image, model: harnessModel, signal, fetchImpl, credentialRef, endpoint: directEndpoint, policy })
      : await analyzeImageWithStream({ ctx, config, image, provider, model: harnessModel, reasoningEffort, signal, streamImpl });
    analysisUsage = rawAnalysis.usage;
    const parsed = parseImageAnalysis(rawAnalysis.text);
    const analysisQuery = parsed.query || workingQuery || '分析这张截图';
    analysis = { query: analysisQuery, description: parsed.description || rawAnalysis.text.slice(0, 2000) };
    workingQuery = analysisQuery;
    if (signal?.aborted) throw abortError();
  }

  let searchResult;
  try {
    // DSH 0.3.0-rc.3 takes the abort signal as the second argument; keep it on the
    // request too so older implementations that read request.signal still work.
    const searchRequest = { query: workingQuery, maxResults: config.maxSources, llmProvider: provider };
    if (signal) searchRequest.signal = signal;
    searchResult = await ctx.web.search(searchRequest, signal);
  } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    if (!envOnly && searchAccountFallback && isSearchAuthError(error)) {
      try {
        searchResult = await searchWithDeepSeekAccount({ ctx, config, query: workingQuery, signal, fetchImpl });
      } catch (fallbackError) {
        if (fallbackError instanceof AppError) throw fallbackError;
        if (isAbort(fallbackError, signal)) throw abortError();
        searchResult = undefined;
      }
    }
    if (!searchResult) {
      throw fail(label + ' 联网搜索失败：' + (error instanceof Error ? error.message.slice(0, 200) : '未知错误'));
    }
  }
  if (signal?.aborted) throw abortError();
  const sources = normalizeHarnessSources(searchResult?.sources, config);
  // 仅短词文字路径允许无来源：不中断，继续一次模型回答（知识兜底）；普通路径与图像仍严格报错。
  const allowNoSources = Boolean(shortWord) && !image;
  const knowledgeFallback = sources.length === 0 && allowNoSources;
  if (sources.length === 0 && !knowledgeFallback) {
    throw fail(label + ' 未搜索到可用来源，无法基于联网结果解答。');
  }
  // 无来源时不发送 sources 事件，界面因此不会出现空来源卡片。
  if (sources.length > 0) {
    try { onSources?.(sources); } catch { /* 不回滚搜索 */ }
  }

  if (direct) {
    const directResult = await runDirectHarnessAnswer({
      ctx, config, text, query: workingQuery, sources,
      image: Boolean(analysis), description: analysis ? analysis.description : undefined,
      followUp: follow, signal, fetchImpl, credentialRef, endpoint: directEndpoint, model: harnessModel, policy,
      shortWord: Boolean(shortWord), noSources: knowledgeFallback,
    });
    if (signal?.aborted) throw abortError();
    try { onDelta?.(directResult.answer); } catch { /* ignore UI callback failure */ }
    const answerUsage = normalizeUsage(directResult.usage, 1);
    return {
      answer: directResult.answer,
      sources,
      usage: analysisUsage ? addUsage(analysisUsage, answerUsage) : answerUsage,
      query: workingQuery,
      finishReason: 'stop',
      ...(knowledgeFallback ? { knowledgeFallback: true } : {}),
    };
  }

  const promptText = analysis && !follow
    ? harnessImageUserPrompt(analysis.description, workingQuery, sources, config)
    : harnessUserPrompt(text, workingQuery, sources, config, { shortWord: Boolean(shortWord), noSources: knowledgeFallback });
  const messages = [{
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: promptText }],
    source: { kind: 'user' },
  }];
  const options = {
    provider,
    model: harnessModel,
    sessionId: 'dsh-screen-ask',
    messages,
    system: harnessSystemPrompt({ noSources: knowledgeFallback }),
    temperature: 1,
    maxTokens,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(signal ? { signal } : {}),
  };
  let answer = '';
  let usage;
  let finishReason;
  try {
    const stream = streamImpl ? streamImpl(options) : ctx.llm.stream(options);
    for await (const chunk of stream) {
      if (signal?.aborted) throw abortError();
      if (!chunk || typeof chunk !== 'object') continue;
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        answer += chunk.text;
        try { onDelta?.(chunk.text); } catch { /* ignore UI callback failure */ }
      } else if (chunk.type === 'usage') {
        usage = chunk.usage;
      } else if (chunk.type === 'finish') {
        finishReason = chunk.reason;
        if (chunk.reason === 'error') {
          throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 模型生成失败，请稍后重试。');
        }
      }
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (isAbort(error, signal)) throw abortError();
    throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 模型生成失败：' + (error instanceof Error ? error.message.slice(0, 200) : '未知错误'));
  }
  if (signal?.aborted) throw abortError();
  if (finishReason === 'aborted') throw abortError();
  answer = answer.trim();
  if (answer === '') {
    throw new AppError('HARNESS_SEARCH_FAILED', 'DeepSeek Harness 模型未返回答案文本。');
  }
  const answerUsage = normalizeUsage(usage, 1);
  return {
    answer,
    sources,
    query: workingQuery,
    usage: analysisUsage ? addUsage(analysisUsage, answerUsage) : answerUsage,
    ...(knowledgeFallback ? { knowledgeFallback: true } : {}),
    ...(finishReason ? { finishReason } : {}),
  };
}
