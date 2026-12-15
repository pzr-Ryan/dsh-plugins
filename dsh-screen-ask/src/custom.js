/**
 * 自定义搜索渠道执行。
 * - anthropic 协议：复用 DeepSeek 官网的 Anthropic Messages + web_search_20250305 请求形状，
 *   但地址、模型、max_uses 全部来自渠道配置，鉴权只读 process.env[apiKeyEnv]，不复用官方账号/凭据/地址。
 * - openai 协议：复用 Harness 的 ctx.web.search + OpenAI 兼容 /chat/completions 流程（含图像分析），
 *   凭据严格 env-only，且禁用 DeepSeek 账号 Search API 兜底。
 * 两协议整段（来源 + 图像分析 + 回答）都受 channel.timeoutMs 限制；错误 detail 脱敏并截断。
 */
import { AppError } from './errors.js';
import {
  runHarnessSearch, parseImageAnalysis, DEFAULT_HARNESS_LABEL,
} from './harness.js';
import {
  buildAnthropicBody, parseOfficialResponse, errorDetailFromBody,
  DEEPSEEK_API_VERSION, USER_AGENT,
} from './official.js';
import {
  harnessSystemPrompt, harnessUserPrompt, harnessImageUserPrompt,
} from './config.js';

const MAX_DETAIL_CHARS = 300;

function isAbortLike(error, signal) {
  return signal?.aborted === true || (error && (error.name === 'AbortError' || error.code === 'ABORT_ERR'));
}

function abortError() {
  return new AppError('ABORTED', '已停止本次解答。');
}

/** 自定义渠道 baseUrl 自动补 /messages（已带则不重复）。 */
export function customAnthropicEndpoint(channel) {
  const base = typeof channel?.baseUrl === 'string' ? channel.baseUrl.trim().replace(/\/+$/, '') : '';
  if (base === '') return '';
  return /\/messages$/.test(base) ? base : base + '/messages';
}

/** 自定义渠道 baseUrl 自动补 /chat/completions（已带则不重复）。 */
export function customOpenAiEndpoint(channel) {
  const base = typeof channel?.baseUrl === 'string' ? channel.baseUrl.trim().replace(/\/+$/, '') : '';
  if (base === '') return '';
  return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
}

/**
 * 严格 env-only 读取自定义渠道密钥：只读 process.env[apiKeyEnv]。
 * 不回退 DEEPSEEK_API_KEY、不读 DSH credentials、不使用 DeepSeek 账号。
 * apiKeyEnv 为空返回 undefined（表示不发鉴权头）。
 */
export function resolveCustomApiKey(envName) {
  const name = typeof envName === 'string' ? envName.trim() : '';
  if (name === '') return undefined;
  const value = (process.env[name] || '').trim();
  return value || undefined;
}

const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9_-]{8,}/g, 'sk-[已脱敏]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[已脱敏]'],
  [/(x-api-key["'\s:=]+)[^\s"',}]+/gi, '$1[已脱敏]'],
  [/(x-dsh-auth-token["'\s:=]+)[^\s"',}]+/gi, '$1[已脱敏]'],
];

/** 脱敏文本：先替换已知密钥，再按常见密钥形态兜底；不截断（调用方按需截断）。 */
export function redactSecret(value, secrets) {
  let out = typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value));
  const list = Array.isArray(secrets) ? secrets : (secrets ? [secrets] : []);
  for (const secret of list) {
    if (typeof secret === 'string' && secret.length >= 4) out = out.split(secret).join('[已脱敏]');
  }
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

function sanitizeDetail(detail, secrets) {
  if (!detail || typeof detail !== 'object') return detail;
  const out = {};
  for (const [key, value] of Object.entries(detail)) {
    if (typeof value === 'string') out[key] = redactSecret(value, secrets).slice(0, MAX_DETAIL_CHARS);
    else if (typeof value === 'number' || typeof value === 'boolean' || value === null) out[key] = value;
    else out[key] = redactSecret(JSON.stringify(value), secrets).slice(0, MAX_DETAIL_CHARS);
  }
  return out;
}

/** 只对自定义渠道错误做脱敏与截断；ABORTED 等保持原样。 */
function sanitizeAppError(error, secrets) {
  if (!(error instanceof AppError)) return error;
  if (error.code !== 'CUSTOM_SEARCH_FAILED' && error.code !== 'CUSTOM_SEARCH_UNAVAILABLE') return error;
  const message = redactSecret(error.message, secrets).slice(0, 500);
  const detail = error.detail ? sanitizeDetail(error.detail, secrets) : undefined;
  return new AppError(error.code, message, detail);
}

function channelMeta(channel) {
  return { engine: channel.id, engineName: channel.name };
}

function channelLabel(channel) {
  return '自定义搜索渠道「' + channel.name + '」';
}

function timeoutError(label, timeoutMs, meta) {
  return new AppError('CUSTOM_SEARCH_FAILED', label + ' 请求超过 ' + timeoutMs + ' 毫秒未完成，已超时，请稍后重试。', {
    ...meta,
    timeoutMs,
  });
}

/**
 * 给整段自定义渠道执行套上超时与外部取消。
 * task 收到 { signal }（超时或外部取消都会 abort 该信号）；超时映射为 CUSTOM_SEARCH_FAILED，外部取消映射为 ABORTED。
 * @template T
 * @param {(ctx:{signal:AbortSignal}) => Promise<T>} task
 * @param {number} timeoutMs
 * @param {{signal?:AbortSignal, meta?:object, label?:string, code?:string}} [options]
 * @returns {Promise<T>}
 */
export async function withChannelTimeout(task, timeoutMs, options = {}) {
  const label = options.label || '自定义搜索渠道';
  const code = options.code || 'CUSTOM_SEARCH_FAILED';
  const meta = options.meta && typeof options.meta === 'object' ? options.meta : {};
  const limit = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 60000;
  const external = options.signal;
  if (external?.aborted) throw abortError();
  const controller = new AbortController();
  let timedOut = false;
  let timer;
  let onExternalAbort;
  const cleanup = () => {
    clearTimeout(timer);
    if (external && onExternalAbort) external.removeEventListener('abort', onExternalAbort);
  };
  const makeTimeout = () => (code === 'CUSTOM_SEARCH_FAILED'
    ? timeoutError(label, limit, meta)
    : new AppError(code, label + ' 请求超过 ' + limit + ' 毫秒未完成，已超时，请稍后重试。', { ...meta, timeoutMs: limit }));
  // 超时与外部取消都主动拒绝整段任务，而不依赖任务自身响应 abort 信号。
  const timeoutPromise = new Promise((resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(makeTimeout());
    }, limit);
    if (typeof timer.unref === 'function') timer.unref();
  });
  const abortPromise = external
    ? new Promise((resolve, reject) => {
      onExternalAbort = () => {
        controller.abort();
        reject(abortError());
      };
      external.addEventListener('abort', onExternalAbort, { once: true });
    })
    : null;
  let taskPromise;
  try {
    taskPromise = Promise.resolve(task({ signal: controller.signal }));
  } catch (error) {
    cleanup();
    if (external?.aborted) throw abortError();
    throw error;
  }
  try {
    const racers = abortPromise ? [taskPromise, timeoutPromise, abortPromise] : [taskPromise, timeoutPromise];
    const result = await Promise.race(racers);
    if (external?.aborted) throw abortError();
    return result;
  } catch (error) {
    if (timedOut) throw makeTimeout();
    if (external?.aborted) throw abortError();
    throw error;
  } finally {
    cleanup();
  }
}

/**
 * 自定义 anthropic 渠道：Anthropic Messages + web_search_20250305，一次完成联网搜索与回答。
 * @returns {Promise<{answer:string,sources:Array,usage:object,query:string}>}
 */
export async function runCustomAnthropicSearch({
  ctx, config, channel, text, image, signal, fetchImpl = globalThis.fetch, shortWord = false, allowNoSources,
}) {
  const label = channelLabel(channel);
  const meta = channelMeta(channel);
  const envName = typeof channel.apiKeyEnv === 'string' ? channel.apiKeyEnv.trim() : '';
  const apiKey = resolveCustomApiKey(envName);
  const secrets = envName && apiKey ? [apiKey] : [];
  if (envName !== '' && !apiKey) {
    throw new AppError('CUSTOM_SEARCH_UNAVAILABLE', label + ' 已配置 API Key 环境变量「' + envName + '」，但当前环境未设置该变量，请设置后重试。', {
      ...meta, apiKeyEnv: envName,
    });
  }
  const endpoint = customAnthropicEndpoint(channel);
  if (endpoint === '') {
    throw new AppError('CUSTOM_SEARCH_UNAVAILABLE', label + ' 未配置 API 地址，请在 DSH 设置 → 识屏搜索 中补充。', { ...meta });
  }
  try {
    return await withChannelTimeout(async ({ signal: runSignal }) => {
      if (runSignal.aborted) throw abortError();
      const body = buildAnthropicBody({
        model: channel.model,
        maxTokens: config.maxAnswerTokens,
        text,
        image,
        maxUses: channel.maxUses,
        shortWord: Boolean(shortWord) && !image,
      });
      const headers = {
        'anthropic-version': DEEPSEEK_API_VERSION,
        'content-type': 'application/json',
        accept: 'application/json',
        'user-agent': USER_AGENT,
      };
      if (apiKey) {
        headers['x-api-key'] = apiKey;
        headers.authorization = 'Bearer ' + apiKey;
      }
      let response;
      try {
        response = await fetchImpl(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: JSON.stringify(body),
          ...(runSignal ? { signal: runSignal } : {}),
        });
      } catch (error) {
        if (isAbortLike(error, runSignal)) throw abortError();
        throw new AppError('CUSTOM_SEARCH_FAILED', '无法连接 ' + label + ' 接口，请检查 API 地址与网络或稍后重试。', {
          ...meta,
          cause: redactSecret(error instanceof Error ? error.message : 'fetch failed', secrets).slice(0, MAX_DETAIL_CHARS),
        });
      }
      if (!response.ok) {
        let raw = '';
        try { raw = await response.text(); } catch { /* ignore */ }
        const detailText = redactSecret(errorDetailFromBody(raw), secrets).slice(0, MAX_DETAIL_CHARS);
        if (response.status === 401 || response.status === 403) {
          throw new AppError('CUSTOM_SEARCH_FAILED', label + ' 接口鉴权失败（HTTP ' + response.status + '），请检查 ' + (envName ? 'API Key 环境变量「' + envName + '」' : 'API Key 配置') + '。', {
            ...meta, status: response.status,
          });
        }
        if (response.status === 429) {
          throw new AppError('CUSTOM_SEARCH_FAILED', label + ' 接口请求过于频繁或额度不足（HTTP 429），请稍后重试。', {
            ...meta, status: response.status,
          });
        }
        throw new AppError('CUSTOM_SEARCH_FAILED', label + ' 接口返回错误（HTTP ' + response.status + '）' + (detailText ? '：' + detailText : ''), {
          ...meta, status: response.status,
        });
      }
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        if (isAbortLike(error, runSignal)) throw abortError();
        throw new AppError('CUSTOM_SEARCH_FAILED', label + ' 返回了无法解析的响应。', { ...meta });
      }
      if (runSignal.aborted) throw abortError();
      const parsed = parseOfficialResponse(payload, config, {
        code: 'CUSTOM_SEARCH_FAILED',
        label,
        detail: { ...meta },
        allowNoSources: image ? false : (allowNoSources === undefined ? true : Boolean(allowNoSources)),
      });
      return {
        answer: parsed.answer, sources: parsed.sources, usage: parsed.usage, query: '',
        ...(parsed.knowledgeFallback ? { knowledgeFallback: true } : {}),
      };
    }, channel.timeoutMs, { signal, meta, label, code: 'CUSTOM_SEARCH_FAILED' });
  } catch (error) {
    throw sanitizeAppError(error, secrets);
  }
}

/**
 * 自定义 openai 渠道：复用 Harness 流程（ctx.web.search 取来源 + 自定义 OpenAI 兼容 /chat/completions，
 * 有图时先在同一端点做图像分析），但凭据仅 process.env[apiKeyEnv]、禁用账号 Search API 兜底、错误码与文案独立。
 * @returns {Promise<{answer:string,sources:Array,usage:object,query:string,finishReason?:string}>}
 */
export async function runCustomOpenAiSearch({
  ctx, config, channel, text, query, image, provider, signal, onSources, onDelta,
  fetchImpl = globalThis.fetch, credentialRef, shortWord = false, followUp,
}) {
  const label = channelLabel(channel);
  const meta = channelMeta(channel);
  const envName = typeof channel.apiKeyEnv === 'string' ? channel.apiKeyEnv.trim() : '';
  const apiKey = resolveCustomApiKey(envName);
  const secrets = envName && apiKey ? [apiKey] : [];
  if (envName !== '' && !apiKey) {
    throw new AppError('CUSTOM_SEARCH_UNAVAILABLE', label + ' 已配置 API Key 环境变量「' + envName + '」，但当前环境未设置该变量，请设置后重试。', {
      ...meta, apiKeyEnv: envName,
    });
  }
  const endpoint = customOpenAiEndpoint(channel);
  if (endpoint === '') {
    throw new AppError('CUSTOM_SEARCH_UNAVAILABLE', label + ' 未配置 API 地址，请在 DSH 设置 → 识屏搜索 中补充。', { ...meta });
  }
  try {
    return await withChannelTimeout(async ({ signal: runSignal }) => {
      const result = await runHarnessSearch({
        ctx,
        config,
        text,
        query,
        image,
        provider,
        model: channel.model,
        maxTokens: config.maxAnswerTokens,
        signal: runSignal,
        onSources,
        onDelta,
        fetchImpl,
        credentialRef,
        envOnly: true,
        searchAccountFallback: false,
        label,
        errorCode: 'CUSTOM_SEARCH_FAILED',
        unavailableCode: 'CUSTOM_SEARCH_UNAVAILABLE',
        credentialHint: 'API Key 环境变量',
        errorMeta: meta,
        endpoint,
        apiKeyEnv: envName,
        channelModel: channel.model,
        missingModelMessage: label + ' 未填写模型，请在 DSH 设置 → 识屏搜索 中补充。',
        shortWord: Boolean(shortWord),
        ...(followUp ? { followUp } : {}),
      });
      return {
        answer: result.answer,
        sources: result.sources,
        usage: result.usage,
        query: result.query,
        ...(result.knowledgeFallback ? { knowledgeFallback: true } : {}),
        ...(result.finishReason ? { finishReason: result.finishReason } : {}),
      };
    }, channel.timeoutMs, { signal, meta, label, code: 'CUSTOM_SEARCH_FAILED' });
  } catch (error) {
    throw sanitizeAppError(error, secrets);
  }
}
