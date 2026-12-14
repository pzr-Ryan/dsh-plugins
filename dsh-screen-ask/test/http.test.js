import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createHttpHandler, ROUTE } from '../src/http.js';

function makeReq(method, url, body) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body, 'utf8')]);
  req.method = method;
  req.url = url;
  req.headers = { 'content-type': 'application/json' };
  return req;
}

function makeRes() {
  const res = {
    status: 0, headers: null, body: '', ended: false,
    writeHead(status, headers) { res.status = status; res.headers = headers; },
    end(chunk) { if (chunk !== undefined) res.body += String(chunk); res.ended = true; },
  };
  return res;
}

function makeService(overrides = {}) {
  const calls = [];
  return {
    calls,
    getConfigForSettings() { return { ok: true, config: { maxCostPerSearch: 0.05 }, path: 'C:/x/budget.json', defaults: { maxCostPerSearch: 0.05 } }; },
    saveConfigForSettings(body) {
      calls.push(body);
      if (body && body.config && body.config.bad) return { ok: false, error: { code: 'CONFIG_INVALID', message: '后台预算配置无效：bad' } };
      return { ok: true, config: body.config || body, path: 'C:/x/budget.json' };
    },
    ...overrides,
  };
}

test('GET config returns JSON config, path and defaults with no-store', async () => {
  const handler = createHttpHandler(makeService());
  const res = makeRes();
  await handler(makeReq('GET', ROUTE + '/config'), res);
  assert.equal(res.status, 200);
  assert.equal(res.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(res.headers['Cache-Control'], 'no-store');
  const data = JSON.parse(res.body);
  assert.equal(data.ok, true);
  assert.equal(data.path, 'C:/x/budget.json');
  assert.equal(data.config.maxCostPerSearch, 0.05);
  assert.deepEqual(data.defaults, { maxCostPerSearch: 0.05 });
});

test('GET config surfaces 422 with error and defaults on invalid file', async () => {
  const handler = createHttpHandler(makeService({
    getConfigForSettings: () => ({ ok: false, error: { code: 'CONFIG_INVALID', message: 'bad file' }, path: 'p', defaults: { maxCostPerSearch: 0.05 } }),
  }));
  const res = makeRes();
  await handler(makeReq('GET', ROUTE + '/config'), res);
  assert.equal(res.status, 422);
  const data = JSON.parse(res.body);
  assert.equal(data.ok, false);
  assert.equal(data.error.code, 'CONFIG_INVALID');
  assert.equal(data.path, 'p');
  assert.ok(data.defaults);
});

test('PUT and POST config parse body and return 200 or 400', async () => {
  const service = makeService();
  const handler = createHttpHandler(service);
  for (const method of ['PUT', 'POST']) {
    const res = makeRes();
    await handler(makeReq(method, ROUTE + '/config', JSON.stringify({ config: { maxCostPerSearch: 0.2 } })), res);
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).config.maxCostPerSearch, 0.2);
  }
  assert.equal(service.calls.length, 2);
  assert.equal(service.calls[0].config.maxCostPerSearch, 0.2);

  const badRes = makeRes();
  await handler(makeReq('PUT', ROUTE + '/config', JSON.stringify({ config: { bad: true } })), badRes);
  assert.equal(badRes.status, 400);
  const badData = JSON.parse(badRes.body);
  assert.equal(badData.ok, false);
  assert.equal(badData.error.code, 'CONFIG_INVALID');

  const malformed = makeRes();
  await handler(makeReq('PUT', ROUTE + '/config', '{not json'), malformed);
  assert.equal(malformed.status, 400);
  assert.equal(JSON.parse(malformed.body).error.code, 'CONFIG_INVALID');
});

test('invalid config on initial GET still lets client save corrected body', async () => {
  let saved = null;
  const service = makeService({
    getConfigForSettings: () => ({ ok: false, error: { code: 'CONFIG_INVALID', message: 'bad' }, path: 'p', defaults: { a: 1 } }),
    saveConfigForSettings: (body) => { saved = body; return { ok: true, config: body.config, path: 'p' }; },
  });
  const handler = createHttpHandler(service);
  const res = makeRes();
  await handler(makeReq('PUT', ROUTE + '/config', JSON.stringify({ config: { a: 2 } })), res);
  assert.equal(res.status, 200);
  assert.deepEqual(saved, { config: { a: 2 } });
});

test('oversized body is rejected with 413 and unknown paths 404', async () => {
  const handler = createHttpHandler(makeService());
  const big = makeRes();
  const huge = 'x'.repeat(300 * 1024);
  await handler(makeReq('PUT', ROUTE + '/config', JSON.stringify({ config: { pad: huge } })), big);
  assert.equal(big.status, 413);
  assert.equal(JSON.parse(big.body).error.code, 'BODY_TOO_LARGE');

  for (const [method, path] of [['GET', ROUTE + '/nope'], ['POST', ROUTE + '/config/extra'], ['DELETE', ROUTE + '/config']]) {
    const res = makeRes();
    await handler(makeReq(method, path, method === 'POST' ? '{}' : undefined), res);
    assert.equal(res.status, 404, method + ' ' + path);
    assert.equal(JSON.parse(res.body).error.code, 'NOT_FOUND');
  }
});

test('health endpoint and unexpected errors map to 500', async () => {
  const handler = createHttpHandler(makeService());
  const res = makeRes();
  await handler(makeReq('GET', ROUTE + '/health'), res);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body), { ok: true, name: 'dsh-screen-ask' });

  const boom = createHttpHandler({
    getConfigForSettings() { return { ok: true }; },
    saveConfigForSettings() { throw new Error('kaboom'); },
  });
  const res2 = makeRes();
  await boom(makeReq('PUT', ROUTE + '/config', '{}'), res2);
  assert.equal(res2.status, 500);
  assert.equal(JSON.parse(res2.body).error.code, 'INTERNAL_ERROR');
});

test('custom route prefix is respected', async () => {
  const handler = createHttpHandler(makeService(), '/custom-prefix');
  const res = makeRes();
  await handler(makeReq('GET', '/custom-prefix/health'), res);
  assert.equal(res.status, 200);
});
