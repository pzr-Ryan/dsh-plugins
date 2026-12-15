;(() => {
  'use strict';

  function apiBase() {
    try {
      const url = new URL(document.baseURI);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return '/dsh-screen-ask';
      return url.pathname.replace(/\/+$/, '') + '/dsh-screen-ask';
    } catch {
      return '/dsh-screen-ask';
    }
  }

  const STYLE_ID = 'dsh-screen-ask-settings-style';
  const CSS = `
  .sa-root { color: var(--dsui-text-primary, #1f2328); font-size: 13px; line-height: 1.5; padding: 4px 2px 28px; max-width: 760px; }
  .sa-root * { box-sizing: border-box; }
  .sa-title { font-size: 16px; font-weight: 600; margin: 0 0 4px; }
  .sa-desc { margin: 0 0 12px; opacity: .72; }
  .sa-path { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; background: rgba(127,127,127,.14); padding: 2px 6px; border-radius: 5px; word-break: break-all; }
  .sa-banner { border-radius: 8px; padding: 8px 10px; margin: 10px 0; border: 1px solid transparent; }
  .sa-banner.error { background: rgba(217,107,87,.13); border-color: rgba(217,107,87,.55); color: #b64734; }
  .sa-banner.ok { background: rgba(93,187,142,.14); border-color: rgba(93,187,142,.55); color: #2c7a58; }
  .sa-banner.info { background: rgba(74,154,181,.12); border-color: rgba(74,154,181,.4); }
  .sa-group { margin: 16px 0 0; padding: 12px 14px 14px; border: 1px solid rgba(127,127,127,.28); border-radius: 10px; }
  .sa-group-title { font-weight: 600; margin: 0 0 2px; font-size: 14px; }
  .sa-group-sub { opacity: .65; margin: 0 0 10px; font-size: 12px; }
  .sa-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px 16px; }
  .sa-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
  .sa-field label { font-size: 12px; font-weight: 500; }
  .sa-field input[type=text], .sa-field input[type=number], .sa-field select { width: 100%; height: 32px; padding: 4px 8px; border-radius: 7px; border: 1px solid rgba(127,127,127,.4); background: transparent; color: inherit; font-size: 13px; outline: none; }
  .sa-field input:focus, .sa-field select:focus { border-color: #4A9AB5; box-shadow: 0 0 0 2px rgba(74,154,181,.2); }
  .sa-field .sa-hint { font-size: 11px; opacity: .6; }
  .sa-check { display: flex; align-items: center; gap: 8px; height: 32px; }
  .sa-check input { width: 16px; height: 16px; accent-color: #4A9AB5; }
  .sa-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; align-items: center; }
  .sa-btn { height: 32px; padding: 0 14px; border-radius: 8px; border: 1px solid rgba(127,127,127,.45); background: transparent; color: inherit; font-size: 13px; cursor: pointer; }
  .sa-btn:hover { background: rgba(127,127,127,.12); }
  .sa-btn.primary { background: #15171A; color: #F6F1E6; border-color: #0A0B0C; }
  .sa-btn.primary:hover { background: #262a2f; }
  .sa-btn:disabled { opacity: .5; cursor: default; }
  .sa-note { margin: 8px 0 0; font-size: 12px; opacity: .72; }
  .sa-group-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
  .sa-group-head .sa-group-sub { margin-bottom: 10px; }
  .sa-empty { border: 1px dashed rgba(127,127,127,.45); border-radius: 8px; padding: 12px; font-size: 12px; opacity: .72; margin-top: 8px; }
  .sa-channel { border: 1px solid rgba(127,127,127,.3); border-radius: 9px; padding: 10px 12px 12px; margin-top: 10px; background: rgba(127,127,127,.05); }
  .sa-channel.disabled { opacity: .78; border-style: dashed; }
  .sa-channel.is-default { border-color: rgba(74,154,181,.75); box-shadow: 0 0 0 1px rgba(74,154,181,.25); }
  .sa-channel-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
  .sa-channel-name { font-weight: 600; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 280px; }
  .sa-badge { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 999px; font-size: 11px; border: 1px solid rgba(127,127,127,.4); white-space: nowrap; }
  .sa-badge.id { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; opacity: .82; }
  .sa-badge.off { background: rgba(217,107,87,.12); border-color: rgba(217,107,87,.5); color: #b64734; }
  .sa-badge.on { background: rgba(93,187,142,.14); border-color: rgba(93,187,142,.5); color: #2c7a58; }
  .sa-badge.default { background: rgba(74,154,181,.14); border-color: rgba(74,154,181,.55); }
  .sa-badge.custom { background: rgba(147,112,219,.12); border-color: rgba(147,112,219,.5); }
  .sa-channel-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
  .sa-btn.small { height: 26px; padding: 0 9px; font-size: 12px; border-radius: 6px; }
  .sa-btn.danger { border-color: rgba(217,107,87,.65); color: #b64734; }
  .sa-btn.danger:hover { background: rgba(217,107,87,.12); }
  .sa-btn.confirm { background: rgba(217,107,87,.85); border-color: rgba(217,107,87,.9); color: #fff; }
  .sa-btn.confirm:hover { background: rgba(190,80,60,.95); }
  .sa-btn.active { border-color: #4A9AB5; box-shadow: 0 0 0 1px rgba(74,154,181,.35); }
  .sa-channel-confirm { font-size: 12px; color: #b64734; margin: 0 0 8px; }
  `;

  function ensureStyle() {
    if (typeof document === 'undefined') return;
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    document.head.appendChild(el);
  }

  const NUMBER_FIELDS = [
    { path: 'maxOcrChars', label: 'OCR 文本上限（字符）', int: true, min: 1 },
    { path: 'maxAnswerTokens', label: '回答 token 上限', int: true, min: 1 },
    { path: 'maxSources', label: '来源数量上限', int: true, min: 1 },
    { path: 'sourceSnippetChars', label: '来源摘要字符上限', int: true, min: 1 },
    { path: 'maxFollowUpChars', label: '追问字数上限（字符）', int: true, min: 1 },
    { path: 'maxFollowUpContextChars', label: '追问上下文上限（字符）', int: true, min: 200 },
    { path: 'maxFollowUpRounds', label: '追问历史轮数上限', int: true, min: 1 },
    { path: 'idleTimeoutSeconds', label: '待机触发时长（秒）', int: true, min: 0 },
    { path: 'idleAnimationIntervalSeconds', label: '待机动画间隔（秒）', int: true, min: 1 },
    { path: 'file.maxFileBytes', label: '文件大小上限（字节）', int: true, min: 1024 },
    { path: 'file.maxTextChars', label: '文件文字上限（字符）', int: true, min: 100 },
    { path: 'file.maxPdfPages', label: 'PDF 读取页数上限', int: true, min: 1 },
  ];

  function getPath(obj, path) {
    return path.split('.').reduce((cur, key) => (cur == null ? undefined : cur[key]), obj);
  }
  function setPath(obj, path, value) {
    const keys = path.split('.');
    const clone = { ...obj };
    let cur = clone;
    for (let i = 0; i < keys.length - 1; i++) {
      cur[keys[i]] = { ...(cur[keys[i]] || {}) };
      cur = cur[keys[i]];
    }
    cur[keys[keys.length - 1]] = value;
    return clone;
  }

  function configToForm(config) {
    const vals = {};
    const put = (path, v) => { vals[path] = v; };
    put('defaultEngine', config && typeof config.defaultEngine === 'string' && config.defaultEngine ? config.defaultEngine : 'official');
    put('limitEnabled', !config || config.limitEnabled !== false);
    put('currency', config && typeof config.currency === 'string' ? config.currency : 'USD');
    put('maxCostPerSearch', config && config.maxCostPerSearch != null ? String(config.maxCostPerSearch) : '');
    for (const f of NUMBER_FIELDS) {
      const v = config ? getPath(config, f.path) : undefined;
      put(f.path, v != null ? String(v) : '');
    }
    const priceFields = [
      'official.inputPricePerMillion', 'official.outputPricePerMillion',
      'harness.inputPricePerMillion', 'harness.outputPricePerMillion',
    ];
    for (const path of priceFields) {
      const v = config ? getPath(config, path) : undefined;
      put(path, v == null ? '' : String(v));
    }
    const plain = [
      'official.baseUrl', 'official.model', 'official.apiKeyEnv',
      'official.maxUses', 'official.searchReserveTokens', 'official.extraFeePerSearch',
      'harness.baseUrl', 'harness.model', 'harness.apiKeyEnv',
      'harness.searchReserveTokens', 'harness.searchCostPerSearch',
    ];
    for (const path of plain) {
      const v = config ? getPath(config, path) : undefined;
      put(path, v == null ? '' : String(v));
    }
    return vals;
  }

  function formToConfig(form, channels) {
    const parseNum = (raw, label, int) => {
      const text = String(raw == null ? '' : raw).trim();
      if (text === '') throw new Error(label + ' 不能为空');
      const n = Number(text);
      if (!Number.isFinite(n)) throw new Error(label + ' 必须是数字');
      if (int && !Number.isInteger(n)) throw new Error(label + ' 必须是整数');
      return n;
    };
    const parsePrice = (raw, label) => {
      const text = String(raw == null ? '' : raw).trim();
      if (text === '') return null;
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0) throw new Error(label + ' 必须是 >= 0 的数字，留空表示未配置');
      return n;
    };
    const channelList = channelsToConfig(channels || []);
    const enabledIds = ['official', 'harness'].concat(channelList.filter((ch) => ch.enabled).map((ch) => ch.id));
    const defaultEngine = String(form.defaultEngine || 'official');
    if (!enabledIds.includes(defaultEngine)) throw new Error('默认搜索渠道必须是已启用的渠道，请重新选择。');
    const cfg = {
      defaultEngine,
      limitEnabled: !!form.limitEnabled,
      currency: String(form.currency || '').trim(),
      maxCostPerSearch: parseNum(form.maxCostPerSearch, '单次搜索花费上限', false),
      maxOcrChars: parseNum(form.maxOcrChars, 'OCR 文本上限', true),
      maxAnswerTokens: parseNum(form.maxAnswerTokens, '回答 token 上限', true),
      maxSources: parseNum(form.maxSources, '来源数量上限', true),
      sourceSnippetChars: parseNum(form.sourceSnippetChars, '来源摘要字符上限', true),
      maxFollowUpChars: parseNum(form.maxFollowUpChars, '追问字数上限', true),
      maxFollowUpContextChars: parseNum(form.maxFollowUpContextChars, '追问上下文上限', true),
      maxFollowUpRounds: parseNum(form.maxFollowUpRounds, '追问历史轮数上限', true),
      idleTimeoutSeconds: parseNum(form.idleTimeoutSeconds, '待机触发时长', true),
      idleAnimationIntervalSeconds: parseNum(form.idleAnimationIntervalSeconds, '待机动画间隔', true),
      file: {
        maxFileBytes: parseNum(form['file.maxFileBytes'], '文件大小上限', true),
        maxTextChars: parseNum(form['file.maxTextChars'], '文件文字上限', true),
        maxPdfPages: parseNum(form['file.maxPdfPages'], 'PDF 读取页数上限', true),
      },
      official: {
        baseUrl: normalizeBaseUrl(form['official.baseUrl']),
        model: String(form['official.model'] || '').trim(),
        apiKeyEnv: String(form['official.apiKeyEnv'] || '').trim(),
        inputPricePerMillion: parsePrice(form['official.inputPricePerMillion'], '官网输入价'),
        outputPricePerMillion: parsePrice(form['official.outputPricePerMillion'], '官网输出价'),
        maxUses: parseNum(form['official.maxUses'], '官网 maxUses', true),
        searchReserveTokens: parseNum(form['official.searchReserveTokens'], '官网搜索预留 token', true),
        extraFeePerSearch: parseNum(form['official.extraFeePerSearch'], '官网附加费', false),
      },
      harness: {
        baseUrl: normalizeBaseUrl(form['harness.baseUrl']),
        model: String(form['harness.model'] || '').trim(),
        apiKeyEnv: String(form['harness.apiKeyEnv'] || '').trim(),
        inputPricePerMillion: parsePrice(form['harness.inputPricePerMillion'], 'Harness 输入价'),
        outputPricePerMillion: parsePrice(form['harness.outputPricePerMillion'], 'Harness 输出价'),
        searchReserveTokens: parseNum(form['harness.searchReserveTokens'], 'Harness 搜索预留 token', true),
        searchCostPerSearch: parseNum(form['harness.searchCostPerSearch'], 'Harness 单次搜索费', false),
      },
    };
    return { version: 2, ...cfg, customChannels: channelList };
  }

  function normalizeBaseUrl(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (text === '') return '';
    return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) ? text : 'https://' + text;
  }

  const CHANNEL_ID_PATTERN = /^[a-z][a-z0-9-]{2,31}$/;
  const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const MAX_CUSTOM_CHANNELS = 20;

  function randomChannelId(existingIds) {
    const taken = Array.isArray(existingIds) ? existingIds : [];
    for (let attempt = 0; attempt < 32; attempt++) {
      const bytes = new Uint8Array(4);
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
        crypto.getRandomValues(bytes);
      } else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      let hex = '';
      for (const b of bytes) hex += b.toString(16).padStart(2, '0');
      const id = 'custom-' + hex;
      if (!taken.includes(id)) return id;
    }
    return 'custom-' + Date.now().toString(16).slice(-8).padStart(8, '0');
  }

  function newChannel(existingIds) {
    return {
      id: randomChannelId(existingIds),
      name: '',
      protocol: 'anthropic',
      enabled: true,
      baseUrl: '',
      model: '',
      apiKeyEnv: '',
      inputPricePerMillion: '',
      outputPricePerMillion: '',
      searchReserveTokens: '4000',
      searchCostPerSearch: '0',
      maxUses: '3',
      timeoutMs: '60000',
    };
  }

  function configToChannels(config) {
    const list = config && Array.isArray(config.customChannels) ? config.customChannels : [];
    return list.map((ch) => {
      const src = ch && typeof ch === 'object' ? ch : {};
      const protocol = src.protocol === 'openai' ? 'openai' : 'anthropic';
      return {
        id: typeof src.id === 'string' ? src.id : '',
        name: typeof src.name === 'string' ? src.name : '',
        protocol,
        enabled: src.enabled !== false,
        baseUrl: typeof src.baseUrl === 'string' ? src.baseUrl : '',
        model: typeof src.model === 'string' ? src.model : '',
        apiKeyEnv: typeof src.apiKeyEnv === 'string' ? src.apiKeyEnv : '',
        inputPricePerMillion: src.inputPricePerMillion == null ? '' : String(src.inputPricePerMillion),
        outputPricePerMillion: src.outputPricePerMillion == null ? '' : String(src.outputPricePerMillion),
        searchReserveTokens: src.searchReserveTokens == null ? (protocol === 'openai' ? '0' : '4000') : String(src.searchReserveTokens),
        searchCostPerSearch: src.searchCostPerSearch == null ? '0' : String(src.searchCostPerSearch),
        maxUses: src.maxUses == null ? '3' : String(src.maxUses),
        timeoutMs: src.timeoutMs == null ? '60000' : String(src.timeoutMs),
      };
    });
  }

  function channelsToConfig(channels) {
    const list = Array.isArray(channels) ? channels : [];
    if (list.length > MAX_CUSTOM_CHANNELS) throw new Error('自定义搜索渠道最多 ' + MAX_CUSTOM_CHANNELS + ' 个。');
    const parseRequiredNumber = (raw, label, min, max, integer) => {
      const text = String(raw == null ? '' : raw).trim();
      if (text === '') throw new Error(label + ' 不能为空');
      const n = Number(text);
      if (!Number.isFinite(n)) throw new Error(label + ' 必须是数字');
      if (integer && !Number.isInteger(n)) throw new Error(label + ' 必须是整数');
      if (min != null && n < min) throw new Error(label + ' 不能小于 ' + min);
      if (max != null && n > max) throw new Error(label + ' 不能大于 ' + max);
      return n;
    };
    const seenIds = new Set();
    const seenNames = new Set(['deepseek 官网', 'deepseek harness']);
    return list.map((raw, index) => {
      const ch = raw && typeof raw === 'object' ? raw : {};
      const name = String(ch.name == null ? '' : ch.name).trim();
      const label = '自定义渠道「' + (name || '第 ' + (index + 1) + ' 个') + '」的';
      const id = String(ch.id == null ? '' : ch.id).trim();
      if (!CHANNEL_ID_PATTERN.test(id) || id === 'official' || id === 'harness') throw new Error('自定义渠道 ID 无效，请删除后重新新增渠道。');
      if (seenIds.has(id)) throw new Error('自定义渠道 ID 重复：' + id);
      seenIds.add(id);
      if (name === '') throw new Error(label + '名称不能为空');
      if (Array.from(name).length > 40) throw new Error(label + '名称不能超过 40 个字符');
      const nameKey = name.toLowerCase();
      if (seenNames.has(nameKey)) throw new Error(label + '名称与已有渠道重复');
      seenNames.add(nameKey);
      const protocol = ch.protocol === 'openai' ? 'openai' : ch.protocol === 'anthropic' ? 'anthropic' : null;
      if (!protocol) throw new Error(label + '协议只能是 anthropic 或 openai');
      const rawBaseUrl = String(ch.baseUrl == null ? '' : ch.baseUrl).trim();
      if (rawBaseUrl === '') throw new Error(label + 'API 地址不能为空');
      const baseUrl = normalizeBaseUrl(rawBaseUrl);
      let parsed = null;
      try { parsed = new URL(baseUrl); } catch { parsed = null; }
      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) throw new Error(label + 'API 地址必须是 http:// 或 https:// 开头的 URL');
      if (parsed.username || parsed.password) throw new Error(label + 'API 地址不能包含用户名或密码');
      if (parsed.search || parsed.hash) throw new Error(label + 'API 地址不能包含查询参数或 # 片段');
      const model = String(ch.model == null ? '' : ch.model).trim();
      if (model === '') throw new Error(label + '模型不能为空');
      if (Array.from(model).length > 200) throw new Error(label + '模型不能超过 200 个字符');
      const apiKeyEnv = String(ch.apiKeyEnv == null ? '' : ch.apiKeyEnv).trim();
      if (apiKeyEnv !== '' && !ENV_NAME_PATTERN.test(apiKeyEnv)) throw new Error(label + 'API Key 环境变量名不合法：只能填变量名（字母/数字/下划线，且不以数字开头），不要粘贴 Key 本身');
      const inputPricePerMillion = parseRequiredNumber(ch.inputPricePerMillion, label + '输入价', 0, null, false);
      const outputPricePerMillion = parseRequiredNumber(ch.outputPricePerMillion, label + '输出价', 0, null, false);
      const searchReserveTokens = parseRequiredNumber(ch.searchReserveTokens, label + '搜索预留 token', 0, 200000, true);
      const searchCostPerSearch = parseRequiredNumber(ch.searchCostPerSearch, label + '单次搜索费', 0, null, false);
      const maxUses = parseRequiredNumber(ch.maxUses, label + ' maxUses', 1, 20, true);
      const timeoutMs = parseRequiredNumber(ch.timeoutMs, label + '超时（毫秒）', 1000, 120000, true);
      return {
        id,
        name,
        protocol,
        enabled: ch.enabled !== false,
        baseUrl,
        model,
        apiKeyEnv,
        inputPricePerMillion,
        outputPricePerMillion,
        searchReserveTokens,
        searchCostPerSearch,
        maxUses,
        timeoutMs,
      };
    });
  }

  function makeFactory() {
    return (require) => {
      const React = require('react');
      const e = React.createElement;
      const { useEffect, useState, useCallback } = React;
      const name = 'dsh-screen-ask';
      const inject = ['slots'];

      function Field(props) {
        const { label, hint, children } = props;
        return e('div', { className: 'sa-field' },
          e('label', null, label),
          children,
          hint ? e('div', { className: 'sa-hint' }, hint) : null
        );
      }

      function TextField(props) {
        const { label, hint, value, onChange, placeholder, inputMode } = props;
        return e(Field, { label, hint },
          e('input', {
            type: 'text',
            value: value == null ? '' : value,
            placeholder: placeholder || '',
            inputMode: inputMode || undefined,
            spellCheck: false,
            onChange: (ev) => onChange(ev.target.value),
          })
        );
      }

      function NumberField(props) {
        const { label, hint, value, onChange, min, step, integer } = props;
        return e(Field, { label, hint },
          e('input', {
            type: 'number',
            value: value == null ? '' : value,
            min: min == null ? 0 : min,
            step: step || (integer ? 1 : 'any'),
            onChange: (ev) => onChange(ev.target.value),
          })
        );
      }

      function Settings() {
        const [loading, setLoading] = useState(true);
        const [loadError, setLoadError] = useState(null);
        const [configPath, setConfigPath] = useState('');
        const [form, setForm] = useState(() => configToForm(null));
        const [channels, setChannels] = useState(() => configToChannels(null));
        const [pendingDelete, setPendingDelete] = useState(null);
        const [defaults, setDefaults] = useState(null);
        const [saving, setSaving] = useState(false);
        const [savedMsg, setSavedMsg] = useState(null);
        const [saveError, setSaveError] = useState(null);

        useEffect(() => { ensureStyle(); }, []);

        const load = useCallback(async () => {
          setLoading(true);
          setLoadError(null);
          setSavedMsg(null);
          setSaveError(null);
          setPendingDelete(null);
          try {
            const res = await fetch(apiBase() + '/config', { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } });
            let data = null;
            try { data = await res.json(); } catch { data = null; }
            if (!data || typeof data !== 'object') throw new Error('接口返回异常（HTTP ' + res.status + '）');
            if (data.path) setConfigPath(String(data.path));
            if (data.defaults) setDefaults(data.defaults);
            if (data.ok) {
              setForm(configToForm(data.config));
              setChannels(configToChannels(data.config));
            } else {
              setForm(configToForm(data.defaults || data.config || null));
              setChannels(configToChannels(data.defaults || data.config || null));
              const msg = data.error && data.error.message ? data.error.message : '读取配置失败';
              const detail = data.error && data.error.detail && data.error.detail.reason ? '（' + data.error.detail.reason + '）' : '';
              setLoadError(msg + detail + ' 已展示默认值，保存后会覆盖原文件。');
            }
          } catch (error) {
            setLoadError('加载失败：' + (error instanceof Error ? error.message : String(error)));
          } finally {
            setLoading(false);
          }
        }, []);

        useEffect(() => { load(); }, [load]);

        const update = (key) => (value) => setForm((prev) => ({ ...prev, [key]: value }));

        const updateChannel = (index, key, value) => setChannels((prev) => prev.map((ch, i) => {
          if (i !== index) return ch;
          const next = { ...ch, [key]: value };
          if (key === 'protocol') {
            if (value === 'openai' && ch.searchReserveTokens === '4000') next.searchReserveTokens = '0';
            if (value === 'anthropic' && ch.searchReserveTokens === '0') next.searchReserveTokens = '4000';
          }
          return next;
        }));

        const addChannel = () => {
          if (channels.length >= MAX_CUSTOM_CHANNELS) {
            setSaveError('自定义搜索渠道最多 ' + MAX_CUSTOM_CHANNELS + ' 个。');
            return;
          }
          setPendingDelete(null);
          setSavedMsg(null);
          setSaveError(null);
          setChannels((prev) => [...prev, newChannel(prev.map((ch) => ch.id))]);
        };

        const toggleChannel = (index) => {
          const ch = channels[index];
          if (!ch) return;
          const enabled = !ch.enabled;
          if (!enabled && form.defaultEngine === ch.id) update('defaultEngine')('official');
          setPendingDelete(null);
          setChannels((prev) => prev.map((item, i) => (i === index ? { ...item, enabled } : item)));
        };

        const setDefaultChannel = (index) => {
          const ch = channels[index];
          if (!ch) return;
          if (!ch.enabled) {
            setSaveError('请先启用该渠道，再设为默认渠道。');
            return;
          }
          if (String(ch.name || '').trim() === '') {
            setSaveError('请先填写渠道名称，再设为默认渠道。');
            return;
          }
          setSaveError(null);
          setSavedMsg(null);
          update('defaultEngine')(ch.id);
        };

        const requestDelete = (index) => setPendingDelete(index);
        const cancelDelete = () => setPendingDelete(null);
        const confirmDelete = (index) => {
          const ch = channels[index];
          if (ch && form.defaultEngine === ch.id) update('defaultEngine')('official');
          setPendingDelete(null);
          setSavedMsg(null);
          setSaveError(null);
          setChannels((prev) => prev.filter((_, i) => i !== index));
        };

        const save = useCallback(async () => {
          setSavedMsg(null);
          setSaveError(null);
          let config;
          try {
            config = formToConfig(form, channels);
          } catch (error) {
            setSaveError(error instanceof Error ? error.message : String(error));
            return;
          }
          setSaving(true);
          try {
            const res = await fetch(apiBase() + '/config', {
              method: 'PUT',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
              body: JSON.stringify({ config }),
            });
            let data = null;
            try { data = await res.json(); } catch { data = null; }
            if (res.ok && data && data.ok) {
              setForm(configToForm(data.config));
              setChannels(configToChannels(data.config));
              setPendingDelete(null);
              if (data.path) setConfigPath(String(data.path));
              setLoadError(null);
              setSavedMsg('已保存。新的上限、价格与搜索渠道只影响之后的请求，正在进行的请求沿用开始时读取的配置。');
            } else {
              const msg = data && data.error && data.error.message ? data.error.message : ('保存失败（HTTP ' + res.status + '）');
              setSaveError(msg);
            }
          } catch (error) {
            setSaveError('保存失败：' + (error instanceof Error ? error.message : String(error)));
          } finally {
            setSaving(false);
          }
        }, [form, channels]);

        const resetToDefaults = () => {
          if (defaults) {
            setForm(configToForm(defaults));
            setChannels(configToChannels(defaults));
            setPendingDelete(null);
            setSavedMsg(null);
            setSaveError(null);
          }
        };

        const priceHint = '每百万 token 单价（按配置货币）。留空 = 未配置：预检会拒绝并提示 PRICE_MISSING，不按 0 元放行。';
        const defaultEngineOptions = [
          { id: 'official', label: 'DeepSeek 官网' },
          { id: 'harness', label: 'DeepSeek Harness' },
        ].concat(channels.filter((ch) => ch.enabled).map((ch) => ({
          id: ch.id,
          label: (String(ch.name || '').trim() || '未命名渠道') + '（自定义 · ' + (ch.protocol === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容') + '）',
        })));
        const defaultEngineKnown = defaultEngineOptions.some((opt) => opt.id === form.defaultEngine);

        return e('div', { className: 'sa-root' },
          e('div', { className: 'sa-title' }, '识屏搜索 · 预算与后台配置'),
          e('p', { className: 'sa-desc' },
            '浮窗只读取这里的配置快照，不能自行改预算。预算文件是唯一真源，也可以直接编辑文件，改动对新请求即时生效。',
            configPath ? e('span', { className: 'sa-path', style: { marginLeft: 6 } }, configPath) : null
          ),
          loadError ? e('div', { className: 'sa-banner error' }, loadError) : null,
          loading ? e('div', { className: 'sa-banner info' }, '正在加载配置…') : null,

          !loading ? e(React.Fragment, null,
            e('div', { className: 'sa-group' },
              e('div', { className: 'sa-group-title' }, '基础'),
              e('p', { className: 'sa-group-sub' }, '默认渠道与单次搜索花费上限。未配置价格时拒绝发起搜索/模型调用。'),
              e('div', { className: 'sa-grid' },
                e(Field, { label: '默认搜索渠道' },
                  e('select', { value: form.defaultEngine, onChange: (ev) => update('defaultEngine')(ev.target.value) },
                    defaultEngineOptions.map((opt) => e('option', { key: opt.id, value: opt.id }, opt.label)),
                    defaultEngineKnown ? null : e('option', { value: form.defaultEngine, disabled: true }, form.defaultEngine + '（未启用或不存在）')
                  )
                ),
                e(Field, { label: '单次上限开关' },
                  e('label', { className: 'sa-check' },
                    e('input', { type: 'checkbox', checked: !!form.limitEnabled, onChange: (ev) => update('limitEnabled')(ev.target.checked) }),
                    '启用单次搜索花费上限（关闭后仅记录预估/实际花费，不再拦截）'
                  )
                ),
                e(TextField, { label: '货币标签', value: form.currency, onChange: update('currency'), hint: '仅作展示标签，如 USD / CNY；不做汇率换算。' }),
                e(NumberField, { label: '单次搜索花费上限', value: form.maxCostPerSearch, onChange: update('maxCostPerSearch'), min: 0, step: 'any', hint: '预估超过此值时不发起搜索/模型调用（BUDGET_EXCEEDED）。' }),
                e(NumberField, { label: 'OCR 文本上限（字符）', value: form.maxOcrChars, onChange: update('maxOcrChars'), min: 1, integer: true }),
                e(NumberField, { label: '回答 token 上限', value: form.maxAnswerTokens, onChange: update('maxAnswerTokens'), min: 1, integer: true }),
                e(NumberField, { label: '来源数量上限', value: form.maxSources, onChange: update('maxSources'), min: 1, integer: true }),
                e(NumberField, { label: '来源摘要字符上限', value: form.sourceSnippetChars, onChange: update('sourceSnippetChars'), min: 1, integer: true }),
                e(NumberField, { label: '追问字数上限（字符）', value: form.maxFollowUpChars, onChange: update('maxFollowUpChars'), min: 1, max: 2000, integer: true, hint: '单次追问输入的最大字符数；超出时服务端返回 FOLLOW_UP_INVALID，不会自动截断。范围 1–2000，默认 500。' }),
                e(NumberField, { label: '追问上下文上限（字符）', value: form.maxFollowUpContextChars, onChange: update('maxFollowUpContextChars'), min: 200, max: 20000, integer: true, hint: '追问时带入模型的首轮问答/历史/OCR/来源总字符上限；超限时按「最旧历史轮 → 首轮来源 → OCR → 首轮回答 → 首轮问题」顺序裁剪，当前追问问题始终完整保留。范围 200–20000，默认 3000。' }),
                e(NumberField, { label: '追问历史轮数上限', value: form.maxFollowUpRounds, onChange: update('maxFollowUpRounds'), min: 1, max: 20, integer: true, hint: '追问时仅携带最近 N 个已完成轮次作为历史（仅取 done 轮）；浮窗最多允许 20 轮追问。范围 1–20，默认 6。' }),
                e(NumberField, { label: '待机触发时长（秒）', value: form.idleTimeoutSeconds, onChange: update('idleTimeoutSeconds'), min: 0, integer: true, hint: '浮窗空闲超过该时长后缩成圆形待机泡泡，点击可展开；0 表示不进入待机。范围 0–86400。' }),
                e(NumberField, { label: '待机动画间隔（秒）', value: form.idleAnimationIntervalSeconds, onChange: update('idleAnimationIntervalSeconds'), min: 1, integer: true, hint: '待机时罗小黑眨眼/打哈欠动画的基础间隔，实际触发会在此附近随机波动（±25%）。范围 1–3600。' }),
                e(NumberField, { label: '文件大小上限（字节）', value: form['file.maxFileBytes'], onChange: update('file.maxFileBytes'), min: 1024, integer: true, hint: '读取本地文件时允许的最大字节数，超过会提示文件过大。范围 1024–104857600（默认 10485760，即 10 MB）。' }),
                e(NumberField, { label: '文件文字上限（字符）', value: form['file.maxTextChars'], onChange: update('file.maxTextChars'), min: 100, integer: true, hint: '从文件读取到的文字上限，超出会截断并标注；实际发送仍受「OCR 文本上限」进一步限制。范围 100–200000（默认 20000）。' }),
                e(NumberField, { label: 'PDF 读取页数上限', value: form['file.maxPdfPages'], onChange: update('file.maxPdfPages'), min: 1, integer: true, hint: '读取 PDF 时最多渲染并 OCR 的页数（从第 1 页起）。范围 1–50（默认 5）。' }),
              )
            ),

            e('div', { className: 'sa-group' },
              e('div', { className: 'sa-group-title' }, 'DeepSeek 官网渠道'),
              e('p', { className: 'sa-group-sub' }, '通过 DeepSeek 官方账号/API Key 调官方 Messages API 的 web_search 服务端工具，由官方模型在调用内搜索并回答。'),
              e('div', { className: 'sa-grid' },
                e(TextField, { label: 'API 端点（baseUrl）', value: form['official.baseUrl'], onChange: update('official.baseUrl'), placeholder: 'https://api.deepseek.com/anthropic/v1/messages', hint: '留空用默认端点；也可用环境变量 DEEPSEEK_SEARCH_BASE_URL 覆盖。' }),
                e(TextField, { label: '模型', value: form['official.model'], onChange: update('official.model'), placeholder: 'deepseek-v4-flash' }),
                e(TextField, { label: 'API Key 环境变量名（不是 Key 本身）', value: form['official.apiKeyEnv'], onChange: update('official.apiKeyEnv'), placeholder: 'DEEPSEEK_API_KEY', hint: '优先使用 DeepSeek 账号登录凭据；账号不可用时从 DSH 凭据或该环境变量读取 API Key。这里填环境变量名，不要粘贴 sk- 开头的 Key。' }),
                e(NumberField, { label: '输入价（每百万 token）', value: form['official.inputPricePerMillion'], onChange: update('official.inputPricePerMillion'), step: 'any', hint: priceHint }),
                e(NumberField, { label: '输出价（每百万 token）', value: form['official.outputPricePerMillion'], onChange: update('official.outputPricePerMillion'), step: 'any', hint: priceHint }),
                e(NumberField, { label: 'maxUses（搜索工具最多调用次数）', value: form['official.maxUses'], onChange: update('official.maxUses'), min: 1, integer: true }),
                e(NumberField, { label: '搜索预留 token（每次搜索计费预留）', value: form['official.searchReserveTokens'], onChange: update('official.searchReserveTokens'), min: 0, integer: true }),
                e(NumberField, { label: '每次搜索附加费', value: form['official.extraFeePerSearch'], onChange: update('official.extraFeePerSearch'), min: 0, step: 'any' })
              )
            ),

            e('div', { className: 'sa-group' },
              e('div', { className: 'sa-group-title' }, 'DeepSeek Harness 渠道'),
              e('p', { className: 'sa-group-sub' }, '联网搜索使用 DSH Harness 的 ctx.web.search 取来源；模型默认使用 DSH 当前默认模型，也可填写 OpenAI 兼容的 API 地址与模型后直接调用该模型接口。不继承对话推理强度，硬设 maxTokens。'),
              e('div', { className: 'sa-grid' },
                e(TextField, { label: 'API 地址（OpenAI 兼容 baseUrl）', value: form['harness.baseUrl'], onChange: update('harness.baseUrl'), placeholder: '留空 = 跟随 DSH；例 https://api.deepseek.com/v1', hint: '填写后直接请求该地址的 /chat/completions（地址已以它结尾则直接使用）；不写协议时自动补 https://。' }),
                e(TextField, { label: '模型', value: form['harness.model'], onChange: update('harness.model'), placeholder: '留空跟随 DSH 当前默认模型', hint: '可留空：跟随 DSH 当前默认模型；填写后覆盖该模型 id（自定义 API 地址同样适用，不会继承 DSH 的推理档）。' }),
                e(TextField, { label: 'API Key 环境变量名（不是 Key 本身）', value: form['harness.apiKeyEnv'], onChange: update('harness.apiKeyEnv'), placeholder: 'DEEPSEEK_API_KEY', hint: '仅自定义 API 地址模式使用：优先读 DSH 凭据，再读该环境变量；都没有时不发 Authorization 头。这里填环境变量名，不要粘贴 sk- 开头的 Key。' }),
                e(NumberField, { label: '输入价（每百万 token）', value: form['harness.inputPricePerMillion'], onChange: update('harness.inputPricePerMillion'), step: 'any', hint: priceHint }),
                e(NumberField, { label: '输出价（每百万 token）', value: form['harness.outputPricePerMillion'], onChange: update('harness.outputPricePerMillion'), step: 'any', hint: priceHint }),
                e(NumberField, { label: '单次搜索费', value: form['harness.searchCostPerSearch'], onChange: update('harness.searchCostPerSearch'), min: 0, step: 'any', hint: '每次 Harness 搜索固定计入的附加费（无则填 0）。' }),
                e(NumberField, { label: '搜索预留 token（预检保守预留）', value: form['harness.searchReserveTokens'], onChange: update('harness.searchReserveTokens'), min: 0, integer: true, hint: '预检时额外按此 token 数计入输入成本；实际费用仍按真实 usage 核算（无则填 0）。' })
              )
            ),

            e('div', { className: 'sa-group' },
              e('div', { className: 'sa-group-head' },
                e('div', null,
                  e('div', { className: 'sa-group-title' }, '自定义搜索渠道'),
                  e('p', { className: 'sa-group-sub' }, '添加 Anthropic 兼容（Messages + web_search 服务端工具）或 OpenAI 兼容（ctx.web.search 取来源 + /chat/completions 回答）的搜索渠道。API Key 只从进程环境变量读取，设置页只保存变量名，不保存 Key 本身。')
                ),
                e('button', { className: 'sa-btn', type: 'button', onClick: addChannel, disabled: saving || channels.length >= MAX_CUSTOM_CHANNELS }, channels.length >= MAX_CUSTOM_CHANNELS ? '已达上限（20）' : '新增渠道')
              ),
              e('div', { className: 'sa-note', style: { marginTop: 0 } }, '已添加 ' + channels.length + ' / ' + MAX_CUSTOM_CHANNELS + ' 个自定义渠道。'),
              channels.length === 0 ? e('div', { className: 'sa-empty' }, '尚未添加自定义渠道。点击「新增渠道」开始配置；未添加时浮窗只显示 DeepSeek 官网与 DeepSeek Harness 两个内置渠道。') : null,
              channels.map((ch, index) => {
                const isDefault = form.defaultEngine === ch.id;
                const isPending = pendingDelete === index;
                const protocolLabel = ch.protocol === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容';
                return e('div', { key: ch.id, className: 'sa-channel' + (ch.enabled ? '' : ' disabled') + (isDefault ? ' is-default' : '') },
                  e('div', { className: 'sa-channel-head' },
                    e('span', { className: 'sa-channel-name', title: ch.name || ch.id }, String(ch.name || '').trim() || '未命名渠道'),
                    e('span', { className: 'sa-badge id' }, ch.id),
                    e('span', { className: 'sa-badge custom' }, protocolLabel),
                    isDefault ? e('span', { className: 'sa-badge default' }, '默认渠道') : null,
                    e('span', { className: 'sa-badge ' + (ch.enabled ? 'on' : 'off') }, ch.enabled ? '已启用' : '已停用'),
                    e('div', { className: 'sa-channel-actions' },
                      e('button', { className: 'sa-btn small', type: 'button', onClick: () => toggleChannel(index), disabled: saving }, ch.enabled ? '停用' : '启用'),
                      e('button', { className: 'sa-btn small' + (isDefault ? ' active' : ''), type: 'button', onClick: () => setDefaultChannel(index), disabled: saving || !ch.enabled || isDefault, title: '设为浮窗默认使用的搜索渠道' }, isDefault ? '默认渠道' : '设为默认'),
                      isPending ? e(React.Fragment, null,
                        e('button', { className: 'sa-btn small confirm', type: 'button', onClick: () => confirmDelete(index), disabled: saving }, '确认删除'),
                        e('button', { className: 'sa-btn small', type: 'button', onClick: cancelDelete, disabled: saving }, '取消')
                      ) : e('button', { className: 'sa-btn small danger', type: 'button', onClick: () => requestDelete(index), disabled: saving }, '删除')
                    )
                  ),
                  isPending ? e('div', { className: 'sa-channel-confirm' }, '确认删除该渠道？删除后其配置与密钥环境变量名会从预算文件中移除，正在进行的请求不受影响；如它是默认渠道，默认渠道将回退为 DeepSeek 官网。') : null,
                  e('div', { className: 'sa-grid' },
                    e(Field, { label: '渠道 ID（只读，自动生成）', hint: '保存后不可修改；用于状态与审计记录。' },
                      e('input', { type: 'text', value: ch.id, readOnly: true, spellCheck: false })
                    ),
                    e(TextField, { label: '渠道名称（1–40 字符）', value: ch.name, onChange: (v) => updateChannel(index, 'name', v), placeholder: '例：公司网关搜索' }),
                    e(Field, { label: '协议' },
                      e('select', { value: ch.protocol, onChange: (ev) => updateChannel(index, 'protocol', ev.target.value) },
                        e('option', { value: 'anthropic' }, 'Anthropic 兼容（Messages + web_search 工具）'),
                        e('option', { value: 'openai' }, 'OpenAI 兼容（ctx.web.search + /chat/completions）')
                      )
                    ),
                    e(TextField, { label: 'API 地址（baseUrl）', value: ch.baseUrl, onChange: (v) => updateChannel(index, 'baseUrl', v), placeholder: ch.protocol === 'openai' ? 'https://api.example.com/v1' : 'https://api.example.com/anthropic/v1', hint: ch.protocol === 'openai' ? '必填 http(s) 地址；自动请求 /chat/completions（已以它结尾则直接使用）。不要带查询参数或 #。' : '必填 http(s) 地址；自动请求 /messages（已以它结尾则直接使用）。不要带查询参数或 #。' }),
                    e(TextField, { label: '模型', value: ch.model, onChange: (v) => updateChannel(index, 'model', v), placeholder: ch.protocol === 'openai' ? '例：gpt-4o-mini / deepseek-chat' : '例：claude-sonnet-4-5', hint: '1–200 字符；作为该渠道请求体的 model 字段。' }),
                    e(TextField, { label: 'API Key 环境变量名（可留空，不是 Key 本身）', value: ch.apiKeyEnv, onChange: (v) => updateChannel(index, 'apiKeyEnv', v), placeholder: '例：MY_SEARCH_API_KEY', hint: '只填变量名，不要粘贴 Key；留空表示该渠道不发送鉴权头。仅从进程环境变量读取，不回退 DEEPSEEK_API_KEY，也不使用 DSH 登录凭据。' }),
                    e(NumberField, { label: '输入价（每百万 token，必填）', value: ch.inputPricePerMillion, onChange: (v) => updateChannel(index, 'inputPricePerMillion', v), step: 'any', hint: '必填且 >= 0；留空会在保存时被拒绝。' }),
                    e(NumberField, { label: '输出价（每百万 token，必填）', value: ch.outputPricePerMillion, onChange: (v) => updateChannel(index, 'outputPricePerMillion', v), step: 'any', hint: '必填且 >= 0；留空会在保存时被拒绝。' }),
                    e(NumberField, { label: '搜索预留 token', value: ch.searchReserveTokens, onChange: (v) => updateChannel(index, 'searchReserveTokens', v), min: 0, integer: true, hint: ch.protocol === 'openai' ? '预检保守预留，范围 0–200000；OpenAI 兼容默认 0。' : '预检保守预留，范围 0–200000；Anthropic 兼容默认 4000。' }),
                    e(NumberField, { label: '单次搜索费', value: ch.searchCostPerSearch, onChange: (v) => updateChannel(index, 'searchCostPerSearch', v), min: 0, step: 'any', hint: '每次搜索固定附加费，默认 0。' }),
                    e(NumberField, { label: 'maxUses（搜索工具最多调用次数）', value: ch.maxUses, onChange: (v) => updateChannel(index, 'maxUses', v), min: 1, integer: true, hint: '仅 Anthropic 兼容渠道使用，范围 1–20，默认 3。' }),
                    e(NumberField, { label: '超时（毫秒）', value: ch.timeoutMs, onChange: (v) => updateChannel(index, 'timeoutMs', v), min: 1000, integer: true, hint: '覆盖整段请求（取来源/图像分析/模型回答），范围 1000–120000，默认 60000。' })
                  )
                );
              })
            ),

            savedMsg ? e('div', { className: 'sa-banner ok' }, savedMsg) : null,
            saveError ? e('div', { className: 'sa-banner error' }, saveError) : null,
            e('div', { className: 'sa-actions' },
              e('button', { className: 'sa-btn primary', type: 'button', onClick: save, disabled: saving }, saving ? '保存中…' : '保存配置'),
              e('button', { className: 'sa-btn', type: 'button', onClick: load, disabled: saving || loading }, '重新加载'),
              e('button', { className: 'sa-btn', type: 'button', onClick: resetToDefaults, disabled: saving || !defaults }, '填入默认值'),
              e('span', { className: 'sa-note' }, '各渠道的 API 地址、模型、API Key 环境变量名与价格改动即时生效；当前默认渠道被停用或删除时，保存后浮窗会回退到新的默认渠道。不会自动重试失败请求。')
            )
          ) : null
        );
      }

      function apply(ctx) {
        ctx.slots.inject('settings.section', function* () {
          yield ctx.slots.register({
            name: 'settings.section',
            id: 'screen-ask-config',
            order: 32,
            label: () => '识屏搜索',
            inject: () => ({}),
          }, Settings);
        });
      }

      return { apply, inject, name };
    };
  }

  window.__ModuleLoader__.load({ id: 'dsh-screen-ask', factory: makeFactory() });
})();
