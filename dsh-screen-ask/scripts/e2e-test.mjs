import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultConfig } from '../src/config.js';
import { createService } from '../src/service.js';
import { createHelperHost } from '../src/helper-host.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'design', 'e2e');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const budgetFile = path.join(dir, 'budget.json');
const stateFile = path.join(dir, 'state.json');
const auditFile = path.join(dir, 'audit.ndjson');
const cfg = defaultConfig();
cfg.currency = 'USD'; cfg.maxCostPerSearch = 0.05; cfg.limitEnabled = true; cfg.defaultEngine = 'official';
cfg.official.inputPricePerMillion = 0.1; cfg.official.outputPricePerMillion = 0.2;
cfg.harness.inputPricePerMillion = 0.1; cfg.harness.outputPricePerMillion = 0.2;
fs.writeFileSync(budgetFile, JSON.stringify(cfg, null, 2));

let startedResolve; const started = new Promise((r) => { startedResolve = r; });
const runOfficial = async ({ text, signal }) => {
  console.log('[stub official] text=', JSON.stringify(text).slice(0, 160));
  startedResolve();
  await new Promise((r) => setTimeout(r, 300));
  return {
    answer: '这是端到端测试回答：识别到的内容已通过 DeepSeek 官网渠道搜索并解答。',
    sources: [{ title: '示例来源', url: 'https://example.com/test', snippet: '用于验证来源列表渲染的示例摘要。' }],
    usage: { inputTokens: 120, outputTokens: 60, searchRequests: 1 },
  };
};
const service = createService({ budgetFile, stateFile, auditFile, runOfficial });
service.start();
const env = { ...process.env, DSH_SCREEN_ASK_ELECTRON_PATH: 'C:/Users/pwz-2/.dsh/electron/electron.exe' };
const helper = createHelperHost({
  helperMain: path.join(root, 'helper', 'main.cjs'),
  electronPath: env.DSH_SCREEN_ASK_ELECTRON_PATH,
  service,
  logger: { info: (m) => console.log(m), warn: (m) => console.log(m) },
  env,
});
helper.start();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function runPs(args) {
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'mouse-test.ps1'), ...args], { timeout: 15000 }, (err, stdout, stderr) => {
      console.log('[ps]', err ? 'ERR ' + err.message : String(stdout).trim(), String(stderr).trim().slice(0, 200));
      resolve();
    });
  });
}
await sleep(2600);
console.log('clicking select button');
await runPs(['-Action', 'click', '-X1', '2758', '-Y1', '1816']);
await sleep(900);
console.log('dragging selection');
await runPs(['-Action', 'drag', '-X1', '300', '-Y1', '500', '-X2', '1900', '-Y2', '1000', '-GapMs', '200']);
const got = await Promise.race([started.then(() => true), sleep(12000).then(() => false)]);
console.log('ask received by host:', got);
await sleep(1200);
try {
  await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'capture-screen.ps1'), '-Out', path.join(dir, 'e2e-done.png')], { timeout: 20000 }, (e) => (e ? reject(e) : resolve())));
  console.log('screenshot written');
} catch (e) { console.log('screenshot failed', e.message); }
console.log('audit:', fs.existsSync(auditFile) ? fs.readFileSync(auditFile, 'utf8') : '(none)');
helper.stop();
await sleep(400);
process.exit(got ? 0 : 2);
