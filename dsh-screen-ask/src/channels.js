/**
 * 搜索渠道目录与预算映射。
 * 不 import config.js：config.js 依赖本文件做校验与成本计算，避免循环依赖。
 * 内置 official / harness 始终存在且启用；自定义渠道来自 budget.json 的 customChannels。
 */
export const ENGINE_OFFICIAL = 'official';
export const ENGINE_HARNESS = 'harness';
export const BUILTIN_CHANNEL_IDS = [ENGINE_OFFICIAL, ENGINE_HARNESS];
/** 自定义渠道 ID 规则（同时用于 state.json 中自定义 engine 的持久化校验）。 */
export const CHANNEL_ID_PATTERN = /^[a-z][a-z0-9-]{2,31}$/;

export const BUILTIN_CHANNELS = [
  { id: ENGINE_OFFICIAL, name: 'DeepSeek 官网', protocol: 'anthropic', builtin: true, enabled: true },
  { id: ENGINE_HARNESS, name: 'DeepSeek Harness', protocol: 'openai', builtin: true, enabled: true },
];

function finiteOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function priceOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function officialChannel(cfg) {
  const raw = cfg && typeof cfg === 'object' && cfg.official && typeof cfg.official === 'object' ? cfg.official : {};
  const fee = finiteOr(raw.extraFeePerSearch, 0);
  return {
    id: ENGINE_OFFICIAL,
    name: 'DeepSeek 官网',
    protocol: 'anthropic',
    builtin: true,
    enabled: true,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    apiKeyEnv: typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv : '',
    inputPricePerMillion: priceOrNull(raw.inputPricePerMillion),
    outputPricePerMillion: priceOrNull(raw.outputPricePerMillion),
    searchReserveTokens: finiteOr(raw.searchReserveTokens, 0),
    extraFeePerSearch: fee,
    searchCostPerSearch: fee,
    maxUses: finiteOr(raw.maxUses, 3),
    timeoutMs: 60000,
  };
}

function harnessChannel(cfg) {
  const raw = cfg && typeof cfg === 'object' && cfg.harness && typeof cfg.harness === 'object' ? cfg.harness : {};
  const fee = finiteOr(raw.searchCostPerSearch, 0);
  return {
    id: ENGINE_HARNESS,
    name: 'DeepSeek Harness',
    protocol: 'openai',
    builtin: true,
    enabled: true,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    model: typeof raw.model === 'string' ? raw.model : '',
    apiKeyEnv: typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv : '',
    inputPricePerMillion: priceOrNull(raw.inputPricePerMillion),
    outputPricePerMillion: priceOrNull(raw.outputPricePerMillion),
    searchReserveTokens: finiteOr(raw.searchReserveTokens, 0),
    extraFeePerSearch: 0,
    searchCostPerSearch: fee,
    maxUses: 0,
    timeoutMs: 60000,
  };
}

function customChannel(item) {
  const protocol = item.protocol === 'anthropic' ? 'anthropic' : 'openai';
  const fee = finiteOr(item.searchCostPerSearch, 0);
  return {
    id: item.id,
    name: typeof item.name === 'string' && item.name !== '' ? item.name : item.id,
    protocol,
    builtin: false,
    enabled: item.enabled !== false,
    baseUrl: typeof item.baseUrl === 'string' ? item.baseUrl : '',
    model: typeof item.model === 'string' ? item.model : '',
    apiKeyEnv: typeof item.apiKeyEnv === 'string' ? item.apiKeyEnv : '',
    inputPricePerMillion: priceOrNull(item.inputPricePerMillion),
    outputPricePerMillion: priceOrNull(item.outputPricePerMillion),
    searchReserveTokens: finiteOr(item.searchReserveTokens, protocol === 'anthropic' ? 4000 : 0),
    extraFeePerSearch: 0,
    searchCostPerSearch: fee,
    maxUses: finiteOr(item.maxUses, 3),
    timeoutMs: finiteOr(item.timeoutMs, 60000),
  };
}

/** 全部渠道，顺序固定为 official、harness、customChannels 声明顺序。 */
export function listChannels(cfg) {
  const out = [officialChannel(cfg), harnessChannel(cfg)];
  const custom = cfg && typeof cfg === 'object' && Array.isArray(cfg.customChannels) ? cfg.customChannels : [];
  const seen = new Set(BUILTIN_CHANNEL_IDS);
  for (const item of custom) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || item.id === '' || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(customChannel(item));
  }
  return out;
}

export function findChannel(cfg, id) {
  if (typeof id !== 'string' || id === '') return null;
  return listChannels(cfg).find((channel) => channel.id === id) || null;
}

export function enabledChannels(cfg) {
  return listChannels(cfg).filter((channel) => channel.enabled);
}

export function isEnabledChannel(cfg, id) {
  const channel = findChannel(cfg, id);
  return Boolean(channel && channel.enabled);
}

/**
 * 当前生效渠道：state.engine → budget.defaultEngine → official；只返回启用渠道。
 * 配置损坏（cfg 为 null）时降级到内置 official。
 */
export function resolveChannel(cfg, state) {
  const preferred = state && typeof state === 'object' ? state.engine : null;
  if (isEnabledChannel(cfg, preferred)) return findChannel(cfg, preferred);
  const fallback = cfg && typeof cfg === 'object' ? cfg.defaultEngine : null;
  if (isEnabledChannel(cfg, fallback)) return findChannel(cfg, fallback);
  return findChannel(cfg, ENGINE_OFFICIAL) || officialChannel(cfg);
}

/**
 * 渠道预算口径：内置 official 用 extraFeePerSearch，其余用 searchCostPerSearch；
 * 自定义 anthropic 与 official 同口径、openai 与 harness 同口径（由 protocol 决定）。
 * 未知渠道返回 null。
 */
export function channelBudget(cfg, id) {
  const channel = findChannel(cfg, id);
  if (!channel) return null;
  return {
    ...channel,
    inputPricePerMillion: channel.inputPricePerMillion,
    outputPricePerMillion: channel.outputPricePerMillion,
    searchReserveTokens: channel.searchReserveTokens,
    searchCostPerSearch: channel.searchCostPerSearch,
    fee: channel.searchCostPerSearch,
  };
}

/** 给浮窗/设置页的渠道摘要：仅启用渠道，顺序 official、harness、custom。 */
export function channelSummary(cfg) {
  return enabledChannels(cfg).map((channel) => ({
    id: channel.id,
    name: channel.name,
    protocol: channel.protocol,
    builtin: channel.builtin,
  }));
}

export function enabledChannelIds(cfg) {
  return enabledChannels(cfg).map((channel) => channel.id);
}

export function channelName(cfg, id) {
  const channel = findChannel(cfg, id);
  return channel ? channel.name : null;
}
