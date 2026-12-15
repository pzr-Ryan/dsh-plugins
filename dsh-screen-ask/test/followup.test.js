import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  defaultConfig, validateConfig, writeConfig, estimateTokens, estimateCost, preflight, roundMoney,
  sanitizeFollowUpSources, formatSourcesForPrompt, buildFollowUpUserPrompt, normalizeFollowUp,
  FOLLOW_UP_HEADINGS, FOLLOW_UP_INTRO, FOLLOW_UP_MAX_ROUNDS,
  OFFICIAL_INSTRUCTIONS, IMAGE_QUERY_MAX_TOKENS, harnessSystemPrompt, harnessUserPrompt,
} from '../src/config.js';
import { runOfficialSearch } from '../src/official.js';
import { runHarnessSearch } from '../src/harness.js';
import { createService } from '../src/service.js';
import { channelSummary } from '../src/channels.js';
import { AppError } from '../src/errors.js';

const chars = (s) => Array.from(typeof s === 'string' ? s : '').length;
const H = FOLLOW_UP_HEADINGS;

// ---------- 配置 ----------

test('follow-up config defaults, boundaries and validation', () => {
  const base = defaultConfig();
  assert.equal(base.maxFollowUpChars, 500);
  assert.equal(base.maxFollowUpContextChars, 3000);
  assert.equal(base.maxFollowUpRounds, 6);
  const cfg = validateConfig(base);
  assert.equal(cfg.maxFollowUpChars, 500);
  assert.equal(cfg.maxFollowUpContextChars, 3000);
  assert.equal(cfg.maxFollowUpRounds, 6);

  // 省略或 undefined 时回退默认值
  const omitted = { ...base };
  delete omitted.maxFollowUpChars;
  delete omitted.maxFollowUpContextChars;
  delete omitted.maxFollowUpRounds;
  const fallback = validateConfig(omitted);
  assert.equal(fallback.maxFollowUpChars, 500);
  assert.equal(fallback.maxFollowUpContextChars, 3000);
  assert.equal(fallback.maxFollowUpRounds, 6);
  const undef = validateConfig({ ...base, maxFollowUpChars: undefined, maxFollowUpContextChars: undefined, maxFollowUpRounds: undefined });
  assert.equal(undef.maxFollowUpChars, 500);
  assert.equal(undef.maxFollowUpContextChars, 3000);
  assert.equal(undef.maxFollowUpRounds, 6);

  // 边界值通过
  assert.equal(validateConfig({ ...base, maxFollowUpChars: 1 }).maxFollowUpChars, 1);
  assert.equal(validateConfig({ ...base, maxFollowUpChars: 2000 }).maxFollowUpChars, 2000);
  assert.equal(validateConfig({ ...base, maxFollowUpContextChars: 200 }).maxFollowUpContextChars, 200);
  assert.equal(validateConfig({ ...base, maxFollowUpContextChars: 20000 }).maxFollowUpContextChars, 20000);
  assert.equal(validateConfig({ ...base, maxFollowUpRounds: 1 }).maxFollowUpRounds, 1);
  assert.equal(validateConfig({ ...base, maxFollowUpRounds: 20 }).maxFollowUpRounds, 20);

  // 非法值拒绝且报错含字段名
  const badCases = [
    ['maxFollowUpChars', [0, 2001, 2.5, '500', -1]],
    ['maxFollowUpContextChars', [199, 20001, 0, 200.5, '3000']],
    ['maxFollowUpRounds', [0, 21, 1.5, '6', 100]],
  ];
  for (const [key, values] of badCases) {
    for (const value of values) {
      assert.throws(
        () => validateConfig({ ...base, [key]: value }),
        (e) => e.code === 'CONFIG_INVALID' && e.message.includes(key),
        key + ' should reject ' + JSON.stringify(value),
      );
    }
  }
});

// ---------- 来源清洗与格式化 ----------

test('follow-up sources sanitize: http(s) only, dedupe, maxSources, title/snippet limits, plain fields', () => {
  const cfg = defaultConfig();
  cfg.maxSources = 3;
  cfg.sourceSnippetChars = 10;
  const raw = [
    { url: 'https://a.example/1', title: '  A   title  ', snippet: '  snip   one  ', extra: 'drop-me', publishedAt: '2026-01-01' },
    { url: 'https://a.example/1', title: 'dup', snippet: 'dup' },
    { url: 'javascript:alert(1)', title: 'bad', snippet: 'x' },
    { url: 'ftp://b.example/2', title: 'ftp', snippet: 'x' },
    { url: 'http://c.example/3', title: '', snippet: 'x'.repeat(30) },
    { url: 'https://d.example/4', title: 'D' },
    { url: 'https://e.example/5', title: 'E' },
    null, 'str', { title: 'no-url' }, { url: 123 }, { url: '   ' },
  ];
  const out = sanitizeFollowUpSources(raw, cfg);
  assert.equal(out.length, 3);
  assert.deepEqual(Object.keys(out[0]).sort(), ['snippet', 'title', 'url']);
  assert.deepEqual(out[0], { url: 'https://a.example/1', title: 'A title', snippet: 'snip one' });
  assert.equal(out[1].url, 'http://c.example/3');
  assert.equal(out[1].title, '');
  assert.equal(out[1].snippet, 'x'.repeat(10));
  assert.equal(out[2].url, 'https://d.example/4');
  assert.equal(out[2].title, 'D');
  assert.equal(out[2].snippet, '');

  // 标题上限 200 字符
  const longTitle = sanitizeFollowUpSources([{ url: 'https://t.example/x', title: 'T'.repeat(250), snippet: '' }], defaultConfig());
  assert.equal(longTitle[0].title.length, 200);
  assert.equal(longTitle[0].title, 'T'.repeat(200));

  // 非数组与空值
  assert.deepEqual(sanitizeFollowUpSources(undefined, cfg), []);
  assert.deepEqual(sanitizeFollowUpSources(null, cfg), []);
  assert.deepEqual(sanitizeFollowUpSources('https://a.example/1', cfg), []);
  assert.deepEqual(sanitizeFollowUpSources([], cfg), []);
});

test('follow-up sources format for prompt: numbered lines, snippet lines, unnamed/empty fallbacks', () => {
  const cfg = defaultConfig();
  cfg.maxSources = 3;
  cfg.sourceSnippetChars = 20;
  const formatted = formatSourcesForPrompt([
    { url: 'https://a.example/1', title: 'A', snippet: '摘要A' },
    { url: 'https://b.example/2', title: '', snippet: '' },
    { url: 'ftp://bad.example/x', title: 'bad' },
  ], cfg);
  assert.equal(formatted, '[1] A — https://a.example/1\n   摘要：摘要A\n[2] 未命名来源 — https://b.example/2');
  assert.equal(formatSourcesForPrompt([], cfg), '（无可用来源）');
  assert.equal(formatSourcesForPrompt([{ url: 'javascript:void(0)' }], cfg), '（无可用来源）');
  assert.equal(formatSourcesForPrompt(undefined, cfg), '（无可用来源）');
  assert.equal(formatSourcesForPrompt([null, 'x', { title: 'no-url' }], cfg), '（无可用来源）');
});

// ---------- 上下文结构 ----------

test('normalizeFollowUp builds the fixed follow-up context with stable headings and order', () => {
  const cfg = defaultConfig();
  const q = '追问问题：请比较 A 与 B 的差异？';
  const ocr = '屏幕原文：这是一段屏幕上的文字。';
  const baseQ = '首轮问题：如何排序？';
  const baseA = '首轮回答：可以按时间排序。';
  const srcs = [{ url: 'https://first.example/1', title: '首轮来源', snippet: '首轮摘要' }];
  const raw = { threadId: 'th-1', round: 1, question: q, ocrText: ocr, base: { question: baseQ, answer: baseA, sources: srcs }, history: [] };
  const fu = normalizeFollowUp(cfg, raw);
  assert.equal(fu.threadId, 'th-1');
  assert.equal(fu.round, 1);
  assert.equal(fu.question, q);
  assert.equal(fu.historyRounds, 0);
  assert.equal(fu.droppedRounds, 0);
  assert.equal(fu.ocrText, ocr);
  assert.equal(fu.base.question, baseQ);
  assert.equal(fu.base.answer, baseA);
  assert.equal(fu.base.sources.length, 1);
  assert.equal(fu.contextChars, chars(fu.prompt));
  assert.equal(fu.prompt, buildFollowUpUserPrompt(fu, cfg));
  // 参数顺序自适应
  assert.equal(buildFollowUpUserPrompt(cfg, fu), fu.prompt);

  assert.ok(fu.prompt.startsWith(FOLLOW_UP_INTRO));
  assert.ok(fu.prompt.endsWith(H.question + '\n' + q));
  assert.equal(FOLLOW_UP_HEADINGS.baseQuestion, '【首轮问题】');
  assert.equal(FOLLOW_UP_HEADINGS.baseAnswer, '【首轮回答】');
  assert.equal(FOLLOW_UP_HEADINGS.baseSources, '【首轮来源】');
  assert.equal(FOLLOW_UP_HEADINGS.history, '【历史追问】');
  assert.equal(FOLLOW_UP_HEADINGS.ocrText, '【屏幕识别原文】');
  assert.equal(FOLLOW_UP_HEADINGS.question, '【当前追问】');

  const sections = [
    FOLLOW_UP_INTRO,
    H.baseQuestion + '\n' + baseQ,
    H.baseAnswer + '\n' + baseA,
    H.baseSources + '\n[1] 首轮来源 — https://first.example/1\n   摘要：首轮摘要',
    H.ocrText + '\n' + ocr,
    H.question + '\n' + q,
  ];
  assert.equal(fu.prompt, sections.join('\n\n'));
  let last = -1;
  for (let i = 0; i < sections.length; i++) {
    const at = fu.prompt.indexOf(sections[i]);
    assert.ok(at > last, 'section ' + i + ' should appear after previous section');
    last = at;
  }

  // 空的首轮问题/来源/OCR 段落省略
  const minimal = normalizeFollowUp(cfg, {
    threadId: 'th-min', round: 1, question: q, ocrText: '',
    base: { question: '', answer: '只答', sources: [] }, history: [],
  });
  assert.equal(minimal.prompt, [FOLLOW_UP_INTRO, H.baseAnswer + '\n只答', H.question + '\n' + q].join('\n\n'));
  assert.ok(!minimal.prompt.includes(H.baseQuestion));
  assert.ok(!minimal.prompt.includes(H.baseSources));
  assert.ok(!minimal.prompt.includes(H.ocrText));
  assert.equal(minimal.ocrText, '');
  assert.deepEqual(minimal.base.sources, []);
});

// ---------- 历史轮过滤 ----------

test('follow-up history keeps only done rounds, keeps the latest maxFollowUpRounds and reports droppedRounds', () => {
  const cfg = defaultConfig();
  cfg.maxFollowUpRounds = 2;
  cfg.sourceSnippetChars = 50;
  // 问题/回答带“号”后缀，避免“历史问题1”成为“历史问题10”的子串
  const mk = (i, extra = {}) => ({
    question: '历史问题' + i + '号',
    answer: '历史回答' + i + '号',
    sources: [{ url: 'https://h' + i + '.example/p', title: '历史来源' + i, snippet: '历史摘要' + i }],
    ...extra,
  });
  const history = [
    mk(1),
    mk(2, { status: 'searching' }),
    mk(3),
    mk(4, { status: 'error' }),
    mk(5, { status: 'aborted' }),
    { question: '历史问题6号', answer: '被停止回答', aborted: true, sources: [] },
    { question: '历史问题7号', answer: '出错回答', error: { code: 'X' }, sources: [] },
    { question: '历史问题8号', answer: '   ', sources: [] },
    mk(9, { done: false }),
    mk(10, { status: 'done' }),
  ];
  // 含被跳过状态等的 history 直接交给 normalize：仅 done 轮（1、3、10）有效，取最近 2 轮（3、10）。
  const cfgBig = { ...cfg, maxFollowUpRounds: 10 };
  const raw = {
    threadId: 'th-h', round: 3, question: '当前追问？', ocrText: '屏幕原文',
    base: { question: '首轮问题', answer: '首轮回答', sources: [] }, history,
  };
  const allDone = normalizeFollowUp(cfgBig, raw);
  assert.equal(allDone.historyRounds, 3);
  assert.equal(allDone.droppedRounds, 0);
  assert.deepEqual(allDone.history.map((r) => r.question), ['历史问题1号', '历史问题3号', '历史问题10号']);

  const bounded = normalizeFollowUp({ ...cfg, maxFollowUpRounds: 2 }, raw);
  assert.equal(bounded.historyRounds, 2);
  assert.equal(bounded.droppedRounds, 1);
  assert.deepEqual(bounded.history.map((r) => r.question), ['历史问题3号', '历史问题10号']);
  const expectedBlock = [
    H.history + '\n[历史追问 1]\n问题：历史问题3号\n回答：历史回答3号\n来源：\n[1] 历史来源3 — https://h3.example/p\n   摘要：历史摘要3',
    '',
    '[历史追问 2]\n问题：历史问题10号\n回答：历史回答10号\n来源：\n[1] 历史来源10 — https://h10.example/p\n   摘要：历史摘要10',
  ].join('\n');
  assert.ok(bounded.prompt.includes(expectedBlock), bounded.prompt);
  for (const skipped of ['历史问题1号', '历史问题2号', '历史问题4号', '历史问题5号', '历史问题6号', '历史问题7号', '历史问题8号', '历史问题9号', '被停止回答', '出错回答']) {
    assert.ok(!bounded.prompt.includes(skipped), 'prompt must not include ' + skipped);
  }

  // 无来源的历史轮 -> 固定占位
  const noSource = normalizeFollowUp(cfg, {
    threadId: 'th-h', round: 2, question: '当前追问？', ocrText: '',
    base: { question: '首轮问题', answer: '首轮回答', sources: [] },
    history: [{ question: '无来源追问', answer: '无来源回答', sources: [] }],
  });
  assert.equal(noSource.historyRounds, 1);
  assert.ok(noSource.prompt.includes('[历史追问 1]\n问题：无来源追问\n回答：无来源回答\n来源：（无可用来源）'));

  // 全部被跳过 -> 不出现【历史追问】
  const allSkipped = normalizeFollowUp(cfg, {
    threadId: 'th-h', round: 1, question: '当前追问？', ocrText: '',
    base: { question: '首轮问题', answer: '首轮回答', sources: [] },
    history: [{ status: 'searching', question: 'q1', answer: 'a1' }, { question: 'q2', answer: '' }, { error: {} }],
  });
  assert.equal(allSkipped.historyRounds, 0);
  assert.equal(allSkipped.droppedRounds, 0);
  assert.ok(!allSkipped.prompt.includes(H.history));
});

// ---------- 校验 ----------

test('normalizeFollowUp rejects invalid follow-ups with FOLLOW_UP_INVALID and never truncates the question', () => {
  const cfg = defaultConfig();
  const baseRaw = () => ({
    threadId: 'th-v', round: 1, question: '有效追问？', ocrText: '屏幕原文',
    base: { question: '首轮问题', answer: '首轮回答', sources: [] }, history: [],
  });
  const expectInvalid = (raw, fragment, cfgOverride = cfg, messageThreadId = undefined) => {
    let err;
    try { normalizeFollowUp(cfgOverride, raw, messageThreadId); } catch (e) { err = e; }
    assert.ok(err, 'expected FOLLOW_UP_INVALID containing ' + fragment);
    assert.ok(err instanceof AppError, 'must be AppError');
    assert.equal(err.code, 'FOLLOW_UP_INVALID');
    assert.ok(err.message.startsWith('追问内容无效：') && err.message.endsWith('（请清空追问后重试）'), err.message);
    assert.ok(err.message.includes(fragment), err.message + ' should include ' + fragment);
    return err;
  };

  // 整体缺失
  for (const raw of [null, undefined, 'x', 42, []]) expectInvalid(raw, '缺少追问数据');

  // 问题为空 / 非字符串
  expectInvalid({ ...baseRaw(), question: '' }, '追问内容不能为空');
  expectInvalid({ ...baseRaw(), question: '   ' }, '追问内容不能为空');
  expectInvalid({ ...baseRaw(), question: 123 }, 'question 必须是字符串');
  const noQuestion = baseRaw(); delete noQuestion.question;
  expectInvalid(noQuestion, 'question 必须是字符串');

  // 超长问题：不截断，报错给出上限与当前长度
  const err501 = expectInvalid({ ...baseRaw(), question: '追'.repeat(501) }, '追问内容过长');
  assert.ok(err501.message.includes('最多 500 个字符'));
  assert.ok(err501.message.includes('当前 501 个字符'));
  assert.ok(err501.message.includes('不会自动截断'));
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), question: '追'.repeat(500) }).question, '追'.repeat(500));

  // 自定义 maxFollowUpChars 生效（20 字符边界）
  const tinyCfg = defaultConfig();
  tinyCfg.maxFollowUpChars = 20;
  const errTiny = expectInvalid({ ...baseRaw(), question: '字'.repeat(21) }, '追问内容过长', tinyCfg);
  assert.ok(errTiny.message.includes('最多 20 个字符'));
  assert.ok(errTiny.message.includes('当前 21 个字符'));
  assert.equal(normalizeFollowUp(tinyCfg, { ...baseRaw(), question: '字'.repeat(20) }).question, '字'.repeat(20));

  // threadId
  const noThread = baseRaw(); delete noThread.threadId;
  expectInvalid(noThread, '缺少 threadId');
  expectInvalid({ ...baseRaw(), threadId: 123 }, 'threadId 必须是字符串');
  expectInvalid({ ...baseRaw(), threadId: 'th-a' }, 'threadId 与消息中的 threadId 不一致', cfg, 'th-b');
  expectInvalid({ ...baseRaw(), threadId: 'x'.repeat(201) }, 'threadId 不能超过 200 个字符');
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), threadId: 'x'.repeat(200) }).threadId, 'x'.repeat(200));
  // message 级 threadId 兜底与去空白
  assert.equal(normalizeFollowUp(cfg, noThread, 'th-from-msg').threadId, 'th-from-msg');
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), threadId: '  th-trim  ' }).threadId, 'th-trim');
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), threadId: 'th-m' }, 'th-m').threadId, 'th-m');

  // round：固定 1-20 整数（与 maxFollowUpRounds 无关）
  for (const round of [0, 21, 1.5, '1', null]) {
    expectInvalid({ ...baseRaw(), round }, 'round 必须是 1-20 的整数');
  }
  const noRound = baseRaw(); delete noRound.round;
  expectInvalid(noRound, 'round 必须是 1-20 的整数');
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), round: 20 }).round, 20);

  // base / base.answer
  const noBase = baseRaw(); delete noBase.base;
  expectInvalid(noBase, '缺少首轮问答（base）');
  expectInvalid({ ...baseRaw(), base: null }, '缺少首轮问答（base）');
  expectInvalid({ ...baseRaw(), base: { ...baseRaw().base, answer: '' } }, '缺少首轮回答（base.answer）');
  expectInvalid({ ...baseRaw(), base: { ...baseRaw().base, answer: '   ' } }, '缺少首轮回答（base.answer）');
  expectInvalid({ ...baseRaw(), base: { question: 1, answer: '答' } }, 'base.question 必须是字符串');
  expectInvalid({ ...baseRaw(), base: { question: '问', answer: 1 } }, 'base.answer 必须是字符串');

  // history / ocrText
  expectInvalid({ ...baseRaw(), history: 'x' }, 'history 必须是数组');
  expectInvalid({ ...baseRaw(), history: {} }, 'history 必须是数组');
  expectInvalid({ ...baseRaw(), history: [null] }, '历史追问轮次格式无效');
  expectInvalid({ ...baseRaw(), history: ['x'] }, '历史追问轮次格式无效');
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), history: undefined }).historyRounds, 0);
  expectInvalid({ ...baseRaw(), ocrText: 123 }, 'ocrText 必须是字符串');
  assert.equal(normalizeFollowUp(cfg, { ...baseRaw(), ocrText: undefined }).ocrText, '');
});

// ---------- 上下文裁剪 ----------

test('follow-up context trimming follows the fixed order and always keeps the full question', () => {
  const cfg = defaultConfig();
  cfg.maxFollowUpContextChars = 20000;
  cfg.maxFollowUpRounds = 6;
  cfg.sourceSnippetChars = 300;
  const q = '追问问题：请比较 A 与 B 的差异？';
  const baseQ = '首轮问题：' + '甲'.repeat(40); // 45
  const baseA = '首轮回答：' + '乙'.repeat(80); // 85
  const ocr = '屏幕原文：' + '丙'.repeat(61); // 66
  const baseSrc = { url: 'https://base.example/1', title: '首轮来源', snippet: '首轮摘要' };
  const hist = [1, 2, 3].map((i) => ({
    question: '历史问题' + i, answer: '历史回答' + i,
    sources: [{ url: 'https://h' + i + '.example/p', title: '历史来源' + i, snippet: '历史摘要' + i }],
  }));
  const baseRaw = (extra = {}) => ({
    threadId: 'th-trim', round: 4, question: q, ocrText: ocr,
    base: { question: baseQ, answer: baseA, sources: [baseSrc] }, history: hist, ...extra,
  });
  const at = (budget, extra = {}) => {
    const c = { ...cfg, maxFollowUpContextChars: budget };
    return normalizeFollowUp(c, baseRaw(extra));
  };
  const build = (overrides = {}) => buildFollowUpUserPrompt({
    question: q, ocrText: ocr,
    base: { question: baseQ, answer: baseA, sources: [baseSrc] }, history: hist, ...overrides,
  }, cfg);
  const promptLen = (overrides) => chars(build(overrides));

  const L3 = promptLen({});
  const L2 = promptLen({ history: hist.slice(1) });
  const L1 = promptLen({ history: hist.slice(2) });
  const L0 = promptLen({ history: [] });
  const LnoSrc = promptLen({ history: [], base: { question: baseQ, answer: baseA, sources: [] } });
  const LnoOcr = promptLen({ history: [], ocrText: '', base: { question: baseQ, answer: baseA, sources: [] } });
  assert.ok(L3 > L2 && L2 > L1 && L1 > L0 && L0 > LnoSrc && LnoSrc > LnoOcr, [L3, L2, L1, L0, LnoSrc, LnoOcr].join(','));

  // 充足预算：不裁剪
  const full = at(20000);
  assert.equal(full.historyRounds, 3);
  assert.equal(full.droppedRounds, 0);
  assert.equal(full.base.question, baseQ);
  assert.equal(full.base.answer, baseA);
  assert.equal(full.base.sources.length, 1);
  assert.equal(full.ocrText, ocr);
  assert.equal(full.prompt, build({}));
  assert.equal(full.contextChars, L3);

  // 1) 丢最旧历史轮
  const t2 = at(L2);
  assert.equal(t2.historyRounds, 2);
  assert.equal(t2.droppedRounds, 1);
  assert.deepEqual(t2.history.map((r) => r.question), ['历史问题2', '历史问题3']);
  assert.equal(t2.base.question, baseQ);
  assert.equal(t2.base.answer, baseA);
  assert.equal(t2.base.sources.length, 1);
  assert.equal(t2.ocrText, ocr);
  assert.equal(t2.prompt, build({ history: hist.slice(1) }));
  assert.equal(t2.contextChars, L2);

  const t1 = at(L1);
  assert.equal(t1.historyRounds, 1);
  assert.equal(t1.droppedRounds, 2);
  assert.deepEqual(t1.history.map((r) => r.question), ['历史问题3']);
  assert.equal(t1.prompt, build({ history: hist.slice(2) }));
  assert.equal(t1.ocrText, ocr);
  assert.equal(t1.base.answer, baseA);

  const t0 = at(L0);
  assert.equal(t0.historyRounds, 0);
  assert.equal(t0.droppedRounds, 3);
  assert.equal(t0.base.sources.length, 1);
  assert.equal(t0.prompt, build({ history: [] }));

  // 2) 清空首轮来源
  const noSrc = at(LnoSrc);
  assert.equal(noSrc.historyRounds, 0);
  assert.equal(noSrc.droppedRounds, 3);
  assert.deepEqual(noSrc.base.sources, []);
  assert.equal(noSrc.base.question, baseQ);
  assert.equal(noSrc.base.answer, baseA);
  assert.equal(noSrc.ocrText, ocr);
  assert.equal(noSrc.prompt, build({ history: [], base: { question: baseQ, answer: baseA, sources: [] } }));
  assert.equal(noSrc.contextChars, LnoSrc);

  // 3) 截 OCR
  const ocrCut = at(LnoSrc - 5);
  assert.equal(ocrCut.historyRounds, 0);
  assert.equal(ocrCut.droppedRounds, 3);
  assert.deepEqual(ocrCut.base.sources, []);
  assert.equal(ocrCut.base.question, baseQ);
  assert.equal(ocrCut.base.answer, baseA);
  assert.equal(chars(ocrCut.ocrText), 61);
  assert.ok(ocrCut.ocrText.startsWith('屏幕原文：'));
  assert.ok(ocrCut.ocrText.endsWith('…'));
  assert.equal(ocrCut.contextChars, LnoSrc - 5);
  assert.equal(chars(ocrCut.prompt), LnoSrc - 5);
  assert.ok(ocrCut.prompt.endsWith(H.question + '\n' + q));

  // 4) 截首轮回答（OCR 先被清空）
  const answerCut = at(LnoOcr - 10);
  assert.equal(answerCut.historyRounds, 0);
  assert.equal(answerCut.droppedRounds, 3);
  assert.deepEqual(answerCut.base.sources, []);
  assert.equal(answerCut.ocrText, '');
  assert.equal(chars(answerCut.base.answer), 75);
  assert.equal(answerCut.base.answer, '首轮回答：' + '乙'.repeat(69) + '…');
  assert.ok(answerCut.base.answer.endsWith('…'));
  assert.equal(answerCut.base.question, baseQ);
  assert.equal(answerCut.contextChars, LnoOcr - 10);
  assert.equal(chars(answerCut.prompt), LnoOcr - 10);
  assert.ok(answerCut.prompt.endsWith(H.question + '\n' + q));

  // 5) 截首轮问题
  const rawQ = '旧问' + '题'.repeat(118); // 120
  const rawMin = { threadId: 'th-trim', round: 1, question: q, ocrText: '', base: { question: rawQ, answer: '短答', sources: [] }, history: [] };
  const Pfull = chars(buildFollowUpUserPrompt(rawMin, cfg));
  const PnoA = chars(buildFollowUpUserPrompt({ ...rawMin, base: { ...rawMin.base, answer: '' } }, cfg));
  const qCut = normalizeFollowUp({ ...cfg, maxFollowUpContextChars: PnoA - 15 }, rawMin);
  assert.equal(qCut.base.answer, '');
  assert.equal(qCut.ocrText, '');
  assert.deepEqual(qCut.base.sources, []);
  assert.equal(chars(qCut.base.question), 105);
  assert.equal(qCut.base.question, '旧问' + '题'.repeat(102) + '…');
  assert.ok(qCut.base.question.endsWith('…'));
  assert.equal(qCut.contextChars, PnoA - 15);
  assert.equal(chars(qCut.prompt), PnoA - 15);
  assert.ok(qCut.prompt.endsWith(H.question + '\n' + q));
  assert.ok(Pfull > PnoA);

  // 6) 兜底：去导语，问题仍完整
  const q135 = '追问问题：' + '问'.repeat(130);
  const rawFallback = {
    threadId: 'th-trim', round: 4, question: q135, ocrText: '原'.repeat(100),
    base: { question: '旧问'.repeat(100), answer: '旧答'.repeat(100), sources: [baseSrc] }, history: hist,
  };
  const fb = normalizeFollowUp({ ...cfg, maxFollowUpContextChars: 200 }, rawFallback);
  assert.equal(fb.prompt, H.question + '\n' + q135);
  assert.equal(fb.base.question, '');
  assert.equal(fb.base.answer, '');
  assert.deepEqual(fb.base.sources, []);
  assert.equal(fb.ocrText, '');
  assert.equal(fb.historyRounds, 0);
  assert.equal(fb.droppedRounds, 3);
  assert.equal(fb.contextChars, chars(H.question + '\n' + q135));
  assert.ok(fb.contextChars <= 200);
  assert.ok(!fb.prompt.includes(FOLLOW_UP_INTRO));

  // 问题本身超预算也完整保留
  const q250 = '追问问题：' + '问'.repeat(250);
  const fb2 = normalizeFollowUp({ ...cfg, maxFollowUpContextChars: 200 }, { ...rawFallback, question: q250 });
  assert.equal(fb2.prompt, H.question + '\n' + q250);
  assert.equal(fb2.base.question, '');
  assert.equal(fb2.base.answer, '');
  assert.deepEqual(fb2.base.sources, []);
  assert.equal(fb2.ocrText, '');
  assert.equal(fb2.historyRounds, 0);
  assert.equal(fb2.droppedRounds, 3);
  assert.equal(fb2.contextChars, chars(H.question + '\n' + q250));
  assert.ok(fb2.contextChars > 200);
  assert.equal(fb2.question, q250);
});

// ---------- 费用预估 ----------

test('follow-up cost estimate uses no-image prompt and preflight matches', () => {
  const cfg = makeCfg();
  const cfgWithBase = makeCfg({ official: { baseUrl: 'https://api.example/v1' } });
  const raw = {
    threadId: 'th-cost', round: 1, question: '追问问题？', ocrText: '屏幕原文',
    base: { question: '首轮问题', answer: '首轮回答', sources: [] }, history: [],
  };
  const fu = normalizeFollowUp(cfg, raw);
  const est = estimateCost(cfgWithBase, 'official', '这段文字不应计入追问预估', { followUp: fu });
  const promptTokens = estimateTokens(OFFICIAL_INSTRUCTIONS + '\n' + fu.prompt);
  assert.equal(est.estimatedPromptTokens, promptTokens);
  assert.equal(est.image, false);
  assert.equal(est.estimatedOutputTokens, cfgWithBase.maxAnswerTokens);
  assert.equal(est.billableInputTokens, promptTokens + cfgWithBase.official.searchReserveTokens);
  const expected = roundMoney((est.billableInputTokens * 1 + cfgWithBase.maxAnswerTokens * 2) / 1e6);
  assert.equal(est.estimated, expected);
  assert.equal(est.estimated, roundMoney((est.billableInputTokens * 1 + 600 * 2) / 1e6));

  // image 选项对追问无效（不重传截图、不加 320 输出 token）
  const estImg = estimateCost(cfgWithBase, 'official', '', { followUp: fu, image: true });
  assert.deepEqual(estImg, est);
  // 无 prompt 字段时用 buildFollowUpUserPrompt 重建，预估一致
  const fuNoPrompt = { ...fu };
  delete fuNoPrompt.prompt;
  assert.equal(estimateCost(cfgWithBase, 'official', '', { followUp: fuNoPrompt }).estimated, est.estimated);

  // harness 追问：无图像 token，输出不含 320
  const hEst = estimateCost(cfg, 'harness', '', { followUp: fu });
  const fakeSources = Array.from({ length: cfg.maxSources }, (_, i) => ({
    title: '来源标题预留 ' + i, url: 'https://example.invalid/source-' + i, snippet: '预'.repeat(cfg.sourceSnippetChars),
  }));
  const hPrompt = harnessSystemPrompt() + '\n' + harnessUserPrompt(fu.prompt, 'query', fakeSources, cfg);
  assert.equal(hEst.estimatedPromptTokens, estimateTokens(hPrompt));
  assert.equal(hEst.image, false);
  assert.equal(hEst.estimatedOutputTokens, cfg.maxAnswerTokens);
  assert.equal(hEst.billableInputTokens, hEst.estimatedPromptTokens + cfg.harness.searchReserveTokens);
  assert.equal(hEst.estimated, roundMoney((hEst.billableInputTokens * 1 + cfg.maxAnswerTokens * 2) / 1e6));

  // 非追问 harness 图像模式仍保留 320 输出 token 预留与更大的 prompt
  const hText = estimateCost(cfg, 'harness', 'hello', { image: false });
  const hImage = estimateCost(cfg, 'harness', 'hello', { image: true });
  assert.equal(hImage.image, true);
  assert.equal(hImage.estimatedOutputTokens, cfg.maxAnswerTokens + IMAGE_QUERY_MAX_TOKENS);
  assert.ok(hImage.estimatedPromptTokens > hText.estimatedPromptTokens);

  // preflight 与 estimateCost 同口径，超预算仍拒绝
  const pre = preflight(cfgWithBase, 'official', '', { followUp: fu });
  assert.equal(pre.estimated, est.estimated);
  assert.equal(pre.image, false);
  assert.equal(pre.currency, 'USD');
  assert.equal(pre.limit, 1);
  assert.equal(pre.limitEnabled, true);
  const tiny = makeCfg({ maxCostPerSearch: 0.00000001 });
  assert.throws(
    () => preflight(tiny, 'official', '', { followUp: fu }),
    (e) => e.code === 'BUDGET_EXCEEDED' && e.detail.engine === 'official' && e.detail.limit === 0.00000001,
  );
});

// ---------- 服务层助手 ----------

function tempFiles() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-screen-ask-fu-'));
  return {
    dir,
    budgetFile: join(dir, 'budget.json'),
    stateFile: join(dir, 'state.json'),
    auditFile: join(dir, 'audit.ndjson'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function makeCfg(overrides = {}) {
  const cfg = defaultConfig();
  cfg.maxCostPerSearch = 1;
  cfg.currency = 'USD';
  cfg.official.inputPricePerMillion = 1;
  cfg.official.outputPricePerMillion = 2;
  cfg.official.searchReserveTokens = 4000;
  cfg.official.extraFeePerSearch = 0;
  cfg.harness.inputPricePerMillion = 1;
  cfg.harness.outputPricePerMillion = 2;
  cfg.harness.searchCostPerSearch = 0;
  if (overrides.official) cfg.official = { ...cfg.official, ...overrides.official };
  if (overrides.harness) cfg.harness = { ...cfg.harness, ...overrides.harness };
  for (const k of ['maxCostPerSearch', 'limitEnabled', 'currency', 'defaultEngine', 'maxAnswerTokens', 'maxOcrChars', 'maxSources', 'sourceSnippetChars', 'maxFollowUpChars', 'maxFollowUpContextChars', 'maxFollowUpRounds']) {
    if (k in overrides) cfg[k] = overrides[k];
  }
  return cfg;
}

function trackingCtx() {
  const counts = { selection: 0, resolveModelInfo: 0, searchReady: 0, search: 0, stream: 0 };
  const ctx = {
    agentDefaultModel: {
      currentSelection: () => { counts.selection++; return { provider: 'deepseek-account', model: 'deepseek-flash' }; },
    },
    llm: {
      resolveModelInfo: async () => { counts.resolveModelInfo++; return { reasoning: { efforts: ['high', 'medium', 'low'] } }; },
      stream: () => { counts.stream++; throw new Error('llm.stream should not be called in this test'); },
    },
    web: {
      searchReady: async () => { counts.searchReady++; return true; },
      search: async () => { counts.search++; throw new Error('web.search should not be called in this test'); },
    },
  };
  return { ctx, counts };
}

function collect() {
  const events = [];
  return { events, emit: (e) => events.push(e) };
}

function auditLines(file) {
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

// ---------- 服务层：official 追问 ----------

test('official follow-up reuses bound channel, sends follow-up prompt without image, fresh sources and audits metadata only', async () => {
  const f = tempFiles();
  try {
    const cfg0 = makeCfg();
    writeConfig(cfg0, f.budgetFile);
    const { ctx, counts } = trackingCtx();
    const officialCalls = [];
    const harnessCalls = [];
    let reasoningCalls = 0;
    const responses = [
      { answer: '首轮答案', sources: [{ url: 'https://first.example/1', title: '首轮来源', snippet: '首轮摘要' }], usage: { inputTokens: 1000, outputTokens: 100, searchRequests: 1, missing: false } },
      { answer: '追问答案', sources: [{ url: 'https://follow.example/2', title: '追问来源', snippet: '追问摘要' }], usage: { inputTokens: 800, outputTokens: 80, searchRequests: 1, missing: false } },
      { answer: '追问答案2', sources: [{ url: 'https://follow.example/3', title: '追问来源2', snippet: '追问摘要2' }], usage: { inputTokens: 700, outputTokens: 70, searchRequests: 1, missing: false } },
    ];
    const service = createService({
      ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async (args) => {
        officialCalls.push(args);
        return responses[officialCalls.length - 1];
      },
      runHarness: async (args) => { harnessCalls.push(args); throw new Error('harness must not run for official thread'); },
      resolveReasoning: async () => { reasoningCalls++; return { effort: 'off', confirmRequired: false }; },
    });
    service.start();

    // 首轮：official
    const c1 = collect();
    const ocr = '首轮屏幕文字：如何排序？';
    await service.ask({ id: 'r1', threadId: 'th-1', text: ocr, direction: 'text' }, c1.emit);
    assert.equal(officialCalls.length, 1);
    assert.equal(harnessCalls.length, 0);
    assert.equal(reasoningCalls, 0);
    assert.equal(counts.selection, 0);
    assert.deepEqual(c1.events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    const baseDone = c1.events.at(-1);
    assert.equal(baseDone.engine, 'official');
    assert.equal(baseDone.inputKind, 'text');
    assert.equal(baseDone.direction, 'text');
    assert.equal(baseDone.query, ocr);
    assert.equal('followUp' in baseDone, false);
    assert.equal(officialCalls[0].image, null);
    assert.equal(officialCalls[0].text, ocr);

    // 首轮线程在此登记绑定 official；随后把界面切到 harness，追问仍必须走 official
    service.setEngine('harness');

    const q1 = '追问问题：排序算法的时间复杂度是多少？';
    const base = { question: baseDone.query, answer: baseDone.answer, sources: baseDone.sources };
    const followUp1 = { threadId: 'th-1', round: 1, question: q1, ocrText: ocr, base, history: [] };
    const expected1 = normalizeFollowUp(cfg0, followUp1);
    const c2 = collect();
    await service.ask({ id: 'r2', threadId: 'th-1', followUp: followUp1 }, c2.emit);
    assert.equal(officialCalls.length, 2);
    assert.equal(harnessCalls.length, 0);
    assert.equal(reasoningCalls, 0);
    assert.equal(counts.selection, 0);
    assert.equal(counts.resolveModelInfo, 0);
    assert.deepEqual(c2.events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    const args2 = officialCalls[1];
    assert.equal(args2.image, null);
    assert.equal(args2.text, expected1.prompt);
    assert.ok(args2.text.startsWith(FOLLOW_UP_INTRO));
    assert.ok(args2.text.includes(H.baseQuestion + '\n' + baseDone.query));
    assert.ok(args2.text.includes(H.baseAnswer + '\n' + baseDone.answer));
    assert.ok(args2.text.includes(H.baseSources + '\n[1] 首轮来源 — https://first.example/1\n   摘要：首轮摘要'));
    assert.ok(args2.text.includes(H.ocrText + '\n' + ocr));
    assert.ok(args2.text.endsWith(H.question + '\n' + q1));
    const done2 = c2.events.at(-1);
    assert.equal(done2.engine, 'official');
    assert.equal(done2.inputKind, 'followup');
    assert.equal(done2.direction, 'auto');
    assert.equal(done2.query, q1);
    assert.equal(done2.answer, '追问答案');
    assert.equal(done2.sources[0].url, 'https://follow.example/2');
    assert.equal(done2.cost.estimated, preflight(cfg0, 'official', '', { followUp: expected1 }).estimated);
    assert.deepEqual(done2.followUp, {
      threadId: 'th-1', round: 1, historyRounds: 0,
      contextChars: chars(expected1.prompt), droppedRounds: 0,
    });

    let audit = auditLines(f.auditFile);
    assert.equal(audit.length, 2);
    assert.equal(audit[0].outcome, 'done');
    assert.equal(audit[0].threadId, 'th-1');
    assert.equal(audit[0].isFollowUp, undefined);
    assert.equal(audit[0].followUpRound, undefined);
    assert.equal(audit[0].inputKind, 'text');
    assert.equal(audit[0].direction, 'text');
    assert.equal(audit[0].engine, 'official');
    assert.equal(audit[1].outcome, 'done');
    assert.equal(audit[1].engine, 'official');
    assert.equal(audit[1].threadId, 'th-1');
    assert.equal(audit[1].isFollowUp, true);
    assert.equal(audit[1].followUpRound, 1);
    assert.equal(audit[1].inputKind, 'followup');
    assert.equal(audit[1].direction, 'auto');
    assert.equal(audit[1].textChars, chars(ocr));
    assert.equal(audit[1].queryChars, chars(q1));
    assert.equal(audit[1].contextChars, chars(expected1.prompt));
    assert.equal(audit[1].historyRounds, 0);
    assert.equal(audit[1].droppedRounds, 0);
    const rawAudit = readFileSync(f.auditFile, 'utf8');
    for (const secret of ['首轮屏幕文字', '首轮答案', '追问答案', 'https://first.example/1', 'https://follow.example/2', q1, '首轮来源', '追问来源']) {
      assert.ok(!rawAudit.includes(secret), 'audit must not contain: ' + secret);
    }

    // 第 2 轮追问：携带上一轮 done 作为历史
    const q2 = '第二问：空间复杂度呢？';
    const followUp2 = {
      threadId: 'th-1', round: 2, question: q2, ocrText: ocr,
      base, history: [{ question: q1, answer: done2.answer, sources: done2.sources }],
    };
    const expected2 = normalizeFollowUp(cfg0, followUp2);
    const c3 = collect();
    await service.ask({ id: 'r3', threadId: 'th-1', followUp: followUp2 }, c3.emit);
    assert.equal(officialCalls.length, 3);
    assert.equal(harnessCalls.length, 0);
    const args3 = officialCalls[2];
    assert.equal(args3.image, null);
    assert.equal(args3.text, expected2.prompt);
    assert.ok(args3.text.includes(H.history));
    assert.ok(args3.text.includes('[历史追问 1]\n问题：' + q1 + '\n回答：追问答案'));
    assert.ok(args3.text.includes('来源：\n[1] 追问来源 — https://follow.example/2\n   摘要：追问摘要'));
    assert.ok(args3.text.endsWith(H.question + '\n' + q2));
    const done3 = c3.events.at(-1);
    assert.equal(done3.followUp.round, 2);
    assert.equal(done3.followUp.historyRounds, 1);
    assert.equal(done3.followUp.droppedRounds, 0);
    assert.equal(done3.followUp.contextChars, chars(expected2.prompt));
    audit = auditLines(f.auditFile);
    assert.equal(audit.length, 3);
    assert.equal(audit[2].followUpRound, 2);
    assert.equal(audit[2].historyRounds, 1);
    assert.equal(audit[2].contextChars, chars(expected2.prompt));
    assert.equal(audit[2].queryChars, chars(q2));
  } finally {
    f.cleanup();
  }
});

// ---------- 服务层：harness 绑定 + need-confirm ----------

test('harness thread follow-up: need-confirm gate, bound engine, followUp arg passed to runHarness, fresh sources, no image', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    const { ctx, counts } = trackingCtx();
    let officialCalls = 0;
    const harnessCalls = [];
    let reasoningCalls = 0;
    const service = createService({
      ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { officialCalls++; throw new Error('official must not run'); },
      runHarness: async (args) => {
        harnessCalls.push(args);
        const n = harnessCalls.length;
        const sources = [{ url: 'https://fresh.example/' + n, title: '新鲜来源' + n, snippet: '摘要' + n }];
        args.onSources(sources);
        args.onDelta('流式');
        args.onDelta('答案' + n);
        return {
          answer: '流式答案' + n, sources,
          usage: { inputTokens: 100 + n, outputTokens: 50, searchRequests: 1, missing: false },
          query: '模型派生查询' + n,
        };
      },
      resolveReasoning: async () => { reasoningCalls++; return { effort: 'high', confirmRequired: true, efforts: ['high'] }; },
    });
    service.start();
    service.setEngine('harness');

    // 首轮 harness（需确认高推理）
    const c1 = collect();
    const ocr = '首轮屏幕文字 怎么排序？';
    await service.ask({ id: 'h1', threadId: 'th-h', text: ocr, direction: 'text', confirmHighReasoning: true }, c1.emit);
    assert.equal(harnessCalls.length, 1);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 1);
    assert.equal(counts.selection, 1);
    assert.deepEqual(c1.events.map((e) => e.type), ['status', 'sources', 'delta', 'delta', 'done']);
    const hDone = c1.events.at(-1);
    assert.equal(hDone.engine, 'harness');
    assert.equal(hDone.answer, '流式答案1');
    assert.equal(hDone.query, '模型派生查询1');
    assert.equal(hDone.inputKind, 'text');
    assert.equal(hDone.direction, 'text');
    assert.equal(hDone.followUp, undefined);
    const args0 = harnessCalls[0];
    assert.equal(args0.image, null);
    assert.equal('followUp' in args0, false);
    assert.equal(args0.query, ocr);

    // 界面切到 official，线程仍绑定 harness
    service.setEngine('official');
    const q1 = '第一轮追问问题：时间复杂度是多少？';
    const base = { question: hDone.query, answer: hDone.answer, sources: hDone.sources };
    const rawFu = { threadId: 'th-h', round: 1, question: q1, ocrText: ocr, base, history: [] };
    const expectedFu = normalizeFollowUp(makeCfg(), rawFu);

    // 首次：需要确认高推理 -> 只发 need-confirm，不调用任何渠道
    const cNeed = collect();
    await service.ask({ id: 'f1', threadId: 'th-h', followUp: rawFu }, cNeed.emit);
    assert.equal(harnessCalls.length, 1);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 2);
    assert.deepEqual(cNeed.events.map((e) => e.type), ['need-confirm']);
    const need = cNeed.events[0];
    assert.equal(need.id, 'f1');
    assert.equal(need.engine, 'harness');
    assert.equal(need.effort, 'high');
    assert.equal(need.currency, 'USD');
    assert.equal(need.limit, 1);
    assert.ok(need.estimated > 0);
    assert.equal(need.estimated, preflight(makeCfg(), 'harness', '', { followUp: expectedFu }).estimated);

    let audit = auditLines(f.auditFile);
    assert.equal(audit.length, 2);
    assert.equal(audit[1].outcome, 'need-confirm');
    assert.equal(audit[1].engine, 'harness');
    assert.equal(audit[1].threadId, 'th-h');
    assert.equal(audit[1].isFollowUp, true);
    assert.equal(audit[1].followUpRound, 1);
    assert.equal(audit[1].inputKind, 'followup');
    assert.equal(audit[1].direction, 'auto');
    assert.equal(audit[1].textChars, chars(ocr));
    assert.equal(audit[1].queryChars, chars(q1));
    assert.equal(audit[1].contextChars, expectedFu.contextChars);
    assert.equal(audit[1].historyRounds, 0);
    assert.equal(audit[1].droppedRounds, 0);
    assert.equal(audit[1].confirmRequired, true);

    // 带 confirmHighReasoning 重发：走 harness，参数含 followUp 与完整上下文
    const c2 = collect();
    await service.ask({ id: 'f2', threadId: 'th-h', followUp: rawFu, confirmHighReasoning: true }, c2.emit);
    assert.equal(harnessCalls.length, 2);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 3);
    assert.equal(counts.selection, 3);
    const args = harnessCalls[1];
    assert.equal(args.followUp.question, q1);
    assert.equal(args.followUp.threadId, 'th-h');
    assert.equal(args.followUp.round, 1);
    assert.equal(args.followUp.prompt, args.text);
    assert.equal(args.query, q1);
    assert.equal(args.image, null);
    assert.equal(args.provider, 'deepseek-account');
    assert.equal(args.model, 'deepseek-flash');
    assert.equal(args.reasoningEffort, 'high');
    assert.equal(args.maxTokens, 600);
    assert.equal(args.text, expectedFu.prompt);
    assert.ok(args.text.includes(H.question + '\n' + q1));
    assert.ok(args.text.includes(H.baseAnswer + '\n' + hDone.answer));
    assert.ok(args.text.includes(H.ocrText + '\n' + ocr));
    assert.ok(args.text.includes(H.baseSources + '\n[1] 新鲜来源1 — https://fresh.example/1\n   摘要：摘要1'));
    assert.ok(args.text.endsWith(H.question + '\n' + q1));

    assert.deepEqual(c2.events.map((e) => e.type), ['status', 'sources', 'delta', 'delta', 'done']);
    const done = c2.events.at(-1);
    assert.equal(done.engine, 'harness');
    assert.equal(done.inputKind, 'followup');
    assert.equal(done.direction, 'auto');
    assert.equal(done.query, q1);
    assert.equal(done.answer, '流式答案2');
    assert.equal(done.sources[0].url, 'https://fresh.example/2');
    assert.equal(done.model, 'deepseek-flash');
    assert.deepEqual(done.followUp, {
      threadId: 'th-h', round: 1, historyRounds: 0,
      contextChars: chars(expectedFu.prompt), droppedRounds: 0,
    });

    audit = auditLines(f.auditFile);
    assert.equal(audit.length, 3);
    assert.equal(audit[2].outcome, 'done');
    assert.equal(audit[2].engine, 'harness');
    assert.equal(audit[2].threadId, 'th-h');
    assert.equal(audit[2].isFollowUp, true);
    assert.equal(audit[2].followUpRound, 1);
    assert.equal(audit[2].inputKind, 'followup');
    assert.equal(audit[2].direction, 'auto');
    assert.equal(audit[2].textChars, chars(ocr));
    assert.equal(audit[2].queryChars, chars(q1));
    assert.equal(audit[2].contextChars, chars(expectedFu.prompt));
    assert.equal(audit[2].historyRounds, 0);
    assert.equal(audit[2].droppedRounds, 0);
    assert.equal(counts.search, 0);
    assert.equal(counts.searchReady, 0);
    assert.equal(counts.stream, 0);
  } finally {
    f.cleanup();
  }
});

// ---------- 服务层：无效追问 / 预算 / 价格 / 配置零调用 ----------

test('invalid follow-ups, budget, price and config errors stop before any ctx or channel call', async () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg({ defaultEngine: 'harness' }), f.budgetFile);
    const { ctx, counts } = trackingCtx();
    let officialCalls = 0;
    const harnessCalls = [];
    let reasoningCalls = 0;
    const service = createService({
      ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { officialCalls++; throw new Error('official must not run'); },
      runHarness: async (args) => {
        harnessCalls.push(args);
        const n = harnessCalls.length;
        const sources = [{ url: 'https://c.example/' + n, title: '来源' + n, snippet: '摘要' + n }];
        args.onSources(sources);
        args.onDelta('答案' + n);
        return {
          answer: '答案' + n, sources,
          usage: { inputTokens: 100 + n, outputTokens: 50, searchRequests: 1, missing: false },
          query: '派生查询' + n,
        };
      },
      resolveReasoning: async () => { reasoningCalls++; return { effort: 'off', confirmRequired: false }; },
    });
    service.start();

    const c0 = collect();
    const ocr = '原始屏幕文字 是什么？';
    await service.ask({ id: 'h0', threadId: 'th-inv', text: ocr, direction: 'text' }, c0.emit);
    assert.equal(harnessCalls.length, 1);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 1);
    assert.equal(counts.selection, 1);
    assert.deepEqual(c0.events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    const hDone = c0.events.at(-1);
    assert.equal(hDone.engine, 'harness');
    assert.equal(hDone.inputKind, 'text');
    assert.equal(hDone.direction, 'text');

    const q = '第一轮追问问题：还需要补充什么？';
    const base = { question: hDone.query, answer: hDone.answer, sources: hDone.sources };
    const rawFu = () => ({ threadId: 'th-inv', round: 1, question: q, ocrText: ocr, base, history: [] });
    const expectInvalid = async (id, message, fragment, auditCheck = null) => {
      const c = collect();
      await service.ask({ id, ...message }, c.emit);
      assert.equal(c.events.length, 1, id + ' should emit exactly one error event');
      const err = c.events[0];
      assert.equal(err.type, 'error');
      assert.equal(err.code, 'FOLLOW_UP_INVALID');
      assert.equal(err.retryable, false);
      assert.equal(err.canSwitchEngine, false);
      assert.equal(err.engine, null);
      assert.ok(err.message.startsWith('追问内容无效：'));
      assert.ok(err.message.includes(fragment), err.message + ' should include ' + fragment);
      assert.ok(err.message.includes('（请清空追问后重试）'));
      // 零额外 ctx/渠道调用
      assert.equal(harnessCalls.length, 1);
      assert.equal(officialCalls, 0);
      assert.equal(reasoningCalls, 1);
      assert.equal(counts.selection, 1);
      const last = auditLines(f.auditFile).at(-1);
      assert.equal(last.outcome, 'error');
      assert.equal(last.errorCode, 'FOLLOW_UP_INVALID');
      assert.equal(last.isFollowUp, true);
      assert.equal(last.followUpRound, undefined);
      assert.equal(last.engine, undefined);
      if (auditCheck) auditCheck(last);
    };

    // 1) 超长问题：501 字符不截断
    await expectInvalid('inv-overlong', { threadId: 'th-inv', followUp: { ...rawFu(), question: '追'.repeat(501) } }, '追问内容过长', (last) => {
      assert.equal(last.threadId, 'th-inv');
      assert.equal(last.textChars, 0);
      assert.equal(last.inputKind, 'text');
      assert.equal(last.direction, 'auto');
    });
    const rawAudit = readFileSync(f.auditFile, 'utf8');
    assert.ok(!rawAudit.includes('追追追'));

    // 2) round 越界
    await expectInvalid('inv-round', { threadId: 'th-inv', followUp: { ...rawFu(), round: 21 } }, 'round 必须是 1-20 的整数', (last) => {
      assert.equal(last.threadId, 'th-inv');
      assert.equal(last.textChars, 0);
    });

    // 3) 缺少 threadId（消息与 followUp 都没有）
    const noThreadFu = rawFu();
    delete noThreadFu.threadId;
    await expectInvalid('inv-thread', { followUp: noThreadFu }, '缺少 threadId', (last) => {
      assert.equal(last.threadId, undefined);
    });

    // 4) 首轮回答为空
    await expectInvalid('inv-base', { threadId: 'th-inv', followUp: { ...rawFu(), base: { ...base, answer: '' } } }, '缺少首轮回答（base.answer）', (last) => {
      assert.equal(last.threadId, 'th-inv');
    });

    // 预算超限：有效追问也在任何 ctx/渠道调用前停止
    writeConfig(makeCfg({ defaultEngine: 'harness', maxCostPerSearch: 0.00000001 }), f.budgetFile);
    const cBudget = collect();
    await service.ask({ id: 'budget1', threadId: 'th-inv', followUp: rawFu() }, cBudget.emit);
    assert.equal(cBudget.events.length, 1);
    const bErr = cBudget.events[0];
    assert.equal(bErr.type, 'error');
    assert.equal(bErr.code, 'BUDGET_EXCEEDED');
    assert.equal(bErr.retryable, false);
    assert.equal(bErr.canSwitchEngine, false);
    assert.equal(bErr.engine, 'harness');
    assert.equal(bErr.detail.engine, 'harness');
    assert.equal(bErr.detail.limit, 0.00000001);
    assert.ok(bErr.detail.estimated > 0);
    assert.equal(harnessCalls.length, 1);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 1);
    assert.equal(counts.selection, 1);
    const bAudit = auditLines(f.auditFile).at(-1);
    const expectedContext = normalizeFollowUp(makeCfg({ defaultEngine: 'harness' }), rawFu()).contextChars;
    assert.equal(bAudit.outcome, 'error');
    assert.equal(bAudit.errorCode, 'BUDGET_EXCEEDED');
    assert.equal(bAudit.engine, 'harness');
    assert.equal(bAudit.isFollowUp, true);
    assert.equal(bAudit.followUpRound, 1);
    assert.equal(bAudit.threadId, 'th-inv');
    assert.equal(bAudit.inputKind, 'followup');
    assert.equal(bAudit.direction, 'auto');
    assert.equal(bAudit.textChars, chars(ocr));
    assert.equal(bAudit.queryChars, chars(q));
    assert.equal(bAudit.contextChars, expectedContext);
    assert.equal(bAudit.historyRounds, 0);
    assert.equal(bAudit.droppedRounds, 0);

    // 价格缺失：同样零调用
    writeConfig(makeCfg({ defaultEngine: 'harness', harness: { inputPricePerMillion: null } }), f.budgetFile);
    const cPrice = collect();
    await service.ask({ id: 'price1', threadId: 'th-inv', followUp: rawFu() }, cPrice.emit);
    assert.equal(cPrice.events.length, 1);
    const pErr = cPrice.events[0];
    assert.equal(pErr.code, 'PRICE_MISSING');
    assert.equal(pErr.retryable, false);
    assert.equal(pErr.canSwitchEngine, false);
    assert.equal(pErr.engine, 'harness');
    assert.equal(harnessCalls.length, 1);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 1);
    assert.equal(counts.selection, 1);

    // 非法配置（maxFollowUpChars: 0）：配置先失败，不进入追问校验，零调用
    writeFileSync(f.budgetFile, JSON.stringify({ ...makeCfg({ defaultEngine: 'harness' }), maxFollowUpChars: 0 }), 'utf8');
    const cCfg = collect();
    await service.ask({ id: 'cfg1', threadId: 'th-inv', followUp: rawFu() }, cCfg.emit);
    assert.equal(cCfg.events.length, 1);
    const cfgErr = cCfg.events[0];
    assert.equal(cfgErr.code, 'CONFIG_INVALID');
    assert.equal(cfgErr.retryable, false);
    assert.equal(cfgErr.canSwitchEngine, false);
    assert.equal(cfgErr.engine, 'official');
    assert.equal(cfgErr.engineName, 'DeepSeek 官网');
    assert.equal(harnessCalls.length, 1);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 1);
    assert.equal(counts.selection, 1);
    const cfgAudit = auditLines(f.auditFile).at(-1);
    assert.equal(cfgAudit.outcome, 'error');
    assert.equal(cfgAudit.errorCode, 'CONFIG_INVALID');
    assert.equal(cfgAudit.isFollowUp, undefined);
    assert.equal(cfgAudit.threadId, undefined);

    // 恢复有效配置后，有效追问正常完成
    writeConfig(makeCfg({ defaultEngine: 'harness' }), f.budgetFile);
    const cOk = collect();
    await service.ask({ id: 'ok1', threadId: 'th-inv', followUp: rawFu() }, cOk.emit);
    assert.deepEqual(cOk.events.map((e) => e.type), ['status', 'sources', 'delta', 'done']);
    assert.equal(harnessCalls.length, 2);
    assert.equal(officialCalls, 0);
    assert.equal(reasoningCalls, 2);
    assert.equal(counts.selection, 2);
    const okDone = cOk.events.at(-1);
    assert.equal(okDone.engine, 'harness');
    assert.equal(okDone.inputKind, 'followup');
    assert.equal(okDone.direction, 'auto');
    assert.equal(okDone.query, q);
    assert.equal(okDone.answer, '答案2');
    const okArgs = harnessCalls[1];
    assert.equal(okArgs.followUp.question, q);
    assert.equal(okArgs.followUp.threadId, 'th-inv');
    assert.equal(okArgs.followUp.round, 1);
    assert.equal(okArgs.query, q);
    assert.equal(okArgs.image, null);
    const okAudit = auditLines(f.auditFile).at(-1);
    assert.equal(okAudit.outcome, 'done');
    assert.equal(okAudit.engine, 'harness');
    assert.equal(okAudit.isFollowUp, true);
    assert.equal(okAudit.followUpRound, 1);
    assert.equal(okAudit.historyRounds, 0);
    assert.equal(okAudit.threadId, 'th-inv');
    assert.equal(okAudit.inputKind, 'followup');
    assert.equal(okAudit.direction, 'auto');
    assert.equal(okAudit.queryChars, chars(q));
    assert.equal(okAudit.textChars, chars(ocr));
    assert.equal(okAudit.contextChars, chars(okArgs.text));
    assert.equal(counts.search, 0);
    assert.equal(counts.stream, 0);
  } finally {
    f.cleanup();
  }
});

// ---------- official 真实链路 ----------

test('runOfficialSearch receives follow-up prompt as plain text (no image block) and still requires web search results', async () => {
  const cfg = makeCfg({ official: { baseUrl: 'https://api.example/v1' } });
  const raw = {
    threadId: 'th-off', round: 1, question: '追问问题：官方渠道怎么走？', ocrText: '屏幕原文',
    base: { question: '首轮问题', answer: '首轮回答', sources: [{ url: 'https://first.example/1', title: '首轮来源', snippet: '首轮摘要' }] },
    history: [],
  };
  const norm = normalizeFollowUp(cfg, raw);
  const authCtx = {
    get(name) {
      if (name === 'deepseekAccount') return { resolveToken: async () => 'acct-token', rejectToken: async () => {} };
      return undefined;
    },
  };
  let seen;
  await assert.rejects(
    runOfficialSearch({
      ctx: authCtx, config: cfg, text: norm.prompt, image: null, signal: new AbortController().signal,
      allowNoSources: false,
      fetchImpl: async (url, init) => {
        seen = { url, init, body: JSON.parse(init.body) };
        return { ok: true, status: 200, json: async () => ({ content: [{ type: 'text', text: '仅模型回答，没有联网搜索' }] }) };
      },
    }),
    (e) => e.code === 'OFFICIAL_SEARCH_FAILED' && e.message.includes('联网搜索结果'),
  );
  assert.equal(seen.url, 'https://api.example/v1/messages');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.redirect, 'error');
  const content = seen.body.messages[0].content;
  assert.equal(Array.isArray(content), true);
  assert.equal(content.length, 1);
  assert.equal(content[0].type, 'text');
  assert.equal(content[0].text, OFFICIAL_INSTRUCTIONS + '\n\n' + norm.prompt);
  assert.ok(content[0].text.startsWith(OFFICIAL_INSTRUCTIONS + '\n\n'));
  assert.ok(content[0].text.includes(H.question + '\n' + norm.question));
  assert.equal(content.some((b) => b.type === 'image'), false);
  assert.deepEqual(seen.body.tools, [{ type: 'web_search_20250305', name: 'web_search', max_uses: cfg.official.maxUses }]);
  assert.equal(seen.body.model, cfg.official.model);

  const okPayload = {
    content: [
      {
        type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1',
        content: [{ type: 'web_search_result', url: 'https://search.example/r1', title: '搜索结果', snippet: '搜索摘要', page_age: '2026-01-01' }],
      },
      { type: 'text', text: '追问答案正文', citations: [{ url: 'https://search.example/r1', cited_text: '引用片段' }] },
    ],
    usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1, server_tool_use: { web_search_requests: 2 } },
  };
  const ok = await runOfficialSearch({
    ctx: authCtx, config: cfg, text: norm.prompt, image: null, signal: new AbortController().signal,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => okPayload }),
  });
  assert.equal(ok.answer, '追问答案正文');
  assert.equal(ok.sources.length, 1);
  assert.equal(ok.sources[0].url, 'https://search.example/r1');
  assert.equal(ok.sources[0].title, '搜索结果');
  assert.equal(ok.usage.inputTokens, 13);
  assert.equal(ok.usage.searchRequests, 2);
});

// ---------- harness 追问真实链路 ----------

test('runHarnessSearch follow-up: search query is the follow-up question, image analysis is skipped and fresh sources feed the follow-up prompt', async () => {
  const c = defaultConfig();
  c.maxSources = 2;
  c.sourceSnippetChars = 30;
  c.maxAnswerTokens = 600;
  c.harness.inputPricePerMillion = 1;
  c.harness.outputPricePerMillion = 2;
  c.harness.searchCostPerSearch = 0;
  const question = '追问问题：时间复杂度是多少？';
  const ocr = '首轮屏幕文字 怎么排序？';
  const fu = normalizeFollowUp(c, {
    threadId: 'th-harness', round: 1, question, ocrText: ocr,
    base: { question: '首轮问题：怎么排序？', answer: '首轮回答：用快排。', sources: [{ url: 'https://old.example/1', title: '旧来源', snippet: '旧摘要' }] },
    history: [],
  });
  // 即使消息里带有截图（图像首轮后的追问场景），followUp 也必须跳过图像分析、不把图发给模型。
  const image = { mimeType: 'image/png', base64: 'iVBORw0KGgo=', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
  let searchArgs;
  let streamCalls = 0;
  let streamOptions;
  const ctx = {
    web: {
      searchReady: async () => true,
      search: async (args) => {
        searchArgs = args;
        return { sources: [
          { url: 'https://fresh.example/1', title: '新鲜来源1', snippet: '新鲜摘要1' },
          { url: 'https://fresh.example/2', title: '新鲜来源2', snippet: '新鲜摘要2' },
          { url: 'https://fresh.example/3', title: '超量来源3' },
        ] };
      },
    },
    llm: {
      analyzeImage: async () => { throw new Error('image analysis must be skipped for follow-up'); },
      stream: (options) => {
        streamCalls += 1;
        streamOptions = options;
        return (async function* () {
          yield { type: 'text-delta', text: '追问' };
          yield { type: 'text-delta', text: '答案' };
          yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 30 } };
          yield { type: 'finish', reason: 'stop' };
        })();
      },
    },
  };
  const events = [];
  const result = await runHarnessSearch({
    ctx, config: c, text: fu.prompt, query: '首轮派生查询', image, provider: 'deepseek-account', model: 'deepseek-flash',
    reasoningEffort: 'off', maxTokens: 600, followUp: fu,
    onSources: (s) => events.push(['sources', s]),
    onDelta: (d) => events.push(['delta', d]),
  });
  // 检索词 = 当前追问问题（不是首轮 query、也不是模型派生查询），且只联网一次、取本次 fresh sources。
  assert.equal(searchArgs.query, question);
  assert.equal(searchArgs.maxResults, 2);
  assert.equal(streamCalls, 1);
  const content = streamOptions.messages[0].content;
  assert.equal(content.length, 1);
  assert.equal(content[0].type, 'text');
  assert.equal(content[0].text, harnessUserPrompt(fu.prompt, question, result.sources, c));
  assert.ok(content[0].text.includes(H.question + '\n' + question));
  assert.ok(content[0].text.includes('https://fresh.example/1'));
  assert.ok(content[0].text.includes('https://fresh.example/2'));
  // 首轮来源只作为「首轮来源」上下文出现，本次答案引用的 fresh sources 不含它。
  assert.equal(result.sources.some((s) => s.url === 'https://old.example/1'), false);
  assert.ok(content[0].text.includes('[1] 新鲜来源1 — https://fresh.example/1'));
  assert.equal(result.query, question);
  assert.equal(result.answer, '追问答案');
  assert.deepEqual(result.sources.map((s) => s.url), ['https://fresh.example/1', 'https://fresh.example/2']);
  assert.deepEqual(events.map((e) => e[0]), ['sources', 'delta', 'delta']);
  assert.equal(events[1][1], '追问');
  assert.equal(events[2][1], '答案');
  assert.equal(result.usage.inputTokens, 120);
  assert.equal(result.usage.outputTokens, 30);
  assert.equal(result.usage.searchRequests, 1);

  // 直接 API 模式（runDirectHarnessAnswer）：追问同样用追问问题检索、走文本 prompt（不发 image_url），忽略传入的 image。
  const dc = defaultConfig();
  dc.maxSources = 2;
  dc.sourceSnippetChars = 30;
  dc.harness.baseUrl = 'https://llm.example/v1/';
  dc.harness.model = 'my-model';
  dc.harness.apiKeyEnv = 'MY_MODEL_KEY';
  let dSearchArgs;
  let seen;
  const directCtx = {
    web: {
      searchReady: async () => true,
      search: async (args) => {
        dSearchArgs = args;
        return { sources: [{ url: 'https://dfresh.example/1', title: '直接新鲜来源', snippet: '直接摘要' }] };
      },
    },
    llm: { stream: () => { throw new Error('llm.stream must not be called in direct mode'); } },
    get(name) {
      if (name === 'credentials') return { resolve: async () => ({ value: 'key-from-cred', source: 'stored' }) };
      return undefined;
    },
  };
  const oldKey = process.env.MY_MODEL_KEY;
  delete process.env.MY_MODEL_KEY;
  try {
    const dres = await runHarnessSearch({
      ctx: directCtx, config: dc, text: fu.prompt, query: '首轮派生查询', image, provider: 'p', model: 'ignored-model',
      maxTokens: 600, credentialRef: (k) => 'REF:' + k, followUp: fu,
      fetchImpl: async (url, init) => {
        seen = { url, init, body: JSON.parse(init.body) };
        return {
          ok: true, status: 200,
          json: async () => ({ choices: [{ message: { content: '直接追问答案' } }], usage: { prompt_tokens: 100, completion_tokens: 20 } }),
        };
      },
    });
    assert.equal(dSearchArgs.query, question);
    assert.equal(seen.url, 'https://llm.example/v1/chat/completions');
    assert.equal(seen.body.model, 'my-model');
    const userContent = seen.body.messages[1].content;
    assert.equal(typeof userContent, 'string');
    assert.equal(userContent.includes('image_url'), false);
    assert.equal(userContent.includes('data:image'), false);
    assert.equal(userContent, harnessUserPrompt(fu.prompt, question, dres.sources, dc));
    assert.ok(userContent.includes(H.question + '\n' + question));
    assert.ok(userContent.includes('https://dfresh.example/1'));
    assert.equal(dres.answer, '直接追问答案');
    assert.equal(dres.query, question);
    assert.equal(dres.sources[0].url, 'https://dfresh.example/1');
    assert.equal(dres.usage.inputTokens, 100);
    assert.equal(dres.usage.searchRequests, 1);
  } finally {
    if (oldKey === undefined) delete process.env.MY_MODEL_KEY; else process.env.MY_MODEL_KEY = oldKey;
  }
});

// ---------- 状态快照 ----------

test('state snapshot exposes follow-up config summary fields', () => {
  const f = tempFiles();
  try {
    writeConfig(makeCfg(), f.budgetFile);
    const service = createService({
      ctx: trackingCtx().ctx, budgetFile: f.budgetFile, stateFile: f.stateFile, auditFile: f.auditFile,
      runOfficial: async () => { throw new Error('must not run'); },
      runHarness: async () => { throw new Error('must not run'); },
    });
    service.start();
    const summaryCfg = validateConfig(makeCfg());
    assert.deepEqual(service.stateSnapshot().configSummary, {
      currency: 'USD',
      maxCostPerSearch: 1,
      limitEnabled: true,
      defaultEngine: 'official',
      idleTimeoutSeconds: 60,
      idleAnimationIntervalSeconds: 5,
      channels: channelSummary(summaryCfg),
      file: { maxFileBytes: summaryCfg.file.maxFileBytes, maxTextChars: summaryCfg.file.maxTextChars, maxPdfPages: summaryCfg.file.maxPdfPages },
      maxFollowUpChars: 500,
      maxFollowUpContextChars: 3000,
      maxFollowUpRounds: 6,
    });
    assert.equal(FOLLOW_UP_MAX_ROUNDS, 20);
  } finally {
    f.cleanup();
  }
});

// ---------- 静态 UI / 设置断言 ----------

test('settings page and bubble UI expose follow-up controls, limits and guards', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const client = readFileSync(join(root, 'lib', 'client.js'), 'utf8');
  for (const marker of [
    'maxFollowUpChars', 'maxFollowUpContextChars', 'maxFollowUpRounds',
    '追问字数上限（字符）', '追问上下文上限（字符）', '追问历史轮数上限',
  ]) {
    assert.ok(client.includes(marker), 'lib/client.js missing ' + marker);
  }
  const bubble = readFileSync(join(root, 'helper', 'bubble.js'), 'utf8');
  for (const marker of [
    'followUpInput', 'followUpSend', 'followUpCount', 'followUpAnswerBody',
    'FOLLOW_UP_MAX_ROUNDS = 20',
    '沿用首轮渠道，不重传截图',
    'Shift+Enter',
    'FOLLOW_UP_INVALID',
    'compositionstart', 'compositionend', 'followUpComposing',
    '本轮追问：', '清空追问', '展开', '折叠',
    '已清空追问记录，首轮结果保留。', '已达追问轮数上限（',
    '识别文字已修改：请先重新解答，再继续追问。',
  ]) {
    assert.ok(bubble.includes(marker), 'helper/bubble.js missing ' + marker);
  }
  assert.ok(bubble.includes('ev.isComposing') && bubble.includes('ev.keyCode === 229'), 'IME composition guard missing');
  // stale 判定以「发起本轮时的 OCR」为基准：图像首轮 answerText 为空，但 OCR 未被修改时不应误判 stale。
  assert.ok(bubble.includes('const basis = state.answerText || state.askedOcrText;'), 'stale basis must use askedOcrText for image rounds');
  assert.ok(bubble.includes('state.askedOcrText = text;'), 'startAsk must snapshot askedOcrText');
  // 重新解答 / 重新选取 / 收起面板 / 清空追问都必须重置线程（线程不持久化）。
  assert.ok((bubble.match(/resetThreadState\(\);/g) || []).length >= 7, 'thread must be reset on re-answer/reselect/collapse/clear');
  const css = readFileSync(join(root, 'helper', 'bubble.css'), 'utf8');
  for (const marker of ['.followup-bar', '.fu-round', '.fu-input', '.fu-send', '.fu-rounds', '.fu-round.fu-active', 'max-height: 110px', 'position: sticky']) {
    assert.ok(css.includes(marker), 'helper/bubble.css missing ' + marker);
  }
});
