/**
 * 宿主核心服务：状态/预算读写、单请求在途管理、预检、渠道分发、事后核算、审计。
 * 不直接接触 Electron；由 index.js 通过 NDJSON 与设置页 HTTP 调用，便于单元测试。
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  ENGINES, budgetPath, statePath, defaultConfig, readConfig, ensureConfigFile, writeConfig,
  preflight, actualCost, formatMoney,
} from './config.js';
import { createStore, resolveEngine, displayHotkey, DIRECTIONS } from './state.js';
import { normalizeText, truncateText, extractQuery } from './query.js';
import { appendAudit, auditEntry } from './audit.js';
import { AppError, toAppError } from './errors.js';
import { runOfficialSearch } from './official.js';
import { runHarnessSearch, resolveHarnessReasoning } from './harness.js';
import { normalizeVisionImage } from './image.js';

const require = createRequire(import.meta.url);
const { assessOcrText } = require('../helper/vision.cjs');

const NON_RETRYABLE = new Set(['BUDGET_EXCEEDED', 'PRICE_MISSING', 'CONFIG_INVALID', 'EMPTY_TEXT', 'INVALID_TEXT', 'IMAGE_INVALID', 'IMAGE_MISSING', 'ABORTED']);
const SEARCH_FAILURE = new Set(['OFFICIAL_SEARCH_UNAVAILABLE', 'OFFICIAL_SEARCH_FAILED', 'HARNESS_SEARCH_UNAVAILABLE', 'HARNESS_SEARCH_FAILED']);

export function createService({
  ctx,
  budgetFile = budgetPath(),
  stateFile = statePath(),
  auditFile = budgetPath().replace(/budget\.json$/, 'audit.ndjson'),
  now = () => Date.now(),
  runOfficial = runOfficialSearch,
  runHarness = runHarnessSearch,
  resolveReasoning = resolveHarnessReasoning,
  credentialRef,
  onConfigSaved,
} = {}) {
  let store = null;
  let active = null;
  let stopped = false;

  function start() {
    ensureConfigFile(budgetFile);
    store = createStore(stateFile);
    stopped = false;
    return stateSnapshot();
  }

  function ensureStarted() {
    if (!store) store = createStore(stateFile);
  }

  function configErrorOf(error) {
    const appError = toAppError(error, 'CONFIG_INVALID', '读取预算配置失败');
    return { code: appError.code, message: appError.message, ...(appError.detail ? { detail: appError.detail } : {}) };
  }

  function stateSnapshot() {
    ensureStarted();
    const state = store.get();
    let cfg = null;
    let configError;
    try { cfg = readConfig(budgetFile); } catch (error) { configError = configErrorOf(error); }
    const engine = resolveEngine(state, cfg);
    return {
      type: 'state',
      state: { engine, mode: state.mode, hotkey: state.hotkey, direction: state.direction },
      hotkeyDisplay: displayHotkey(state.hotkey),
      configSummary: cfg ? {
        currency: cfg.currency,
        maxCostPerSearch: cfg.maxCostPerSearch,
        limitEnabled: cfg.limitEnabled,
        defaultEngine: cfg.defaultEngine,
        idleTimeoutSeconds: cfg.idleTimeoutSeconds,
        idleAnimationIntervalSeconds: cfg.idleAnimationIntervalSeconds,
      } : null,
      ...(configError ? { configError } : {}),
    };
  }

  function setEngine(engine) {
    if (!ENGINES.includes(engine)) throw new AppError('INVALID_ENGINE', '未知的搜索渠道。');
    ensureStarted();
    store.update({ engine });
    return stateSnapshot();
  }

  function setMode(mode) {
    if (mode !== 'frame' && mode !== 'fullscreen') throw new AppError('INVALID_MODE', '未知的选取方式。');
    ensureStarted();
    store.update({ mode });
    return stateSnapshot();
  }

  function setHotkey(hotkey) {
    const value = typeof hotkey === 'string' ? hotkey.trim() : '';
    if (value === '' || value.length > 80) throw new AppError('INVALID_HOTKEY', '快捷键格式无效。');
    ensureStarted();
    store.update({ hotkey: value });
    return stateSnapshot();
  }

  function setDirection(direction) {
    if (!DIRECTIONS.includes(direction)) throw new AppError('INVALID_DIRECTION', '未知的搜索方向。');
    ensureStarted();
    store.update({ direction });
    return stateSnapshot();
  }

  function getConfig() {
    ensureConfigFile(budgetFile);
    return readConfig(budgetFile);
  }

  function updateConfig(input) {
    return writeConfig(input, budgetFile);
  }

  function cancel(id) {
    if (!active) return;
    if (id === undefined || id === null || id === active.id) {
      active.controller.abort();
    }
  }

  function stop() {
    stopped = true;
    if (active) {
      active.controller.abort();
      active = null;
    }
  }

  function isCurrent(request) {
    return active === request && !stopped && !request.controller.signal.aborted;
  }

  function log(entry) {
    appendAudit(auditFile, auditEntry(entry));
  }

  async function ask(message, emit) {
    const id = typeof message.id === 'string' || typeof message.id === 'number' ? String(message.id) : '';
    if (id === '') return;
    ensureStarted();
    const startedAt = now();
    if (active) {
      const previous = active;
      active = null;
      previous.controller.abort();
    }
    const request = {
      id,
      controller: new AbortController(),
      startedAt,
      textChars: 0,
      queryChars: 0,
      engine: null,
      model: null,
      confirmRequired: false,
      text: '',
      inputKind: 'text',
      imageBytes: 0,
      direction: 'auto',
    };
    active = request;
    const signal = request.controller.signal;
    const send = (payload) => {
      if (!isCurrent(request)) return;
      try { emit(payload); } catch { /* 输出通道关闭时忽略 */ }
    };
    const fail = (error, fallbackCode = 'SEARCH_FAILED') => {
      // 显式取消时信号已 abort，仍要把 ABORTED 事件发给界面；被新请求替换的旧请求则完全丢弃。
      if (active !== request || stopped) return;
      const appError = toAppError(error, fallbackCode, '解答失败，请稍后重试。');
      const code = appError.code || fallbackCode;
      const retryable = !NON_RETRYABLE.has(code);
      const errorEvent = {
        type: 'error',
        id,
        code,
        message: appError.message,
        ...(appError.detail ? { detail: appError.detail } : {}),
        engine: request.engine,
        retryable,
        canSwitchEngine: SEARCH_FAILURE.has(code),
      };
      try { emit(errorEvent); } catch { /* ignore */ }
      log({
        ts: new Date(startedAt).toISOString(), requestId: randomUUID(), engine: request.engine || undefined,
        outcome: 'error', durationMs: Math.max(0, now() - startedAt), textChars: request.textChars,
        queryChars: request.queryChars, errorCode: code, confirmRequired: request.confirmRequired,
        model: request.model || undefined, inputKind: request.inputKind, imageBytes: request.imageBytes || undefined,
        direction: request.direction || undefined,
      });
      if (active === request) active = null;
    };

    try {
      // 读取配置每次从磁盘读取；非法配置不沿用旧值。
      const cfg = readConfig(budgetFile);
      const state = store.get();
      const engine = resolveEngine(state, cfg);
      request.engine = engine;

      const rawText = typeof message.text === 'string' ? message.text : '';
      let text = '';
      let image = null;
      let inputKind = 'text';
      const direction = DIRECTIONS.includes(message.direction) ? message.direction : 'auto';
      request.direction = direction;
      const hasImageData = message.image !== undefined && message.image !== null;
      const normalizedRaw = normalizeText(rawText);
      let useImage = false;
      if (direction === 'image') {
        if (!hasImageData) throw new AppError('IMAGE_MISSING', '搜索方向为图像，但没有可用的截图，请重新选取区域。');
        useImage = true;
      } else if (direction === 'text') {
        useImage = false;
      } else {
        // 综合：文字为空或“文字量少且无明显含义”时优先图像；有图就用图，否则保留文字。
        if (normalizedRaw === '') useImage = hasImageData;
        else if (hasImageData && assessOcrText(normalizedRaw).preferImage) useImage = true;
      }
      if (useImage) {
        // 图像搜索：只发送所选区域截图，不发送识别文字。
        image = normalizeVisionImage(message.image);
        inputKind = 'image';
      } else {
        text = truncateText(normalizedRaw, cfg.maxOcrChars);
        if (text === '') throw new AppError('EMPTY_TEXT', '未识别到可用文字，请重新选取。');
      }
      request.text = text;
      request.textChars = Array.from(text).length;
      request.inputKind = inputKind;
      request.imageBytes = image ? image.bytes : 0;

      let selection = null;
      let reasoning = null;
      if (engine === 'harness') {
        const directHarness = typeof cfg.harness.baseUrl === 'string' && cfg.harness.baseUrl.trim() !== '';
        let selected;
        try {
          selected = ctx.agentDefaultModel?.currentSelection?.();
        } catch {
          selected = null;
        }
        if (directHarness) {
          // 自定义模型 API 地址模式：直接调用配置的 OpenAI 兼容接口，不再依赖 DSH 默认模型与推理档探测。
          const configuredModel = typeof cfg.harness.model === 'string' ? cfg.harness.model.trim() : '';
          const fallbackModel = selected && typeof selected.model === 'string' ? selected.model.trim() : '';
          const model = configuredModel || fallbackModel;
          if (model === '') {
            throw new AppError('CONFIG_INVALID', 'Harness 渠道已填写 API 地址，但未配置模型，且 DSH 当前没有默认模型可回退。');
          }
          const provider = selected && typeof selected.provider === 'string' ? selected.provider : undefined;
          selection = { provider, model };
          request.model = model;
          reasoning = null;
        } else {
          if (!selected || typeof selected.provider !== 'string' || typeof selected.model !== 'string') {
            throw new AppError('HARNESS_SEARCH_UNAVAILABLE', 'DeepSeek Harness 尚未配置默认模型。');
          }
          const configuredModel = typeof cfg.harness.model === 'string' ? cfg.harness.model.trim() : '';
          const model = configuredModel || selected.model;
          selection = { provider: selected.provider, model };
          request.model = model;
          reasoning = await resolveReasoning(ctx, selected.provider, model, signal);
          if (signal.aborted) throw new AppError('ABORTED', '已停止本次解答。');
          request.confirmRequired = Boolean(reasoning && reasoning.confirmRequired);
        }
      } else {
        request.model = cfg.official.model;
      }

      const estimate = preflight(cfg, engine, text, { image: Boolean(image) });
      const query = text !== '' ? extractQuery(text) : '';
      request.queryChars = Array.from(query).length;

      if (engine === 'harness' && reasoning && reasoning.confirmRequired && !message.confirmHighReasoning) {
        request.confirmRequired = true;
        try {
          emit({
            type: 'need-confirm', id, effort: reasoning.effort, estimated: estimate.estimated,
            currency: cfg.currency, limit: estimate.limit, engine,
          });
        } catch { /* ignore */ }
        log({
          ts: new Date(startedAt).toISOString(), requestId: randomUUID(), engine, outcome: 'need-confirm',
          durationMs: Math.max(0, now() - startedAt), textChars: request.textChars, queryChars: request.queryChars,
          estimated: estimate.estimated, limit: estimate.limit, currency: cfg.currency,
          confirmRequired: true, model: request.model, inputKind: request.inputKind, imageBytes: request.imageBytes || undefined,
          direction,
        });
        if (active === request) active = null;
        return;
      }

      send({ type: 'status', id, phase: 'searching' });
      let result;
      if (engine === 'official') {
        result = await runOfficial({ ctx, config: cfg, text, image, signal, credentialRef });
        if (signal.aborted) throw new AppError('ABORTED', '已停止本次解答。');
        const sources = Array.isArray(result.sources) ? result.sources : [];
        if (sources.length > 0) send({ type: 'sources', id, sources });
        send({ type: 'delta', id, text: result.answer });
      } else {
        result = await runHarness({
          ctx, config: cfg, text, query, image, provider: selection.provider, model: selection.model,
          reasoningEffort: reasoning ? reasoning.effort : undefined,
          maxTokens: cfg.maxAnswerTokens, signal,
          onSources: (sources) => send({ type: 'sources', id, sources }),
          onDelta: (delta) => send({ type: 'delta', id, text: delta }),
          credentialRef,
        });
        if (signal.aborted) throw new AppError('ABORTED', '已停止本次解答。');
      }

      const sources = Array.isArray(result.sources) ? result.sources : [];
      const usage = result.usage || { missing: true };
      const cost = actualCost(cfg, engine, usage);
      const overLimit = cfg.limitEnabled && cost.actual !== null && cost.actual > cfg.maxCostPerSearch;
      const resultQuery = typeof result.query === 'string' && result.query.trim() !== '' ? result.query.trim() : '';
      const queryText = engine === 'harness'
        ? (resultQuery || query)
        : (text !== '' ? extractQuery(text) : resultQuery);
      request.queryChars = Array.from(queryText).length;
      const doneEvent = {
        type: 'done', id, engine, answer: result.answer, sources, query: queryText, inputKind, direction,
        usage: {
          inputTokens: Number.isFinite(usage.inputTokens) ? usage.inputTokens : null,
          outputTokens: Number.isFinite(usage.outputTokens) ? usage.outputTokens : null,
          missing: Boolean(usage.missing),
        },
        cost: {
          estimated: estimate.estimated, actual: cost.actual, currency: cfg.currency,
          limit: estimate.limit, limitEnabled: cfg.limitEnabled, missing: cost.missing,
          searchRequests: Number.isFinite(usage.searchRequests) ? usage.searchRequests : null,
        },
        overLimit,
        model: request.model,
      };
      send(doneEvent);
      if (isCurrent(request)) active = null;
      log({
        ts: new Date(startedAt).toISOString(), requestId: randomUUID(), engine, outcome: overLimit ? 'done-over-limit' : 'done',
        durationMs: Math.max(0, now() - startedAt), textChars: request.textChars, queryChars: request.queryChars,
        answerChars: Array.from(String(result.answer || '')).length, sourceCount: sources.length,
        inputTokens: doneEvent.usage.inputTokens ?? undefined, outputTokens: doneEvent.usage.outputTokens ?? undefined,
        searchRequests: doneEvent.cost.searchRequests ?? undefined, estimated: estimate.estimated,
        actual: cost.actual ?? undefined, limit: estimate.limit ?? undefined, currency: cfg.currency,
        overLimit, confirmRequired: request.confirmRequired, model: request.model,
        inputKind: request.inputKind, imageBytes: request.imageBytes || undefined, direction,
      });
    } catch (error) {
      fail(error);
    }
  }

  async function handleMessage(message, emit) {
    if (!message || typeof message !== 'object') return;
    const type = message.type;
    try {
      if (type === 'ask') { await ask(message, emit); return; }
      if (type === 'cancel') { cancel(message.id); return; }
      if (type === 'get-state') { emit(stateSnapshot()); return; }
      if (type === 'set-engine') { emit(setEngine(message.engine)); return; }
      if (type === 'set-mode') { emit(setMode(message.mode)); return; }
      if (type === 'set-direction') { emit(setDirection(message.direction)); return; }
      if (type === 'save-hotkey') { emit(setHotkey(message.hotkey)); return; }
      emit({ type: 'error', id: message.id ?? null, code: 'UNKNOWN_MESSAGE', message: '未知的请求类型。', retryable: false, canSwitchEngine: false });
    } catch (error) {
      const appError = toAppError(error, 'INTERNAL_ERROR', '操作失败。');
      emit({
        type: 'error', id: message.id ?? null, code: appError.code, message: appError.message,
        ...(appError.detail ? { detail: appError.detail } : {}), retryable: false, canSwitchEngine: false,
      });
    }
  }

  function getConfigForSettings() {
    const defaults = defaultConfig();
    try {
      const config = getConfig();
      return { ok: true, config, path: budgetFile, defaults };
    } catch (error) {
      const appError = toAppError(error, 'CONFIG_INVALID', '读取预算配置失败');
      return { ok: false, error: { code: appError.code, message: appError.message, ...(appError.detail ? { detail: appError.detail } : {}) }, path: budgetFile, defaults };
    }
  }

  function saveConfigForSettings(body) {
    try {
      const input = body && typeof body === 'object' && body.config && typeof body.config === 'object' ? body.config : body;
      const config = updateConfig(input);
      try { if (typeof onConfigSaved === 'function') onConfigSaved(config); } catch { /* 推送失败不影响保存结果 */ }
      return { ok: true, config, path: budgetFile };
    } catch (error) {
      const appError = toAppError(error, 'CONFIG_INVALID', '保存配置失败');
      return { ok: false, error: { code: appError.code, message: appError.message, ...(appError.detail ? { detail: appError.detail } : {}) } };
    }
  }

  return {
    start, stop, stateSnapshot, setEngine, setMode, setHotkey, setDirection, getConfig, updateConfig,
    cancel, ask, handleMessage, getConfigForSettings, saveConfigForSettings,
    label: 'dsh-screen-ask',
  };
}

export { formatMoney };
