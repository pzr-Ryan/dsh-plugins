import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { normalizeVisionImage, MAX_IMAGE_BYTES } from '../src/image.js';

const require = createRequire(import.meta.url);
const vision = require('../helper/vision.cjs');

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x03]);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const webp = Buffer.from('RIFF\x00\x00\x00\x00WEBP\x00\x00\x00\x00', 'latin1');

test('normalizeVisionImage accepts jpeg/png/webp with base64 or dataUrl', () => {
  const a = normalizeVisionImage({ mimeType: 'image/jpeg', data: jpeg.toString('base64') });
  assert.equal(a.mimeType, 'image/jpeg');
  assert.equal(a.mediaTypeLabel, 'jpg');
  assert.equal(a.bytes, jpeg.length);
  assert.equal(a.data, jpeg.toString('base64'));
  assert.ok(a.dataUrl.startsWith('data:image/jpeg;base64,'));
  const b = normalizeVisionImage({ dataUrl: 'data:image/png;base64,' + png.toString('base64') });
  assert.equal(b.mimeType, 'image/png');
  assert.equal(b.bytes, png.length);
  const c = normalizeVisionImage({ mediaType: 'image/webp', data: webp.toString('base64') });
  assert.equal(c.mimeType, 'image/webp');
});

test('normalizeVisionImage rejects invalid shapes, formats, base64, magic and huge images', () => {
  const bad = [
    null, undefined, 'abc', {},
    { mimeType: 'image/gif', data: png.toString('base64') },
    { mimeType: 'image/jpeg', data: '' },
    { mimeType: 'image/jpeg', data: 'not-base64!!' },
    { mimeType: 'image/png', data: jpeg.toString('base64') },
    { dataUrl: 'data:text/plain;base64,' + png.toString('base64') },
  ];
  for (const input of bad) {
    assert.throws(() => normalizeVisionImage(input), (e) => e.code === 'IMAGE_INVALID', 'input ' + JSON.stringify(input));
  }
  const huge = Buffer.alloc(MAX_IMAGE_BYTES + 1);
  huge[0] = 0xff; huge[1] = 0xd8; huge[2] = 0xff;
  assert.throws(() => normalizeVisionImage({ mimeType: 'image/jpeg', data: huge.toString('base64') }), (e) => e.code === 'IMAGE_INVALID' && e.message.includes('过大'));
});

test('isMeaningfulOcrText requires at least two letters/digits/CJK characters', () => {
  assert.equal(vision.isMeaningfulOcrText(''), false);
  assert.equal(vision.isMeaningfulOcrText('  ？。！ '), false);
  assert.equal(vision.isMeaningfulOcrText('1'), false);
  assert.equal(vision.isMeaningfulOcrText('a?'), false);
  assert.equal(vision.isMeaningfulOcrText('12'), true);
  assert.equal(vision.isMeaningfulOcrText('你好'), true);
  assert.equal(vision.isMeaningfulOcrText('?a b'), true);
});

test('assessOcrText switches to image when text is empty, too short and without obvious meaning', () => {
  for (const input of ['', '   ', '？。！', '口十', 'abcde', '。。a', '龘靐']) {
    const res = vision.assessOcrText(input);
    assert.equal(res.preferImage, true, 'expect image preference for ' + JSON.stringify(input));
    assert.equal(res.lowText, true);
    assert.equal(res.meaningful, false);
  }
  assert.equal(vision.assessOcrText('').reason, 'no-text');
  assert.equal(vision.assessOcrText('口十').reason, 'short-meaningless');
});

test('assessOcrText keeps short but meaningful text on the text path, and long text is always text', () => {
  const samples = ['视频', '第 4 集', '12:30', '404', 'hello', '为什么', '问题', '错误', '12.5元', 'v1.2.3', 'https://a.cn', '如何下载'];
  for (const input of samples) {
    const res = vision.assessOcrText(input);
    assert.equal(res.preferImage, false, 'expect text for ' + JSON.stringify(input));
    assert.ok(res.signals.length > 0, 'expected a meaning signal for ' + JSON.stringify(input));
  }
  const long = vision.assessOcrText('这是一段足够长的识别文字内容');
  assert.equal(long.preferImage, false);
  assert.equal(long.lowText, false);
  assert.equal(long.reason, 'enough-text');
});

test('prepareVisionImage resizes to maxSide, lowers quality and returns base64 JPEG', () => {
  const calls = [];
  const image = {
    getSize: () => ({ width: 2000, height: 1000 }),
    resize(opts) { calls.push(['resize', opts.width, opts.height]); return this; },
    toJPEG(q) { calls.push(['jpeg', q]); return q <= 62 ? Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]) : Buffer.alloc(900); },
  };
  const out = vision.prepareVisionImage(image, { maxBytes: 500, maxSide: 1280 });
  assert.equal(out.mimeType, 'image/jpeg');
  assert.equal(out.width, 1280);
  assert.equal(out.height, 640);
  assert.equal(out.bytes, 6);
  assert.equal(Buffer.from(out.data, 'base64')[0], 0xff);
  assert.deepEqual(calls[0], ['resize', 1280, 640]);
  assert.equal(calls[1][1], 82);
  assert.equal(calls[calls.length - 1][1], 62);
});

test('prepareVisionImage throws when even the smallest/lowest quality is too large or image is empty', () => {
  const image = {
    getSize: () => ({ width: 640, height: 640 }),
    resize() { return this; },
    toJPEG() { return Buffer.alloc(5000); },
  };
  assert.throws(() => vision.prepareVisionImage(image, { maxBytes: 10, maxSide: 640 }), /无法把截图压缩到可传输大小/);
  assert.throws(() => vision.prepareVisionImage({ getSize: () => ({ width: 0, height: 0 }) }), /图像为空/);
});
