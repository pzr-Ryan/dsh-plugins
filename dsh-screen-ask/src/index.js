/** DSH 宿主插件入口：注册设置页接口与 Electron 桌面助手。 */
import { fileURLToPath } from 'node:url';
import { createService } from './service.js';
import { createHttpHandler, ROUTE } from './http.js';
import { createHelperHost, resolveElectronPath } from './helper-host.js';

export const name = 'dsh-screen-ask';

/** 凭据引用只是通过格式校验的环境变量名；这里本地实现，避免 link 安装时依赖宿主包的模块解析。 */
const credentialRef = (value) => {
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) throw new TypeError('invalid credential reference');
  return value;
};
export const inject = ['webServer', 'llm', 'agentDefaultModel', 'web', 'credentials'];

export function apply(ctx) {
  const logInfo = (...args) => {
    try {
      const base = ctx.logger;
      if (base && typeof base.info === 'function') { base.info('[screen-ask]', ...args); return; }
      if (typeof base === 'function') { base('screen-ask').info?.(...args); return; }
    } catch { /* 回落到 console */ }
    console.log(...args);
  };
  const logWarn = (...args) => {
    try {
      const base = ctx.logger;
      if (base && typeof base.warn === 'function') { base.warn('[screen-ask]', ...args); return; }
      if (typeof base === 'function') { base('screen-ask').warn?.(...args); return; }
    } catch { /* 回落到 console */ }
    console.warn(...args);
  };
  const logger = { info: logInfo, warn: logWarn };
  let helper = null;
  const service = createService({
    ctx, credentialRef,
    onConfigSaved: () => { try { helper?.send(service.stateSnapshot()); } catch { /* 助手未就绪时忽略 */ } },
  });
  try { service.start(); } catch (error) {
    logger.warn('初始化失败：' + (error && error.message ? error.message : String(error)));
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: createHttpHandler(service, ROUTE),
  }), 'dsh-screen-ask: settings route');

  const helperMain = fileURLToPath(new URL('../helper/main.cjs', import.meta.url));
  helper = createHelperHost({
    helperMain,
    electronPath: resolveElectronPath(),
    service,
    logger,
  });
  ctx.effect(() => {
    const dispose = helper.start();
    return () => { try { helper.stop(); } catch { /* ignore */ } dispose?.(); };
  }, 'dsh-screen-ask: desktop helper');
}

export default { name, inject, apply };
