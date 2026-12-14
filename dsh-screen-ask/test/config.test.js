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
