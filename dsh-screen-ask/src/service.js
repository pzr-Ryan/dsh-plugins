/**
 * 宿主核心服务：状态/预算读写、单请求在途管理、预检、渠道分发、事后核算、审计。
 * 不直接接触 Electron；由 index.js 通过 NDJSON 与设置页 HTTP 调用，便于单元测试。
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  budgetPath, statePath, defaultConfig, readConfig, ensureConfigFile, writeConfig,
  preflight, actualCost, formatMoney, normalizeFollowUp,
} from './config.js';
import { createStore, displayHotkey, DIRECTIONS, isValidReaderFont } from './state.js';
import { isEnabledChannel, findChannel, resolveChannel, channelSummary } from './channels.js';
import { normalizeText, truncateText, extractQuery, isShortQuery, buildShortPromptText, buildBroadQuery } from './query.js';
import { appendAudit, auditEntry } from './audit.js';
import { AppError, toAppError } from './errors.js';
import { runOfficialSearch } from './official.js';
import { runHarnessSearch, resolveHarnessReasoning } from './harness.js';
import { runCustomAnthropicSearch, runCustomOpenAiSearch } from './custom.js';
import { normalizeVisionImage } from './image.js';

const require = createRequire(import.meta.url);
const { assessOcrText } = require('../helper/vision.cjs');

const NON_RETRYABLE = new Set(['BUDGET_EXCEEDED', 'PRICE_MISSING', 'CONFIG_INVALID', 'EMPTY_TEXT', 'INVALID_TEXT', 'IMAGE_INVALID', 'IMAGE_MISSING', 'FOLLOW_UP_INVALID', 'ABORTED']);
const SEARCH_FAILURE = new Set([
  'OFFICIAL_SEARCH_UNAVAILABLE', 'OFFICIAL_SEARCH_FAILED',
  'HARNESS_SEARCH_UNAVAILABLE', 'HARNESS_SEARCH_FAILED',
  'CUSTOM_SEARCH_UNAVAILABLE', 'CUSTOM_SEARCH_FAILED',
]);
const MAX_TRACKED_THREADS = 50;

export function createService({
  ctx,
  budgetFile = budgetPath(),
  stateFile = statePath(),
  auditFile = budgetPath().replace(/budget\.json$/, 'audit.ndjson'),
  now = () => Date.now(),
  runOfficial = runOfficialSearch,
  runHarness = runHarnessSearch,
  runCustomAnthropic = runCustomAnthropicSearch,
  runCustomOpenAi = runCustomOpenAiSearch,
  resolveReasoning = resolveHarnessReasoning,
  credentialRef,
  onConfigSaved,
} = {}) {
  let store = null;
  let active = null;
  let stopped = false;
  // 首轮线程绑定（仅内存、不持久化）：threadId -> { engine }。追问固定沿用首轮渠道。
  const threads = new Map();

  function rememberThread(threadId, engine) {
    if (typeof threadId !== 'string' || threadId === '' || typeof engine !== 'string' || engine === '') return;
    if (threads.has(threadId)) threads.delete(threadId);
    threads.set(threadId, { engine });
    while (threads.size > MAX_TRACKED_THREADS) {
      const oldest = threads.keys().next().value;
      threads.delete(oldest);
    }
  }

  function boundEngineOf(threadId) {
    const bound = threads.get(threadId);
    return bound && typeof bound.engine === 'string' && bound.engine !== '' ? bound.engine : null;
  }

  // 审计只记录追问元数据（ID/轮数/字符数），绝不记录追问正文或来源 URL。
  function threadAuditFields(request) {
    return {
      threadId: request.threadId || undefined,
      isFollowUp: request.isFollowUp || undefined,
      followUpRound: request.followUpRound ?? undefined,
      contextChars: request.followUpRound !== null ? request.contextChars : undefined,
      historyRounds: request.followUpRound !== null ? request.historyRounds : undefined,
      droppedRounds: request.followUpRound !== null ? request.droppedRounds : undefined,
    };
  }

  function start() {
    ensureConfigFile(budgetFile);
    store = createStore(stateFile);
    stopped = false;
    return stateSnapshot();
  }

  function ensureStarted() {
    if (!store) store = createStore(stateFile);
  }

  function currentSelection() {
    try {
      const selected = ctx.agentDefaultModel?.currentSelection?.();
      return selected && typeof selected === 'object' ? selected : null;
    } catch {
      return null;
    }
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
    // 当前生效渠道：state.engine → defaultEngine → official；配置损坏时回退内置 official。
    const channel = resolveChannel(cfg, state);
    return {
      type: 'state',
      state: { engine: channel.id, mode: state.mode, hotkey: state.hotkey, direction: state.direction, readerFontSize: state.readerFontSize },
      hotkeyDisplay: displayHotkey(state.hotkey),
      configSummary: cfg ? {
        currency: cfg.currency,
        maxCostPerSearch: cfg.maxCostPerSearch,
        limitEnabled: cfg.limitEnabled,
        defaultEngine: cfg.defaultEngine,
        idleTimeoutSeconds: cfg.idleTimeoutSeconds,
        idleAnimationIntervalSeconds: cfg.idleAnimationIntervalSeconds,
        // 浮窗「搜索渠道」菜单与设置页默认渠道下拉都以此为准：仅启用渠道，顺序 official/harness/custom。
        channels: channelSummary(cfg),
        file: {
          maxFileBytes: cfg.file.maxFileBytes,
          maxTextChars: cfg.file.maxTextChars,
          maxPdfPages: cfg.file.maxPdfPages,
        },
        maxFollowUpChars: cfg.maxFollowUpChars,
        maxFollowUpContextChars: cfg.maxFollowUpContextChars,
        maxFollowUpRounds: cfg.maxFollowUpRounds,
      } : null,
      ...(configError ? { configError } : {}),
    };
  }

  function setEngine(engine) {
    ensureStarted();
    // 配置损坏时只允许内置 official/harness；正常时接受任意启用渠道（含自定义）。
    let cfg = null;
    try { cfg = readConfig(budgetFile); } catch { cfg = null; }
    if (!isEnabledChannel(cfg, engine)) throw new AppError('INVALID_ENGINE', '未知的搜索渠道。');
    store.update({ engine });
    return stateSnapshot();
  }

  function setMode(mode) {
    if (mode !== 'frame' && mode !== 'fullscreen' && mode !== 'file') throw new AppError('INVALID_MODE', '未知的选取方式。');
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

  function setReaderFont(fontSize) {
    if (!isValidReaderFont(fontSize)) throw new AppError('INVALID_READER_FONT', '阅读字号无效，应为 13–24 的整数。');
    ensureStarted();
    store.update({ readerFontSize: fontSize });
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
      engineName: null,
      model: null,
      confirmRequired: false,
      text: '',
      inputKind: 'text',
      imageBytes: 0,
      direction: 'auto',
      inputSource: 'screen',
      fileKind: null,
      threadId: null,
      isFollowUp: false,
      followUpRound: null,
      contextChars: 0,
      historyRounds: 0,
      droppedRounds: 0,
    };
    active = request;
    const signal = request.controller.signal;
    // 文件来源只记录来源类型与类别；文件名、路径不发送给模型，也不写审计。
    const FILE_KINDS = ['text', 'docx', 'xlsx', 'pdf', 'image'];
    const inputSource = message.source === 'file' ? 'file' : 'screen';
    const rawKind = typeof message.fileKind === 'string' ? message.fileKind : '';
    const fileKind = inputSource === 'file' && FILE_KINDS.includes(rawKind) ? rawKind : null;
    request.inputSource = inputSource;
    request.fileKind = fileKind;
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
        engineName: request.engineName,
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
        inputSource: request.inputSource, fileKind: request.fileKind || undefined,
        ...threadAuditFields(request),
      });
      if (active === request) active = null;
    };

    try {
      // 读取配置每次从磁盘读取；非法配置不沿用旧值。
      let cfg;
      try {
        cfg = readConfig(budgetFile);
      } catch (error) {
        // 配置读取失败时也要给错误事件一个可读渠道名；此时按内置回退解析。
        const fallbackChannel = resolveChannel(null, store.get());
        request.engine = fallbackChannel.id;
        request.engineName = fallbackChannel.name;
        throw error;
      }
      const state = store.get();
      const isFollowUp = message.followUp !== undefined && message.followUp !== null;
      request.isFollowUp = isFollowUp;
      const messageThreadId = typeof message.threadId === 'string' ? message.threadId.trim() : '';
      if (messageThreadId !== '') request.threadId = messageThreadId;

      let channel;
      let engine;
      let text = '';
      let image = null;
      let inputKind = 'text';
      let direction = 'auto';
      let query = '';
      let followUp = null;
      let estimate = null;
      let shortWord = false;
      let preflightText = '';

      if (isFollowUp) {
        // 追问：先校验（无效追问零 ctx/网络调用），固定沿用首轮渠道，再按无图像口径预检。
        followUp = normalizeFollowUp(cfg, message.followUp, messageThreadId);
        request.threadId = followUp.threadId;
        request.followUpRound = followUp.round;
        request.contextChars = followUp.contextChars;
        request.historyRounds = followUp.historyRounds;
        request.droppedRounds = followUp.droppedRounds;
        inputKind = 'followup';
        direction = 'auto';
        text = followUp.prompt;
        query = followUp.question;
        request.text = text;
        request.textChars = Array.from(followUp.ocrText).length;
        request.inputKind = inputKind;
        request.direction = direction;
        // 追问的问题在任何失败路径（超预算/价格缺失等）也应计入审计，先于预检记录。
        request.queryChars = Array.from(query).length;
        // 每轮固定沿用首轮渠道：即使界面当前切换了渠道也不变；渠道已停用/找不到绑定时回退当前状态。
        const boundEngine = boundEngineOf(followUp.threadId);
        channel = boundEngine && isEnabledChannel(cfg, boundEngine) ? findChannel(cfg, boundEngine) : resolveChannel(cfg, state);
        engine = channel.id;
        request.engine = engine;
        request.engineName = channel.name;
        estimate = preflight(cfg, engine, '', { followUp });
      } else {
        channel = resolveChannel(cfg, state);
        engine = channel.id;
        request.engine = engine;
        request.engineName = channel.name;

        const rawText = typeof message.text === 'string' ? message.text : '';
        direction = DIRECTIONS.includes(message.direction) ? message.direction : 'auto';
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
        query = text !== '' ? extractQuery(text) : '';
        // 短词提问优化仅适用于文字截图路径（文字方向或综合模式最终判为文字解答），不适用于文件读取/图像方向。
        shortWord = inputSource === 'screen' && inputKind === 'text' && isShortQuery(text);
        preflightText = shortWord ? buildShortPromptText(text) : text;
      }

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
      } else if (engine === 'official') {
        request.model = cfg.official.model;
      } else {
        // 自定义渠道：模型来自渠道自身配置；不探测推理档，也不触发高推理确认。
        request.model = channel.model;
        const selected = currentSelection();
        selection = {
          provider: selected && typeof selected.provider === 'string' ? selected.provider : undefined,
          model: channel.model,
        };
        reasoning = null;
      }

      // 追问路径预检已提前完成；普通路径在选模型/探测之后预检，保持既有语义。
      if (!estimate) estimate = preflight(cfg, engine, preflightText, { image: Boolean(image) });
      if (shortWord) query = buildBroadQuery(text);
      request.queryChars = Array.from(query).length;

      if (engine === 'harness' && reasoning && reasoning.confirmRequired && !message.confirmHighReasoning) {
        request.confirmRequired = true;
        try {
          emit({
            type: 'need-confirm', id, effort: reasoning.effort, estimated: estimate.estimated,
            currency: cfg.currency, limit: estimate.limit, engine, engineName: request.engineName,
          });
        } catch { /* ignore */ }
        log({
          ts: new Date(startedAt).toISOString(), requestId: randomUUID(), engine, outcome: 'need-confirm',
          durationMs: Math.max(0, now() - startedAt), textChars: request.textChars, queryChars: request.queryChars,
          estimated: estimate.estimated, limit: estimate.limit, currency: cfg.currency,
          confirmRequired: true, model: request.model, inputKind: request.inputKind, imageBytes: request.imageBytes || undefined,
          direction, inputSource: request.inputSource, fileKind: request.fileKind || undefined,
          ...threadAuditFields(request),
        });
        if (active === request) active = null;
        return;
      }

      send({ type: 'status', id, phase: 'searching' });
      let result;
      if (channel.protocol === 'anthropic') {
        // 内置 official 与自定义 anthropic 渠道共用「一次 Messages + web_search 工具」的响应形态。
        if (engine === 'official') {
          result = await runOfficial({
            ctx, config: cfg, text, image, signal, credentialRef, shortWord,
            allowNoSources: !isFollowUp,
          });
        } else {
          result = await runCustomAnthropic({
            ctx, config: cfg, channel, text, image, signal, credentialRef, shortWord,
            allowNoSources: !isFollowUp,
          });
        }
        if (signal.aborted) throw new AppError('ABORTED', '已停止本次解答。');
        const sources = Array.isArray(result.sources) ? result.sources : [];
        if (sources.length > 0) send({ type: 'sources', id, sources });
        send({ type: 'delta', id, text: result.answer });
      } else if (engine === 'harness') {
        result = await runHarness({
          ctx, config: cfg, text, query, image, provider: selection.provider, model: selection.model,
          reasoningEffort: reasoning ? reasoning.effort : undefined,
          maxTokens: cfg.maxAnswerTokens, signal,
          onSources: (sources) => send({ type: 'sources', id, sources }),
          onDelta: (delta) => send({ type: 'delta', id, text: delta }),
          credentialRef, shortWord,
          ...(followUp ? { followUp } : {}),
        });
        if (signal.aborted) throw new AppError('ABORTED', '已停止本次解答。');
      } else {
        // 自定义 openai 渠道：先取来源再调自定义 OpenAI 兼容接口（有图先同端点图像分析）。
        result = await runCustomOpenAi({
          ctx, config: cfg, channel, text, query, image,
          provider: selection ? selection.provider : undefined,
          signal,
          onSources: (sources) => send({ type: 'sources', id, sources }),
          onDelta: (delta) => send({ type: 'delta', id, text: delta }),
          credentialRef, shortWord,
          ...(followUp ? { followUp } : {}),
        });
        if (signal.aborted) throw new AppError('ABORTED', '已停止本次解答。');
      }

      const sources = Array.isArray(result.sources) ? result.sources : [];
      const usage = result.usage || { missing: true };
      const cost = actualCost(cfg, engine, usage);
      const overLimit = cfg.limitEnabled && cost.actual !== null && cost.actual > cfg.maxCostPerSearch;
      const resultQuery = typeof result.query === 'string' && result.query.trim() !== '' ? result.query.trim() : '';
      let queryText;
      if (isFollowUp) queryText = followUp.question;
      else if (channel.protocol === 'openai' || shortWord) queryText = resultQuery || query;
      else queryText = text !== '' ? extractQuery(text) : resultQuery;
      request.queryChars = Array.from(queryText).length;
      const doneEvent = {
        type: 'done', id, engine, engineName: request.engineName, answer: result.answer, sources, query: queryText, inputKind, direction,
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
        knowledgeFallback: Boolean(result.knowledgeFallback),
      };
      if (isFollowUp) {
        // 追问完成事件附带线程与上下文元数据（不含上下文原文）；首轮事件形状保持不变。
        doneEvent.followUp = {
          threadId: followUp.threadId,
          round: followUp.round,
          historyRounds: followUp.historyRounds,
          contextChars: followUp.contextChars,
          droppedRounds: followUp.droppedRounds,
        };
      }
      send(doneEvent);
      if (isCurrent(request)) active = null;
      // 首轮/追问成功完成后登记（或刷新）线程与渠道的绑定；线程仅内存保留，不落盘。
      if (request.threadId) rememberThread(request.threadId, engine);
      log({
        ts: new Date(startedAt).toISOString(), requestId: randomUUID(), engine, outcome: overLimit ? 'done-over-limit' : 'done',
        durationMs: Math.max(0, now() - startedAt), textChars: request.textChars, queryChars: request.queryChars,
        answerChars: Array.from(String(result.answer || '')).length, sourceCount: sources.length,
        inputTokens: doneEvent.usage.inputTokens ?? undefined, outputTokens: doneEvent.usage.outputTokens ?? undefined,
        searchRequests: doneEvent.cost.searchRequests ?? undefined, estimated: estimate.estimated,
        actual: cost.actual ?? undefined, limit: estimate.limit ?? undefined, currency: cfg.currency,
        overLimit, confirmRequired: request.confirmRequired, model: request.model,
        inputKind: request.inputKind, imageBytes: request.imageBytes || undefined, direction,
        inputSource: request.inputSource, fileKind: request.fileKind || undefined,
        ...threadAuditFields(request),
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
      if (type === 'set-reader-font') { emit(setReaderFont(message.fontSize)); return; }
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
      // 配置保存后清理失效引用：state.engine 指向已停用/删除的渠道时置 null（跟随新的 defaultEngine）。
      try {
        ensureStarted();
        const state = store.get();
        if (state.engine !== null && !isEnabledChannel(config, state.engine)) {
          store.update({ engine: null });
        }
      } catch { /* 状态清理失败不影响保存结果 */ }
      try { if (typeof onConfigSaved === 'function') onConfigSaved(config); } catch { /* 推送失败不影响保存结果 */ }
      return { ok: true, config, path: budgetFile };
    } catch (error) {
      const appError = toAppError(error, 'CONFIG_INVALID', '保存配置失败');
      return { ok: false, error: { code: appError.code, message: appError.message, ...(appError.detail ? { detail: appError.detail } : {}) } };
    }
  }

  return {
    start, stop, stateSnapshot, setEngine, setMode, setHotkey, setDirection, setReaderFont, getConfig, updateConfig,
    cancel, ask, handleMessage, getConfigForSettings, saveConfigForSettings,
    label: 'dsh-screen-ask',
  };
}

export { formatMoney };
