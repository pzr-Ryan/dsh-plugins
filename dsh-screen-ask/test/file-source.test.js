import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';
import { createService } from '../src/service.js';
import { defaultConfig, writeConfig, readConfig, validateConfig } from '../src/config.js';
import { readState } from '../src/state.js';

const require = createRequire(import.meta.url);
const fileSource = require('../helper/file-source.cjs');
const {
  FileError, DEFAULT_FILE_LIMITS, LIMIT_RANGES, MAX_ZIP_ENTRIES,
  normalizeFileLimits, formatBytes, classifyFile, truncateChars, decodeText,
  readTextFile, readZip, readDocx, readXlsx, readPdfText, renderPdfPages,
  convertImageToPng, cleanOcrLines,
} = fileSource;

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-screen-ask-file-test-'));
  return {
    dir,
    write(name, data) { const p = join(dir, name); writeFileSync(p, data); return p; },
    sub(name) { const p = join(dir, name); mkdirSync(p, { recursive: true }); return p; },
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

async function expectFileError(fn, code) {
  await assert.rejects(fn, (error) => {
    assert.ok(error instanceof FileError, '期望 FileError，实际：' + error);
    assert.equal(error.code, code);
    return true;
  });
}

function expectFileErrorSync(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof FileError, '期望 FileError，实际：' + error);
    assert.equal(error.code, code);
    return true;
  });
}

// 手写 ZIP（不校验 CRC）：中央目录 + 本地头 + EOCD，用于构造 docx/xlsx 与防护用例。
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data == null ? '' : e.data), 'utf8');
    const method = e.method != null ? e.method : (e.store ? 0 : 8);
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;
    const flags = e.flags || 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const localBlock = Buffer.concat([local, nameBuf, comp]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(e.claimUncomp != null ? e.claimUncomp : raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(e.localOffset != null ? e.localOffset : offset, 42);
    locals.push(localBlock);
    centrals.push(Buffer.concat([central, nameBuf]));
    offset += localBlock.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function zipWithEocd(opts = {}) {
  const { entriesTotal = 0, cdSize = 0, cdOffset = 0, disk = 0, cdDisk = 0, prefix = Buffer.alloc(0) } = opts;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(disk, 4);
  eocd.writeUInt16LE(cdDisk, 6);
  eocd.writeUInt16LE(opts.entriesDisk != null ? opts.entriesDisk : entriesTotal, 8);
  eocd.writeUInt16LE(entriesTotal, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([prefix, eocd]);
}

function mockExec(resultOrFn) {
  const calls = [];
  const fn = (ps, args, opts, cb) => {
    calls.push({ ps, args, opts });
    const r = typeof resultOrFn === 'function' ? resultOrFn(calls.length - 1, args) : resultOrFn;
    if (r instanceof Error) { cb(r, '', 'stderr boom'); return; }
    cb(null, JSON.stringify(r), '');
  };
  fn.calls = calls;
  return fn;
}

function fileArg(args, flag) { return args[args.indexOf(flag) + 1]; }

// ------------------------------ 分类 / 限额 / 截断 ------------------------------
test('classifyFile 按扩展名分类并返回 basename', () => {
  assert.deepEqual(classifyFile('C:/docs/note.md'), { name: 'note.md', ext: 'md', kind: 'text' });
  assert.deepEqual(classifyFile('C:/docs/script.js'), { name: 'script.js', ext: 'js', kind: 'text' });
  assert.deepEqual(classifyFile('C:/docs/.env'), { name: '.env', ext: 'env', kind: 'text' });
  assert.deepEqual(classifyFile('C:/docs/Report.DOCX'), { name: 'Report.DOCX', ext: 'docx', kind: 'docx' });
  assert.deepEqual(classifyFile('C:/docs/data.xlsx'), { name: 'data.xlsx', ext: 'xlsx', kind: 'xlsx' });
  assert.deepEqual(classifyFile('C:/docs/paper.pdf'), { name: 'paper.pdf', ext: 'pdf', kind: 'pdf' });
  assert.deepEqual(classifyFile('C:/docs/pic.png'), { name: 'pic.png', ext: 'png', kind: 'image', format: 'png' });
  assert.deepEqual(classifyFile('C:/docs/photo.JPG'), { name: 'photo.JPG', ext: 'jpg', kind: 'image', format: 'jpeg' });
  assert.deepEqual(classifyFile('C:/docs/photo.jpeg'), { name: 'photo.jpeg', ext: 'jpeg', kind: 'image', format: 'jpeg' });
  assert.deepEqual(classifyFile('C:/docs/scan.bmp'), { name: 'scan.bmp', ext: 'bmp', kind: 'image', format: 'other' });
  assert.deepEqual(classifyFile('C:/docs/anim.webp'), { name: 'anim.webp', ext: 'webp', kind: 'image', format: 'other' });
  assert.deepEqual(classifyFile('C:/docs/old.doc'), { name: 'old.doc', ext: 'doc', kind: 'legacy' });
  assert.deepEqual(classifyFile('C:/docs/old.xls'), { name: 'old.xls', ext: 'xls', kind: 'legacy' });
  assert.deepEqual(classifyFile('C:/docs/old.ppt'), { name: 'old.ppt', ext: 'ppt', kind: 'legacy' });
  assert.deepEqual(classifyFile('C:/docs/archive.exe'), { name: 'archive.exe', ext: 'exe', kind: 'unsupported' });
  assert.deepEqual(classifyFile('C:/docs/Makefile'), { name: 'Makefile', ext: '', kind: 'unsupported' });
  assert.deepEqual(classifyFile(''), { name: '', ext: '', kind: 'unsupported' });
  assert.deepEqual(classifyFile(null), { name: '', ext: '', kind: 'unsupported' });
});

test('normalizeFileLimits 缺省、越界钳制与非法回退', () => {
  assert.deepEqual(DEFAULT_FILE_LIMITS, { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
  assert.deepEqual(LIMIT_RANGES, { maxFileBytes: [1024, 104857600], maxTextChars: [100, 200000], maxPdfPages: [1, 50] });
  assert.deepEqual(normalizeFileLimits(), { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
  assert.deepEqual(normalizeFileLimits(null), { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
  assert.deepEqual(normalizeFileLimits({ maxFileBytes: 1, maxTextChars: 99999999, maxPdfPages: 0 }), { maxFileBytes: 1024, maxTextChars: 200000, maxPdfPages: 1 });
  assert.deepEqual(normalizeFileLimits({ maxFileBytes: 2048, maxTextChars: 500, maxPdfPages: 2 }), { maxFileBytes: 2048, maxTextChars: 500, maxPdfPages: 2 });
  assert.deepEqual(normalizeFileLimits({ maxFileBytes: '2048', maxTextChars: NaN, maxPdfPages: 2.5 }), { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
  assert.deepEqual(normalizeFileLimits({ maxFileBytes: 2 ** 40 }), { maxFileBytes: 104857600, maxTextChars: 20000, maxPdfPages: 5 });
});

test('formatBytes 人类可读大小', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(10485760), '10 MB');
  assert.equal(formatBytes(-5), '0 B');
});

test('truncateChars 按码点截断并保留 emoji', () => {
  assert.deepEqual(truncateChars('abc', 5), { text: 'abc', chars: 3, totalChars: 3, truncated: false, limit: 5 });
  assert.deepEqual(truncateChars('abcdef', 3), { text: 'abc', chars: 3, totalChars: 6, truncated: true, limit: 3 });
  assert.deepEqual(truncateChars('😀a😀b', 2), { text: '😀a', chars: 2, totalChars: 4, truncated: true, limit: 2 });
  assert.deepEqual(truncateChars('abc', 0), { text: 'abc', chars: 3, totalChars: 3, truncated: false, limit: 20000 });
  assert.deepEqual(truncateChars('', 5), { text: '', chars: 0, totalChars: 0, truncated: false, limit: 5 });
  assert.deepEqual(truncateChars(null, 5), { text: '', chars: 0, totalChars: 0, truncated: false, limit: 5 });
});

// ------------------------------ 文本读取 ------------------------------
test('readTextFile 支持 UTF-8 / BOM / UTF-16 / GBK 与换行规范化', async () => {
  const f = tempDir();
  try {
    assert.equal(await readTextFile(f.write('a.txt', '第一行\r\n第二行\r\n')), '第一行\n第二行');
    assert.equal(await readTextFile(f.write('bom.txt', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('你好 BOM', 'utf8')]))), '你好 BOM');
    assert.equal(await readTextFile(f.write('u16.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文 hello', 'utf16le')]))), '中文 hello');
    assert.equal(await readTextFile(f.write('u16nobom.txt', Buffer.from('中文abc', 'utf16le'))), '中文abc');
    assert.equal(await readTextFile(f.write('gbk.txt', Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x20, 0x74, 0x65, 0x73, 0x74]))), '中文 test');
    assert.equal(await readTextFile(f.write('spaces.md', '  前后空格  \r\n')), '前后空格');
    assert.equal(await readTextFile(f.write('ctrl.txt', 'a\r\nb\rc\fd\be')), 'a\nb\ncde');
    assert.equal(decodeText(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])), '中文');
    assert.equal(decodeText(Buffer.alloc(0)), '');
  } finally { f.cleanup(); }
});

test('readTextFile 错误分支：不存在 / 目录 / 空 / 二进制 / 超限', async () => {
  const f = tempDir();
  try {
    await expectFileError(() => readTextFile(join(f.dir, 'missing.txt')), 'FILE_NOT_FOUND');
    await expectFileError(() => readTextFile(f.dir), 'FILE_UNSUPPORTED');
    await expectFileError(() => readTextFile(f.write('empty.txt', '')), 'FILE_EMPTY');
    await expectFileError(() => readTextFile(f.write('blank.txt', ' \r\n\t ')), 'FILE_EMPTY');
    await expectFileError(() => readTextFile(f.write('bin.dat', Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]))), 'FILE_UNSUPPORTED');
    await expectFileError(() => readTextFile(f.write('nul.dat', Buffer.from([0x00, 0x01, 0x02, 0x03, 0x00, 0x04]))), 'FILE_UNSUPPORTED');
    const big = f.write('big.txt', 'x'.repeat(3000));
    await expectFileError(() => readTextFile(big, { limits: { maxFileBytes: 1024 } }), 'FILE_TOO_LARGE');
    assert.equal(await readTextFile(big, { limits: { maxFileBytes: 4096 } }), 'x'.repeat(3000));
  } finally { f.cleanup(); }
});

// ------------------------------ readZip 基础与防护 ------------------------------
test('readZip 能读取首个本地头 offset 为 0 的条目（store 与 deflate）', () => {
  const zip = readZip(makeZip([{ name: 'a.txt', data: 'hello' }, { name: 'b.txt', data: '世界', store: true }, { name: 'dir/', data: '', store: true }, { name: 'dir/c.txt', data: 'c', store: true }]));
  assert.equal(zip.size, 3);
  assert.equal(zip.has('dir/'), false);
  assert.equal(zip.get('a.txt').size, 5);
  assert.equal(zip.get('a.txt').read().toString('utf8'), 'hello');
  assert.equal(zip.get('b.txt').read().toString('utf8'), '世界');
  assert.equal(zip.get('dir/c.txt').read().toString('utf8'), 'c');
});

test('readZip 防护：非 ZIP / OLE 加密 / 加密标志 / 条目数 / 大小 / 压缩比 / 压缩方式 / 越界', () => {
  expectFileErrorSync(() => readZip(Buffer.from('abc')), 'FILE_PARSE_FAILED');
  expectFileErrorSync(() => readZip(Buffer.from('this is definitely not a zip archive at all')), 'FILE_PARSE_FAILED');
  expectFileErrorSync(() => readZip(zipWithEocd({ entriesTotal: 0 })), 'FILE_PARSE_FAILED');
  expectFileErrorSync(() => readZip(zipWithEocd({ entriesTotal: 2, entriesDisk: 1 })), 'FILE_PARSE_FAILED');
  expectFileErrorSync(() => readZip(Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(30)])), 'FILE_ENCRYPTED');
  expectFileErrorSync(() => readZip(makeZip([{ name: 'a.txt', data: 'hi', flags: 1 }])), 'FILE_ENCRYPTED');
  expectFileErrorSync(() => readZip(zipWithEocd({ entriesTotal: MAX_ZIP_ENTRIES + 1 })), 'FILE_TOO_LARGE');
  expectFileErrorSync(() => readZip(makeZip([{ name: 'big.bin', data: 'x', claimUncomp: 33 * 1024 * 1024 }])), 'FILE_TOO_LARGE');
  expectFileErrorSync(() => readZip(makeZip([{ name: 'ratio.bin', data: 'x', claimUncomp: 5 * 1024 * 1024 }])), 'FILE_TOO_LARGE');
  expectFileErrorSync(() => readZip(makeZip([{ name: 'a.txt', data: 'hi', method: 12 }])), 'FILE_PARSE_FAILED');
  expectFileErrorSync(() => readZip(makeZip([{ name: 'a.txt', data: 'hi', localOffset: 999999 }])), 'FILE_PARSE_FAILED');
  // 本地头签名损坏 → read() 报错
  const bad = makeZip([{ name: 'a.txt', data: 'hi', store: true }]);
  bad.writeUInt32LE(0xdeadbeef, 0);
  const zip = readZip(bad);
  expectFileErrorSync(() => zip.get('a.txt').read(), 'FILE_PARSE_FAILED');
});

test('cleanOcrLines 接受数组 / lines / 字符串 / text 并清理空行', () => {
  assert.equal(cleanOcrLines([' a ', '', 'b\t', null]), 'a\nb');
  assert.equal(cleanOcrLines({ lines: ['一', '二'] }), '一\n二');
  assert.equal(cleanOcrLines('x\r\n\r\ny'), 'x\ny');
  assert.equal(cleanOcrLines({ text: ' p \n\nq ' }), 'p\nq');
  assert.equal(cleanOcrLines(null), '');
  assert.equal(cleanOcrLines([]), '');
});
// ------------------------------ DOCX ------------------------------
const DOCX_XML = '<w:document><w:body>'
  + '<w:p><w:r><w:t>第一段</w:t></w:r><w:r><w:t xml:space="preserve"> 内容 A&amp;B &lt;x&gt;</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>第二段</w:t></w:r><w:r><w:tab/><w:t>制表</w:t></w:r></w:p>'
  + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>单元格1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>单元格2</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  + '<w:p><w:r><w:t>结尾</w:t></w:r></w:p>'
  + '</w:body></w:document>';

test('readDocx 提取段落、制表符、表格与 XML 实体', async () => {
  const f = tempDir();
  try {
    const p = f.write('doc.docx', makeZip([{ name: 'word/document.xml', data: DOCX_XML }]));
    assert.equal(await readDocx(p), '第一段 内容 A&B <x>\n第二段\t制表\n单元格1\n单元格2\n\n结尾');
    await expectFileError(() => readDocx(f.write('empty.docx', makeZip([{ name: 'word/document.xml', data: '<w:document><w:body><w:p/></w:body></w:document>' }]))), 'FILE_EMPTY');
    await expectFileError(() => readDocx(f.write('nodoc.docx', makeZip([{ name: 'word/styles.xml', data: '<x/>' }]))), 'FILE_PARSE_FAILED');
    await expectFileError(() => readDocx(f.write('fake.docx', 'not a zip')), 'FILE_PARSE_FAILED');
    await expectFileError(() => readDocx(join(f.dir, 'missing.docx')), 'FILE_NOT_FOUND');
  } finally { f.cleanup(); }
});

// ------------------------------ XLSX ------------------------------
const WB_XML = '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="成绩" sheetId="1" r:id="rId1"/><sheet name="备注" sheetId="2" r:id="rId2"/></sheets></workbook>';
const RELS_XML = '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/></Relationships>';
const SST_XML = '<sst><si><t>姓名</t></si><si><t>分数</t></si><si><r><t>张</t></r><r><t>三</t></r></si><si><t>李四</t><rPh sb="0" eb="1"><t>li</t></rPh></si></sst>';
const SHEET1 = '<worksheet><sheetData>'
  + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
  + '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>95</v></c></row>'
  + '<row r="3"><c r="A3" t="inlineStr"><is><t>王五</t></is></c><c r="B3" t="b"><v>1</v></c><c r="C3" t="b"><v>0</v></c></row>'
  + '<row r="4"><c r="C4" t="inlineStr"><is><t>空列</t></is></c></row>'
  + '</sheetData></worksheet>';
const SHEET2 = '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>备注内容</t></is></c></row></sheetData></worksheet>';

test('readXlsx 提取共享字符串、内联字符串、布尔值与多工作表', async () => {
  const f = tempDir();
  try {
    const xlsx = makeZip([
      { name: 'xl/workbook.xml', data: WB_XML },
      { name: 'xl/_rels/workbook.xml.rels', data: RELS_XML },
      { name: 'xl/sharedStrings.xml', data: SST_XML },
      { name: 'xl/worksheets/sheet1.xml', data: SHEET1 },
      { name: 'xl/worksheets/sheet2.xml', data: SHEET2 },
    ]);
    assert.equal(await readXlsx(f.write('data.xlsx', xlsx)), '【工作表：成绩】\n姓名\t分数\n张三\t95\n王五\tTRUE\tFALSE\n空列\n\n【工作表：备注】\n备注内容');
    const fallback = makeZip([
      { name: 'xl/worksheets/sheet2.xml', data: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>第二表</t></is></c></row></sheetData></worksheet>' },
      { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>第一表</t></is></c></row></sheetData></worksheet>' },
    ]);
    assert.equal(await readXlsx(f.write('fallback.xlsx', fallback)), '【工作表：工作表1】\n第一表\n\n【工作表：工作表2】\n第二表');
    const empty = makeZip([
      { name: 'xl/workbook.xml', data: WB_XML },
      { name: 'xl/_rels/workbook.xml.rels', data: RELS_XML },
      { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData></sheetData></worksheet>' },
      { name: 'xl/worksheets/sheet2.xml', data: '<worksheet><sheetData></sheetData></worksheet>' },
    ]);
    await expectFileError(() => readXlsx(f.write('empty.xlsx', empty)), 'FILE_EMPTY');
    await expectFileError(() => readXlsx(f.write('nosheet.xlsx', makeZip([{ name: 'xl/workbook.xml', data: '<workbook><sheets></sheets></workbook>' }]))), 'FILE_PARSE_FAILED');
    await expectFileError(() => readXlsx(f.write('nodata.xlsx', makeZip([{ name: 'xl/workbook.xml', data: WB_XML }, { name: 'xl/_rels/workbook.xml.rels', data: RELS_XML }]))), 'FILE_PARSE_FAILED');
    await expectFileError(() => readXlsx(join(f.dir, 'missing.xlsx')), 'FILE_NOT_FOUND');
  } finally { f.cleanup(); }
});

// ------------------------------ PDF（渲染 + OCR 注入） ------------------------------
test('readPdfText 渲染前 N 页并逐页 OCR，带【第 N 页】与页数', async () => {
  const f = tempDir();
  try {
    const pdf = f.write('a.pdf', '%PDF-1.4 fake');
    const outDir = join(f.dir, 'pdfout');
    const exec = mockExec({ ok: true, pages: [{ page: 1, file: 'page-1.png', width: 1600, height: 2000 }, { page: 2, file: 'C:/tmp/x/page-2.png', width: 1600, height: 2000 }], pagesTotal: 7 });
    const seen = [];
    const res = await readPdfText(pdf, {
      outDir, maxPages: 3, execFileImpl: exec, powershellPath: 'C:/fake/powershell.exe',
      ocrPage: async (pagePath) => { seen.push(basename(pagePath)); return pagePath.endsWith('page-1.png') ? { lines: ['第一页文字', ' 第二行 ', ''] } : ['第二页文字']; },
    });
    assert.equal(exec.calls.length, 1);
    const call = exec.calls[0];
    assert.equal(call.ps, 'C:/fake/powershell.exe');
    assert.equal(fileArg(call.args, '-Path'), pdf);
    assert.equal(fileArg(call.args, '-OutDir'), outDir);
    assert.equal(fileArg(call.args, '-MaxPages'), '3');
    assert.ok(fileArg(call.args, '-File').endsWith('pdf-render.ps1'));
    assert.ok(call.args.includes('-NoProfile'));
    assert.equal(call.opts.windowsHide, true);
    assert.equal(call.opts.timeout, 120000);
    assert.deepEqual(seen, ['page-1.png', 'page-2.png']);
    assert.equal(res.text, '【第 1 页】\n第一页文字\n第二行\n\n【第 2 页】\n第二页文字');
    assert.equal(res.pagesRead, 2);
    assert.equal(res.pagesTotal, 7);
    assert.deepEqual(res.pages, [
      { page: 1, file: 'page-1.png', path: join(outDir, 'page-1.png'), width: 1600, height: 2000 },
      { page: 2, file: 'page-2.png', path: join(outDir, 'page-2.png'), width: 1600, height: 2000 },
    ]);
    assert.deepEqual(res.pageTexts, [{ page: 1, text: '第一页文字\n第二行' }, { page: 2, text: '第二页文字' }]);
  } finally { f.cleanup(); }
});

test('readPdfText 单页 OCR 失败视为空页，页序按页码排序，页数缺省取渲染数', async () => {
  const f = tempDir();
  try {
    const pdf = f.write('b.pdf', '%PDF-1.4 fake');
    const outDir = join(f.dir, 'out');
    const exec = mockExec({ ok: true, pages: [{ page: 2, file: 'p2.png' }, { page: 1, file: 'p1.png' }] });
    const res = await readPdfText(pdf, {
      outDir, execFileImpl: exec,
      ocrPage: async (pagePath) => { if (pagePath.endsWith('p1.png')) throw new Error('OCR boom'); return { text: '第二页' }; },
    });
    assert.equal(res.text, '【第 2 页】\n第二页');
    assert.equal(res.pagesRead, 2);
    assert.equal(res.pagesTotal, 2);
    assert.deepEqual(res.pages.map((p) => p.page), [1, 2]);
    assert.equal(res.pages[0].width, null);
    assert.deepEqual(res.pageTexts, [{ page: 1, text: '' }, { page: 2, text: '第二页' }]);
    const single = await renderPdfPages(pdf, { outDir, execFileImpl: mockExec({ ok: true, pages: { file: 'only.png' }, pagesTotal: 1 }) });
    assert.equal(single.pages.length, 1);
    assert.equal(single.pages[0].page, 1);
    assert.equal(single.pagesTotal, 1);
  } finally { f.cleanup(); }
});

test('readPdfText 错误映射：加密 / 不存在 / 无页面 / 渲染失败 / 调用失败', async () => {
  const f = tempDir();
  try {
    const pdf = f.write('c.pdf', '%PDF-1.4 fake');
    const outDir = join(f.dir, 'out');
    const run = (result) => readPdfText(pdf, { outDir, execFileImpl: mockExec(result), ocrPage: async () => [] });
    await expectFileError(() => run({ ok: false, code: 'PDF_ENCRYPTED', message: 'password' }), 'FILE_ENCRYPTED');
    await expectFileError(() => run({ ok: false, code: 'PDF_NOT_FOUND', message: 'missing' }), 'FILE_NOT_FOUND');
    await expectFileError(() => run({ ok: false, code: 'PDF_NO_PAGES' }), 'FILE_EMPTY');
    await assert.rejects(() => run({ ok: false, code: 'PDF_OPEN_FAILED', message: 'bad pdf' }), (error) => { assert.equal(error.code, 'FILE_PARSE_FAILED'); assert.ok(error.message.startsWith('PDF 解析失败：bad pdf')); return true; });
    await assert.rejects(() => run({ ok: true, pages: [], pagesTotal: 1 }), (error) => { assert.equal(error.code, 'FILE_PARSE_FAILED'); assert.equal(error.message, 'PDF 渲染失败，没有得到可识别的页面。'); return true; });
    await assert.rejects(() => readPdfText(pdf, { outDir, execFileImpl: (ps, args, opts, cb) => cb(new Error('spawn fail'), '', 'boom stderr'), ocrPage: async () => [] }), (error) => { assert.equal(error.code, 'FILE_PARSE_FAILED'); assert.ok(error.message.startsWith('无法调用系统组件处理该文件：')); return true; });
  } finally { f.cleanup(); }
});

// ------------------------------ 图片 ------------------------------
test('convertImageToPng：PNG/JPEG 直读，其他格式转换并映射错误', async () => {
  const f = tempDir();
  try {
    const png = f.write('pic.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    assert.deepEqual(await convertImageToPng(png), { pngPath: png, converted: false, format: 'png', width: null, height: null });
    const jpg = f.write('photo.jpg', Buffer.from([0xff, 0xd8, 0xff]));
    assert.deepEqual(await convertImageToPng(jpg), { pngPath: jpg, converted: false, format: 'jpeg', width: null, height: null });
    const bmp = f.write('scan.bmp', Buffer.from([0x42, 0x4d, 0x00, 0x00]));
    const outDir = join(f.dir, 'imgout');
    const okExec = mockExec({ ok: true, file: 'C:/tmp/x/scan-converted.png', width: '12', height: '34' });
    const converted = await convertImageToPng(bmp, { outDir, execFileImpl: okExec, powershellPath: 'C:/fake/powershell.exe' });
    assert.deepEqual(converted, { pngPath: join(outDir, 'scan-converted.png'), converted: true, format: 'png', width: 12, height: 34 });
    const call = okExec.calls[0];
    assert.equal(call.ps, 'C:/fake/powershell.exe');
    assert.ok(fileArg(call.args, '-File').endsWith('image-convert.ps1'));
    assert.equal(fileArg(call.args, '-Path'), bmp);
    assert.equal(fileArg(call.args, '-OutDir'), outDir);
    const webp = f.write('anim.webp', Buffer.from('RIFF0000WEBP'));
    await assert.rejects(() => convertImageToPng(webp, { outDir, execFileImpl: mockExec({ ok: false, code: 'IMAGE_CONVERT_FAILED', message: 'no decoder' }) }), (error) => { assert.equal(error.code, 'FILE_UNSUPPORTED'); assert.ok(error.message.includes('无法转换该图片格式（.webp）')); assert.ok(error.message.includes('请换用 PNG 或 JPEG')); return true; });
    await assert.rejects(() => convertImageToPng(bmp, { outDir, execFileImpl: mockExec({ ok: false, code: 'IMAGE_CONVERT_FAILED', message: 'corrupt' }) }), (error) => { assert.equal(error.code, 'FILE_PARSE_FAILED'); assert.equal(error.message, '无法解码该图片文件（.bmp）：corrupt'); return true; });
    await expectFileError(() => convertImageToPng(bmp, { outDir, execFileImpl: mockExec({ ok: false, code: 'IMAGE_NOT_FOUND' }) }), 'FILE_NOT_FOUND');
    await expectFileError(() => convertImageToPng(bmp, { outDir, execFileImpl: mockExec({ ok: true }) }), 'FILE_PARSE_FAILED');
    await expectFileError(() => convertImageToPng(bmp, { outDir, execFileImpl: mockExec({ ok: true, file: '' }) }), 'FILE_PARSE_FAILED');
  } finally { f.cleanup(); }
});
// ------------------------------ service：file 来源 / 模式 / 审计 ------------------------------
function svcCfg() {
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
  return cfg;
}

function svcCtx() {
  return {
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) },
    llm: {
      resolveModelInfo: async () => ({ reasoning: { efforts: ['high', 'medium', 'low'] } }),
      stream: () => { throw new Error('llm.stream should not be called in this test'); },
    },
    web: {
      searchReady: async () => true,
      search: async () => { throw new Error('web.search should not be called in this test'); },
    },
  };
}

function readAudit(file) {
  return readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

function makeService(dir, calls) {
  const files = { budgetFile: join(dir, 'budget.json'), stateFile: join(dir, 'state.json'), auditFile: join(dir, 'audit.ndjson') };
  writeConfig(svcCfg(), files.budgetFile);
  const service = createService({
    ctx: svcCtx(), ...files,
    runOfficial: async (args) => {
      calls.push(args);
      return { answer: '解答内容', sources: [{ url: 'https://a.example/1', title: 'A' }], usage: { inputTokens: 1000, outputTokens: 200, searchRequests: 1, missing: false } };
    },
    runHarness: async () => { throw new Error('harness must not run'); },
    resolveReasoning: async () => ({ effort: 'off', confirmRequired: false }),
  });
  return { service, ...files };
}

test('service setMode 接受 file 并持久化，state 快照含 file 限额', async () => {
  const f = tempDir();
  try {
    const calls = [];
    const { service, stateFile } = makeService(f.dir, calls);
    service.start();
    const events = [];
    const emit = (e) => events.push(e);
    await service.handleMessage({ type: 'set-mode', mode: 'file' }, emit);
    const last = events.at(-1);
    assert.equal(last.type, 'state');
    assert.equal(last.state.mode, 'file');
    assert.equal(last.hotkeyDisplay, 'Ctrl+Alt+S');
    assert.deepEqual(last.configSummary.file, { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
    assert.equal(readState(stateFile).mode, 'file');
    assert.equal(readState(stateFile).hotkey, 'Control+Alt+S');
    await service.handleMessage({ type: 'set-mode', mode: 'bogus' }, emit);
    assert.equal(events.at(-1).type, 'error');
    assert.equal(events.at(-1).code, 'INVALID_MODE');
    assert.equal(readState(stateFile).mode, 'file');
    service.stop();
  } finally { f.cleanup(); }
});

test('service ask 审计记录 inputSource/fileKind，且不含文件名、路径与正文', async () => {
  const f = tempDir();
  try {
    const calls = [];
    const { service, auditFile } = makeService(f.dir, calls);
    service.start();
    const events = [];
    const emit = (e) => events.push(e);
    await service.ask({ id: 'file-1', text: '合同 SECRET_FILE_BODY_789 讲了什么？', source: 'file', fileKind: 'text' }, emit);
    assert.equal(events.at(-1).type, 'done');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].text, '合同 SECRET_FILE_BODY_789 讲了什么？');
    assert.ok(!JSON.stringify(calls[0]).includes('报告.docx'));
    await service.ask({ id: 'file-2', text: '第二份 PDF 的要点', source: 'file', fileKind: 'pdf' }, emit);
    await service.ask({ id: 'screen-1', text: '普通截图问题' }, emit);
    await service.ask({ id: 'file-3', text: '未知类别', source: 'file', fileKind: 'exe' }, emit);
    assert.equal(calls.length, 4);
    const lines = readAudit(auditFile);
    assert.equal(lines.length, 4);
    assert.equal(lines[0].inputSource, 'file');
    assert.equal(lines[0].fileKind, 'text');
    assert.equal(lines[1].inputSource, 'file');
    assert.equal(lines[1].fileKind, 'pdf');
    assert.equal(lines[2].inputSource, 'screen');
    assert.equal(lines[2].fileKind, undefined);
    assert.equal(lines[3].inputSource, 'file');
    assert.equal(lines[3].fileKind, undefined);
    assert.ok(lines.every((entry) => entry.outcome === 'done'));
    const raw = readFileSync(auditFile, 'utf8');
    assert.ok(!raw.includes('SECRET_FILE_BODY_789'));
    assert.ok(!raw.includes('合同'));
    assert.ok(!raw.includes('second.pdf'));
    assert.ok(!raw.includes('C:\\'));
    assert.ok(raw.includes('"inputSource":"file"'));
    assert.ok(raw.includes('"fileKind":"text"'));
    service.stop();
  } finally { f.cleanup(); }
});

// ------------------------------ config：file 限额默认值与校验 ------------------------------
test('config file 默认值、读写往返与范围校验', () => {
  const defaults = defaultConfig();
  assert.deepEqual(defaults.file, { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
  const base = svcCfg();
  const withDefaults = validateConfig({ ...base, file: undefined });
  assert.deepEqual(withDefaults.file, { maxFileBytes: 10485760, maxTextChars: 20000, maxPdfPages: 5 });
  const custom = validateConfig({ ...base, file: { maxFileBytes: 1048576, maxTextChars: 500, maxPdfPages: 2 } });
  assert.deepEqual(custom.file, { maxFileBytes: 1048576, maxTextChars: 500, maxPdfPages: 2 });
  const bad = (patch, message) => assert.throws(
    () => validateConfig({ ...base, file: { ...defaults.file, ...patch } }),
    (error) => { assert.equal(error.code, 'CONFIG_INVALID'); assert.ok(error.message.includes(message), '实际消息：' + error.message); return true; },
  );
  bad({ maxFileBytes: 65535 }, 'file.maxFileBytes 必须是 65536-52428800 的整数（字节）');
  bad({ maxFileBytes: 52428801 }, 'file.maxFileBytes 必须是 65536-52428800 的整数（字节）');
  bad({ maxFileBytes: '10485760' }, 'file.maxFileBytes 必须是 65536-52428800 的整数（字节）');
  bad({ maxTextChars: 499 }, 'file.maxTextChars 必须是 500-50000 的整数');
  bad({ maxTextChars: 50001 }, 'file.maxTextChars 必须是 500-50000 的整数');
  bad({ maxPdfPages: 0 }, 'file.maxPdfPages 必须是 1-20 的整数');
  bad({ maxPdfPages: 21 }, 'file.maxPdfPages 必须是 1-20 的整数');
  bad({ maxPdfPages: 2.5 }, 'file.maxPdfPages 必须是 1-20 的整数');
  const f = tempDir();
  try {
    const p = join(f.dir, 'budget.json');
    writeConfig(custom, p);
    assert.deepEqual(readConfig(p).file, { maxFileBytes: 1048576, maxTextChars: 500, maxPdfPages: 2 });
    assert.throws(() => writeConfig({ ...base, file: { maxFileBytes: 1024, maxTextChars: 100, maxPdfPages: 99 } }, p), (error) => error.code === 'CONFIG_INVALID');
    assert.deepEqual(readConfig(p).file, { maxFileBytes: 1048576, maxTextChars: 500, maxPdfPages: 2 });
  } finally { f.cleanup(); }
});
