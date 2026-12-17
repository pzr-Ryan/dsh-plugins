import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultConfig, harnessSystemPrompt, HARNESS_NO_SOURCE_NOTE } from '../src/config.js';
import { resolveHarnessReasoning, runHarnessSearch, harnessEndpoint, deepseekSearchEndpoint, parseImageAnalysis } from '../src/harness.js';

function cfg() {
  const c = defaultConfig();
  c.maxSources = 2;
  c.sourceSnippetChars = 20;
  c.maxAnswerTokens = 600;
  c.harness.inputPricePerMillion = 1;
  c.harness.outputPricePerMillion = 2;
  c.harness.searchCostPerSearch = 0;
  return c;
}

test('resolveHarnessReasoning prefers off, else low, else lowest with confirm', async () => {
  const makeCtx = (efforts) => ({ llm: { resolveModelInfo: async () => ({ reasoning: { efforts } }) } });
  let r = await resolveHarnessReasoning(makeCtx(['high', 'low', 'off']), 'p', 'm');
  assert.equal(r.effort, 'off');
  assert.equal(r.confirmRequired, false);
  r = await resolveHarnessReasoning(makeCtx([{ id: 'high' }, { id: 'low' }]), 'p', 'm');
  assert.equal(r.effort, 'low');
  assert.equal(r.confirmRequired, false);
  r = await resolveHarnessReasoning(makeCtx(['high', 'medium']), 'p', 'm');
  assert.equal(r.effort, 'medium');
  assert.equal(r.confirmRequired, true);
  r = await resolveHarnessReasoning(makeCtx([]), 'p', 'm');
  assert.equal(r.effort, undefined);
  assert.equal(r.confirmRequired, false);
  r = await resolveHarnessReasoning({ llm: {} }, 'p', 'm');
  assert.equal(r.confirmRequired, false);
});

test('resolveHarnessReasoning maps abort errors', async () => {
  const ac = new AbortController();
  const ctx = { llm: { resolveModelInfo: async () => { const e = new Error('x'); e.name = 'AbortError'; ac.abort(); throw e; } } };
  await assert.rejects(resolveHarnessReasoning(ctx, 'p', 'm', ac.signal), (e) => e.code === 'ABORTED');
});

test('runHarnessSearch searches then streams answer with current model, capped tokens and low reasoning', async () => {
  const events = [];
  let searchArgs;
  let streamOptions;
  const ctx = {
    web: {
      searchReady: async () => true,
      search: async (args) => {
        searchArgs = args;
        return { sources: [
          { url: 'https://a.example/1', title: 'A', snippet: 's'.repeat(40) },
          { url: 'https://a.example/1', title: 'dup' },
          { url: 'https://b.example/2', title: 'B', snippet: 'B snippet' },
          { url: 'https://c.example/3', title: 'C' },
        ] };
      },
    },
    llm: {
      stream: (options) => {
        streamOptions = options;
        return (async function* () {
          yield { type: 'block-start', block: { type: 'text' } };
          yield { type: 'text-delta', text: '你好' };
          yield { type: 'text-delta', text: '，世界' };
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 5 } };
          yield { type: 'finish', reason: 'stop' };
        })();
      },
    },
  };
  const result = await runHarnessSearch({
    ctx, config: cfg(), text: '屏幕问题', query: '屏幕问题？', provider: 'deepseek-account', model: 'deepseek-flash',
    reasoningEffort: 'off', maxTokens: 600,
    onSources: (s) => events.push(['sources', s]),
    onDelta: (d) => events.push(['delta', d]),
  });
  assert.equal(searchArgs.query, '屏幕问题？');
  assert.equal(searchArgs.maxResults, 2);
  assert.equal(searchArgs.llmProvider, 'deepseek-account');
  assert.equal(searchArgs.signal, undefined);
  assert.equal(result.answer, '你好，世界');
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].url, 'https://a.example/1');
  assert.equal(result.sources[0].snippet.length, 20);
  assert.equal(result.usage.inputTokens, 105);
  assert.equal(result.usage.outputTokens, 20);
  assert.equal(result.usage.searchRequests, 1);
  assert.equal(result.usage.missing, false);
  assert.equal(result.finishReason, 'stop');
  assert.deepEqual(events.filter((e) => e[0] === 'delta').map((e) => e[1]), ['你好', '，世界']);
  assert.equal(events[0][0], 'sources');
  assert.equal(streamOptions.provider, 'deepseek-account');
  assert.equal(streamOptions.model, 'deepseek-flash');
  assert.equal(streamOptions.maxTokens, 600);
  assert.equal(streamOptions.reasoningEffort, 'off');
  assert.equal(streamOptions.sessionId, 'dsh-screen-ask');
  assert.equal(streamOptions.temperature, 1);
  assert.ok(streamOptions.system.includes('识屏搜索助手'));
  assert.ok(streamOptions.messages[0].content[0].text.includes('屏幕问题'));
  assert.ok(streamOptions.messages[0].content[0].text.includes('https://a.example/1'));
  assert.equal(streamOptions.messages[0].source.kind, 'user');
});

test('runHarnessSearch forwards the abort signal to ctx.web.search as the second argument', async () => {
  const ac = new AbortController();
  let receivedRequest;
  let receivedSignal;
  const ctx = {
    web: {
      searchReady: async () => true,
      search: async (request, signal) => {
        receivedRequest = request;
        receivedSignal = signal;
        return { sources: [{ url: 'https://a.example/1', title: 'A', snippet: 'snippet' }] };
      },
    },
    llm: {
      stream: () => (async function* () {
        yield { type: 'text-delta', text: '答案' };
        yield { type: 'finish', reason: 'stop' };
      })(),
    },
  };
  const result = await runHarnessSearch({
    ctx, config: cfg(), text: '问题', query: '问题', provider: 'deepseek-account', model: 'deepseek-flash',
    maxTokens: 600, signal: ac.signal,
  });
  assert.equal(receivedSignal, ac.signal);
  assert.equal(receivedRequest.signal, ac.signal);
  assert.equal(receivedRequest.query, '问题');
  assert.equal(result.answer, '答案');
});

test('runHarnessSearch refuses unavailable search, empty sources and model errors', async () => {
  const base = cfg();
  await assert.rejects(runHarnessSearch({ ctx: {}, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'HARNESS_SEARCH_UNAVAILABLE');

  let streamed = false;
  const notReady = {
    web: { searchReady: async () => false, search: async () => ({ sources: [] }) },
    llm: { stream: () => { streamed = true; return (async function* () {})(); } },
  };
  await assert.rejects(runHarnessSearch({ ctx: notReady, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'HARNESS_SEARCH_UNAVAILABLE');

  const noSources = {
    web: { search: async () => ({ sources: [] }) },
    llm: { stream: () => { streamed = true; return (async function* () {})(); } },
  };
  await assert.rejects(runHarnessSearch({ ctx: noSources, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
  assert.equal(streamed, false);

  const searchThrows = {
    web: { search: async () => { throw new Error('search down'); } },
    llm: { stream: () => (async function* () {})() },
  };
  await assert.rejects(runHarnessSearch({ ctx: searchThrows, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'HARNESS_SEARCH_FAILED');

  const finishError = {
    web: { search: async () => ({ sources: [{ url: 'https://a.example', title: 'A' }] }) },
    llm: { stream: () => (async function* () { yield { type: 'text-delta', text: '部分' }; yield { type: 'finish', reason: 'error' }; })() },
  };
  await assert.rejects(runHarnessSearch({ ctx: finishError, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'HARNESS_SEARCH_FAILED');

  const emptyAnswer = {
    web: { search: async () => ({ sources: [{ url: 'https://a.example', title: 'A' }] }) },
    llm: { stream: () => (async function* () { yield { type: 'finish', reason: 'stop' }; })() },
  };
  await assert.rejects(runHarnessSearch({ ctx: emptyAnswer, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
});

test('runHarnessSearch supports abort before and during streaming', async () => {
  const base = cfg();
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(runHarnessSearch({ ctx: {}, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10, signal: ac.signal }), (e) => e.code === 'ABORTED');

  const ac2 = new AbortController();
  let opts;
  const ctx = {
    web: { search: async () => ({ sources: [{ url: 'https://a.example', title: 'A' }] }) },
    llm: { stream: (options) => { opts = options; return (async function* () { yield { type: 'text-delta', text: 'a' }; ac2.abort(); yield { type: 'text-delta', text: 'b' }; })(); } },
  };
  await assert.rejects(runHarnessSearch({ ctx, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10, signal: ac2.signal }), (e) => e.code === 'ABORTED');
  assert.equal(opts.signal, ac2.signal);

  const abortedFinish = {
    web: { search: async () => ({ sources: [{ url: 'https://a.example', title: 'A' }] }) },
    llm: { stream: () => (async function* () { yield { type: 'text-delta', text: 'a' }; yield { type: 'finish', reason: 'aborted' }; })() },
  };
  await assert.rejects(runHarnessSearch({ ctx: abortedFinish, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10 }), (e) => e.code === 'ABORTED');
});

test('harnessEndpoint appends chat/completions once and ignores blank baseUrl', () => {
  const c = cfg();
  assert.equal(harnessEndpoint(c), '');
  c.harness.baseUrl = 'https://llm.example/v1/';
  assert.equal(harnessEndpoint(c), 'https://llm.example/v1/chat/completions');
  c.harness.baseUrl = 'https://llm.example/v1/chat/completions';
  assert.equal(harnessEndpoint(c), 'https://llm.example/v1/chat/completions');
});

test('runHarnessSearch direct API mode uses configured baseUrl/model/key while keeping Harness web search', async () => {
  const c = cfg();
  c.harness.baseUrl = 'https://llm.example/v1/';
  c.harness.model = 'my-model';
  c.harness.apiKeyEnv = 'MY_MODEL_KEY';
  let refSeen;
  let seen;
  let streamCalled = false;
  let searchArgs;
  const events = [];
  const oldKey = process.env.MY_MODEL_KEY;
  delete process.env.MY_MODEL_KEY;
  try {
    const ctx = {
      web: {
        searchReady: async () => true,
        search: async (args) => { searchArgs = args; return { sources: [{ url: 'https://a.example/1', title: 'A', snippet: 'snippet' }] }; },
      },
      llm: { stream: () => { streamCalled = true; throw new Error('llm.stream must not be called in direct mode'); } },
      get(name) {
        if (name === 'credentials') return { resolve: async (ref) => { refSeen = ref; return { value: 'key-from-cred', source: 'stored' }; } };
        return undefined;
      },
    };
    const result = await runHarnessSearch({
      ctx, config: c, text: '屏幕问题', query: '屏幕问题？', provider: 'p', model: 'ignored-model', maxTokens: 600,
      credentialRef: (k) => 'REF:' + k,
      fetchImpl: async (url, init) => {
        seen = { url, init, body: JSON.parse(init.body) };
        return {
          ok: true, status: 200,
          json: async () => ({ choices: [{ message: { content: '直接答案' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
        };
      },
      onSources: (s) => events.push(['sources', s]),
      onDelta: (d) => events.push(['delta', d]),
    });
    assert.equal(searchArgs.llmProvider, 'p');
    assert.equal(seen.url, 'https://llm.example/v1/chat/completions');
    assert.equal(seen.init.method, 'POST');
    assert.equal(seen.init.headers.authorization, 'Bearer key-from-cred');
    assert.equal(refSeen, 'REF:MY_MODEL_KEY');
    assert.equal(seen.body.model, 'my-model');
    assert.equal(seen.body.max_tokens, 600);
    assert.equal(seen.body.temperature, 1);
    assert.equal(seen.body.messages[0].role, 'system');
    assert.ok(seen.body.messages[1].content.includes('屏幕问题'));
    assert.ok(seen.body.messages[1].content.includes('https://a.example/1'));
    assert.equal(result.answer, '直接答案');
    assert.equal(result.sources.length, 1);
    assert.equal(result.usage.inputTokens, 100);
    assert.equal(result.usage.outputTokens, 20);
    assert.equal(result.usage.searchRequests, 1);
    assert.equal(result.usage.missing, false);
    assert.equal(streamCalled, false);
    assert.deepEqual(events.map((e) => e[0]), ['sources', 'delta']);
    assert.equal(events[1][1], '直接答案');
  } finally {
    if (oldKey === undefined) delete process.env.MY_MODEL_KEY; else process.env.MY_MODEL_KEY = oldKey;
  }
});

test('runHarnessSearch direct API mode handles no key, array content, missing usage and errors without retry', async () => {
  const c = cfg();
  c.harness.baseUrl = 'https://llm.example/v1/chat/completions';
  c.harness.model = 'my-model';
  c.harness.apiKeyEnv = 'NO_SUCH_KEY_FOR_SCREEN_ASK_TEST';
  const oldKey = process.env[c.harness.apiKeyEnv];
  delete process.env[c.harness.apiKeyEnv];
  try {
    let seen;
    const okCtx = { web: { search: async () => ({ sources: [{ url: 'https://a.example', title: 'A' }] }) } };
    const result = await runHarnessSearch({
      ctx: okCtx, config: c, text: 'x', query: 'x', maxTokens: 10,
      fetchImpl: async (url, init) => {
        seen = { url, headers: init.headers };
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: [{ type: 'text', text: '分段' }, { type: 'text', text: '答案' }] } }] }) };
      },
    });
    assert.equal(seen.url, 'https://llm.example/v1/chat/completions');
    assert.equal(seen.headers.authorization, undefined);
    assert.equal(result.answer, '分段答案');
    assert.equal(result.usage.missing, true);
    assert.equal(result.usage.searchRequests, 1);

    let calls = 0;
    const makeFetch = (status, body) => async () => { calls++; return { ok: false, status, text: async () => body || '' }; };
    const run = (fetchImpl) => runHarnessSearch({ ctx: okCtx, config: c, text: 'x', query: 'x', maxTokens: 10, fetchImpl });
    await assert.rejects(run(makeFetch(401)), (e) => e.code === 'HARNESS_SEARCH_FAILED' && e.message.includes('401'));
    await assert.rejects(run(makeFetch(429)), (e) => e.code === 'HARNESS_SEARCH_FAILED' && e.message.includes('429'));
    await assert.rejects(run(async () => { throw new Error('network down'); }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
    assert.equal(calls, 2);

    const empty = await run(async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '   ' } }] }) })).catch((e) => e);
    assert.equal(empty.code, 'HARNESS_SEARCH_FAILED');

    const ac = new AbortController();
    await assert.rejects(runHarnessSearch({
      ctx: okCtx, config: c, text: 'x', query: 'x', maxTokens: 10, signal: ac.signal,
      fetchImpl: async () => { const err = new Error('aborted'); err.name = 'AbortError'; ac.abort(); throw err; },
    }), (e) => e.code === 'ABORTED');
  } finally {
    if (oldKey === undefined) delete process.env[c.harness.apiKeyEnv]; else process.env[c.harness.apiKeyEnv] = oldKey;
  }
});


test('Harness 旧搜索 401 时用已登录 DeepSeek 账号调 Search API 取来源', async () => {
  const base = cfg();
  base.official.baseUrl = 'https://api.deepseek.com/anthropic/v1';
  let tokenEndpoint;
  let fetchUrl;
  let fetchOptions;
  const ctx = {
    get: (name) => name === 'deepseekAccount' ? {
      resolveToken: async (endpoint) => { tokenEndpoint = endpoint; return 'account-token'; },
      rejectToken: async () => {},
    } : undefined,
    web: {
      searchReady: async () => true,
      search: async () => { throw new Error('DeepSeek API error (HTTP 401): Authentication Fails, Your api key: ****46f6 is invalid'); },
    },
    llm: {
      stream: () => (async function* () {
        yield { type: 'text-delta', text: '账号搜索后的答案' };
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } };
        yield { type: 'finish', reason: 'stop' };
      })(),
    },
  };
  const fetchImpl = async (url, options) => {
    fetchUrl = url;
    fetchOptions = options;
    return {
      ok: true,
      status: 200,
      json: async () => ({ results: [
        { url: 'https://a.example/1', title: 'A', snippet: 'A snippet', summary: 'A summary', date: '2026-01-01' },
        { url: 'https://b.example/2', title: 'B', snippet: 'B snippet', date: null },
      ] }),
    };
  };
  const result = await runHarnessSearch({
    ctx, config: base, text: '问题文本', query: '问题？', provider: 'deepseek-account', model: 'deepseek-flash',
    reasoningEffort: 'off', maxTokens: 600, fetchImpl,
  });
  assert.equal(deepseekSearchEndpoint(base), 'https://api.deepseek.com/v1/tools/search');
  assert.equal(tokenEndpoint, 'https://api.deepseek.com/v1/tools/search');
  assert.equal(fetchUrl, 'https://api.deepseek.com/v1/tools/search');
  assert.equal(fetchOptions.method, 'POST');
  assert.equal(fetchOptions.headers['x-dsh-auth-token'], 'account-token');
  assert.equal(fetchOptions.headers['content-type'], 'application/json');
  assert.equal(fetchOptions.headers.authorization, undefined);
  assert.deepEqual(JSON.parse(fetchOptions.body), { query: '问题？', count: 2, need_content: false });
  assert.equal(result.answer, '账号搜索后的答案');
  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].url, 'https://a.example/1');
  assert.equal(result.sources[0].title, 'A');
  assert.equal(result.sources[0].publishedAt, '2026-01-01');
});

test('Harness 搜索非鉴权错误或无账号凭据时不走账号 Search API 回退', async () => {
  const base = cfg();
  let fetched = false;
  const fetchImpl = async () => { fetched = true; return { ok: true, status: 200, json: async () => ({ results: [] }) }; };
  const nonAuth = {
    web: { search: async () => { throw new Error('network down'); } },
    llm: { stream: () => (async function* () {})() },
  };
  await assert.rejects(runHarnessSearch({ ctx: nonAuth, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10, fetchImpl }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
  assert.equal(fetched, false);

  const noAccount = {
    web: { search: async () => { throw new Error('DeepSeek API error (HTTP 401): Authentication Fails'); } },
    llm: { stream: () => (async function* () {})() },
  };
  await assert.rejects(runHarnessSearch({ ctx: noAccount, config: base, text: 'x', query: 'x', provider: 'p', model: 'm', maxTokens: 10, fetchImpl }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
  assert.equal(fetched, false);
});

const IMAGE = { mimeType: 'image/jpeg', data: 'aGVsbG8=', dataUrl: 'data:image/jpeg;base64,aGVsbG8=' };

test('parseImageAnalysis prefers JSON fields and falls back to plain text', () => {
  const parsed = parseImageAnalysis('好的：\n```json\n{"description":"一只黑猫在跑","query":"黑猫  跑步 表情包"}\n```');
  assert.equal(parsed.description, '一只黑猫在跑');
  assert.equal(parsed.query, '黑猫 跑步 表情包');

  const plain = parseImageAnalysis('画面里是一位古装男子。\n这是哪部电视剧？');
  assert.equal(plain.description, '画面里是一位古装男子。\n这是哪部电视剧？');
  assert.equal(plain.query, '这是哪部电视剧？');

  const onlyDescription = parseImageAnalysis('{"description":"一张柱状图，展示了各年份数据"}');
  assert.equal(onlyDescription.query, '一张柱状图，展示了各年份数据');
  assert.equal(onlyDescription.description, '一张柱状图，展示了各年份数据');

  const longQuery = parseImageAnalysis(JSON.stringify({ description: 'd', query: '长'.repeat(200) }));
  assert.equal(Array.from(longQuery.query).length, 120);
  assert.deepEqual(parseImageAnalysis('  '), { query: '', description: '' });
  assert.deepEqual(parseImageAnalysis(null), { query: '', description: '' });
});

test('Harness image mode analyzes image via admitted attachment, searches with derived query, then answers from text', async () => {
  const c = cfg();
  c.harness.model = 'vision-model';
  const events = [];
  const streamCalls = [];
  let searchArgs;
  let admitted;
  let infoArgs;
  const ctx = {
    get(name) {
      if (name === 'attachments') {
        return {
          admitPromptContent: async (blocks) => {
            admitted = blocks;
            return [{ type: 'image', attachment: { digest: 'sha256:abc' } }, { type: 'text', text: blocks[1].text }];
          },
        };
      }
      return undefined;
    },
    web: {
      searchReady: async () => true,
      search: async (args) => { searchArgs = args; return { sources: [{ url: 'https://a.example/1', title: 'A', snippet: 'snippet' }] }; },
    },
    llm: {
      resolveModelInfo: async (...args) => { infoArgs = args; return { inputModalities: ['text', 'image'], reasoning: { efforts: ['off'] } }; },
      stream: (options) => {
        streamCalls.push(options);
        if (streamCalls.length === 1) {
          return (async function* () {
            yield { type: 'block-start', block: { type: 'text' } };
            yield { type: 'text-delta', text: '{"description":"一只黑猫在跑","query":"黑猫 跑步 表情包"}' };
            yield { type: 'usage', usage: { inputTokens: 30, outputTokens: 8 } };
            yield { type: 'finish', reason: 'stop' };
          })();
        }
        return (async function* () {
          yield { type: 'text-delta', text: '最终' };
          yield { type: 'text-delta', text: '答案' };
          yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 20 } };
          yield { type: 'finish', reason: 'stop' };
        })();
      },
    },
  };
  const result = await runHarnessSearch({
    ctx, config: c, text: '', query: '', image: IMAGE, provider: 'deepseek-account', model: 'fallback-model',
    reasoningEffort: 'off', maxTokens: 600,
    onSources: (s) => events.push(['sources', s]),
    onDelta: (d) => events.push(['delta', d]),
  });
  assert.equal(infoArgs[0], 'deepseek-account');
  assert.equal(infoArgs[1], 'vision-model');
  assert.deepEqual(admitted, [
    { type: 'image', mediaType: 'image/jpeg', data: 'aGVsbG8=' },
    { type: 'text', text: admitted[1].text },
  ]);
  assert.ok(admitted[1].text.length > 0);
  assert.equal(streamCalls.length, 2);
  const analyze = streamCalls[0];
  assert.equal(analyze.sessionId, 'dsh-screen-ask-image');
  assert.equal(analyze.maxTokens, 320);
  assert.equal(analyze.model, 'vision-model');
  assert.equal(analyze.provider, 'deepseek-account');
  assert.equal(analyze.reasoningEffort, 'off');
  assert.ok(analyze.system.includes('只输出一个 JSON'));
  assert.deepEqual(analyze.messages[0].content, [{ type: 'image', attachment: { digest: 'sha256:abc' } }, { type: 'text', text: admitted[1].text }]);

  assert.equal(searchArgs.query, '黑猫 跑步 表情包');
  assert.equal(searchArgs.maxResults, 2);
  assert.equal(searchArgs.llmProvider, 'deepseek-account');
  const answer = streamCalls[1];
  assert.equal(answer.sessionId, 'dsh-screen-ask');
  assert.equal(answer.maxTokens, 600);
  assert.equal(answer.messages[0].content.length, 1);
  assert.equal(answer.messages[0].content[0].type, 'text');
  assert.ok(answer.messages[0].content[0].text.includes('一只黑猫在跑'));
  assert.ok(answer.messages[0].content[0].text.includes('黑猫 跑步 表情包'));
  assert.ok(answer.messages[0].content[0].text.includes('https://a.example/1'));
  assert.equal(answer.messages[0].content[0].image, undefined);

  assert.equal(result.answer, '最终答案');
  assert.equal(result.query, '黑猫 跑步 表情包');
  assert.equal(result.usage.inputTokens, 130);
  assert.equal(result.usage.outputTokens, 28);
  assert.equal(result.usage.searchRequests, 1);
  assert.equal(result.usage.missing, false);
  assert.deepEqual(events.map((e) => e[0]), ['sources', 'delta', 'delta']);
  assert.deepEqual(events.filter((e) => e[0] === 'delta').map((e) => e[1]), ['最终', '答案']);
});

test('Harness image mode rejects text-only model before search or generation', async () => {
  const c = cfg();
  let admitted = false; let streamed = false; let searched = false;
  const ctx = {
    get: () => ({ admitPromptContent: async () => { admitted = true; return []; } }),
    web: { searchReady: async () => true, search: async () => { searched = true; return { sources: [] }; } },
    llm: {
      resolveModelInfo: async () => ({ inputModalities: ['text'], reasoning: { efforts: ['off'] } }),
      stream: () => { streamed = true; return (async function* () {})(); },
    },
  };
  await assert.rejects(runHarnessSearch({ ctx, config: c, text: '', query: '', image: IMAGE, provider: 'p', model: 'm', maxTokens: 600 }), (e) => e.code === 'HARNESS_SEARCH_FAILED' && e.message.includes('不支持图像输入'));
  assert.equal(searched, false);
  assert.equal(admitted, false);
  assert.equal(streamed, false);
});

test('Harness image mode direct API sends image_url, derived query to web search and sums both usages', async () => {
  const c = cfg();
  c.harness.baseUrl = 'https://llm.example/v1/';
  c.harness.model = 'my-vision-model';
  c.harness.apiKeyEnv = 'NO_SUCH_KEY_FOR_IMAGE_TEST';
  const oldKey = process.env[c.harness.apiKeyEnv];
  delete process.env[c.harness.apiKeyEnv];
  try {
    let calls = 0;
    const seen = [];
    let searchArgs;
    const events = [];
    const ctx = {
      web: { searchReady: async () => true, search: async (args) => { searchArgs = args; return { sources: [{ url: 'https://a.example/1', title: 'A', snippet: 'snippet' }] }; } },
      llm: { stream: () => { throw new Error('must not use llm.stream in direct mode'); } },
    };
    const result = await runHarnessSearch({
      ctx, config: c, text: '', query: '', image: IMAGE, provider: 'p', model: 'ignored', maxTokens: 600,
      onSources: (s) => events.push(['sources', s]),
      onDelta: (d) => events.push(['delta', d]),
      fetchImpl: async (url, init) => {
        calls += 1;
        const body = JSON.parse(init.body);
        seen.push({ url, body });
        if (calls === 1) {
          return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"description":"一只黑猫在跑","query":"黑猫 跑步"}' } }], usage: { prompt_tokens: 30, completion_tokens: 8 } }) };
        }
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '直接图像答案' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }) };
      },
    });
    assert.equal(calls, 2);
    assert.equal(seen[0].url, 'https://llm.example/v1/chat/completions');
    assert.equal(seen[0].body.model, 'my-vision-model');
    assert.equal(seen[0].body.max_tokens, 320);
    assert.ok(seen[0].body.messages[0].content.includes('只输出一个 JSON'));
    const parts = seen[0].body.messages[1].content;
    assert.equal(parts[0].type, 'text');
    assert.deepEqual(parts[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aGVsbG8=' } });
    assert.equal(seen[1].body.max_tokens, 600);
    assert.equal(typeof seen[1].body.messages[1].content, 'string');
    assert.ok(seen[1].body.messages[1].content.includes('一只黑猫在跑'));
    assert.ok(seen[1].body.messages[1].content.includes('黑猫 跑步'));
    assert.ok(seen[1].body.messages[1].content.includes('https://a.example/1'));
    assert.equal(searchArgs.query, '黑猫 跑步');
    assert.equal(result.answer, '直接图像答案');
    assert.equal(result.query, '黑猫 跑步');
    assert.equal(result.usage.inputTokens, 130);
    assert.equal(result.usage.outputTokens, 28);
    assert.equal(result.usage.searchRequests, 1);
    assert.equal(result.usage.missing, false);
    assert.deepEqual(events.map((e) => e[0]), ['sources', 'delta']);
    assert.equal(events[1][1], '直接图像答案');
  } finally {
    if (oldKey === undefined) delete process.env[c.harness.apiKeyEnv]; else process.env[c.harness.apiKeyEnv] = oldKey;
  }
});

test('Harness image mode marks usage missing when either call lacks usage', async () => {
  const c = cfg();
  c.harness.baseUrl = 'https://llm.example/v1';
  c.harness.model = 'm';
  c.harness.apiKeyEnv = 'NO_SUCH_KEY_FOR_IMAGE_TEST2';
  const oldKey = process.env[c.harness.apiKeyEnv];
  delete process.env[c.harness.apiKeyEnv];
  try {
    let calls = 0;
    const ctx = { web: { search: async () => ({ sources: [{ url: 'https://a.example/1', title: 'A' }] }) } };
    const result = await runHarnessSearch({
      ctx, config: c, text: '', query: '', image: IMAGE, provider: 'p', model: 'm', maxTokens: 600,
      fetchImpl: async () => {
        calls += 1;
        if (calls === 1) return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"description":"描述","query":"查询"}' } }] }) };
        return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '答案' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }) };
      },
    });
    assert.equal(result.answer, '答案');
    assert.equal(result.usage.missing, true);
    assert.equal(result.usage.searchRequests, 1);
  } finally {
    if (oldKey === undefined) delete process.env[c.harness.apiKeyEnv]; else process.env[c.harness.apiKeyEnv] = oldKey;
  }
});

test('runHarnessSearch shortWord keeps going without sources: one search, one model call, knowledge fallback', async () => {
  const c = cfg();
  const events = [];
  let searchCalls = 0;
  let streamCalls = 0;
  let searchArgs;
  let streamOptions;
  const ctx = {
    web: {
      searchReady: async () => true,
      search: async (args) => {
        searchCalls += 1;
        searchArgs = args;
        return { sources: [] };
      },
    },
    llm: {
      stream: (options) => {
        streamCalls += 1;
        streamOptions = options;
        return (async function* () {
          yield { type: 'block-start', block: { type: 'text' } };
          yield { type: 'text-delta', text: '未找到联网来源，' };
          yield { type: 'text-delta', text: '猫是常见宠物。' };
          yield { type: 'usage', usage: { inputTokens: 50, outputTokens: 10 } };
          yield { type: 'finish', reason: 'stop' };
        })();
      },
    },
  };
  const broad = '猫 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍';
  const result = await runHarnessSearch({
    ctx, config: c, text: '猫', query: broad, provider: 'deepseek-account', model: 'deepseek-flash',
    reasoningEffort: 'off', maxTokens: 600, shortWord: true,
    onSources: (s) => events.push(['sources', s]),
    onDelta: (d) => events.push(['delta', d]),
  });
  // 不增加调用次数：一次搜索 + 一次模型回答
  assert.equal(searchCalls, 1);
  assert.equal(searchArgs.query, broad);
  assert.equal(streamCalls, 1);
  assert.equal(result.answer, '未找到联网来源，猫是常见宠物。');
  assert.deepEqual(result.sources, []);
  assert.equal(result.knowledgeFallback, true);
  assert.equal(result.usage.searchRequests, 1);
  assert.equal(result.usage.missing, false);
  assert.equal(result.finishReason, 'stop');
  // 无来源时不发 sources 事件，界面不会出现空来源卡片
  assert.equal(events.filter((e) => e[0] === 'sources').length, 0);
  assert.deepEqual(events.filter((e) => e[0] === 'delta').map((e) => e[1]), ['未找到联网来源，', '猫是常见宠物。']);

  const prompt = streamOptions.messages[0].content[0].text;
  assert.ok(prompt.includes('屏幕识别文字'));
  assert.ok(prompt.includes('猫'));
  assert.ok(prompt.includes('短词语境说明：'));
  assert.ok(prompt.includes('歧义'));
  assert.ok(prompt.includes('（无可用来源）'));
  assert.ok(prompt.includes(HARNESS_NO_SOURCE_NOTE));
  assert.ok(prompt.includes('未找到联网来源'));
  assert.ok(prompt.includes('不要编造引用或来源编号'));
  assert.equal(streamOptions.system, harnessSystemPrompt({ noSources: true }));
  assert.ok(streamOptions.system.includes('未找到联网来源'));
  assert.ok(streamOptions.system.includes('不要编造引用或来源编号'));
});

test('runHarnessSearch shortWord with sources uses the normal sourced answer path', async () => {
  const c = cfg();
  const events = [];
  let searchArgs;
  let streamOptions;
  const ctx = {
    web: {
      searchReady: async () => true,
      search: async (args) => {
        searchArgs = args;
        return { sources: [{ url: 'https://a.example/1', title: 'A', snippet: '视频相关摘要' }] };
      },
    },
    llm: {
      stream: (options) => {
        streamOptions = options;
        return (async function* () {
          yield { type: 'text-delta', text: '视频指动态影像内容。' };
          yield { type: 'usage', usage: { inputTokens: 80, outputTokens: 12 } };
          yield { type: 'finish', reason: 'stop' };
        })();
      },
    },
  };
  const broad = '视频 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍';
  const result = await runHarnessSearch({
    ctx, config: c, text: '视频', query: broad, provider: 'deepseek-account', model: 'deepseek-flash',
    reasoningEffort: 'off', maxTokens: 600, shortWord: true,
    onSources: (s) => events.push(['sources', s]),
    onDelta: (d) => events.push(['delta', d]),
  });
  assert.equal(searchArgs.query, broad);
  assert.equal(result.answer, '视频指动态影像内容。');
  assert.equal(result.sources.length, 1);
  assert.equal(result.sources[0].url, 'https://a.example/1');
  assert.equal(result.knowledgeFallback, undefined);
  assert.deepEqual(events.map((e) => e[0]), ['sources', 'delta']);
  const prompt = streamOptions.messages[0].content[0].text;
  assert.ok(prompt.includes('短词语境说明：'));
  assert.ok(prompt.includes('https://a.example/1'));
  assert.ok(prompt.includes('视频相关摘要'));
  // 有来源时使用普通系统提示词，不追加无来源兜底说明
  assert.equal(prompt.includes(HARNESS_NO_SOURCE_NOTE), false);
  assert.equal(streamOptions.system, harnessSystemPrompt());
  assert.equal(streamOptions.system.includes('没有检索到可用来源'), false);
});

test('runHarnessSearch still requires sources outside the short-word text path', async () => {
  const c = cfg();
  let streamCalls = 0;
  // 非短词文字：空来源仍失败，且不调用模型（不增加调用次数）
  await assert.rejects(runHarnessSearch({
    ctx: {
      web: { searchReady: async () => true, search: async () => ({ sources: [] }) },
      llm: { stream: () => { streamCalls += 1; return (async function* () {})(); } },
    },
    config: c, text: '如何安装这个软件并完成登录？', query: '如何安装这个软件并完成登录', provider: 'p', model: 'm', maxTokens: 10,
  }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
  assert.equal(streamCalls, 0);

  // 图像模式：即使 shortWord=true 也严格来源；空来源时只做了图像分析，不再调用回答模型
  c.harness.model = 'vision-model';
  const imageStreamCalls = [];
  const events = [];
  await assert.rejects(runHarnessSearch({
    ctx: {
      get(name) {
        if (name === 'attachments') {
          return { admitPromptContent: async (blocks) => [{ type: 'image', attachment: { digest: 'sha256:abc' } }, { type: 'text', text: blocks[1].text }] };
        }
        return undefined;
      },
      web: { searchReady: async () => true, search: async () => ({ sources: [] }) },
      llm: {
        resolveModelInfo: async () => ({ inputModalities: ['text', 'image'], reasoning: { efforts: ['off'] } }),
        stream: (options) => {
          imageStreamCalls.push(options);
          return (async function* () {
            yield { type: 'text-delta', text: '{"description":"一只黑猫在跑","query":"黑猫 跑步"}' };
            yield { type: 'usage', usage: { inputTokens: 30, outputTokens: 8 } };
            yield { type: 'finish', reason: 'stop' };
          })();
        },
      },
    },
    config: c, text: '', query: '', image: IMAGE, shortWord: true,
    provider: 'deepseek-account', model: 'fallback-model', reasoningEffort: 'off', maxTokens: 600,
    onSources: (s) => events.push(['sources', s]),
  }), (e) => e.code === 'HARNESS_SEARCH_FAILED');
  assert.equal(imageStreamCalls.length, 1);
  assert.equal(imageStreamCalls[0].sessionId, 'dsh-screen-ask-image');
  assert.equal(events.length, 0);
});

test('runHarnessSearch direct API mode shortWord without sources sends knowledge-fallback prompts', async () => {
  const c = cfg();
  c.harness.baseUrl = 'https://llm.example/v1/';
  c.harness.model = 'my-model';
  c.harness.apiKeyEnv = 'MY_DIRECT_SHORT_KEY';
  const oldKey = process.env.MY_DIRECT_SHORT_KEY;
  delete process.env.MY_DIRECT_SHORT_KEY;
  try {
    const events = [];
    let seen;
    let searchCalls = 0;
    const ctx = {
      web: { searchReady: async () => true, search: async () => { searchCalls += 1; return { sources: [] }; } },
      llm: { stream: () => { throw new Error('llm.stream must not be called in direct mode'); } },
      get(name) {
        if (name === 'credentials') return { resolve: async () => ({ value: 'key-from-cred', source: 'stored' }) };
        return undefined;
      },
    };
    const result = await runHarnessSearch({
      ctx, config: c, text: 'AI', query: 'AI 是什么 常见含义 原因 用途 相关介绍', shortWord: true,
      provider: 'p', model: 'ignored-model', maxTokens: 600,
      credentialRef: (k) => 'REF:' + k,
      fetchImpl: async (url, init) => {
        seen = { url, init, body: JSON.parse(init.body) };
        return {
          ok: true, status: 200,
          json: async () => ({ choices: [{ message: { content: '未找到联网来源，AI 通常指人工智能。' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
        };
      },
      onSources: (s) => events.push(['sources', s]),
      onDelta: (d) => events.push(['delta', d]),
    });
    assert.equal(searchCalls, 1);
    assert.equal(seen.url, 'https://llm.example/v1/chat/completions');
    assert.equal(seen.body.messages[0].role, 'system');
    assert.equal(seen.body.messages[0].content, harnessSystemPrompt({ noSources: true }));
    assert.ok(seen.body.messages[0].content.includes('未找到联网来源'));
    assert.ok(seen.body.messages[0].content.includes('不要编造引用或来源编号'));
    const userPrompt = seen.body.messages[1].content;
    assert.ok(userPrompt.includes('短词语境说明：'));
    assert.ok(userPrompt.includes('（无可用来源）'));
    assert.ok(userPrompt.includes(HARNESS_NO_SOURCE_NOTE));
    assert.ok(userPrompt.includes('歧义'));
    assert.equal(result.answer, '未找到联网来源，AI 通常指人工智能。');
    assert.deepEqual(result.sources, []);
    assert.equal(result.knowledgeFallback, true);
    assert.equal(result.usage.searchRequests, 1);
    assert.equal(result.finishReason, 'stop');
    assert.deepEqual(events.map((e) => e[0]), ['delta']);
    assert.equal(events[0][1], '未找到联网来源，AI 通常指人工智能。');
  } finally {
    if (oldKey === undefined) delete process.env.MY_DIRECT_SHORT_KEY; else process.env.MY_DIRECT_SHORT_KEY = oldKey;
  }
});
