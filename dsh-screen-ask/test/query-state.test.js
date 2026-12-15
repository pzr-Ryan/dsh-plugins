import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  normalizeText, truncateText, extractQuery,
  effectiveCharCount, compactText, isShortQuery, buildBroadQuery, buildBroadQueries,
  buildShortContextNote, buildShortPromptText,
} from '../src/query.js';
import {
  readState, writeState, resolveEngine, displayHotkey, createStore, DEFAULT_STATE,
  READER_FONT_MIN, READER_FONT_MAX, READER_FONT_DEFAULT, isValidReaderFont, normalizeReaderFont, normalizeState,
} from '../src/state.js';
import { readConfig, writeConfig, ensureConfigFile, defaultConfig } from '../src/config.js';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'dsh-screen-ask-test-'));
}

test('normalizeText trims lines and compresses whitespace', () => {
  assert.equal(normalizeText('  a   b\r\n\r\n\r\n c\t\u3000d  '), 'a b\n\n c d'.replace('\n\n c', '\n\nc'));
  assert.equal(normalizeText(null), '');
});

test('truncateText counts unicode code points', () => {
  assert.equal(truncateText('你好世界', 2), '你好');
  assert.equal(truncateText('abc', 10), 'abc');
  assert.equal(truncateText('abc', 0), '');
  assert.equal(Array.from(truncateText('😀😀😀', 2)).length, 2);
});

test('extractQuery prefers question line, collapses spaces, caps at 120 chars', () => {
  assert.equal(extractQuery('第一行标题\n请问这个  是什么？\n其他'), '请问这个 是什么？');
  assert.equal(extractQuery('普通文本 第一行\n第二行'), '普通文本 第一行');
  assert.equal(extractQuery(''), '');
  const long = '为什么'.repeat(100);
  assert.equal(Array.from(extractQuery(long)).length, 120);
});

test('state defaults, round-trip, corrupt-file tolerance and engine resolution', () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'state.json');
    assert.deepEqual(readState(file), DEFAULT_STATE);
    writeFileSync(file, '{not json', 'utf8');
    assert.deepEqual(readState(file), DEFAULT_STATE);
    const written = writeState({ engine: 'harness', mode: 'fullscreen', hotkey: 'Control+Shift+A', direction: 'image' }, file);
    assert.deepEqual(written, { engine: 'harness', mode: 'fullscreen', hotkey: 'Control+Shift+A', direction: 'image', readerFontSize: 16 });
    assert.deepEqual(readState(file), written);
    const store = createStore(file);
    assert.equal(store.update({ engine: 'official' }).engine, 'official');
    assert.equal(readState(file).engine, 'official');
    assert.equal(readState(file).direction, 'image');
    assert.equal(readState(join(dir, 'missing.json')).direction, 'auto');
    writeFileSync(file, JSON.stringify({ direction: 'bogus' }), 'utf8');
    assert.equal(readState(file).direction, 'auto');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveEngine follows state then budget default', () => {
  assert.equal(resolveEngine({ engine: null }, { defaultEngine: 'official' }), 'official');
  assert.equal(resolveEngine({ engine: null }, { defaultEngine: 'harness' }), 'harness');
  assert.equal(resolveEngine({ engine: 'official' }, { defaultEngine: 'harness' }), 'official');
  assert.equal(resolveEngine({ engine: null }, null), 'official');
});

test('displayHotkey maps Control to Ctrl', () => {
  assert.equal(displayHotkey('Control+Alt+S'), 'Ctrl+Alt+S');
  assert.equal(displayHotkey('Super+Shift+F1'), 'Win+Shift+F1');
});

test('config ensure/read/write round-trip and invalid file error', () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'nested', 'budget.json');
    assert.equal(ensureConfigFile(file), true);
    const cfg = readConfig(file);
    assert.equal(cfg.defaultEngine, 'official');
    cfg.maxCostPerSearch = 0.2;
    cfg.official.inputPricePerMillion = 2;
    const saved = writeConfig(cfg, file);
    assert.equal(saved.maxCostPerSearch, 0.2);
    assert.equal(readConfig(file).official.inputPricePerMillion, 2);
    assert.equal(ensureConfigFile(file), false);
    writeFileSync(file, '{broken', 'utf8');
    assert.throws(() => readConfig(file), (e) => e.code === 'CONFIG_INVALID');
    writeConfig(defaultConfig(), file);
    assert.equal(readConfig(file).limitEnabled, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('effectiveCharCount counts letters/numbers and ignores whitespace and punctuation', () => {
  assert.equal(effectiveCharCount(' 猫 '), 1);
  assert.equal(effectiveCharCount('视频！'), 2);
  assert.equal(effectiveCharCount('A I'), 2);
  assert.equal(effectiveCharCount('404'), 3);
  assert.equal(effectiveCharCount('hello, world!'), 10);
  assert.equal(effectiveCharCount('喵~喵'), 2);
  assert.equal(effectiveCharCount('a-b'), 2);
  assert.equal(effectiveCharCount('　。，'), 0);
  assert.equal(effectiveCharCount(''), 0);
  assert.equal(effectiveCharCount(null), 0);
  assert.equal(effectiveCharCount(undefined), 0);
  assert.equal(compactText(' 猫 ！'), '猫');
  assert.equal(compactText('AI 404！'), 'AI404');
  assert.equal(compactText(''), '');
});

test('isShortQuery triggers for 1-2 effective chars or 1-4 digit numbers only', () => {
  for (const text of ['猫', '视频', '水', 'AI', 'ai', '404', '8', '1234', ' 猫！', '水。', 'A I', ' 猫 ？ ', '错误']) {
    assert.equal(isShortQuery(text), true, JSON.stringify(text));
  }
  for (const text of ['视频号', '猫猫猫', 'abc', '12345', 'hello world', '123456', '', '   ', '？', '。！', 'AI 助手', '怎么安装']) {
    assert.equal(isShortQuery(text), false, JSON.stringify(text));
  }
});

test('buildBroadQuery adds broad context with no quoted exact matching', () => {
  assert.equal(buildBroadQuery('猫'), '猫 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍');
  assert.equal(buildBroadQuery(' 猫！'), '猫 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍');
  assert.equal(buildBroadQuery('视频'), '视频 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍');
  assert.equal(buildBroadQuery('AI'), 'AI 是什么 常见含义 原因 用途 相关介绍');
  assert.equal(buildBroadQuery('404'), '404 是什么 常见含义 原因 用途 相关介绍');
  assert.equal(buildBroadQuery(''), '');
  for (const word of ['猫', '视频', 'AI', '404']) {
    const q = buildBroadQuery(word);
    assert.equal(/["“”'‘’]/.test(q), false, q);
    assert.ok(q.startsWith(word + ' '));
    assert.ok(q.includes('是什么'));
    assert.ok(q.includes('相关介绍'));
  }
});

test('buildBroadQueries offers quoted-free retry candidates for the remaining maxUses', () => {
  assert.deepEqual(buildBroadQueries('猫'), [
    '猫 是什么 什么意思 含义 用途 怎么做 怎么用 相关介绍',
    '猫 含义 用途 相关介绍',
    '猫 相关 是什么 怎么用 区别',
    '猫 是什么 意思 怎么用',
  ]);
  assert.deepEqual(buildBroadQueries('AI'), [
    'AI 是什么 常见含义 原因 用途 相关介绍',
    'AI 常见含义 原因 用途 介绍',
    'AI 相关 是什么 怎么用 区别',
    'AI 是什么 意思 怎么用',
  ]);
  assert.deepEqual(buildBroadQueries('404'), [
    '404 是什么 常见含义 原因 用途 相关介绍',
    '404 常见含义 原因 用途 介绍',
    '404 相关 是什么 怎么用 区别',
    '404 是什么 意思 怎么用',
  ]);
  assert.deepEqual(buildBroadQueries(''), []);
  for (const word of ['猫', '视频', 'AI', '404']) {
    const list = buildBroadQueries(word);
    assert.equal(list.length, 4);
    assert.equal(new Set(list).size, 4);
    for (const q of list) {
      assert.equal(/["“”'‘’]/.test(q), false, q);
      assert.ok(q.startsWith(word + ' '));
    }
    assert.ok(list.some((q) => q.includes('相关')));
    assert.ok(list.some((q) => q.includes('怎么用')));
    assert.ok(list.some((q) => q.includes('同义') || q.includes('含义') || q.includes('常见含义')));
  }
});

test('buildShortContextNote and buildShortPromptText keep the short word plus context', () => {
  const note = buildShortContextNote('猫');
  for (const piece of ['猫', '歧义', '宽泛', '引号精确匹配', '剩余', '同义词', '上位词', '相关词', '未找到联网来源', '不确定性']) {
    assert.ok(note.includes(piece), piece);
  }
  assert.ok(buildShortContextNote('AI').includes('AI'));
  assert.ok(buildShortContextNote('  ').includes('该短词'));
  assert.equal(buildShortPromptText(' 猫 '), '猫\n\n' + buildShortContextNote('猫'));
  assert.equal(buildShortPromptText(''), '');
  const promptText = buildShortPromptText('404');
  assert.ok(promptText.startsWith('404\n\n'));
  assert.ok(promptText.length > '404'.length);
});

test('readerFontSize validation and persistence fall back to 16 for invalid values', () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'state.json');
    assert.equal(READER_FONT_MIN, 13);
    assert.equal(READER_FONT_MAX, 24);
    assert.equal(READER_FONT_DEFAULT, 16);
    assert.equal(DEFAULT_STATE.readerFontSize, 16);
    for (const v of [13, 16, 20, 24]) assert.equal(isValidReaderFont(v), true, String(v));
    for (const v of [12, 25, 0, -1, 16.5, '16', null, undefined, NaN, Infinity]) assert.equal(isValidReaderFont(v), false, String(v));
    assert.equal(normalizeReaderFont(18), 18);
    assert.equal(normalizeReaderFont(12), 16);
    assert.equal(normalizeReaderFont('18'), 16);
    assert.equal(normalizeState({ readerFontSize: 20 }).readerFontSize, 20);
    for (const bad of [12, 25, 16.5, '20', null]) assert.equal(normalizeState({ readerFontSize: bad }).readerFontSize, 16);

    for (const bad of [12, 25, 16.5, '20', null, true]) {
      writeFileSync(file, JSON.stringify({ readerFontSize: bad, direction: 'text' }), 'utf8');
      assert.equal(readState(file).readerFontSize, 16, String(bad));
      assert.equal(readState(file).direction, 'text');
    }
    writeFileSync(file, JSON.stringify({ readerFontSize: 20 }), 'utf8');
    assert.equal(readState(file).readerFontSize, 20);

    const written = writeState({ readerFontSize: 22 }, file);
    assert.equal(written.readerFontSize, 22);
    assert.equal(readState(file).readerFontSize, 22);
    assert.equal(writeState({ readerFontSize: 99 }, file).readerFontSize, 16);
    assert.equal(readState(file).readerFontSize, 16);
    assert.equal(writeState({ engine: 'official' }, file).readerFontSize, 16);

    const store = createStore(file);
    assert.equal(store.get().readerFontSize, 16);
    assert.equal(store.update({ readerFontSize: 18 }).readerFontSize, 18);
    assert.equal(store.get().readerFontSize, 18);
    assert.equal(readState(file).readerFontSize, 18);
    assert.equal(store.update({ readerFontSize: 30 }).readerFontSize, 16);
    assert.equal(readState(file).readerFontSize, 16);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
