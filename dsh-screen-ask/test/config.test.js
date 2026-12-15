import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, validateConfig, assertPrices, estimateTokens, estimateCost, actualCost, preflight, formatMoney } from '../src/config.js';

function priced(engine = 'official') {
  const cfg = defaultConfig();
  cfg.currency = 'USD';
  cfg.maxCostPerSearch = 1;
  cfg.official.inputPricePerMillion = 1;
  cfg.official.outputPricePerMillion = 2;
  cfg.harness.inputPricePerMillion = 1;
  cfg.harness.outputPricePerMillion = 2;
  return cfg;
}

test('default config is valid and prices default to null', () => {
  const cfg = validateConfig(defaultConfig());
  assert.equal(cfg.defaultEngine, 'official');
  assert.equal(cfg.limitEnabled, true);
  assert.equal(cfg.maxCostPerSearch, 0.05);
  assert.equal(cfg.official.inputPricePerMillion, null);
  assert.equal(cfg.official.model, 'deepseek-v4-flash');
  assert.equal(cfg.official.baseUrl, '');
  assert.equal(cfg.official.apiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.equal(cfg.harness.baseUrl, '');
  assert.equal(cfg.harness.model, '');
  assert.equal(cfg.harness.apiKeyEnv, 'DEEPSEEK_API_KEY');
  assert.equal(cfg.harness.searchReserveTokens, 0);
  assert.equal(cfg.harness.searchCostPerSearch, 0);
  assert.equal(cfg.idleTimeoutSeconds, 60);
  assert.equal(cfg.idleAnimationIntervalSeconds, 5);
});

test('validation rejects malformed fields', () => {
  const base = defaultConfig();
  assert.throws(() => validateConfig({ ...base, defaultEngine: 'other' }), /defaultEngine/);
  assert.throws(() => validateConfig({ ...base, limitEnabled: 'yes' }), /limitEnabled/);
  assert.throws(() => validateConfig({ ...base, currency: '' }), /currency/);
  assert.throws(() => validateConfig({ ...base, maxCostPerSearch: 0 }), /maxCostPerSearch/);
  assert.throws(() => validateConfig({ ...base, maxOcrChars: 0 }), /maxOcrChars/);
  assert.throws(() => validateConfig({ ...base, maxAnswerTokens: 1.5 }), /maxAnswerTokens/);
  assert.throws(() => validateConfig({ ...base, maxSources: 21 }), /maxSources/);
  assert.throws(() => validateConfig({ ...base, idleTimeoutSeconds: -1 }), /idleTimeoutSeconds/);
  assert.throws(() => validateConfig({ ...base, idleTimeoutSeconds: 86401 }), /idleTimeoutSeconds/);
  assert.throws(() => validateConfig({ ...base, idleTimeoutSeconds: 1.5 }), /idleTimeoutSeconds/);
  assert.equal(validateConfig({ ...base, idleTimeoutSeconds: 0 }).idleTimeoutSeconds, 0);
  assert.equal(validateConfig({ ...base, idleTimeoutSeconds: 120 }).idleTimeoutSeconds, 120);
  assert.throws(() => validateConfig({ ...base, idleAnimationIntervalSeconds: 0 }), /idleAnimationIntervalSeconds/);
  assert.throws(() => validateConfig({ ...base, idleAnimationIntervalSeconds: 3601 }), /idleAnimationIntervalSeconds/);
  assert.throws(() => validateConfig({ ...base, idleAnimationIntervalSeconds: 1.5 }), /idleAnimationIntervalSeconds/);
  assert.equal(validateConfig({ ...base, idleAnimationIntervalSeconds: 1 }).idleAnimationIntervalSeconds, 1);
  assert.equal(validateConfig({ ...base, idleAnimationIntervalSeconds: 120 }).idleAnimationIntervalSeconds, 120);
  assert.throws(() => validateConfig({ ...base, official: { ...base.official, inputPricePerMillion: -1 } }), /inputPricePerMillion/);
  assert.throws(() => validateConfig({ ...base, official: { ...base.official, baseUrl: 'ftp://x' } }), /baseUrl/);
  assert.throws(() => validateConfig({ ...base, official: { ...base.official, apiKeyEnv: '1BAD-NAME' } }), /apiKeyEnv/);
  assert.throws(() => validateConfig({ ...base, harness: { ...base.harness, baseUrl: 'ftp://x', model: 'm' } }), /harness.baseUrl/);
  const prefixed = validateConfig({ ...base, official: { ...base.official, baseUrl: 'api.example/v1' }, harness: { ...base.harness, baseUrl: 'api.example/v2', model: '' } });
  assert.equal(prefixed.official.baseUrl, 'https://api.example/v1');
  assert.equal(prefixed.harness.baseUrl, 'https://api.example/v2');
  assert.equal(prefixed.harness.model, '');
  assert.throws(() => validateConfig({ ...base, harness: { ...base.harness, apiKeyEnv: '' } }), /harness.apiKeyEnv/);
  assert.throws(() => validateConfig({ ...base, harness: { ...base.harness, searchReserveTokens: -1 } }), /harness.searchReserveTokens/);
  assert.throws(() => validateConfig({ ...base, harness: { ...base.harness, searchCostPerSearch: -0.1 } }), /searchCostPerSearch/);
  assert.throws(() => validateConfig(null), /根节点/);
});

test('assertPrices refuses missing price per selected engine', () => {
  const cfg = defaultConfig();
  assert.throws(() => assertPrices(cfg, 'official'), (e) => e.code === 'PRICE_MISSING' && e.detail.missing.length === 2);
  cfg.official.inputPricePerMillion = 1;
  cfg.official.outputPricePerMillion = 2;
  assert.doesNotThrow(() => assertPrices(cfg, 'official'));
  assert.throws(() => assertPrices(cfg, 'harness'), (e) => e.code === 'PRICE_MISSING' && e.detail.engine === 'harness');
});

test('estimateTokens counts CJK and ASCII conservatively', () => {
  const n = estimateTokens('你好');
  assert.ok(n >= 34 && n <= 40, 'two CJK chars plus margin, got ' + n);
  assert.ok(estimateTokens('hello world') < n + 20);
});

test('official estimate reserves prompt + search reserve tokens, output at maxAnswerTokens', () => {
  const cfg = priced();
  cfg.maxAnswerTokens = 600;
  cfg.official.searchReserveTokens = 4000;
  cfg.official.extraFeePerSearch = 0.001;
  const est = estimateCost(cfg, 'official', 'hello');
  const expected = Math.round((0.001 + ((est.estimatedPromptTokens + 4000) * 1 + 600 * 2) / 1e6) * 1e8) / 1e8;
  assert.equal(est.estimated, expected);
  assert.equal(est.estimatedOutputTokens, 600);
  assert.equal(est.searchReserveTokens, 4000);
});

test('harness estimate includes fixed search cost and reserved source context', () => {
  const cfg = priced();
  cfg.harness.searchCostPerSearch = 0.002;
  cfg.harness.searchReserveTokens = 1000;
  const est = estimateCost(cfg, 'harness', '问题');
  assert.ok(est.estimated >= 0.002);
  assert.equal(est.searchReserveTokens, 1000);
  assert.equal(est.estimatedPromptTokens + 1000, est.billableInputTokens);
  const expected = Math.round((0.002 + ((est.estimatedPromptTokens + 1000) * 1 + cfg.maxAnswerTokens * 2) / 1e6) * 1e8) / 1e8;
  assert.equal(est.estimated, expected);
});

test('preflight allows exact boundary, rejects above and skips limit when disabled', () => {
  const cfg = priced();
  const est = estimateCost(cfg, 'official', 'hello');
  cfg.maxCostPerSearch = est.estimated;
  assert.equal(preflight(cfg, 'official', 'hello').estimated, est.estimated);
  cfg.maxCostPerSearch = est.estimated - 0.00000001;
  assert.throws(() => preflight(cfg, 'official', 'hello'), (e) => e.code === 'BUDGET_EXCEEDED' && e.detail.estimated === est.estimated && e.detail.limit === cfg.maxCostPerSearch);
  cfg.limitEnabled = false;
  const p = preflight(cfg, 'official', 'hello');
  assert.equal(p.limit, null);
});

test('actualCost computes from normalized usage and reports missing usage/prices', () => {
  const cfg = priced();
  cfg.official.extraFeePerSearch = 0.001;
  assert.deepEqual(actualCost(cfg, 'official', { inputTokens: 1000000, outputTokens: 500000 }), { actual: 2.001, currency: 'USD', missing: false });
  assert.deepEqual(actualCost(cfg, 'official', { missing: true }), { actual: null, currency: 'USD', missing: true });
  const noPrice = defaultConfig();
  assert.equal(actualCost(noPrice, 'official', { inputTokens: 1, outputTokens: 1 }).missing, true);
  cfg.harness.searchCostPerSearch = 0.004;
  assert.equal(actualCost(cfg, 'harness', { inputTokens: 0, outputTokens: 0 }).actual, 0.004);
});

test('formatMoney handles null/zero/rounding', () => {
  assert.equal(formatMoney(null), '未知');
  assert.equal(formatMoney(0), '0');
  assert.equal(formatMoney(0.05), '0.05');
  assert.ok(formatMoney(0.0000001).includes('e-'));
});

test('image cost estimate adds screenshot tokens and image-analysis output tokens', () => {
  const cfg = priced();
  cfg.maxAnswerTokens = 600;
  cfg.official.searchReserveTokens = 4000;
  cfg.harness.searchReserveTokens = 1000;
  cfg.harness.searchCostPerSearch = 0.002;

  const textOfficial = estimateCost(cfg, 'official', '屏幕文字');
  const imgOfficial = estimateCost(cfg, 'official', '', { image: true });
  assert.equal(imgOfficial.image, true);
  assert.equal(imgOfficial.estimatedOutputTokens, 600);
  assert.ok(imgOfficial.estimatedPromptTokens >= 1024);
  assert.ok(imgOfficial.estimated > textOfficial.estimated);
  const expectedOfficial = Math.round((((imgOfficial.estimatedPromptTokens + 4000) * 1 + 600 * 2) / 1e6) * 1e8) / 1e8;
  assert.equal(imgOfficial.estimated, expectedOfficial);

  const textHarness = estimateCost(cfg, 'harness', '问题');
  const imgHarness = estimateCost(cfg, 'harness', '', { image: true });
  assert.equal(imgHarness.image, true);
  assert.equal(imgHarness.estimatedOutputTokens, 600 + 320);
  assert.equal(imgHarness.estimatedOutputTokens, textHarness.estimatedOutputTokens + 320);
  assert.ok(imgHarness.estimatedPromptTokens > textHarness.estimatedPromptTokens + 1024);
  const expectedHarness = Math.round((0.002 + ((imgHarness.estimatedPromptTokens + 1000) * 1 + 920 * 2) / 1e6) * 1e8) / 1e8;
  assert.equal(imgHarness.estimated, expectedHarness);

  const imgPreflight = preflight(cfg, 'official', '', { image: true });
  assert.equal(imgPreflight.estimated, imgOfficial.estimated);
  cfg.maxCostPerSearch = imgOfficial.estimated - 0.00000001;
  assert.throws(() => preflight(cfg, 'official', '', { image: true }), (e) => e.code === 'BUDGET_EXCEEDED');
});

// ---------------------------------------------------------------------------
// v0.2.0：自定义搜索渠道与 v1 → v2 配置归一
// ---------------------------------------------------------------------------

function customChannel(overrides = {}) {
  return {
    id: 'custom-myb',
    name: '我的渠道',
    protocol: 'anthropic',
    enabled: true,
    baseUrl: 'https://custom.example/v1',
    model: 'custom-model',
    apiKeyEnv: 'MY_CUSTOM_KEY',
    inputPricePerMillion: 1,
    outputPricePerMillion: 2,
    searchReserveTokens: 4000,
    searchCostPerSearch: 0,
    maxUses: 3,
    timeoutMs: 60000,
    ...overrides,
  };
}

function withCustom(cfg, channels) {
  return { ...cfg, customChannels: channels };
}

test('v1 config normalizes to v2, keeps legacy fields and ignores unknown fields', () => {
  const v1 = {
    version: 1,
    defaultEngine: 'official',
    limitEnabled: true,
    currency: 'CNY',
    maxCostPerSearch: 0.5,
    maxOcrChars: 1200,
    maxAnswerTokens: 800,
    maxSources: 5,
    sourceSnippetChars: 400,
    idleTimeoutSeconds: 30,
    idleAnimationIntervalSeconds: 7,
    official: {
      baseUrl: 'https://api.example/anthropic/v1', model: 'm-official', apiKeyEnv: 'DEEPSEEK_API_KEY',
      inputPricePerMillion: 2, outputPricePerMillion: 4, maxUses: 4, searchReserveTokens: 3000, extraFeePerSearch: 0.01,
      legacyOfficialField: 'ignored',
    },
    harness: {
      baseUrl: 'https://llm.example/v1', model: 'm-harness', apiKeyEnv: 'HARNESS_KEY',
      inputPricePerMillion: 1, outputPricePerMillion: 3, searchReserveTokens: 500, searchCostPerSearch: 0.002,
      legacyHarnessField: 'ignored',
    },
    legacyTopLevel: 'ignored',
  };
  const cfg = validateConfig(v1);
  assert.equal(cfg.version, 2);
  assert.equal(cfg.defaultEngine, 'official');
  assert.equal(cfg.currency, 'CNY');
  assert.equal(cfg.maxCostPerSearch, 0.5);
  assert.equal(cfg.maxOcrChars, 1200);
  assert.equal(cfg.maxSources, 5);
  assert.equal(cfg.official.model, 'm-official');
  assert.equal(cfg.official.maxUses, 4);
  assert.equal(cfg.harness.searchReserveTokens, 500);
  assert.equal(cfg.harness.searchCostPerSearch, 0.002);
  assert.deepEqual(cfg.customChannels, []);
  assert.equal('legacyTopLevel' in cfg, false);
  assert.equal('legacyOfficialField' in cfg.official, false);
  assert.equal('legacyHarnessField' in cfg.harness, false);

  const noVersion = { ...v1 };
  delete noVersion.version;
  assert.equal(validateConfig(noVersion).version, 2);
  assert.throws(() => validateConfig({ ...v1, version: 3 }), /version/);
  assert.throws(() => validateConfig({ ...v1, version: '2' }), /version/);
});

test('customChannels defaults and explicit fields are normalized; unknown fields dropped', () => {
  const base = defaultConfig();
  assert.deepEqual(validateConfig(base).customChannels, []);

  const minimalOpenAi = {
    id: 'custom-min', name: '  最小渠道  ', protocol: 'openai', baseUrl: 'https://oa.example/v1', model: '  oa-model  ',
    inputPricePerMillion: 0, outputPricePerMillion: 0,
  };
  const minimalAnthropic = { ...minimalOpenAi, id: 'custom-anth', name: '官网兼容', protocol: 'anthropic' };
  const cfg = validateConfig({
    ...base,
    customChannels: [
      { ...minimalOpenAi, unknownField: 'ignored', apiKeyEnv: '' },
      minimalAnthropic,
      customChannel({ id: 'custom-disabled', name: '停用渠道', enabled: false, baseUrl: 'api.custom.example/v1', apiKeyEnv: '  OA_KEY  ', model: ' m ', timeoutMs: 1000, maxUses: 1, searchReserveTokens: 0, searchCostPerSearch: 0.5, inputPricePerMillion: 0, outputPricePerMillion: 0 }),
    ],
  });
  assert.equal(cfg.customChannels.length, 3);
  const [openai, anthropic, disabled] = cfg.customChannels;
  assert.deepEqual(openai, {
    id: 'custom-min', name: '最小渠道', protocol: 'openai', enabled: true, baseUrl: 'https://oa.example/v1', model: 'oa-model',
    apiKeyEnv: '', inputPricePerMillion: 0, outputPricePerMillion: 0, searchReserveTokens: 0, searchCostPerSearch: 0, maxUses: 3, timeoutMs: 60000,
  });
  assert.equal('unknownField' in openai, false);
  assert.equal(anthropic.searchReserveTokens, 4000);
  assert.equal(anthropic.enabled, true);
  assert.equal(anthropic.apiKeyEnv, '');
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.baseUrl, 'https://api.custom.example/v1');
  assert.equal(disabled.apiKeyEnv, 'OA_KEY');
  assert.equal(disabled.model, 'm');
  assert.equal(disabled.timeoutMs, 1000);
  assert.equal(disabled.maxUses, 1);
  assert.equal(disabled.searchReserveTokens, 0);
  assert.equal(disabled.searchCostPerSearch, 0.5);
  // 边界值：40 字符名称、200 字符模型、reserve 上限、timeout 上限、maxUses 上限均允许。
  const boundary = validateConfig({
    ...base,
    customChannels: [customChannel({
      name: '名'.repeat(40), model: 'm'.repeat(200), searchReserveTokens: 200000, timeoutMs: 120000, maxUses: 20, apiKeyEnv: '_A1_b',
    })],
  });
  assert.equal(Array.from(boundary.customChannels[0].name).length, 40);
  assert.equal(boundary.customChannels[0].model.length, 200);
  assert.equal(boundary.customChannels[0].searchReserveTokens, 200000);
  assert.equal(boundary.customChannels[0].timeoutMs, 120000);
  assert.equal(boundary.customChannels[0].maxUses, 20);
  assert.equal(boundary.customChannels[0].apiKeyEnv, '_A1_b');

  // 20 个渠道允许，21 个拒绝。
  const many = Array.from({ length: 20 }, (_, i) => customChannel({ id: 'custom-' + i + 'x', name: '渠道 ' + i, baseUrl: 'https://c' + i + '.example/v1' }));
  assert.equal(validateConfig(withCustom(base, many)).customChannels.length, 20);
  const tooMany = [...many, customChannel({ id: 'custom-20x', name: '渠道 20', baseUrl: 'https://c20.example/v1' })];
  assert.throws(() => validateConfig(withCustom(base, tooMany)), /customChannels 最多 20 个/);
  assert.throws(() => validateConfig({ ...base, customChannels: {} }), /customChannels 必须是数组/);
  assert.throws(() => validateConfig({ ...base, customChannels: ['x'] }), /customChannels\[0\] 必须是对象/);
});

test('customChannels validation rejects malformed channels with field-specific errors', () => {
  const base = defaultConfig();
  const badWith = (overrides, pattern, index = 0) => assert.throws(
    () => validateConfig(withCustom(base, [customChannel(overrides)])),
    (e) => e.code === 'CONFIG_INVALID' && pattern.test(e.message),
    'expected ' + pattern + ' for ' + JSON.stringify(overrides),
  );
  // id
  badWith({ id: 'ab' }, /customChannels\[0\]\.id/);
  badWith({ id: 'Abc' }, /customChannels\[0\]\.id/);
  badWith({ id: 'custom_underscore' }, /customChannels\[0\]\.id/);
  badWith({ id: 'a'.repeat(33) }, /customChannels\[0\]\.id/);
  badWith({ id: ' custom-myb ' }, /customChannels\[0\]\.id/);
  badWith({ id: 'custom myb' }, /customChannels\[0\]\.id/);
  badWith({ id: 'official' }, /保留值/);
  badWith({ id: 'harness' }, /保留值/);
  badWith({ id: 123 }, /customChannels\[0\]\.id/);
  assert.throws(
    () => validateConfig(withCustom(base, [customChannel(), customChannel({ name: '另一个' })])),
    /customChannels\[1\]\.id 与已有渠道重复/,
  );
  // name
  badWith({ name: '   ' }, /customChannels\[0\]\.name 不能为空/);
  badWith({ name: '名'.repeat(41) }, /customChannels\[0\]\.name 不能超过 40 个字符/);
  badWith({ name: 'DeepSeek 官网' }, /customChannels\[0\]\.name 与已有渠道重复/);
  badWith({ name: 'DeepSeek Harness' }, /customChannels\[0\]\.name 与已有渠道重复/);
  assert.throws(
    () => validateConfig(withCustom(base, [customChannel(), customChannel({ id: 'custom-2x' })])),
    /customChannels\[1\]\.name 与已有渠道重复/,
  );
  // protocol / enabled
  badWith({ protocol: 'gemini' }, /customChannels\[0\]\.protocol 只能是 anthropic 或 openai/);
  badWith({ protocol: undefined }, /customChannels\[0\]\.protocol/);
  badWith({ enabled: 'yes' }, /customChannels\[0\]\.enabled 必须是布尔值/);
  // baseUrl
  badWith({ baseUrl: '' }, /customChannels\[0\]\.baseUrl 不能为空/);
  badWith({ baseUrl: '   ' }, /customChannels\[0\]\.baseUrl 不能为空/);
  badWith({ baseUrl: 123 }, /customChannels\[0\]\.baseUrl 必须是字符串/);
  badWith({ baseUrl: 'ftp://custom.example/v1' }, /customChannels\[0\]\.baseUrl 必须是 http\(s\) URL/);
  badWith({ baseUrl: 'https://user:pass@custom.example/v1' }, /customChannels\[0\]\.baseUrl 不能包含用户名或密码/);
  badWith({ baseUrl: 'https://custom.example/v1?key=1' }, /customChannels\[0\]\.baseUrl 不能包含查询参数/);
  badWith({ baseUrl: 'https://custom.example/v1#frag' }, /customChannels\[0\]\.baseUrl 不能包含片段/);
  badWith({ baseUrl: 'https://custom.example/v1?' }, /customChannels\[0\]\.baseUrl 不能包含查询参数/);
  badWith({ baseUrl: 'https://custom.example/v1#' }, /customChannels\[0\]\.baseUrl 不能包含片段/);
  // model
  badWith({ model: '' }, /customChannels\[0\]\.model 不能为空/);
  badWith({ model: '   ' }, /customChannels\[0\]\.model 不能为空/);
  badWith({ model: 'm'.repeat(201) }, /customChannels\[0\]\.model 不能超过 200 个字符/);
  // apiKeyEnv
  badWith({ apiKeyEnv: '1BAD' }, /customChannels\[0\]\.apiKeyEnv 必须是合法的环境变量名/);
  badWith({ apiKeyEnv: 'sk-abc123' }, /customChannels\[0\]\.apiKeyEnv 必须是合法的环境变量名/);
  badWith({ apiKeyEnv: 'bad-name' }, /customChannels\[0\]\.apiKeyEnv/);
  badWith({ apiKeyEnv: 42 }, /customChannels\[0\]\.apiKeyEnv 必须是字符串/);
  // prices（必填）
  badWith({ inputPricePerMillion: null }, /customChannels\[0\]\.inputPricePerMillion 必须是 >= 0 的数字（必填/);
  badWith({ inputPricePerMillion: undefined }, /customChannels\[0\]\.inputPricePerMillion/);
  badWith({ inputPricePerMillion: -1 }, /customChannels\[0\]\.inputPricePerMillion/);
  badWith({ inputPricePerMillion: '1' }, /customChannels\[0\]\.inputPricePerMillion/);
  badWith({ outputPricePerMillion: null }, /customChannels\[0\]\.outputPricePerMillion 必须是 >= 0 的数字（必填/);
  badWith({ outputPricePerMillion: -0.01 }, /customChannels\[0\]\.outputPricePerMillion/);
  // searchReserveTokens / searchCostPerSearch / maxUses / timeoutMs
  badWith({ searchReserveTokens: -1 }, /customChannels\[0\]\.searchReserveTokens 必须是 0-200000 的整数/);
  badWith({ searchReserveTokens: 200001 }, /customChannels\[0\]\.searchReserveTokens/);
  badWith({ searchReserveTokens: 1.5 }, /customChannels\[0\]\.searchReserveTokens/);
  badWith({ searchCostPerSearch: -0.1 }, /customChannels\[0\]\.searchCostPerSearch 必须是 >= 0 的数字/);
  badWith({ searchCostPerSearch: '0' }, /customChannels\[0\]\.searchCostPerSearch/);
  badWith({ maxUses: 0 }, /customChannels\[0\]\.maxUses 必须是 1-20 的整数/);
  badWith({ maxUses: 21 }, /customChannels\[0\]\.maxUses/);
  badWith({ maxUses: 2.5 }, /customChannels\[0\]\.maxUses/);
  badWith({ timeoutMs: 999 }, /customChannels\[0\]\.timeoutMs 必须是 1000-120000 的整数/);
  badWith({ timeoutMs: 120001 }, /customChannels\[0\]\.timeoutMs/);
  badWith({ timeoutMs: 5000.5 }, /customChannels\[0\]\.timeoutMs/);
});

test('defaultEngine accepts enabled custom channels and rejects disabled or unknown ones', () => {
  const base = defaultConfig();
  const cfg = validateConfig({ ...base, defaultEngine: 'custom-myb', customChannels: [customChannel()] });
  assert.equal(cfg.defaultEngine, 'custom-myb');
  assert.throws(
    () => validateConfig({ ...base, defaultEngine: 'custom-myb', customChannels: [customChannel({ enabled: false })] }),
    (e) => e.code === 'CONFIG_INVALID' && /defaultEngine/.test(e.message),
  );
  assert.throws(
    () => validateConfig({ ...base, defaultEngine: 'custom-missing', customChannels: [customChannel()] }),
    /defaultEngine/,
  );
  // 默认渠道是内置时，停用的自定义渠道不影响配置合法性。
  assert.equal(validateConfig({ ...base, defaultEngine: 'official', customChannels: [customChannel({ enabled: false })] }).defaultEngine, 'official');
});

test('custom channel cost follows protocol family: anthropic like official, openai like harness', () => {
  const cfg = priced();
  cfg.official.extraFeePerSearch = 0;
  cfg.official.searchReserveTokens = 4000;
  cfg.harness.searchReserveTokens = 0;
  cfg.harness.searchCostPerSearch = 0;
  cfg.customChannels = [
    customChannel({ id: 'custom-anth', name: 'Anthropic 兼容', protocol: 'anthropic', inputPricePerMillion: 1, outputPricePerMillion: 2, searchReserveTokens: 4000, searchCostPerSearch: 0 }),
    customChannel({ id: 'custom-oa', name: 'OpenAI 兼容', protocol: 'openai', inputPricePerMillion: 1, outputPricePerMillion: 2, searchReserveTokens: 0, searchCostPerSearch: 0, maxUses: 0 }),
  ];
  // anthropic 自定义渠道与 official 同口径（含图像）。
  assert.deepEqual(estimateCost(cfg, 'custom-anth', '屏幕文字'), estimateCost(cfg, 'official', '屏幕文字'));
  assert.deepEqual(estimateCost(cfg, 'custom-anth', '', { image: true }), { ...estimateCost(cfg, 'official', '', { image: true }), image: true });
  // openai 自定义渠道与 harness 同口径（含图像：多 320 输出 token）。
  assert.deepEqual(estimateCost(cfg, 'custom-oa', '问题'), estimateCost(cfg, 'harness', '问题'));
  assert.deepEqual(estimateCost(cfg, 'custom-oa', '', { image: true }), estimateCost(cfg, 'harness', '', { image: true }));
  assert.equal(estimateCost(cfg, 'custom-oa', '', { image: true }).estimatedOutputTokens, cfg.maxAnswerTokens + 320);
  // 自定义 reserve / fee / 单价独立生效。
  cfg.customChannels[0].searchReserveTokens = 1000;
  cfg.customChannels[0].searchCostPerSearch = 0.25;
  cfg.customChannels[0].inputPricePerMillion = 10;
  cfg.customChannels[0].outputPricePerMillion = 20;
  const est = estimateCost(cfg, 'custom-anth', 'hi');
  const expected = Math.round((0.25 + ((est.estimatedPromptTokens + 1000) * 10 + cfg.maxAnswerTokens * 20) / 1e6) * 1e8) / 1e8;
  assert.equal(est.searchReserveTokens, 1000);
  assert.equal(est.estimated, expected);
});

test('custom channel assertPrices/actualCost/preflight use the channel budget', () => {
  const cfg = priced();
  cfg.customChannels = [
    customChannel({ id: 'custom-priced', name: '已定价', searchCostPerSearch: 0.003 }),
    customChannel({ id: 'custom-noprice', name: '未定价', inputPricePerMillion: null, outputPricePerMillion: null }),
  ];
  assert.doesNotThrow(() => assertPrices(cfg, 'custom-priced'));
  assert.throws(
    () => assertPrices(cfg, 'custom-noprice'),
    (e) => e.code === 'PRICE_MISSING' && e.detail.engine === 'custom-noprice' && e.detail.missing.length === 2 && e.detail.missing[0] === 'custom-noprice.inputPricePerMillion',
  );
  assert.throws(() => assertPrices(cfg, 'custom-unknown'), (e) => e.code === 'CONFIG_INVALID' && /未知的搜索渠道/.test(e.message));

  cfg.customChannels[0].searchCostPerSearch = 0.003;
  assert.deepEqual(actualCost(cfg, 'custom-priced', { inputTokens: 1000000, outputTokens: 500000 }), { actual: 2.003, currency: 'USD', missing: false });
  assert.deepEqual(actualCost(cfg, 'custom-priced', { missing: true }), { actual: null, currency: 'USD', missing: true });
  assert.deepEqual(actualCost(cfg, 'custom-noprice', { inputTokens: 1, outputTokens: 1 }), { actual: null, currency: 'USD', missing: true });
  assert.deepEqual(actualCost(cfg, 'custom-unknown', { inputTokens: 1, outputTokens: 1 }), { actual: null, currency: 'USD', missing: true });

  const est = estimateCost(cfg, 'custom-priced', 'hello');
  cfg.maxCostPerSearch = est.estimated;
  assert.equal(preflight(cfg, 'custom-priced', 'hello').estimated, est.estimated);
  cfg.maxCostPerSearch = est.estimated - 0.00000001;
  assert.throws(
    () => preflight(cfg, 'custom-priced', 'hello'),
    (e) => e.code === 'BUDGET_EXCEEDED' && e.detail.engine === 'custom-priced' && e.detail.limit === cfg.maxCostPerSearch,
  );
});

test('config files: v1 file reads as v2, and save writes version 2 with customChannels', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { writeConfig, readConfig } = await import('../src/config.js');
  const dir = mkdtempSync(join(tmpdir(), 'screen-ask-config-'));
  try {
    const file = join(dir, 'budget.json');
    const v1 = {
      version: 1,
      defaultEngine: 'official',
      limitEnabled: true,
      currency: 'USD',
      maxCostPerSearch: 0.05,
      official: { model: 'deepseek-v4-flash', baseUrl: '', apiKeyEnv: 'DEEPSEEK_API_KEY', inputPricePerMillion: 1, outputPricePerMillion: 2, maxUses: 3, searchReserveTokens: 4000, extraFeePerSearch: 0 },
      harness: { model: '', baseUrl: '', apiKeyEnv: 'DEEPSEEK_API_KEY', inputPricePerMillion: null, outputPricePerMillion: null, searchReserveTokens: 0, searchCostPerSearch: 0 },
    };
    writeFileSync(file, JSON.stringify(v1, null, 2), 'utf8');
    const read = readConfig(file);
    assert.equal(read.version, 2);
    assert.deepEqual(read.customChannels, []);
    assert.equal(read.official.inputPricePerMillion, 1);
    assert.equal(read.maxOcrChars, 1500);
    const rewritten = writeConfig(read, file);
    assert.equal(rewritten.version, 2);
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(onDisk.version, 2);
    assert.deepEqual(onDisk.customChannels, []);

    // 写入含自定义渠道的配置后，读回保持。
    const withCustomCfg = withCustom(read, [customChannel({ id: 'custom-file', name: '文件渠道', baseUrl: 'https://file.example/v1', protocol: 'openai', searchReserveTokens: undefined })]);
    withCustomCfg.defaultEngine = 'custom-file';
    writeConfig(withCustomCfg, file);
    const loaded = readConfig(file);
    assert.equal(loaded.version, 2);
    assert.equal(loaded.defaultEngine, 'custom-file');
    assert.equal(loaded.customChannels.length, 1);
    assert.equal(loaded.customChannels[0].id, 'custom-file');
    assert.equal(loaded.customChannels[0].searchReserveTokens, 0);
    // 直接以 v1 形态写入，也会落盘为 v2。
    writeConfig(v1, file);
    const normalizedDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(normalizedDisk.version, 2);
    assert.deepEqual(normalizedDisk.customChannels, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

