/**
 * DeepSeek 官网搜索渠道：使用 DeepSeek 官方账号/API Key 调 Anthropic 兼容 Messages 接口，
 * 由官方模型携带 web_search_20250305 服务端工具一次完成联网搜索与回答。
 * 只在用户当前选择的渠道是 official 时调用；绝不自动降级或切换到 Harness。
 */
import { AppError } from './errors.js';
import { OFFICIAL_INSTRUCTIONS, OFFICIAL_IMAGE_INSTRUCTIONS, OFFICIAL_SHORT_WORD_INSTRUCTIONS } from './config.js';
import { buildShortContextNote, buildBroadQueries } from './query.js';

export const DEEPSEEK_DEFAULT_BASE_URL = 'https://api.deepseek.com/anthropic/v1';
export const DEEPSEEK_DEFAULT_MODEL = 'deepseek-v4-flash';
export const DEEPSEEK_API_VERSION = '2023-06-01';
export const USER_AGENT = 'dsh-screen-ask/0.1.0';

export function officialBaseUrl(config) {
  const configured = config?.official?.baseUrl;
  const fromConfig = typeof configured === 'string' ? configured.trim() : '';
  const fromEnv = (process.env.DEEPSEEK_SEARCH_BASE_URL || '').trim();
  return (fromConfig || fromEnv || DEEPSEEK_DEFAULT_BASE_URL).replace(/\/+$/, '');
}

export function officialEndpoint(config) {
  return officialBaseUrl(config) + '/messages';
}

function abortError() {
  return new AppError('ABORTED', '已停止本次解答。');
}

function isAbort(error, signal) {
  return signal?.aborted === true || (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'));
}

async function resolveAccount(ctx, endpoint) {
  const svc = typeof ctx.get === 'function' ? ctx.get('deepseekAccount', false) : ctx.deepseekAccount;
  if (!svc || typeof svc.resolveToken !== 'function') return undefined;
  try {
    const token = await svc.resolveToken(endpoint);
    return typeof token === 'string' && token !== '' ? token : undefined;
  } catch {
    return undefined;
  }
}

async function resolveApiKey(ctx, credentialRefFactory, envName = 'DEEPSEEK_API_KEY') {
  const name = typeof envName === 'string' && envName.trim() !== '' ? envName.trim() : 'DEEPSEEK_API_KEY';
  const credentials = typeof ctx.get === 'function' ? ctx.get('credentials', false) : ctx.credentials;
  if (credentials && typeof credentials.resolve === 'function') {
    try {
      const factory = credentialRefFactory || ctx.__screenAskCredentialRef;
      const ref = typeof factory === 'function' ? factory(name) : name;
      const hit = await credentials.resolve(ref);
      // DSH credentials.resolve 返回 { value, source }；测试替身也可能直接返回字符串。
      const value = typeof hit === 'string' ? hit : (hit && typeof hit.value === 'string' ? hit.value : '');
      if (value !== '') return value;
    } catch {
      /* 继续尝试环境变量 */
    }
  }
  const envKey = (process.env[name] || '').trim();
  return envKey || undefined;
}

/** 解析鉴权头：DeepSeek 账号 token 优先（只发 x-dsh-auth-token），否则 API Key（同时发 x-api-key 与 Bearer）。 */
export async function resolveOfficialAuth(ctx, endpoint, credentialRefFactory, envName = 'DEEPSEEK_API_KEY') {
  const token = await resolveAccount(ctx, endpoint);
  if (token) {
    const svc = typeof ctx.get === 'function' ? ctx.get('deepseekAccount', false) : ctx.deepseekAccount;
    return {
      kind: 'account',
      headers: { 'x-dsh-auth-token': token },
      reject: svc && typeof svc.rejectToken === 'function' ? () => svc.rejectToken(token) : undefined,
    };
  }
  const apiKey = await resolveApiKey(ctx, credentialRefFactory, envName);
  if (apiKey) return { kind: 'api-key', headers: { 'x-api-key': apiKey, authorization: 'Bearer ' + apiKey } };
  throw new AppError('OFFICIAL_SEARCH_UNAVAILABLE', '使用 DeepSeek 官网搜索需要登录 DeepSeek 账号或配置 DEEPSEEK_API_KEY。请先在 DSH 登录 DeepSeek 账号，或添加 API Key 后重试。');
}

/**
 * 构造 Anthropic Messages + web_search_20250305 请求体（官网与自定义 anthropic 渠道共用请求形状）。
 * text 路径可选 shortWord：保留原短词并附上语境说明与宽泛查询候选。
 * @param {{model:string, maxTokens:number, text?:string, image?:object, maxUses:number, shortWord?:boolean}} opts
 */
export function buildAnthropicBody({ model, maxTokens, text, image, maxUses, shortWord = false }) {
  let content;
  if (image) {
    content = [
      { type: 'image', source: { type: 'base64', media_type: image.mimeType, data: image.data } },
      { type: 'text', text: OFFICIAL_IMAGE_INSTRUCTIONS },
    ];
  } else {
    let prompt = OFFICIAL_INSTRUCTIONS + '\n\n' + text;
    if (shortWord) {
      // 保留原短词，并附上语境说明与宽泛查询候选；不做引号精确匹配。
      prompt += '\n\n' + OFFICIAL_SHORT_WORD_INSTRUCTIONS;
      prompt += '\n' + buildShortContextNote(text);
      const variants = buildBroadQueries(text);
      if (variants.length > 0) prompt += '\n可参考的宽泛查询：' + variants.join('；');
    }
    content = [{ type: 'text', text: prompt }];
  }
  return {
    model,
    max_tokens: maxTokens,
    messages: [
      { role: 'user', content },
    ],
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: maxUses }],
    thinking: { type: 'disabled' },
  };
}

export function buildOfficialBody(config, text, image, options = {}) {
  return buildAnthropicBody({
    model: config.official.model || DEEPSEEK_DEFAULT_MODEL,
    maxTokens: config.maxAnswerTokens,
    text,
    image,
    maxUses: config.official.maxUses,
    shortWord: Boolean(options && options.shortWord) && !image,
  });
}

function collectCitationSnippets(blocks) {
  const map = new Map();
  for (const block of blocks) {
    if (!block || block.type !== 'text' || !Array.isArray(block.citations)) continue;
    for (const cite of block.citations) {
      if (!cite || typeof cite.url !== 'string' || cite.url === '') continue;
      const cited = typeof cite.cited_text === 'string' ? cite.cited_text : '';
      if (cited !== '' && !map.has(cite.url)) map.set(cite.url, cited);
    }
  }
  return map;
}

/**
 * 解析官方响应：答案文本、去重来源、usage。
 * 默认严格：无 web_search_tool_result 视为失败；文字路径传 allowNoSources 时允许 sources=0，
 * 只要答案非空即正常返回并标记 knowledgeFallback（仅空答案失败）。图像路径始终严格。
 * options 也可携带自定义 anthropic 渠道的 { code, label, detail } 以复用解析与错误码；内置调用不传，文案逐字不变。
 */
export function parseOfficialResponse(payload, config, options = {}) {
  const meta = options && typeof options === 'object' ? options : {};
  const code = meta.code || 'OFFICIAL_SEARCH_FAILED';
  const label = meta.label || 'DeepSeek 官方接口';
  const detail = meta.detail;
  const blocks = Array.isArray(payload?.content) ? payload.content : [];
  const resultBlocks = blocks.filter((b) => b && b.type === 'web_search_tool_result');
  const answers = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text);
  const answer = answers.join('\n').trim();
  const allowNoSources = Boolean(options && options.allowNoSources);
  if (resultBlocks.length === 0 && !allowNoSources) {
    throw new AppError(code, label + '没有返回联网搜索结果（未触发搜索），本次解答失败。', detail);
  }
  if (answer === '') {
    throw new AppError(code, label + '未返回答案文本，请重试。', detail);
  }
  const citationSnippets = collectCitationSnippets(blocks);
  const seen = new Set();
  const sources = [];
  for (const block of resultBlocks) {
    const items = Array.isArray(block.content) ? block.content : [];
    for (const item of items) {
      if (!item || item.type !== 'web_search_result') continue;
      const url = typeof item.url === 'string' ? item.url : '';
      if (url === '' || seen.has(url)) continue;
      seen.add(url);
      let snippet = typeof item.snippet === 'string' ? item.snippet : '';
      if (snippet === '') snippet = citationSnippets.get(url) || '';
      snippet = snippet.slice(0, config.sourceSnippetChars);
      const source = { url };
      if (typeof item.title === 'string' && item.title !== '') source.title = item.title;
      if (snippet !== '') source.snippet = snippet;
      if (typeof item.page_age === 'string' && item.page_age !== '') source.publishedAt = item.page_age;
      sources.push(source);
      if (sources.length >= config.maxSources) break;
    }
    if (sources.length >= config.maxSources) break;
  }
  const u = payload?.usage;
  let usage;
  if (u && Number.isFinite(u.input_tokens) && Number.isFinite(u.output_tokens)) {
    const cacheRead = Number.isFinite(u.cache_read_input_tokens) ? u.cache_read_input_tokens : 0;
    const cacheWrite = Number.isFinite(u.cache_creation_input_tokens) ? u.cache_creation_input_tokens : 0;
    const inputTokens = u.input_tokens + cacheRead + cacheWrite;
    const outputTokens = u.output_tokens;
    const searchRequests = Number.isFinite(u.server_tool_use?.web_search_requests)
      ? u.server_tool_use.web_search_requests
      : resultBlocks.length;
    usage = { inputTokens, outputTokens, cacheReadTokens: cacheRead, cacheWriteTokens: cacheWrite, totalTokens: inputTokens + outputTokens, searchRequests, missing: false };
  } else {
    usage = { missing: true, searchRequests: resultBlocks.length };
  }
  const knowledgeFallback = allowNoSources && sources.length === 0;
  return { answer, sources, usage, ...(knowledgeFallback ? { knowledgeFallback: true } : {}) };
}

export function errorDetailFromBody(text) {
  if (!text) return '';
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.error === 'string') return parsed.error.slice(0, 300);
    if (typeof parsed?.error?.message === 'string') return parsed.error.message.slice(0, 300);
    if (typeof parsed?.message === 'string') return parsed.message.slice(0, 300);
  } catch { /* ignore */ }
  return '';
}

/**
 * 执行一次官网搜索解答。
 * @returns {Promise<{answer:string,sources:Array,usage:object}>}
 */
export async function runOfficialSearch({ ctx, config, text, image, signal, fetchImpl = globalThis.fetch, credentialRef, shortWord = false, allowNoSources }) {
  if (signal?.aborted) throw abortError();
  const endpoint = officialEndpoint(config);
  const auth = await resolveOfficialAuth(ctx, endpoint, credentialRef, config?.official?.apiKeyEnv);
  if (signal?.aborted) throw abortError();
  const body = buildOfficialBody(config, text, image, { shortWord: Boolean(shortWord) && !image });
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        ...auth.headers,
        'anthropic-version': DEEPSEEK_API_VERSION,
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    // 不回显 URL 查询串与凭据；只给出失败类型。
    throw new AppError('OFFICIAL_SEARCH_FAILED', '无法连接 DeepSeek 官方搜索接口，请检查网络或稍后重试。', { cause: error instanceof Error ? error.message.slice(0, 200) : 'fetch failed' });
  }
  if (!response.ok) {
    let detail = '';
    try { detail = errorDetailFromBody(await response.text()); } catch { /* ignore */ }
    if (response.status === 401 && auth.kind === 'account') {
      try { await auth.reject?.(); } catch { /* ignore */ }
      throw new AppError('OFFICIAL_SEARCH_FAILED', 'DeepSeek 账号登录凭据已失效，请在 DSH 重新登录 DeepSeek 账号后重试。', { status: response.status });
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError('OFFICIAL_SEARCH_FAILED', 'DeepSeek 官方接口鉴权失败（HTTP ' + response.status + '），请检查 DeepSeek 账号登录状态或 API Key。', { status: response.status });
    }
    if (response.status === 429) {
      throw new AppError('OFFICIAL_SEARCH_FAILED', 'DeepSeek 官方接口请求过于频繁或额度不足（HTTP 429），请稍后重试。', { status: response.status });
    }
    throw new AppError('OFFICIAL_SEARCH_FAILED', 'DeepSeek 官方接口返回错误（HTTP ' + response.status + '）' + (detail ? '：' + detail : ''), { status: response.status });
  }
  let payload;
  try { payload = await response.json(); } catch (error) {
    if (isAbort(error, signal)) throw abortError();
    throw new AppError('OFFICIAL_SEARCH_FAILED', 'DeepSeek 官方接口返回了无法解析的响应。');
  }
  // 文字路径允许无来源（非空答案走知识兜底）；图像/图像搜索仍要求来源。
  const noSourcesOk = image ? false : (allowNoSources === undefined ? true : Boolean(allowNoSources));
  return parseOfficialResponse(payload, config, { allowNoSources: noSourcesOk });
}
