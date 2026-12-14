/** 设置页同源 HTTP 接口：仅暴露预算配置读写，鉴权由 DSH webServer 统一负责。 */
import { AppError } from './errors.js';

const MAX_BODY = 256 * 1024;
export const ROUTE = '/dsh-screen-ask';

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY) throw new AppError('BODY_TOO_LARGE', '请求体过大。');
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createHttpHandler(service, route = ROUTE) {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      let pathname = url.pathname;
      if (pathname === route) pathname = '/';
      else if (pathname.startsWith(route + '/')) pathname = pathname.slice(route.length);
      const method = (req.method || 'GET').toUpperCase();
      if (pathname === '/config' && method === 'GET') {
        const result = service.getConfigForSettings();
        sendJson(res, result.ok ? 200 : 422, result);
        return;
      }
      if (pathname === '/config' && (method === 'PUT' || method === 'POST')) {
        const text = await readBody(req);
        let body;
        try { body = JSON.parse(text); } catch { throw new AppError('CONFIG_INVALID', '后台预算配置无效：请求体不是合法 JSON'); }
        const result = service.saveConfigForSettings(body);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }
      if (pathname === '/health' && method === 'GET') {
        sendJson(res, 200, { ok: true, name: 'dsh-screen-ask' });
        return;
      }
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: '未找到接口。' } });
    } catch (error) {
      const code = error && error.code ? error.code : 'INTERNAL_ERROR';
      const message = error instanceof Error ? error.message : '服务内部错误';
      const status = code === 'BODY_TOO_LARGE' ? 413 : code === 'CONFIG_INVALID' || code.startsWith('INVALID_') ? 400 : 500;
      sendJson(res, status, { ok: false, error: { code, message } });
    }
  };
}
