import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../src/service.js';
import { defaultConfig, writeConfig, readConfig, estimateCost } from '../src/config.js';
import { AppError } from '../src/errors.js';
import { readState } from '../src/state.js';

function tempFiles() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-screen-ask-svc-'));
  return {
    dir,
    budgetFile: join(dir, 'budget.json'),
    stateFile: join(dir, 'state.json'),
    auditFile: join(dir, 'audit.ndjson'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function makeCfg(overrides = {}) {
  const cfg = defaultConfig();
  cfg.maxCostPerSearch = 1;
  cfg.currency = 'USD';
  cfg.official.inputPricePerMillion = 1;
  cfg.official.outputPricePerMillion = 2;
  cfg.official.searchReserveTokens = 4000;
  cfg.official.extraFeePerSearch = 0;
  cfg.harness.inputPricePerMillion = 1;
  cfg.harness.outputPricePerMillion = 2;
  cfg.harness.searchCostPerSearch = 0;
  if (overrides.official) cfg.official = { ...cfg.official, ...overrides.official };
  if (overrides.harness) cfg.harness = { ...cfg.harness, ...overrides.harness };
  for (const k of ['maxCostPerSearch', 'limitEnabled', 'currency', 'defaultEngine', 'maxAnswerTokens', 'maxOcrChars', 'maxSources', 'sourceSnippetChars']) {
    if (k in overrides) cfg[k] = overrides[k];
  }
  return cfg;
}

function makeCtx(overrides = {}) {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) },
    llm: {
      resolveModelInfo: async () => ({ reasoning: { efforts: ['high', 'medium', 'low'] } }),
      stream: () => { throw new Error('llm.stream should not be called in this test'); },
    },
    web: {
      searchReady: async () => true,
      search: async () => { throw new Error('web.search should not be called in this test'); },
    },
    ...overrides,
  };
}

function collect() {
  const events = [];
  return { events, emit: (e) => events.push(e) };
}

test('default official channel runs official search, never harness, reports cost, audit has no raw text', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    let officialCalls = 0;
    const harnessCalls = [];
    const ctx = makeCtx();
    const service = createService({
      ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async (args) => {
        officialCalls++;
        assert.equal(args.config.currency, 'USD');
        assert.equal(args.text, 'SECRET_OCR_TEXT_123 如何做？');
        return {
          answer: 'SECRET_ANSWER_456',
          sources: [{ url: 'https://a.example/1', title: 'A' }],
          usage: { inputTokens: 1000, outputTokens: 200, searchRequests: 1, missing: false },
        };
      },
      runHarness: async (args) => { harnessCalls.push(args); throw new Error('harness must not run'); },
      resolveReasoning: async () => ({ effort: 'off', confirmRequired: false }),
    });
    service.start();
    const { events, emit } = collect();
    await service.ask({ id: 'r1', text: 'SECRET_OCR_TEXT_123 如何做？' }, emit);
    assert.equal(officialCalls, 1);
    assert.equal(harnessCalls.length, 0);
    assert.deepEqual(events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    assert.equal(events[0].phase, 'searching');
    const done = events[3];
    assert.equal(done.id, 'r1');
    assert.equal(done.engine, 'official');
    assert.equal(done.answer, 'SECRET_ANSWER_456');
    assert.equal(done.sources[0].url, 'https://a.example/1');
    assert.equal(done.query, 'SECRET_OCR_TEXT_123 如何做？');
    assert.equal(done.model, 'deepseek-v4-flash');
    assert.equal(done.usage.inputTokens, 1000);
    assert.equal(done.usage.outputTokens, 200);
    assert.equal(done.cost.actual, Math.round((1000 * 1 + 200 * 2) / 1e6 * 1e8) / 1e8);
    assert.equal(done.cost.estimated > 0, true);
    assert.equal(done.cost.currency, 'USD');
    assert.equal(done.cost.limit, 1);
    assert.equal(done.cost.searchRequests, 1);
    assert.equal(done.overLimit, false);
    const audit = readFileSync(f.auditFile, 'utf8');
    assert.ok(audit.includes('"engine":"official"'));
    assert.ok(audit.includes('"outcome":"done"'));
    assert.ok(!audit.includes('SECRET_OCR_TEXT_123'));
    assert.ok(!audit.includes('SECRET_ANSWER_456'));
    assert.ok(!audit.includes('https://a.example/1'));
  } finally {
    f.cleanup();
  }
});

test('switching engine to harness persists and uses ctx model/reasoning with confirm gate', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    let officialCalls = 0;
    const harnessCalls = [];
    const ctx = makeCtx();
    const service = createService({
      ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { officialCalls++; throw new Error('official must not run'); },
      runHarness: async (args) => {
        harnessCalls.push(args);
        args.onSources([{ url: 'https://s.example/1', title: 'S' }]);
        args.onDelta('流式');
        args.onDelta('答案');
        return { answer: '流式答案', sources: [{ url: 'https://s.example/1', title: 'S' }], usage: { inputTokens: 500, outputTokens: 100, searchRequests: 1, missing: false }, query: args.query };
      },
      resolveReasoning: async () => ({ effort: 'high', confirmRequired: true, efforts: ['high'] }),
    });
    service.start();
    const snap = service.setEngine('harness');
    assert.equal(snap.state.engine, 'harness');
    assert.equal(readState(f.stateFile).engine, 'harness');

    const c1 = collect();
    await service.ask({ id: 'h1', text: '这是什么？' }, c1.emit);
    assert.equal(harnessCalls.length, 0);
    assert.equal(officialCalls, 0);
    assert.equal(c1.events.length, 1);
    assert.equal(c1.events[0].type, 'need-confirm');
    assert.equal(c1.events[0].effort, 'high');
    assert.equal(c1.events[0].engine, 'harness');
    assert.ok(c1.events[0].estimated > 0);

    const c2 = collect();
    await service.ask({ id: 'h2', text: '这是什么？', confirmHighReasoning: true }, c2.emit);
    assert.equal(officialCalls, 0);
    assert.equal(harnessCalls.length, 1);
    const args = harnessCalls[0];
    assert.equal(args.provider, 'deepseek-account');
    assert.equal(args.model, 'deepseek-flash');
    assert.equal(args.reasoningEffort, 'high');
    assert.equal(args.maxTokens, 600);
    assert.equal(args.query, '这是什么？');
    assert.deepEqual(c2.events.map((e) => e.type), ['status', 'sources', 'delta', 'delta', 'done']);
    const done = c2.events[c2.events.length - 1];
    assert.equal(done.engine, 'harness');
    assert.equal(done.answer, '流式答案');
    assert.equal(done.cost.actual, Math.round((500 * 1 + 100 * 2) / 1e6 * 1e8) / 1e8);
    assert.equal(done.query, '这是什么？');
    assert.equal(done.model, 'deepseek-flash');
  } finally {
    f.cleanup();
  }
});

test('budget exceeded and missing price stop before any channel call', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ maxCostPerSearch: 0.00000001 }), f.budgetFile);
    let calls = 0;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { calls++; throw new Error('must not call'); },
      runHarness: async () => { calls++; throw new Error('must not call'); },
    });
    service.start();
    const c = collect();
    await service.ask({ id: 'b1', text: '问题' }, c.emit);
    assert.equal(calls, 0);
    const err = c.events.find((e) => e.type === 'error');
    assert.equal(err.code, 'BUDGET_EXCEEDED');
    assert.equal(err.id, 'b1');
    assert.equal(err.retryable, false);
    assert.equal(err.canSwitchEngine, false);
    assert.equal(err.detail.engine, 'official');
    assert.equal(err.detail.limit, 0.00000001);
    assert.ok(err.detail.estimated > 0);
    assert.equal(err.detail.currency, 'USD');
    assert.deepEqual(c.events.map((e) => e.type), ['error']);

    writeConfig(makeCfg({ official: { inputPricePerMillion: null, outputPricePerMillion: null } }), f.budgetFile);
    const c2 = collect();
    await service.ask({ id: 'b2', text: '问题' }, c2.emit);
    assert.equal(calls, 0);
    const err2 = c2.events.find((e) => e.type === 'error');
    assert.equal(err2.code, 'PRICE_MISSING');
    assert.equal(err2.retryable, false);
    assert.ok(err2.message.includes('设置'));
  } finally {
    f.cleanup();
  }
});

test('channel failure does not auto-retry or auto-switch and marks retryable/switchable', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    let officialCalls = 0;
    let harnessCalls = 0;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { officialCalls++; throw new AppError('OFFICIAL_SEARCH_FAILED', '官方接口失败'); },
      runHarness: async () => { harnessCalls++; throw new Error('must not switch'); },
    });
    service.start();
    const c = collect();
    await service.ask({ id: 'f1', text: '问题' }, c.emit);
    assert.equal(officialCalls, 1);
    assert.equal(harnessCalls, 0);
    const err = c.events.find((e) => e.type === 'error');
    assert.equal(err.code, 'OFFICIAL_SEARCH_FAILED');
    assert.equal(err.engine, 'official');
    assert.equal(err.retryable, true);
    assert.equal(err.canSwitchEngine, true);
    assert.deepEqual(c.events.map((e) => e.type), ['status', 'error']);

    // 非法配置同样拒绝且不发请求
    writeFileSync(f.budgetFile, '{broken', 'utf8');
    const c2 = collect();
    await service.ask({ id: 'f2', text: '问题' }, c2.emit);
    assert.equal(c2.events[0].code, 'CONFIG_INVALID');
    assert.equal(officialCalls, 1);
    assert.equal(harnessCalls, 0);

    const c3 = collect();
    await service.ask({ id: 'f3', text: '   ' }, c3.emit);
    assert.equal(c3.events[0].code, 'CONFIG_INVALID'); // 配置先失败：不沿用旧配置
  } finally {
    f.cleanup();
  }
});

test('hot config reload affects only new requests', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ maxCostPerSearch: 1 }), f.budgetFile);
    let calls = 0;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => {
        calls++;
        return { answer: 'ok', sources: [], usage: { missing: true } };
      },
    });
    service.start();
    const c1 = collect();
    await service.ask({ id: 'u1', text: '问题' }, c1.emit);
    assert.equal(calls, 1);
    assert.equal(c1.events.at(-1).type, 'done');
    assert.equal(c1.events.at(-1).cost.actual, null);
    assert.equal(c1.events.at(-1).cost.missing, true);

    writeConfig(makeCfg({ maxCostPerSearch: 0.00000001 }), f.budgetFile);
    const c2 = collect();
    await service.ask({ id: 'u2', text: '问题' }, c2.emit);
    assert.equal(calls, 1);
    assert.equal(c2.events[0].code, 'BUDGET_EXCEEDED');

    writeFileSync(f.budgetFile, 'not-json', 'utf8');
    const c3 = collect();
    await service.ask({ id: 'u3', text: '问题' }, c3.emit);
    assert.equal(calls, 1);
    assert.equal(c3.events[0].code, 'CONFIG_INVALID');
    assert.ok(!existsSync(f.auditFile) || readFileSync(f.auditFile, 'utf8').includes('"outcome":"error"'));
  } finally {
    f.cleanup();
  }
});

test('new ask aborts and discards old events; explicit cancel emits ABORTED', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    let callNo = 0;
    let firstAborted = false;
    let secondStarted;
    const secondStartedPromise = new Promise((resolve) => { secondStarted = resolve; });
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async ({ signal, text }) => {
        callNo++;
        const mine = callNo;
        if (mine === 1) {
          return await new Promise((resolve, reject) => {
            const onAbort = () => { firstAborted = true; reject(new AppError('ABORTED', '已停止本次解答。')); };
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
          });
        }
        secondStarted();
        await new Promise((r) => setTimeout(r, 10));
        return { answer: 'second ' + text, sources: [], usage: { missing: true } };
      },
    });
    service.start();
    const c = collect();
    const p1 = service.ask({ id: 'a1', text: 'first' }, c.emit);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(callNo, 1);
    const p2 = service.ask({ id: 'a2', text: 'second' }, c.emit);
    await secondStartedPromise;
    await Promise.all([p1, p2]);
    assert.equal(firstAborted, true);
    assert.equal(callNo, 2);
    assert.deepEqual(c.events.filter((e) => e.id === 'a1').map((e) => e.type), ['status'], 'old request later events must be dropped');
    assert.ok(c.events.filter((e) => e.id === 'a2').length >= 2);
    assert.equal(c.events.at(-1).type, 'done');
    assert.ok(c.events.at(-1).answer.includes('second'));

    // 显式取消：发 ABORTED 给界面
    let thirdStarted;
    const thirdStartedPromise = new Promise((resolve) => { thirdStarted = resolve; });
    callNo = 2;
    const service2 = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async ({ signal }) => {
        thirdStarted();
        return await new Promise((resolve, reject) => {
          if (signal.aborted) reject(new AppError('ABORTED', '已停止本次解答。'));
          else signal.addEventListener('abort', () => reject(new AppError('ABORTED', '已停止本次解答。')), { once: true });
        });
      },
    });
    service2.start();
    const c3 = collect();
    const p3 = service2.ask({ id: 'c1', text: 'cancel me' }, c3.emit);
    await thirdStartedPromise;
    service2.cancel('other-id');
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(!c3.events.some((e) => e.type === 'error'));
    await service2.handleMessage({ type: 'cancel', id: 'c1' }, c3.emit);
    await p3;
    const err = c3.events.find((e) => e.type === 'error');
    assert.equal(err.code, 'ABORTED');
    assert.equal(err.id, 'c1');
    assert.equal(err.retryable, false);
  } finally {
    f.cleanup();
  }
});

test('empty text and missing harness model produce errors without channel calls', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    let calls = 0;
    const service = createService({
      ctx: makeCtx({ agentDefaultModel: { currentSelection: () => null } }),
      budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { calls++; return { answer: 'x', sources: [], usage: { missing: true } }; },
      runHarness: async () => { calls++; throw new Error('no'); },
    });
    service.start();
    const c = collect();
    await service.ask({ id: 'e1', text: ' \n ' }, c.emit);
    assert.equal(c.events[0].code, 'EMPTY_TEXT');
    assert.equal(calls, 0);

    // 缓存最近一次预检的 text 处理，但 harness 模型缺失时抛 HARNESS_SEARCH_UNAVAILABLE
    service.updateConfig(makeCfg({ defaultEngine: 'harness' }));
    // state.engine null 跟随 defaultEngine；清空 state 文件确保为默认
    const c2 = collect();
    service.setEngine('harness');
    const s2 = createService({
      ctx: makeCtx({ agentDefaultModel: { currentSelection: () => null } }),
      budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { calls++; throw new Error('no'); },
      runHarness: async () => { calls++; throw new Error('no'); },
    });
    s2.start();
    await s2.ask({ id: 'e2', text: '问题' }, c2.emit);
    assert.equal(c2.events[0].code, 'HARNESS_SEARCH_UNAVAILABLE');
    assert.equal(calls, 0);
  } finally {
    f.cleanup();
  }
});

test('state snapshot, handleMessage state updates and settings config API', async () => {
  const f = tempFiles();
  try {
    let configSavedCount = 0;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      onConfigSaved: () => { configSavedCount += 1; },
    });
    service.start();
    const c = collect();
    await service.handleMessage({ type: 'get-state' }, c.emit);
    const st = c.events[0];
    assert.equal(st.type, 'state');
    assert.deepEqual(st.state, { engine: 'official', mode: 'frame', hotkey: 'Control+Alt+S', direction: 'auto' });
    assert.equal(st.hotkeyDisplay, 'Ctrl+Alt+S');
    assert.equal(st.configSummary.defaultEngine, 'official');
    assert.equal(st.configSummary.limitEnabled, true);
    assert.equal(st.configSummary.idleTimeoutSeconds, 60);
    assert.equal(st.configSummary.idleAnimationIntervalSeconds, 5);
    assert.equal(st.configError, undefined);

    await service.handleMessage({ type: 'set-mode', mode: 'fullscreen' }, c.emit);
    assert.equal(c.events.at(-1).state.mode, 'fullscreen');
    await service.handleMessage({ type: 'save-hotkey', hotkey: 'Control+Shift+A' }, c.emit);
    assert.equal(c.events.at(-1).state.hotkey, 'Control+Shift+A');
    assert.equal(c.events.at(-1).hotkeyDisplay, 'Ctrl+Shift+A');
    await service.handleMessage({ type: 'set-engine', engine: 'harness' }, c.emit);
    assert.equal(c.events.at(-1).state.engine, 'harness');
    await service.handleMessage({ type: 'set-engine', engine: 'bogus' }, c.emit);
    assert.equal(c.events.at(-1).type, 'error');
    assert.equal(c.events.at(-1).code, 'INVALID_ENGINE');
    await service.handleMessage({ type: 'set-mode', mode: 'bogus' }, c.emit);
    assert.equal(c.events.at(-1).code, 'INVALID_MODE');
    await service.handleMessage({ type: 'save-hotkey', hotkey: '' }, c.emit);
    assert.equal(c.events.at(-1).code, 'INVALID_HOTKEY');
    await service.handleMessage({ type: 'wat' }, c.emit);
    assert.equal(c.events.at(-1).code, 'UNKNOWN_MESSAGE');
    assert.deepEqual(readState(f.stateFile), { engine: 'harness', mode: 'fullscreen', hotkey: 'Control+Shift+A', direction: 'auto' });

    const settings = service.getConfigForSettings();
    assert.equal(settings.ok, true);
    assert.equal(settings.path, f.budgetFile);
    assert.equal(settings.config.defaultEngine, 'official');
    assert.ok(settings.defaults);
    const saved = service.saveConfigForSettings({ config: makeCfg({ maxCostPerSearch: 0.25 }) });
    assert.equal(saved.ok, true);
    assert.equal(saved.config.maxCostPerSearch, 0.25);
    assert.equal(readConfig(f.budgetFile).maxCostPerSearch, 0.25);
    assert.equal(configSavedCount, 1);
    const bad = service.saveConfigForSettings({ config: { ...makeCfg(), maxCostPerSearch: -1 } });
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, 'CONFIG_INVALID');
    assert.equal(configSavedCount, 1);
    assert.equal(readConfig(f.budgetFile).maxCostPerSearch, 0.25);

    writeFileSync(f.budgetFile, '{bad json', 'utf8');
    const broken = service.getConfigForSettings();
    assert.equal(broken.ok, false);
    assert.equal(broken.error.code, 'CONFIG_INVALID');
    assert.equal(broken.defaults.maxCostPerSearch, 0.05);
    const snap = service.stateSnapshot();
    assert.equal(snap.configSummary, null);
    assert.equal(snap.configError.code, 'CONFIG_INVALID');
  } finally {
    f.cleanup();
  }
});

test('fresh state follows budget defaultEngine', () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ defaultEngine: 'harness' }), f.budgetFile);
    const service = createService({ ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile });
    service.start();
    assert.equal(service.stateSnapshot().state.engine, 'harness');
  } finally {
    f.cleanup();
  }
});

test('harness direct API config uses configured model without DSH default model or reasoning confirm', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ harness: { baseUrl: 'https://llm.example/v1', model: 'my-model', apiKeyEnv: 'MY_MODEL_KEY' } }), f.budgetFile);
    let reasoningCalls = 0;
    let officialCalls = 0;
    let harnessArgs = null;
    const ctx = makeCtx({ agentDefaultModel: { currentSelection: () => null } });
    const service = createService({
      ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { officialCalls++; throw new Error('official must not run'); },
      runHarness: async (args) => {
        harnessArgs = args;
        args.onSources([{ url: 'https://s.example/1', title: 'S' }]);
        args.onDelta('直接');
        return { answer: '直接答案', sources: [{ url: 'https://s.example/1', title: 'S' }], usage: { inputTokens: 100, outputTokens: 20, searchRequests: 1, missing: false } };
      },
      resolveReasoning: async () => { reasoningCalls++; return { effort: 'high', confirmRequired: true }; },
    });
    service.start();
    service.setEngine('harness');
    const c = collect();
    await service.ask({ id: 'd1', text: '问题' }, c.emit);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 0);
    assert.equal(harnessArgs.provider, undefined);
    assert.equal(harnessArgs.model, 'my-model');
    assert.equal(harnessArgs.reasoningEffort, undefined);
    assert.deepEqual(c.events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    const done = c.events.at(-1);
    assert.equal(done.model, 'my-model');
    assert.equal(done.answer, '直接答案');
    assert.equal(done.cost.actual, Math.round((100 * 1 + 20 * 2) / 1e6 * 1e8) / 1e8);
  } finally {
    f.cleanup();
  }
});

test('harness direct API config without a model falls back to the DSH default model', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ harness: { baseUrl: 'https://llm.example/v1', model: '', apiKeyEnv: 'MY_MODEL_KEY' } }), f.budgetFile);
    let reasoningCalls = 0;
    let harnessArgs = null;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runHarness: async (args) => {
        harnessArgs = args;
        args.onSources([{ url: 'https://s.example/1', title: 'S' }]);
        return { answer: '回退答案', sources: [{ url: 'https://s.example/1', title: 'S' }], usage: { inputTokens: 100, outputTokens: 20, searchRequests: 1, missing: false } };
      },
      resolveReasoning: async () => { reasoningCalls++; return { effort: 'high', confirmRequired: true }; },
    });
    service.start();
    service.setEngine('harness');
    const c = collect();
    await service.ask({ id: 'd2', text: '问题' }, c.emit);
    assert.equal(reasoningCalls, 0);
    assert.equal(harnessArgs.provider, 'deepseek-account');
    assert.equal(harnessArgs.model, 'deepseek-flash');
    assert.equal(harnessArgs.reasoningEffort, undefined);
    assert.equal(c.events.at(-1).type, 'done');
    assert.equal(c.events.at(-1).model, 'deepseek-flash');
  } finally {
    f.cleanup();
  }
});

test('harness model override without baseUrl keeps DSH provider and passes custom model everywhere', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ harness: { model: 'custom-model' } }), f.budgetFile);
    let reasoningArgs = null;
    let harnessArgs = null;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { throw new Error('official must not run'); },
      runHarness: async (args) => {
        harnessArgs = args;
        return { answer: '答案', sources: [{ url: 'https://s.example/1', title: 'S' }], usage: { inputTokens: 10, outputTokens: 5, searchRequests: 1, missing: false } };
      },
      resolveReasoning: async (ctx, provider, model) => {
        reasoningArgs = [provider, model];
        return { effort: 'off', confirmRequired: false };
      },
    });
    service.start();
    service.setEngine('harness');
    const c = collect();
    await service.ask({ id: 'd2', text: '问题' }, c.emit);
    assert.deepEqual(reasoningArgs, ['deepseek-account', 'custom-model']);
    assert.equal(harnessArgs.provider, 'deepseek-account');
    assert.equal(harnessArgs.model, 'custom-model');
    assert.equal(harnessArgs.reasoningEffort, 'off');
    assert.equal(c.events.at(-1).model, 'custom-model');
  } finally {
    f.cleanup();
  }
});

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x03]).toString('base64');

test('empty text with image runs official image analysis without harness and audits no image data', async () => {
  const f = tempFiles();
  try {
    const cfg = makeCfg();
    writeConfig(cfg, f.budgetFile);
    let officialCalls = 0;
    let officialArgs = null;
    let harnessCalled = false;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async (args) => {
        officialCalls += 1;
        officialArgs = args;
        return {
          answer: 'IMAGE_ANSWER_SECRET',
          sources: [{ url: 'https://a.example/1', title: 'A' }],
          usage: { inputTokens: 1200, outputTokens: 100, searchRequests: 1, missing: false },
        };
      },
      runHarness: async () => { harnessCalled = true; throw new Error('harness must not run'); },
    });
    service.start();
    const c = collect();
    await service.ask({ id: 'img1', text: '', image: { mimeType: 'image/jpeg', data: JPEG_B64 } }, c.emit);
    assert.equal(officialCalls, 1);
    assert.equal(harnessCalled, false);
    assert.equal(officialArgs.text, '');
    assert.equal(officialArgs.image.mimeType, 'image/jpeg');
    assert.equal(officialArgs.image.data, JPEG_B64);
    assert.equal(officialArgs.image.mediaTypeLabel, 'jpg');
    assert.deepEqual(c.events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    const done = c.events.at(-1);
    assert.equal(done.id, 'img1');
    assert.equal(done.inputKind, 'image');
    assert.equal(done.answer, 'IMAGE_ANSWER_SECRET');
    assert.equal(done.query, '');
    assert.equal(done.model, 'deepseek-v4-flash');
    const textEstimate = estimateCost(cfg, 'official', '问题').estimated;
    assert.ok(done.cost.estimated > textEstimate, 'image estimate should be larger than a short text question');
    assert.equal(done.cost.searchRequests, 1);
    const audit = readFileSync(f.auditFile, 'utf8');
    assert.ok(audit.includes('"inputKind":"image"'));
    assert.ok(audit.includes('"imageBytes":14'));
    assert.ok(!audit.includes(JPEG_B64));
    assert.ok(!audit.includes('IMAGE_ANSWER_SECRET'));
    assert.ok(!audit.includes('https://a.example/1'));

    // 有文字时忽略图像参数，仍按文本处理。
    const c2 = collect();
    await service.ask({ id: 'txt1', text: '文本问题', image: { mimeType: 'image/jpeg', data: JPEG_B64 } }, c2.emit);
    assert.equal(officialCalls, 2);
    assert.equal(officialArgs.text, '文本问题');
    assert.equal(officialArgs.image, null);
    assert.equal(c2.events.at(-1).inputKind, 'text');
  } finally {
    f.cleanup();
  }
});

test('empty text without image stays EMPTY_TEXT and invalid image is IMAGE_INVALID with zero calls', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    let calls = 0;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { calls += 1; throw new Error('must not call'); },
      runHarness: async () => { calls += 1; throw new Error('must not call'); },
    });
    service.start();
    const c1 = collect();
    await service.ask({ id: 'e1', text: '   ' }, c1.emit);
    assert.equal(calls, 0);
    assert.equal(c1.events.length, 1);
    assert.equal(c1.events[0].type, 'error');
    assert.equal(c1.events[0].code, 'EMPTY_TEXT');
    assert.equal(c1.events[0].retryable, false);

    const c2 = collect();
    await service.ask({ id: 'e2', text: '', image: { mimeType: 'image/png', data: 'not-base64!!' } }, c2.emit);
    assert.equal(calls, 0);
    const err = c2.events.find((e) => e.type === 'error');
    assert.equal(err.code, 'IMAGE_INVALID');
    assert.equal(err.retryable, false);
    assert.equal(err.canSwitchEngine, false);

    const c3 = collect();
    await service.ask({ id: 'e3', text: '', image: 'not-an-object' }, c3.emit);
    assert.equal(calls, 0);
    assert.equal(c3.events.find((e) => e.type === 'error').code, 'IMAGE_INVALID');
    assert.equal(existsSync(f.auditFile), true);
  } finally {
    f.cleanup();
  }
});

test('empty text with image on harness passes image and reports derived query and image cost estimate', async () => {
  const f = tempFiles();
  try {
    const cfg = makeCfg({ defaultEngine: 'harness' });
    writeConfig(cfg, f.budgetFile);
    let officialCalls = 0;
    let harnessArgs = null;
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { officialCalls += 1; throw new Error('official must not run'); },
      runHarness: async (args) => {
        harnessArgs = args;
        args.onSources([{ url: 'https://s.example/1', title: 'S' }]);
        args.onDelta('图像分析答案');
        return {
          answer: '图像分析答案',
          sources: [{ url: 'https://s.example/1', title: 'S' }],
          query: '黑猫 跑步 表情包',
          usage: { inputTokens: 900, outputTokens: 80, searchRequests: 1, missing: false },
        };
      },
      resolveReasoning: async () => ({ effort: 'off', confirmRequired: false }),
    });
    service.start();
    const c = collect();
    await service.ask({ id: 'himg', text: '', image: { mimeType: 'image/jpeg', data: JPEG_B64 } }, c.emit);
    assert.equal(officialCalls, 0);
    assert.equal(harnessArgs.text, '');
    assert.equal(harnessArgs.query, '');
    assert.equal(harnessArgs.image.data, JPEG_B64);
    const done = c.events.at(-1);
    assert.equal(done.type, 'done');
    assert.equal(done.inputKind, 'image');
    assert.equal(done.query, '黑猫 跑步 表情包');
    assert.equal(done.answer, '图像分析答案');
    assert.ok(done.cost.estimated > estimateCost(cfg, 'harness', '问题').estimated);
    const audit = readFileSync(f.auditFile, 'utf8');
    assert.ok(audit.includes('"inputKind":"image"'));
    assert.ok(!audit.includes(JPEG_B64));
    assert.ok(!audit.includes('黑猫 跑步 表情包'));
  } finally {
    f.cleanup();
  }
});

test('direction text ignores attached image; direction image requires and sends only the screenshot', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    const calls = [];
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async (args) => {
        calls.push(args);
        return { answer: 'ok', sources: [{ url: 'https://a.example/1', title: 'A' }], usage: { inputTokens: 10, outputTokens: 5, searchRequests: 1, missing: false } };
      },
      runHarness: async () => { throw new Error('harness must not run'); },
    });
    service.start();

    const c1 = collect();
    await service.ask({ id: 'd-text', text: '视频', image: { mimeType: 'image/jpeg', data: JPEG_B64 }, direction: 'text' }, c1.emit);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].text, '视频');
    assert.equal(calls[0].image, null);
    assert.equal(c1.events.at(-1).inputKind, 'text');
    assert.equal(c1.events.at(-1).direction, 'text');

    const c2 = collect();
    await service.ask({ id: 'd-image', text: '视频 文字很多也忽略', image: { mimeType: 'image/jpeg', data: JPEG_B64 }, direction: 'image' }, c2.emit);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].text, '');
    assert.equal(calls[1].image.data, JPEG_B64);
    assert.equal(c2.events.at(-1).inputKind, 'image');
    assert.equal(c2.events.at(-1).direction, 'image');

    const c3 = collect();
    await service.ask({ id: 'd-image-missing', text: '视频', direction: 'image' }, c3.emit);
    assert.equal(calls.length, 2);
    assert.equal(c3.events[0].type, 'error');
    assert.equal(c3.events[0].code, 'IMAGE_MISSING');
    assert.equal(c3.events[0].retryable, false);
    assert.equal(c3.events[0].canSwitchEngine, false);
  } finally {
    f.cleanup();
  }
});

test('direction auto picks image for short meaningless OCR text and text for meaningful or long text', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    const calls = [];
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async (args) => {
        calls.push(args);
        return { answer: 'ok', sources: [{ url: 'https://a.example/1', title: 'A' }], usage: { inputTokens: 10, outputTokens: 5, searchRequests: 1, missing: false } };
      },
      runHarness: async () => { throw new Error('harness must not run'); },
    });
    service.start();
    const img = { mimeType: 'image/jpeg', data: JPEG_B64 };

    await service.ask({ id: 'a1', text: '口十', image: img, direction: 'auto' }, collect().emit);
    assert.equal(calls.at(-1).image.data, JPEG_B64);
    assert.equal(calls.at(-1).text, '');

    await service.ask({ id: 'a2', text: '如何下载安装这个软件并登录账号？', image: img, direction: 'auto' }, collect().emit);
    assert.equal(calls.at(-1).image, null);
    assert.equal(calls.at(-1).text, '如何下载安装这个软件并登录账号？');

    await service.ask({ id: 'a3', text: '错误', image: img, direction: 'auto' }, collect().emit);
    assert.equal(calls.at(-1).image, null);
    assert.equal(calls.at(-1).text, '错误');

    // 综合模式下字少无意义但没有截图：仍保留文字，不误报 IMAGE_MISSING。
    const c4 = collect();
    await service.ask({ id: 'a4', text: '口十', direction: 'auto' }, c4.emit);
    assert.equal(calls.at(-1).image, null);
    assert.equal(calls.at(-1).text, '口十');
    assert.equal(c4.events.at(-1).type, 'done');
  } finally {
    f.cleanup();
  }
});

test('setDirection validates, persists and is included in state snapshot and state messages', () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    const service = createService({
      ctx: makeCtx(), budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { throw new Error('must not call'); },
      runHarness: async () => { throw new Error('must not call'); },
    });
    service.start();
    assert.equal(service.stateSnapshot().state.direction, 'auto');
    const events = [];
    service.handleMessage({ type: 'set-direction', direction: 'image' }, (e) => events.push(e));
    assert.equal(events[0].state.direction, 'image');
    assert.equal(readState(f.stateFile).direction, 'image');
    service.handleMessage({ type: 'set-direction', direction: 'text' }, (e) => events.push(e));
    assert.equal(readState(f.stateFile).direction, 'text');
    assert.throws(() => service.setDirection('bogus'), (e) => e.code === 'INVALID_DIRECTION');
    service.handleMessage({ type: 'set-direction', direction: 'bogus' }, (e) => events.push(e));
    assert.equal(events.at(-1).type, 'error');
    assert.equal(readState(f.stateFile).direction, 'text');
  } finally {
    f.cleanup();
  }
});
