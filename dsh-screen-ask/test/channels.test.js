import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, validateConfig } from '../src/config.js';
import {
  ENGINE_OFFICIAL, ENGINE_HARNESS, BUILTIN_CHANNEL_IDS, CHANNEL_ID_PATTERN,
  listChannels, findChannel, enabledChannels, isEnabledChannel, resolveChannel,
  channelBudget, channelSummary, enabledChannelIds, channelName,
} from '../src/channels.js';

function custom(overrides = {}) {
  return {
    id: 'custom-abc12345',
    name: '我的渠道',
    protocol: 'anthropic',
    baseUrl: 'https://search.example/v1',
    model: 'my-model',
    inputPricePerMillion: 1,
    outputPricePerMillion: 2,
    ...overrides,
  };
}

function withCustoms(customChannels, extra = {}) {
  return validateConfig({ ...defaultConfig(), customChannels, ...extra });
}

test('built-in channels: official and harness are always listed and enabled', () => {
  const cfg = defaultConfig();
  assert.deepEqual(BUILTIN_CHANNEL_IDS, [ENGINE_OFFICIAL, ENGINE_HARNESS]);
  assert.deepEqual(listChannels(cfg).map((c) => c.id), ['official', 'harness']);
  assert.deepEqual(enabledChannels(cfg).map((c) => c.id), ['official', 'harness']);
  assert.equal(isEnabledChannel(cfg, 'official'), true);
  assert.equal(isEnabledChannel(cfg, 'harness'), true);
  assert.equal(isEnabledChannel(cfg, 'custom-missing'), false);
  assert.equal(findChannel(cfg, 'missing'), null);
  const official = findChannel(cfg, 'official');
  assert.equal(official.name, 'DeepSeek 官网');
  assert.equal(official.protocol, 'anthropic');
  assert.equal(official.builtin, true);
  const harness = findChannel(cfg, 'harness');
  assert.equal(harness.name, 'DeepSeek Harness');
  assert.equal(harness.protocol, 'openai');
  assert.equal(harness.builtin, true);
});

test('custom channels are listed after built-ins, in config order, with protocol defaults', () => {
  const cfg = withCustoms([
    custom({ id: 'custom-aaa11111', name: '渠道甲' }),
    custom({ id: 'custom-bbb22222', name: '渠道乙', protocol: 'openai', baseUrl: 'https://oa.example/v1', searchReserveTokens: undefined, searchCostPerSearch: undefined, maxUses: undefined, timeoutMs: undefined }),
  ]);
  assert.deepEqual(listChannels(cfg).map((c) => c.id), ['official', 'harness', 'custom-aaa11111', 'custom-bbb22222']);
  assert.deepEqual(enabledChannels(cfg).map((c) => c.id), ['official', 'harness', 'custom-aaa11111', 'custom-bbb22222']);
  assert.deepEqual(enabledChannelIds(cfg), ['official', 'harness', 'custom-aaa11111', 'custom-bbb22222']);

  const anthropic = findChannel(cfg, 'custom-aaa11111');
  assert.equal(anthropic.builtin, false);
  assert.equal(anthropic.enabled, true);
  assert.equal(anthropic.searchReserveTokens, 4000);
  assert.equal(anthropic.searchCostPerSearch, 0);
  assert.equal(anthropic.maxUses, 3);
  assert.equal(anthropic.timeoutMs, 60000);
  assert.equal(anthropic.extraFeePerSearch, 0);
  assert.equal(anthropic.apiKeyEnv, '');

  const openai = findChannel(cfg, 'custom-bbb22222');
  assert.equal(openai.searchReserveTokens, 0);
  assert.equal(openai.maxUses, 3);
  assert.equal(openai.timeoutMs, 60000);
  assert.equal(channelName(cfg, 'custom-bbb22222'), '渠道乙');
  assert.equal(channelName(cfg, 'official'), 'DeepSeek 官网');
  assert.equal(channelName(cfg, 'nope'), null);
});

test('disabled custom channels are hidden from enabled lists and summaries', () => {
  const cfg = withCustoms([
    custom({ id: 'custom-aaa11111', name: '渠道甲' }),
    custom({ id: 'custom-bbb22222', name: '渠道乙', enabled: false }),
  ]);
  assert.deepEqual(enabledChannelIds(cfg), ['official', 'harness', 'custom-aaa11111']);
  assert.equal(isEnabledChannel(cfg, 'custom-aaa11111'), true);
  assert.equal(isEnabledChannel(cfg, 'custom-bbb22222'), false);
  assert.equal(findChannel(cfg, 'custom-bbb22222').enabled, false);
  assert.deepEqual(channelSummary(cfg).map((c) => c.id), ['official', 'harness', 'custom-aaa11111']);
});

test('channelSummary lists only enabled channels in official/harness/custom order with minimal fields', () => {
  const cfg = withCustoms([custom({ id: 'custom-aaa11111', name: '渠道甲', protocol: 'openai' })]);
  assert.deepEqual(channelSummary(cfg), [
    { id: 'official', name: 'DeepSeek 官网', protocol: 'anthropic', builtin: true },
    { id: 'harness', name: 'DeepSeek Harness', protocol: 'openai', builtin: true },
    { id: 'custom-aaa11111', name: '渠道甲', protocol: 'openai', builtin: false },
  ]);
  assert.deepEqual(channelSummary(null).map((c) => c.id), ['official', 'harness']);
});

test('resolveChannel prefers state.engine, then defaultEngine, then official, only enabled channels', () => {
  const cfg = withCustoms([
    custom({ id: 'custom-aaa11111', name: '渠道甲' }),
    custom({ id: 'custom-bbb22222', name: '渠道乙', enabled: false }),
  ]);
  assert.equal(resolveChannel(cfg, { engine: null }).id, 'official');
  assert.equal(resolveChannel(cfg, {}).id, 'official');
  assert.equal(resolveChannel(cfg, null).id, 'official');
  assert.equal(resolveChannel(cfg, { engine: 'harness' }).id, 'harness');
  assert.equal(resolveChannel(cfg, { engine: 'custom-aaa11111' }).id, 'custom-aaa11111');
  // 指向停用/不存在渠道时回退 defaultEngine。
  assert.equal(resolveChannel(cfg, { engine: 'custom-bbb22222' }).id, 'official');
  assert.equal(resolveChannel(cfg, { engine: 'custom-gone0000' }).id, 'official');
  assert.equal(resolveChannel(cfg, { engine: 'bogus' }).id, 'official');

  const defaultCustom = withCustoms([custom({ id: 'custom-aaa11111', name: '渠道甲' })], { defaultEngine: 'custom-aaa11111' });
  assert.equal(resolveChannel(defaultCustom, { engine: null }).id, 'custom-aaa11111');
  assert.equal(resolveChannel(defaultCustom, { engine: 'harness' }).id, 'harness');
  assert.equal(resolveChannel(defaultCustom, { engine: 'custom-bbb22222' }).id, 'custom-aaa11111');
});

test('resolveChannel falls back to enabled built-ins when config is missing or broken', () => {
  assert.equal(resolveChannel(null, { engine: null }).id, 'official');
  assert.equal(resolveChannel(null, { engine: 'harness' }).id, 'harness');
  assert.equal(resolveChannel(null, { engine: 'custom-aaa11111' }).id, 'official');
  // 手写配置把 defaultEngine 指向停用自定义渠道时，仍回退 official。
  const cfg = withCustoms([custom({ id: 'custom-aaa11111' })], { defaultEngine: 'custom-aaa11111' });
  cfg.customChannels[0].enabled = false;
  assert.equal(resolveChannel(cfg, { engine: null }).id, 'official');
});

test('channelBudget maps prices, reserve tokens and per-channel fees', () => {
  const cfg = withCustoms([
    custom({
      id: 'custom-aaa11111', name: '渠道甲', protocol: 'anthropic',
      inputPricePerMillion: 3, outputPricePerMillion: 4,
      searchReserveTokens: 1500, searchCostPerSearch: 0.02, maxUses: 7, timeoutMs: 30000,
    }),
    custom({ id: 'custom-bbb22222', name: '渠道乙', protocol: 'openai', inputPricePerMillion: 5, outputPricePerMillion: 6 }),
  ]);
  cfg.official.extraFeePerSearch = 0.001;
  cfg.official.searchReserveTokens = 4000;
  cfg.harness.searchCostPerSearch = 0.002;
  cfg.harness.searchReserveTokens = 1000;

  const official = channelBudget(cfg, 'official');
  assert.equal(official.fee, 0.001);
  assert.equal(official.searchReserveTokens, 4000);
  assert.equal(official.inputPricePerMillion, null);

  const harness = channelBudget(cfg, 'harness');
  assert.equal(harness.fee, 0.002);
  assert.equal(harness.searchReserveTokens, 1000);

  const a = channelBudget(cfg, 'custom-aaa11111');
  assert.equal(a.fee, 0.02);
  assert.equal(a.inputPricePerMillion, 3);
  assert.equal(a.outputPricePerMillion, 4);
  assert.equal(a.searchReserveTokens, 1500);
  assert.equal(a.maxUses, 7);
  assert.equal(a.timeoutMs, 30000);

  const b = channelBudget(cfg, 'custom-bbb22222');
  assert.equal(b.fee, 0);
  assert.equal(b.searchReserveTokens, 0);
  assert.equal(b.maxUses, 3);
  assert.equal(channelBudget(cfg, 'nope'), null);
  assert.equal(channelBudget(null, 'official').id, 'official');
});

test('channel id pattern matches documented format', () => {
  assert.equal(CHANNEL_ID_PATTERN.test('custom-abc12345'), true);
  assert.equal(CHANNEL_ID_PATTERN.test('abc'), true);
  assert.equal(CHANNEL_ID_PATTERN.test('ab'), false);
  assert.equal(CHANNEL_ID_PATTERN.test('Abc'), false);
  assert.equal(CHANNEL_ID_PATTERN.test('1abc'), false);
  assert.equal(CHANNEL_ID_PATTERN.test('custom_abc'), false);
});
