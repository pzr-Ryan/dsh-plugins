import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, OFFICIAL_IMAGE_INSTRUCTIONS } from '../src/config.js';
import {
  officialBaseUrl, officialEndpoint, buildOfficialBody, parseOfficialResponse,
  resolveOfficialAuth, runOfficialSearch, DEEPSEEK_DEFAULT_BASE_URL,
} from '../src/official.js';

function cfg(extra = {}) {
  const c = defaultConfig();
  c.official = { ...c.official, inputPricePerMillion: 1, outputPricePerMillion: 2, maxUses: 3, ...(extra.official || {}) };
  return c;
}

function okPayload(overrides = {}) {
  return {
    content: [
      {
        type: 'web_search_tool_result',
        tool_use_id: 'srvtoolu_1',
        content: [
          { type: 'web_search_result', url: 'https://a.example/1', title: 'A', snippet: 'snippet A', page_age: '2026-01-01' },
          { type: 'web_search_result', url: 'https://a.example/1', title: 'dup', snippet: 'dup' },
          { type: 'web_search_result', url: 'https://b.example/2', title: 'B', snippet: 'x'.repeat(50) },
        ],
      },
      { type: 'text', text: '答案正文', citations: [{ url: 'https://c.example/3', cited_text: '引用片段' }] },
    ],
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1, server_tool_use: { web_search_requests: 2 } },
    ...overrides,
  };
}

test('endpoint uses config baseUrl, env fallback, then default', () => {
  const old = process.env.DEEPSEEK_SEARCH_BASE_URL;
  try {
    delete process.env.DEEPSEEK_SEARCH_BASE_URL;
    assert.equal(officialBaseUrl(defaultConfig()), DEEPSEEK_DEFAULT_BASE_URL);
    assert.equal(officialEndpoint(defaultConfig()), DEEPSEEK_DEFAULT_BASE_URL + '/messages');
    assert.equal(officialEndpoint(cfg({ official: { baseUrl: 'https://proxy.example/v1///' } })), 'https://proxy.example/v1/messages');
    process.env.DEEPSEEK_SEARCH_BASE_URL = 'https://env.example/anthropic/v1/';
    assert.equal(officialBaseUrl(defaultConfig()), 'https://env.example/anthropic/v1');
    assert.equal(officialEndpoint(cfg({ official: { baseUrl: 'https://proxy.example/v1' } })), 'https://proxy.example/v1/messages');
  } finally {
    if (old === undefined) delete process.env.DEEPSEEK_SEARCH_BASE_URL; else process.env.DEEPSEEK_SEARCH_BASE_URL = old;
  }
});

test('body uses configured model, max tokens, server web_search tool and max_uses', () => {
  const c = cfg();
  c.official.model = 'deepseek-v4-flash';
  c.maxAnswerTokens = 600;
  const body = buildOfficialBody(c, '屏幕文字');
  assert.equal(body.model, 'deepseek-v4-flash');
  assert.equal(body.max_tokens, 600);
  assert.deepEqual(body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }]);
  assert.equal(body.thinking.type, 'disabled');
  assert.equal(body.messages.length, 1);
  assert.equal(body.messages[0].role, 'user');
  assert.ok(body.messages[0].content[0].text.includes('屏幕文字'));
});

test('parseOfficialResponse extracts answer, deduped sources, citation snippet and normalized usage', () => {
  const c = cfg();
  c.maxSources = 2;
  c.sourceSnippetChars = 10;
  const result = parseOfficialResponse(okPayload(), c);
  assert.equal(result.answer, '答案正文');
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].url, 'https://a.example/1');
  assert.equal(result.sources[0].snippet, 'snippet A');
  assert.equal(result.sources[0].publishedAt, '2026-01-01');
  assert.equal(result.sources[1].snippet, 'x'.repeat(10));
  assert.equal(result.usage.inputTokens, 13);
  assert.equal(result.usage.outputTokens, 5);
  assert.equal(result.usage.cacheReadTokens, 2);
  assert.equal(result.usage.cacheWriteTokens, 1);
  assert.equal(result.usage.searchRequests, 2);
  assert.equal(result.usage.missing, false);

  const withCitation = okPayload();
  withCitation.content[0].content = [{ type: 'web_search_result', url: 'https://c.example/3', title: 'C', snippet: '' }];
  c.maxSources = 4;
  c.sourceSnippetChars = 50;
  const r2 = parseOfficialResponse(withCitation, c);
  assert.equal(r2.sources[0].snippet, '引用片段');
});

test('parseOfficialResponse handles missing usage and fails without search results/answer', () => {
  const c = cfg();
  const noUsage = okPayload({ usage: undefined });
  const r = parseOfficialResponse(noUsage, c);
  assert.equal(r.usage.missing, true);
  assert.equal(r.usage.searchRequests, 1);

  const noSearch = okPayload({ content: [{ type: 'text', text: '直接回答' }] });
  assert.throws(() => parseOfficialResponse(noSearch, c), (e) => e.code === 'OFFICIAL_SEARCH_FAILED');
  const noAnswer = okPayload({ content: [{ type: 'web_search_tool_result', content: [] }] });
  assert.throws(() => parseOfficialResponse(noAnswer, c), (e) => e.code === 'OFFICIAL_SEARCH_FAILED');
  assert.throws(() => parseOfficialResponse({}, c), (e) => e.code === 'OFFICIAL_SEARCH_FAILED');
});

test('resolveOfficialAuth prefers account token over API key and rejects missing auth', async () => {
  const calls = { account: [], reject: [], resolve: [] };
  const ctx = {
    get(name) {
      if (name === 'deepseekAccount') return { resolveToken: async (ep) => { calls.account.push(ep); return 'account-token'; }, rejectToken: async (t) => { calls.reject.push(t); } };
      if (name === 'credentials') return { resolve: async (ref) => { calls.resolve.push(ref); return { value: 'api-key-cred', source: 'stored' }; } };
      return undefined;
    },
  };
  const auth = await resolveOfficialAuth(ctx, 'https://api.example/messages', (k) => 'REF:' + k);
  assert.equal(auth.kind, 'account');
  assert.deepEqual(auth.headers, { 'x-dsh-auth-token': 'account-token' });
  assert.equal(calls.resolve.length, 0);

  const keyCtx = {
    get(name) {
      if (name === 'credentials') return { resolve: async (ref) => { calls.resolve.push(ref); return { value: 'api-key-cred', source: 'stored' }; } };
      return undefined;
    },
  };
  const auth2 = await resolveOfficialAuth(keyCtx, 'https://api.example/messages', (k) => 'REF:' + k);
  assert.equal(auth2.kind, 'api-key');
  assert.deepEqual(auth2.headers, { 'x-api-key': 'api-key-cred', authorization: 'Bearer api-key-cred' });
  assert.deepEqual(calls.resolve, ['REF:DEEPSEEK_API_KEY']);

  await assert.rejects(resolveOfficialAuth({ get: () => undefined }, 'https://api.example/messages'), (e) => e.code === 'OFFICIAL_SEARCH_UNAVAILABLE');
});

test('runOfficialSearch sends expected request and returns parsed result', async () => {
  const oldKey = process.env.DEEPSEEK_API_KEY;
  delete process.env.DEEPSEEK_API_KEY;
  try {
    let seen;
    const ctx = {
      get(name) {
        if (name === 'deepseekAccount') return { resolveToken: async () => 'tok-1' };
        return undefined;
      },
    };
    const result = await runOfficialSearch({
      ctx, config: cfg(), text: '问题文本',
      fetchImpl: async (url, init) => {
        seen = { url, init, body: JSON.parse(init.body) };
        return { ok: true, status: 200, json: async () => okPayload() };
      },
      credentialRef: () => ({ key: 'DEEPSEEK_API_KEY' }),
    });
    assert.equal(seen.url, DEEPSEEK_DEFAULT_BASE_URL + '/messages');
    assert.equal(seen.init.method, 'POST');
    assert.equal(seen.init.redirect, 'error');
    assert.equal(seen.init.headers['x-dsh-auth-token'], 'tok-1');
    assert.equal(seen.init.headers['anthropic-version'], '2023-06-01');
    assert.equal(seen.init.headers['x-api-key'], undefined);
    assert.ok(seen.body.messages[0].content[0].text.includes('问题文本'));
    assert.deepEqual(seen.body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }]);
    assert.equal(result.answer, '答案正文');
    assert.equal(result.sources.length, 2);
  } finally {
    if (oldKey !== undefined) process.env.DEEPSEEK_API_KEY = oldKey;
  }
});

test('runOfficialSearch maps auth/http/network/abort errors without retrying', async () => {
  const ctx = { get(name) { if (name === 'deepseekAccount') return { resolveToken: async () => 'tok' }; return undefined; } };
  let calls = 0;
  const makeFetch = (status, body) => async () => { calls++; return { ok: false, status, text: async () => body || '' }; };
  await assert.rejects(runOfficialSearch({ ctx, config: cfg(), text: 'x', fetchImpl: makeFetch(401, '{"error":{"message":"bad"}}') }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED' && e.message.includes('登录凭据'));
  await assert.rejects(runOfficialSearch({ ctx, config: cfg(), text: 'x', fetchImpl: makeFetch(403) }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED' && e.message.includes('403'));
  await assert.rejects(runOfficialSearch({ ctx, config: cfg(), text: 'x', fetchImpl: makeFetch(429) }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED' && e.message.includes('429'));
  await assert.rejects(runOfficialSearch({ ctx, config: cfg(), text: 'x', fetchImpl: makeFetch(500, '{"error":"boom"}') }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED' && e.message.includes('500'));
  await assert.rejects(runOfficialSearch({ ctx, config: cfg(), text: 'x', fetchImpl: async () => { throw new Error('network down'); } }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED');
  assert.equal(calls, 4);

  let rejectedToken;
  const badCtx = { get(name) { if (name === 'deepseekAccount') return { resolveToken: async () => 'expired', rejectToken: async (t) => { rejectedToken = t; } }; return undefined; } };
  await assert.rejects(runOfficialSearch({ ctx: badCtx, config: cfg(), text: 'x', fetchImpl: makeFetch(401) }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED' && e.message.includes('登录凭据'));
  assert.equal(rejectedToken, 'expired');

  const ac = new AbortController();
  ac.abort();
  await assert.rejects(runOfficialSearch({ ctx, config: cfg(), text: 'x', signal: ac.signal, fetchImpl: async () => { throw new Error('should not fetch'); } }), (e) => e.code === 'ABORTED');

  const ac2 = new AbortController();
  await assert.rejects(runOfficialSearch({
    ctx, config: cfg(), text: 'x', signal: ac2.signal,
    fetchImpl: async () => { const err = new Error('aborted'); err.name = 'AbortError'; ac2.abort(); throw err; },
  }), (e) => e.code === 'ABORTED');
});

test('resolveOfficialAuth uses configured apiKeyEnv for credentials and env fallback', async () => {
  const old = process.env.MY_OFFICIAL_KEY;
  process.env.MY_OFFICIAL_KEY = 'env-official-key';
  try {
    const refs = [];
    const ctx = {
      get(name) {
        if (name === 'credentials') return { resolve: async (ref) => { refs.push(ref); return undefined; } };
        return undefined;
      },
    };
    const auth = await resolveOfficialAuth(ctx, 'https://api.example/messages', (k) => 'REF:' + k, 'MY_OFFICIAL_KEY');
    assert.equal(auth.kind, 'api-key');
    assert.equal(auth.headers['x-api-key'], 'env-official-key');
    assert.deepEqual(refs, ['REF:MY_OFFICIAL_KEY']);
  } finally {
    if (old === undefined) delete process.env.MY_OFFICIAL_KEY; else process.env.MY_OFFICIAL_KEY = old;
  }
});

test('official image mode sends image block plus image instructions and still requires search results', async () => {
  const c = cfg();
  c.maxAnswerTokens = 500;
  const image = { mimeType: 'image/jpeg', data: 'aGVsbG8=' };
  const body = buildOfficialBody(c, '', image);
  assert.equal(body.messages.length, 1);
  const content = body.messages[0].content;
  assert.equal(Array.isArray(content), true);
  assert.equal(content.length, 2);
  assert.deepEqual(content[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'aGVsbG8=' } });
  assert.deepEqual(content[1], { type: 'text', text: OFFICIAL_IMAGE_INSTRUCTIONS });
  assert.equal(body.max_tokens, 500);
  assert.equal(body.tools[0].type, 'web_search_20250305');
  assert.equal(body.thinking.type, 'disabled');
  // 文本模式不受影响
  const textBody = buildOfficialBody(c, '问题');
  assert.equal(Array.isArray(textBody.messages[0].content), true);
  assert.equal(textBody.messages[0].content[0].type, 'text');
  assert.ok(textBody.messages[0].content[0].text.includes('问题'));

  let seenBody;
  const ctx = { get: (name) => name === 'deepseekAccount' ? { resolveToken: async () => 'tok' } : undefined };
  const result = await runOfficialSearch({
    ctx, config: c, text: '', image, fetchImpl: async (_url, init) => {
      seenBody = JSON.parse(init.body);
      return { ok: true, status: 200, json: async () => okPayload() };
    },
  });
  assert.equal(seenBody.messages[0].content[0].type, 'image');
  assert.equal(seenBody.messages[0].content[0].source.data, 'aGVsbG8=');
  assert.equal(seenBody.messages[0].content[1].text, OFFICIAL_IMAGE_INSTRUCTIONS);
  assert.equal(result.answer, '答案正文');

  await assert.rejects(runOfficialSearch({
    ctx, config: c, text: '', image,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '仅模型回答' }] }) }),
  }), (e) => e.code === 'OFFICIAL_SEARCH_FAILED');
});
