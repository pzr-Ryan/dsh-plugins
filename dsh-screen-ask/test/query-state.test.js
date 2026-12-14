import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { normalizeText, truncateText, extractQuery } from '../src/query.js';
import { readState, writeState, resolveEngine, displayHotkey, createStore, DEFAULT_STATE } from '../src/state.js';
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
    assert.deepEqual(written, { engine: 'harness', mode: 'fullscreen', hotkey: 'Control+Shift+A', direction: 'image' });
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
