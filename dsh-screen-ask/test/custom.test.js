import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, validateConfig, IMAGE_QUERY_MAX_TOKENS } from '../src/config.js';
import { findChannel } from '../src/channels.js';
import {
  customAnthropicEndpoint, customOpenAiEndpoint, resolveCustomApiKey, redactSecret,
  withChannelTimeout, runCustomAnthropicSearch, runCustomOpenAiSearch,
} from '../src/custom.js';

const ENV_KEY = 'DSH_SCREEN_ASK_CUSTOM_TEST_KEY';
const OFFICIAL_KEY_ENV = 'DSH_SCREEN_ASK_OFFICIAL_TEST_KEY';

function makeChannel(overrides = {}) {
  const cfg = defaultConfig();
  cfg.customChannels = [{
    id: 'custom-abc12345', name: '测试渠道', protocol: 'anthropic',
    baseUrl: 'https://custom.example/v1', model: 'my-model', apiKeyEnv: ENV_KEY,
    inputPricePerMillion: 1, outputPricePerMillion: 2, maxUses: 5, timeoutMs: 5000,
    ...overrides,
  }];
  const validated = validateConfig(cfg);
  return { cfg: validated, channel: findChannel(validated, 'custom-abc12345') };
}

async function withEnv(vars, fn) {
  const saved = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function withKeepAlive(fn, ms = 2000) {
  const timer = setTimeout(() => {}, ms);
  try { return await fn(); } finally { clearTimeout(timer); }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

function anthropicPayload(overrides = {}) {
  return {
    content: [
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        content: [
          { type: 'web_search_result', url: 'https://a.example/1', title: 'A', snippet: 'snippet A', page_age: '2026-01-01' },
          { type: 'web_search_result', url: 'https://b.example/2', title: 'B', snippet: 'snippet B' },
        ],
      },
      { type: 'text', text: '答案正文' },
    ],
    usage: { input_tokens: 10, output_tokens: 5, server_tool_use: { web_search_requests: 1 } },
    ...overrides,
  };
}

function openAiPayload(content, usage = { prompt_tokens: 100, completion_tokens: 20 }) {
  return { choices: [{ message: { role: 'assistant', content } }], usage };
}

function openAiCtx(overrides = {}) {
  const searches = [];
  const ctx = {
    web: {
      searchReady: async () => true,
      search: async (args) => {
        searches.push(args);
        return { sources: [{ url: 'https://s1.example/1', title: 'S1', snippet: 'snippet 1' }] };
      },
    },
    credentials: { resolve: async () => { throw new Error('credentials must not be read for custom channels'); } },
    deepseekAccount: { resolveToken: async () => { throw new Error('deepseek account must not be used for custom channels'); } },
    ...overrides,
  };
  return { ctx, searches };
}

test('endpoint builders append /messages and /chat/completions without duplicating suffixes', () => {
  assert.equal(customAnthropicEndpoint({ baseUrl: 'https://a.example/v1' }), 'https://a.example/v1/messages');
  assert.equal(customAnthropicEndpoint({ baseUrl: 'https://a.example/v1///' }), 'https://a.example/v1/messages');
  assert.equal(customAnthropicEndpoint({ baseUrl: 'https://a.example/v1/messages' }), 'https://a.example/v1/messages');
  assert.equal(customAnthropicEndpoint({ baseUrl: '' }), '');
  assert.equal(customAnthropicEndpoint(null), '');
  assert.equal(customOpenAiEndpoint({ baseUrl: 'https://b.example/v1/' }), 'https://b.example/v1/chat/completions');
  assert.equal(customOpenAiEndpoint({ baseUrl: 'https://b.example/v1/chat/completions' }), 'https://b.example/v1/chat/completions');
  assert.equal(customOpenAiEndpoint({ baseUrl: '' }), '');
});

test('resolveCustomApiKey reads only the named env var and never falls back to DEEPSEEK_API_KEY', async () => {
  await withEnv({ [ENV_KEY]: undefined, DEEPSEEK_API_KEY: 'official-key-should-not-leak' }, () => {
    assert.equal(resolveCustomApiKey(ENV_KEY), undefined);
    assert.equal(resolveCustomApiKey(''), undefined);
    assert.equal(resolveCustomApiKey(null), undefined);
  });
  await withEnv({ [ENV_KEY]: '  custom-secret  ' }, () => {
    assert.equal(resolveCustomApiKey(ENV_KEY), 'custom-secret');
  });
});

test('redactSecret masks known secrets and common key shapes', () => {
  const raw = 'key=sk-abcdefgh12345678 Authorization: Bearer abcdefghijklmnop known-secret-value';
  const out = redactSecret(raw, ['known-secret-value']);
  assert.ok(!out.includes('sk-abcdefgh12345678'));
  assert.ok(!out.includes('abcdefghijklmnop'));
  assert.ok(!out.includes('known-secret-value'));
  assert.ok(out.includes('[已脱敏]'));
  assert.equal(redactSecret(undefined), '');
});

test('anthropic custom channel: env-only auth, custom endpoint/model/max_uses, redirect error, parsed answer', async () => {
  const { cfg, channel } = makeChannel();
  await withEnv({ [ENV_KEY]: 'custom-secret-123', DEEPSEEK_API_KEY: 'official-key-456', DEEPSEEK_SEARCH_BASE_URL: 'https://official.example' }, async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(anthropicPayload());
    };
    const result = await runCustomAnthropicSearch({ ctx: {}, config: cfg, channel, text: '屏幕文字问题', fetchImpl });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://custom.example/v1/messages');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.redirect, 'error');
    const headers = calls[0].init.headers;
    assert.equal(headers['x-api-key'], 'custom-secret-123');
    assert.equal(headers.authorization, 'Bearer custom-secret-123');
    assert.equal(headers['x-dsh-auth-token'], undefined);
    assert.equal(headers['anthropic-version'], '2023-06-01');
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, 'my-model');
    assert.equal(body.max_tokens, cfg.maxAnswerTokens);
    assert.deepEqual(body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }]);
    assert.equal(body.thinking.type, 'disabled');
    assert.ok(body.messages[0].content[0].text.includes('屏幕文字问题'));
    assert.equal(result.answer, '答案正文');
    assert.equal(result.sources.length, 2);
    assert.equal(result.sources[0].url, 'https://a.example/1');
    assert.equal(result.usage.inputTokens, 10);
    assert.equal(result.usage.outputTokens, 5);
    assert.equal(result.usage.searchRequests, 1);
    assert.equal(result.query, '');
  });
});

test('anthropic custom channel: empty apiKeyEnv sends no auth header at all (no DEEPSEEK/DSH fallback)', async () => {
  const { cfg, channel } = makeChannel({ apiKeyEnv: '' });
  await withEnv({ DEEPSEEK_API_KEY: 'official-key-456', [ENV_KEY]: 'unused-key' }, async () => {
    const calls = [];
    const fetchImpl = async (url, init) => { calls.push({ url, init }); return jsonResponse(anthropicPayload()); };
    await runCustomAnthropicSearch({ ctx: {}, config: cfg, channel, text: '问题', fetchImpl });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers['x-api-key'], undefined);
    assert.equal(calls[0].init.headers.authorization, undefined);
    assert.equal(calls[0].init.headers['x-dsh-auth-token'], undefined);
  });
});

test('anthropic custom channel: configured env var missing fails CUSTOM_SEARCH_UNAVAILABLE without fetching', async () => {
  const { cfg, channel } = makeChannel();
  await withEnv({ [ENV_KEY]: undefined, DEEPSEEK_API_KEY: 'official-key-456' }, async () => {
    let fetchCalls = 0;
    const fetchImpl = async () => { fetchCalls++; return jsonResponse(anthropicPayload()); };
    await assert.rejects(
      () => runCustomAnthropicSearch({ ctx: {}, config: cfg, channel, text: '问题', fetchImpl }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_UNAVAILABLE');
        assert.ok(error.message.includes(ENV_KEY));
        assert.equal(error.detail.engine, 'custom-abc12345');
        assert.equal(error.detail.engineName, '测试渠道');
        assert.equal(error.detail.apiKeyEnv, ENV_KEY);
        return true;
      },
    );
    assert.equal(fetchCalls, 0);
  });
});

test('anthropic custom channel maps network / auth / rate-limit / server / bad-json / parse errors to CUSTOM_SEARCH_FAILED', async () => {
  const { cfg, channel } = makeChannel();
  const run = (fetchImpl, opts = {}) => runCustomAnthropicSearch({ ctx: {}, config: cfg, channel, text: '问题', fetchImpl, ...opts });
  await withEnv({ [ENV_KEY]: 'secret-key-abcdefgh' }, async () => {
    await assert.rejects(() => run(async () => { throw new TypeError('fetch failed secret-key-abcdefgh sk-zzzzzzzzzzzz'); }), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('无法连接'));
      assert.ok(!error.message.includes('secret-key-abcdefgh'));
      assert.ok(!String(error.detail.cause).includes('secret-key-abcdefgh'));
      assert.ok(!String(error.detail.cause).includes('sk-zzzzzzzzzzzz'));
      assert.equal(error.detail.engine, 'custom-abc12345');
      return true;
    });

    await assert.rejects(() => run(async () => jsonResponse({ error: { message: 'bad key sk-abcdefgh12345678' } }, 401)), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('鉴权失败'));
      assert.ok(error.message.includes(ENV_KEY));
      assert.equal(error.detail.status, 401);
      assert.ok(!error.message.includes('sk-abcdefgh12345678'));
      return true;
    });

    await assert.rejects(() => run(async () => jsonResponse({ error: { message: 'slow down' } }, 429)), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('429'));
      assert.equal(error.detail.status, 429);
      return true;
    });

    const longBody = JSON.stringify({ error: { message: 'oops ' + 'x'.repeat(200) + ' sk-abcdefgh12345678 ' + 'y'.repeat(300) } });
    await assert.rejects(() => run(async () => new Response(longBody, { status: 500 })), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('接口返回错误（HTTP 500）'));
      assert.ok(!error.message.includes('sk-abcdefgh12345678'));
      assert.ok(error.message.length <= 500);
      assert.equal(error.detail.status, 500);
      return true;
    });

    await assert.rejects(() => run(async () => new Response('not-json', { status: 200 })), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('无法解析'));
      return true;
    });

    // 文字路径无搜索结果但有非空答案：知识兜底并标记 knowledgeFallback（与官网/短词契约一致）。
    const fallback = await run(async () => jsonResponse({ content: [{ type: 'text', text: 'hello' }], usage: {} }));
    assert.equal(fallback.answer, 'hello');
    assert.deepEqual(fallback.sources, []);
    assert.equal(fallback.knowledgeFallback, true);
    // 显式 allowNoSources:false（如追问）保持严格失败。
    await assert.rejects(() => run(async () => jsonResponse({ content: [{ type: 'text', text: 'hello' }], usage: {} }), { allowNoSources: false }), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('没有返回联网搜索结果'));
      assert.equal(error.detail.engine, 'custom-abc12345');
      assert.equal(error.detail.engineName, '测试渠道');
      return true;
    });

    await assert.rejects(() => run(async () => jsonResponse(anthropicPayload({ content: [{ type: 'web_search_tool_result', content: [{ type: 'web_search_result', url: 'https://a.example/1' }] }, { type: 'text', text: '   ' }], usage: {} }))), (error) => {
      assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
      assert.ok(error.message.includes('未返回答案文本'));
      return true;
    });
  });
});

test('anthropic custom channel timeout covers the whole call and reports CUSTOM_SEARCH_FAILED; external abort reports ABORTED', async () => {
  const { cfg, channel } = makeChannel();
  channel.timeoutMs = 30; // 已通过配置校验；测试里缩短超时以加快验证。
  await withEnv({ [ENV_KEY]: 'secret-key-abcdefgh' }, async () => {
    const fetchImpl = (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
    await withKeepAlive(async () => {
      const started = Date.now();
      await assert.rejects(
        () => runCustomAnthropicSearch({ ctx: {}, config: cfg, channel, text: '问题', fetchImpl }),
        (error) => {
          assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
          assert.ok(error.message.includes('30 毫秒'));
          assert.equal(error.detail.timeoutMs, 30);
          assert.equal(error.detail.engine, 'custom-abc12345');
          return true;
        },
      );
      assert.ok(Date.now() - started < 2000);
    });

    const controller = new AbortController();
    controller.abort();
    let fetchCalls = 0;
    await assert.rejects(
      () => runCustomAnthropicSearch({ ctx: {}, config: cfg, channel, text: '问题', signal: controller.signal, fetchImpl: async () => { fetchCalls++; return jsonResponse(anthropicPayload()); } }),
      (error) => error.code === 'ABORTED',
    );
    assert.equal(fetchCalls, 0);
  });
});

test('withChannelTimeout maps timeout to the configured code and external abort to ABORTED', async () => {
  await withKeepAlive(async () => {
    const value = await withChannelTimeout(async () => 'ok', 100, { label: 'X', meta: { engine: 'custom-abc12345' } });
    assert.equal(value, 'ok');
    await assert.rejects(
      () => withChannelTimeout(() => new Promise(() => {}), 20, { label: '自定义搜索渠道「测试渠道」', meta: { engine: 'custom-abc12345' } }),
      (error) => error.code === 'CUSTOM_SEARCH_FAILED' && error.message.includes('20 毫秒') && error.detail.timeoutMs === 20 && error.detail.engine === 'custom-abc12345',
    );
    const controller = new AbortController();
    const pending = withChannelTimeout(() => new Promise(() => {}), 5000, { signal: controller.signal, label: 'X' });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(() => pending, (error) => error.code === 'ABORTED');
  });
});

test('openai custom channel: env-only key, ctx.web.search sources, custom /chat/completions and usage', async () => {
  const { cfg, channel } = makeChannel({ protocol: 'openai', baseUrl: 'https://oa.example/v1/', model: 'oa-model' });
  await withEnv({ [ENV_KEY]: 'oa-secret-key', DEEPSEEK_API_KEY: 'official-key-456', DEEPSEEK_SEARCH_BASE_URL: 'https://official.example' }, async () => {
    const { ctx, searches } = openAiCtx();
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(openAiPayload('模型生成的答案'));
    };
    const sources = [];
    const deltas = [];
    const result = await runCustomOpenAiSearch({
      ctx, config: cfg, channel, text: '屏幕问题', query: '屏幕问题', provider: 'deepseek-account',
      onSources: (s) => sources.push(s), onDelta: (d) => deltas.push(d), fetchImpl,
    });
    assert.equal(searches.length, 1);
    assert.equal(searches[0].query, '屏幕问题');
    assert.equal(searches[0].maxResults, cfg.maxSources);
    assert.equal(searches[0].llmProvider, 'deepseek-account');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://oa.example/v1/chat/completions');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.redirect, 'error');
    assert.equal(calls[0].init.headers.authorization, 'Bearer oa-secret-key');
    assert.equal(calls[0].init.headers['x-api-key'], undefined);
    assert.equal(calls[0].init.headers['x-dsh-auth-token'], undefined);
    const body = JSON.parse(calls[0].init.body);
    assert.equal(body.model, 'oa-model');
    assert.equal(body.max_tokens, cfg.maxAnswerTokens);
    assert.equal(body.messages[0].role, 'system');
    assert.equal(body.messages[1].role, 'user');
    assert.ok(body.messages[1].content.includes('屏幕问题'));
    assert.ok(body.messages[1].content.includes('https://s1.example/1'));
    assert.equal(result.answer, '模型生成的答案');
    assert.equal(result.query, '屏幕问题');
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].url, 'https://s1.example/1');
    assert.equal(result.usage.inputTokens, 100);
    assert.equal(result.usage.outputTokens, 20);
    assert.equal(result.usage.searchRequests, 1);
    assert.deepEqual(sources.map((s) => s[0].url), ['https://s1.example/1']);
    assert.deepEqual(deltas, ['模型生成的答案']);
  });
});

test('openai custom channel image: analyzes screenshot at the same custom endpoint then answers with search sources', async () => {
  const { cfg, channel } = makeChannel({ protocol: 'openai', baseUrl: 'https://oa.example/v1', model: 'oa-model' });
  await withEnv({ [ENV_KEY]: 'oa-secret-key' }, async () => {
    const { ctx, searches } = openAiCtx();
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      if (calls.length === 1) {
        return jsonResponse(openAiPayload(JSON.stringify({ description: '图中有只猫', query: '图中是什么猫' }), { prompt_tokens: 100, completion_tokens: 20 }));
      }
      return jsonResponse(openAiPayload('图中是一只猫', { prompt_tokens: 300, completion_tokens: 50 }));
    };
    const image = { mimeType: 'image/png', data: 'QUJD', dataUrl: 'data:image/png;base64,QUJD', bytes: 3 };
    const sources = [];
    const result = await runCustomOpenAiSearch({
      ctx, config: cfg, channel, text: '', query: '', image, provider: 'deepseek-account',
      onSources: (s) => sources.push(s), fetchImpl,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://oa.example/v1/chat/completions');
    assert.equal(calls[1].url, 'https://oa.example/v1/chat/completions');
    assert.equal(calls[0].init.headers.authorization, 'Bearer oa-secret-key');
    assert.equal(calls[1].init.headers.authorization, 'Bearer oa-secret-key');
    const body1 = JSON.parse(calls[0].init.body);
    assert.equal(body1.max_tokens, IMAGE_QUERY_MAX_TOKENS);
    const content1 = body1.messages[1].content;
    assert.ok(Array.isArray(content1));
    const imagePart = content1.find((part) => part.type === 'image_url');
    assert.equal(imagePart.image_url.url, 'data:image/png;base64,QUJD');
    const body2 = JSON.parse(calls[1].init.body);
    assert.equal(body2.model, 'oa-model');
    assert.equal(body2.max_tokens, cfg.maxAnswerTokens);
    const content2 = body2.messages[1].content;
    assert.ok(content2.includes('图中有只猫'));
    assert.ok(content2.includes('图中是什么猫'));
    assert.ok(content2.includes('https://s1.example/1'));
    assert.equal(searches.length, 1);
    assert.equal(searches[0].query, '图中是什么猫');
    assert.equal(result.answer, '图中是一只猫');
    assert.equal(result.query, '图中是什么猫');
    assert.equal(result.usage.inputTokens, 400);
    assert.equal(result.usage.outputTokens, 70);
    assert.equal(result.usage.searchRequests, 1);
    assert.equal(sources.length, 1);
  });
});

test('openai custom channel: missing env fails CUSTOM_SEARCH_UNAVAILABLE; no DeepSeek account search fallback on auth error', async () => {
  const { cfg, channel } = makeChannel({ protocol: 'openai', baseUrl: 'https://oa.example/v1', model: 'oa-model' });
  await withEnv({ [ENV_KEY]: undefined, DEEPSEEK_API_KEY: 'official-key-456' }, async () => {
    const { ctx, searches } = openAiCtx();
    let fetchCalls = 0;
    await assert.rejects(
      () => runCustomOpenAiSearch({ ctx, config: cfg, channel, text: '问题', query: '问题', fetchImpl: async () => { fetchCalls++; return jsonResponse(openAiPayload('x')); } }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_UNAVAILABLE');
        assert.equal(error.detail.apiKeyEnv, ENV_KEY);
        assert.equal(error.detail.engine, 'custom-abc12345');
        return true;
      },
    );
    assert.equal(fetchCalls, 0);
    assert.equal(searches.length, 0);
  });

  await withEnv({ [ENV_KEY]: 'oa-secret-key' }, async () => {
    let accountTokenCalls = 0;
    const { ctx } = openAiCtx({
      web: {
        searchReady: async () => true,
        search: async () => { throw Object.assign(new Error('HTTP 401 unauthorized sk-abcdefgh12345678'), { status: 401 }); },
      },
      deepseekAccount: { resolveToken: async () => { accountTokenCalls++; return 'account-token'; } },
    });
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ results: [{ url: 'https://fallback.example/1' }] });
    };
    await assert.rejects(
      () => runCustomOpenAiSearch({ ctx, config: cfg, channel, text: '问题', query: '问题', fetchImpl }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
        assert.ok(error.message.includes('联网搜索失败'));
        assert.ok(error.message.includes('测试渠道'));
        assert.equal(error.detail.engine, 'custom-abc12345');
        assert.equal(error.detail.engineName, '测试渠道');
        assert.ok(!error.message.includes('sk-abcdefgh12345678'));
        return true;
      },
    );
    assert.equal(accountTokenCalls, 0);
    assert.equal(calls.length, 0, 'must not call DeepSeek account Search API fallback');
  });
});

test('openai custom channel: timeout, model-auth error, empty answer and missing web service map to custom codes', async () => {
  const { cfg, channel } = makeChannel({ protocol: 'openai', baseUrl: 'https://oa.example/v1', model: 'oa-model' });
  channel.timeoutMs = 25; // 已通过配置校验；测试里缩短超时以加快验证。
  await withEnv({ [ENV_KEY]: 'oa-secret-key' }, async () => {
    // timeout during the model call
    const { ctx, searches } = openAiCtx();
    const hangingFetch = (url, init) => new Promise((resolve, reject) => {
      if (init.signal.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    await withKeepAlive(async () => {
      await assert.rejects(
        () => runCustomOpenAiSearch({ ctx, config: cfg, channel, text: '问题', query: '问题', fetchImpl: hangingFetch }),
        (error) => {
          assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
          assert.ok(error.message.includes('25 毫秒'));
          assert.equal(error.detail.timeoutMs, 25);
          assert.equal(error.detail.engine, 'custom-abc12345');
          return true;
        },
      );
      assert.equal(searches.length, 1);
    });

    // 401 from the custom model API
    const authCtx = openAiCtx();
    await assert.rejects(
      () => runCustomOpenAiSearch({
        ctx: authCtx.ctx, config: cfg, channel, text: '问题', query: '问题',
        fetchImpl: async () => jsonResponse({ error: { message: 'bad key sk-abcdefgh12345678' } }, 401),
      }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
        assert.ok(error.message.includes('鉴权失败（HTTP 401）'));
        assert.ok(error.message.includes('API Key 环境变量'));
        assert.ok(!error.message.includes('sk-abcdefgh12345678'));
        assert.equal(error.detail.status, 401);
        assert.equal(error.detail.engine, 'custom-abc12345');
        return true;
      },
    );

    // empty answer text
    const emptyCtx = openAiCtx();
    await assert.rejects(
      () => runCustomOpenAiSearch({
        ctx: emptyCtx.ctx, config: cfg, channel, text: '问题', query: '问题',
        fetchImpl: async () => jsonResponse(openAiPayload('   ')),
      }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
        assert.ok(error.message.includes('未返回答案文本'));
        assert.equal(error.detail.engine, 'custom-abc12345');
        return true;
      },
    );

    // missing web search service
    await assert.rejects(
      () => runCustomOpenAiSearch({ ctx: {}, config: cfg, channel, text: '问题', query: '问题', fetchImpl: async () => jsonResponse(openAiPayload('x')) }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_UNAVAILABLE');
        assert.equal(error.detail.engine, 'custom-abc12345');
        return true;
      },
    );

    // no sources came back from web search
    const noSourceCtx = openAiCtx({ web: { searchReady: async () => true, search: async () => ({ sources: [] }) } });
    let fetchCalls = 0;
    await assert.rejects(
      () => runCustomOpenAiSearch({ ctx: noSourceCtx.ctx, config: cfg, channel, text: '问题', query: '问题', fetchImpl: async () => { fetchCalls++; return jsonResponse(openAiPayload('x')); } }),
      (error) => {
        assert.equal(error.code, 'CUSTOM_SEARCH_FAILED');
        assert.ok(error.message.includes('未搜索到可用来源'));
        assert.equal(error.detail.engine, 'custom-abc12345');
        return true;
      },
    );
    assert.equal(fetchCalls, 0);
  });
});
