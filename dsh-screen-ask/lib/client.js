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
    { path: 'idleTimeoutSeconds', label: '待机触发时长（秒）', int: true, min: 0 },
    { path: 'idleAnimationIntervalSeconds', label: '待机动画间隔（秒）', int: true, min: 1 },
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
    put('defaultEngine', config && config.defaultEngine === 'harness' ? 'harness' : 'official');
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

  function formToConfig(form) {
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
    const cfg = {
      defaultEngine: form.defaultEngine === 'harness' ? 'harness' : 'official',
      limitEnabled: !!form.limitEnabled,
      currency: String(form.currency || '').trim(),
      maxCostPerSearch: parseNum(form.maxCostPerSearch, '单次搜索花费上限', false),
      maxOcrChars: parseNum(form.maxOcrChars, 'OCR 文本上限', true),
      maxAnswerTokens: parseNum(form.maxAnswerTokens, '回答 token 上限', true),
      maxSources: parseNum(form.maxSources, '来源数量上限', true),
      sourceSnippetChars: parseNum(form.sourceSnippetChars, '来源摘要字符上限', true),
      idleTimeoutSeconds: parseNum(form.idleTimeoutSeconds, '待机触发时长', true),
      idleAnimationIntervalSeconds: parseNum(form.idleAnimationIntervalSeconds, '待机动画间隔', true),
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
    return { version: 1, ...cfg };
  }

  function normalizeBaseUrl(raw) {
    const text = String(raw == null ? '' : raw).trim();
    if (text === '') return '';
    return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text) ? text : 'https://' + text;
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
          try {
            const res = await fetch(apiBase() + '/config', { method: 'GET', credentials: 'same-origin', headers: { Accept: 'application/json' } });
            let data = null;
            try { data = await res.json(); } catch { data = null; }
            if (!data || typeof data !== 'object') throw new Error('接口返回异常（HTTP ' + res.status + '）');
            if (data.path) setConfigPath(String(data.path));
            if (data.defaults) setDefaults(data.defaults);
            if (data.ok) {
              setForm(configToForm(data.config));
            } else {
              setForm(configToForm(data.defaults || data.config || null));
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

        const save = useCallback(async () => {
          setSavedMsg(null);
          setSaveError(null);
          let config;
          try {
            config = formToConfig(form);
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
              if (data.path) setConfigPath(String(data.path));
              setLoadError(null);
              setSavedMsg('已保存。新的上限与价格只影响之后的请求，正在进行的请求沿用开始时读取的配置。');
            } else {
              const msg = data && data.error && data.error.message ? data.error.message : ('保存失败（HTTP ' + res.status + '）');
              setSaveError(msg);
            }
          } catch (error) {
            setSaveError('保存失败：' + (error instanceof Error ? error.message : String(error)));
          } finally {
            setSaving(false);
          }
        }, [form]);

        const resetToDefaults = () => {
          if (defaults) {
            setForm(configToForm(defaults));
            setSavedMsg(null);
            setSaveError(null);
          }
        };

        const priceHint = '每百万 token 单价（按配置货币）。留空 = 未配置：预检会拒绝并提示 PRICE_MISSING，不按 0 元放行。';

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
                    e('option', { value: 'official' }, 'DeepSeek 官网（默认）'),
                    e('option', { value: 'harness' }, 'DeepSeek Harness')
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
                e(NumberField, { label: '待机触发时长（秒）', value: form.idleTimeoutSeconds, onChange: update('idleTimeoutSeconds'), min: 0, integer: true, hint: '浮窗空闲超过该时长后缩成圆形待机泡泡，点击可展开；0 表示不进入待机。范围 0–86400。' }),
                e(NumberField, { label: '待机动画间隔（秒）', value: form.idleAnimationIntervalSeconds, onChange: update('idleAnimationIntervalSeconds'), min: 1, integer: true, hint: '待机时罗小黑眨眼/打哈欠动画的基础间隔，实际触发会在此附近随机波动（±25%）。范围 1–3600。' })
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

            savedMsg ? e('div', { className: 'sa-banner ok' }, savedMsg) : null,
            saveError ? e('div', { className: 'sa-banner error' }, saveError) : null,
            e('div', { className: 'sa-actions' },
              e('button', { className: 'sa-btn primary', type: 'button', onClick: save, disabled: saving }, saving ? '保存中…' : '保存配置'),
              e('button', { className: 'sa-btn', type: 'button', onClick: load, disabled: saving || loading }, '重新加载'),
              e('button', { className: 'sa-btn', type: 'button', onClick: resetToDefaults, disabled: saving || !defaults }, '填入默认值'),
              e('span', { className: 'sa-note' }, '各渠道的 API 地址、模型、API Key 环境变量与价格改动即时生效，不会自动重试失败请求。')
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
