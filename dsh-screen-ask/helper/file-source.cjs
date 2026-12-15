'use strict';
/**
 * 文件读取辅助（主进程专用，CommonJS）：
 * - classifyFile 分类；readTextFile 文本解码（UTF-8/BOM、UTF-16LE/BE、GBK/GB18030）
 * - readDocx / readXlsx：零依赖解析 OOXML（Node zlib 解压，带条目数/大小/压缩比防护）
 * - renderPdfPages / readPdfText：WinRT Windows.Data.Pdf 渲染 PNG 后交给 OCR
 * - convertImageToPng：PNG/JPEG 直读，其他格式经 WinRT 转 PNG
 * - truncateChars / normalizeFileLimits / FileError
 * 错误码：FILE_NOT_FOUND / FILE_PERMISSION_DENIED / FILE_BUSY / FILE_TOO_LARGE / FILE_EMPTY /
 *         FILE_UNSUPPORTED / FILE_PARSE_FAILED / FILE_ENCRYPTED / FILE_READ_FAILED
 */
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { execFile } = require('node:child_process');

const DEFAULT_FILE_LIMITS = Object.freeze({
  maxFileBytes: 10485760,
  maxTextChars: 20000,
  maxPdfPages: 5,
});
const LIMIT_RANGES = Object.freeze({
  maxFileBytes: [1024, 104857600],
  maxTextChars: [100, 200000],
  maxPdfPages: [1, 50],
});

const MAX_ZIP_ENTRIES = 2048;
const MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024;
const MAX_ZIP_RATIO = 200;
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'json', 'jsonc', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'csv', 'tsv', 'log',
  'xml', 'yaml', 'yml', 'html', 'htm', 'css', 'scss', 'less', 'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go',
  'rs', 'rb', 'php', 'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'sql', 'ini', 'cfg', 'conf', 'toml', 'env',
  'properties', 'vue', 'svelte', 'kt', 'swift', 'lua', 'r', 'tex', 'rst', 'srt', 'vtt',
]);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'bmp', 'gif', 'webp', 'tif', 'tiff']);
const LEGACY_EXTENSIONS = new Set(['doc', 'xls', 'ppt']);
// Windows.Graphics.Imaging.BitmapDecoder 通常能解码的格式；其余（如 webp）转换失败按“不支持格式”处理。
const WINRT_IMAGE_EXTENSIONS = new Set(['bmp', 'gif', 'tif', 'tiff', 'ico', 'wdp', 'jxr']);

class FileError extends Error {
  constructor(code, message, detail) {
    super(message || '读取文件失败。');
    this.name = 'FileError';
    this.code = code || 'FILE_READ_FAILED';
    if (detail !== undefined) this.detail = detail;
  }
}

function clampLimit(value, fallback, range) {
  if (!Number.isInteger(value)) return fallback;
  return Math.min(range[1], Math.max(range[0], value));
}

/** 把配置/调用方给的文件限额归一化到允许范围；缺失或非法时用默认值。 */
function normalizeFileLimits(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    maxFileBytes: clampLimit(src.maxFileBytes, DEFAULT_FILE_LIMITS.maxFileBytes, LIMIT_RANGES.maxFileBytes),
    maxTextChars: clampLimit(src.maxTextChars, DEFAULT_FILE_LIMITS.maxTextChars, LIMIT_RANGES.maxTextChars),
    maxPdfPages: clampLimit(src.maxPdfPages, DEFAULT_FILE_LIMITS.maxPdfPages, LIMIT_RANGES.maxPdfPages),
  };
}

function formatBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return '0 B';
  if (v < 1024) return Math.round(v) + ' B';
  const units = ['KB', 'MB', 'GB'];
  let value = v / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i += 1; }
  return (Math.round(value * 10) / 10) + ' ' + units[i];
}

/** 根据文件名分类：text / docx / xlsx / pdf / image / legacy / unsupported。 */
function classifyFile(filePath) {
  const full = typeof filePath === 'string' ? filePath : '';
  const name = full ? path.basename(full) : '';
  let ext = name ? path.extname(name).replace(/^\./, '').toLowerCase() : '';
  if (ext === '' && name.charAt(0) === '.' && name.length > 1 && name.indexOf('.', 1) === -1) ext = name.slice(1).toLowerCase();
  if (ext === 'docx') return { name, ext, kind: 'docx' };
  if (ext === 'xlsx') return { name, ext, kind: 'xlsx' };
  if (ext === 'pdf') return { name, ext, kind: 'pdf' };
  if (TEXT_EXTENSIONS.has(ext)) return { name, ext, kind: 'text' };
  if (IMAGE_EXTENSIONS.has(ext)) {
    const format = ext === 'png' ? 'png' : (ext === 'jpg' || ext === 'jpeg') ? 'jpeg' : 'other';
    return { name, ext, kind: 'image', format };
  }
  if (LEGACY_EXTENSIONS.has(ext)) return { name, ext, kind: 'legacy' };
  return { name, ext, kind: 'unsupported' };
}

function mapFsError(error) {
  const code = error && error.code ? String(error.code) : '';
  if (code === 'ENOENT' || code === 'ENOTDIR') return new FileError('FILE_NOT_FOUND', '文件不存在或已被移动，请重新选择。');
  if (code === 'EACCES' || code === 'EPERM') return new FileError('FILE_PERMISSION_DENIED', '没有读取该文件的权限，请检查文件权限后重试。');
  if (code === 'EBUSY' || code === 'ETXTBSY' || code === 'EMFILE' || code === 'ENFILE') return new FileError('FILE_BUSY', '文件正被其他程序占用，请关闭后重试。');
  if (code === 'EISDIR') return new FileError('FILE_UNSUPPORTED', '请选择文件，而不是文件夹。');
  return new FileError('FILE_READ_FAILED', '读取文件失败，请确认文件可访问后重试。', { cause: String(error && error.message ? error.message : error).slice(0, 300) });
}

/** 校验文件存在、可读、类型与大小在限额内；返回 { size }。 */
async function statFile(filePath, limits) {
  const lim = normalizeFileLimits(limits);
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch (error) {
    throw mapFsError(error);
  }
  if (stat.isDirectory()) throw new FileError('FILE_UNSUPPORTED', '请选择文件，而不是文件夹。');
  if (!stat.isFile()) throw new FileError('FILE_UNSUPPORTED', '只能读取普通文件。');
  if (stat.size === 0) throw new FileError('FILE_EMPTY', '文件内容为空，没有可读取的文字。');
  if (stat.size > lim.maxFileBytes) {
    throw new FileError('FILE_TOO_LARGE', '文件大小 ' + formatBytes(stat.size) + ' 超过上限 ' + formatBytes(lim.maxFileBytes) + '，请换一个更小的文件或在设置中调大上限。', { bytes: stat.size, limit: lim.maxFileBytes });
  }
  return { size: stat.size };
}

async function readFileBuffer(filePath, options = {}) {
  const lim = normalizeFileLimits(options.limits);
  const stat = await statFile(filePath, lim);
  let buffer;
  try {
    buffer = await fsp.readFile(filePath);
  } catch (error) {
    throw mapFsError(error);
  }
  if (buffer.length > lim.maxFileBytes) {
    throw new FileError('FILE_TOO_LARGE', '文件大小超过上限 ' + formatBytes(lim.maxFileBytes) + '，请换一个更小的文件或在设置中调大上限。', { bytes: buffer.length, limit: lim.maxFileBytes });
  }
  if (buffer.length === 0) throw new FileError('FILE_EMPTY', '文件内容为空，没有可读取的文字。');
  return { buffer, size: buffer.length, statSize: stat.size };
}

/** 按 Unicode 码点截断文本；返回截断后的文字、字符数与是否截断。 */
function truncateChars(text, maxChars) {
  const source = typeof text === 'string' ? text : '';
  const limit = Number.isInteger(maxChars) && maxChars > 0 ? maxChars : DEFAULT_FILE_LIMITS.maxTextChars;
  const chars = Array.from(source);
  if (chars.length <= limit) {
    return { text: source, chars: chars.length, totalChars: chars.length, truncated: false, limit };
  }
  return { text: chars.slice(0, limit).join(''), chars: limit, totalChars: chars.length, truncated: true, limit };
}

// ------------------------------ 文本解码 ------------------------------
function countNulParity(buffer) {
  let even = 0;
  let odd = 0;
  const len = Math.min(buffer.length, 65536);
  for (let i = 0; i < len; i += 1) {
    if (buffer[i] === 0) {
      if (i % 2 === 0) even += 1; else odd += 1;
    }
  }
  return { even, odd, total: even + odd };
}

function looksBinary(text) {
  const s = String(text == null ? '' : text);
  const sample = s.length > 20000 ? s.slice(0, 20000) : s;
  if (sample === '') return false;
  let control = 0;
  let replacement = 0;
  let length = 0;
  for (const ch of sample) {
    length += 1;
    const cp = ch.codePointAt(0);
    if (cp === 0 || (cp < 0x20 && cp !== 0x09 && cp !== 0x0a && cp !== 0x0d && cp !== 0x0c && cp !== 0x08)) control += 1;
    else if (cp === 0xfffd) replacement += 1;
  }
  return control > 0 || replacement / Math.max(1, length) > 0.1;
}

function decodeLegacy(buffer) {
  for (const enc of ['gb18030', 'gbk']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(buffer);
    } catch { /* 尝试下一个编码 */ }
  }
  try {
    return new TextDecoder('gb18030').decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

/** 解码文本字节：BOM（UTF-8/UTF-16LE/BE）、无 BOM 的 UTF-8、GBK/GB18030 回退。 */
function decodeText(buffer) {
  if (!buffer || buffer.length === 0) return '';
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buffer.subarray(3));
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buffer.subarray(2));
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buffer.subarray(2));
  }
  const nul = countNulParity(buffer);
  if (nul.total > 0) {
    if (buffer.length % 2 === 0 && nul.odd > 0 && nul.odd >= nul.even * 2) {
      const text = new TextDecoder('utf-16le').decode(buffer);
      if (!looksBinary(text)) return text;
    }
    if (buffer.length % 2 === 0 && nul.even > 0 && nul.even >= nul.odd * 2) {
      const text = new TextDecoder('utf-16be').decode(buffer);
      if (!looksBinary(text)) return text;
    }
    throw new FileError('FILE_UNSUPPORTED', '文件内容看起来不是纯文本，无法按文本读取。');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return decodeLegacy(buffer);
  }
}

function normalizeFileText(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/^\uFEFF+/, '');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  return s.trim();
}

/** 读取文本/代码/Markdown 文件并解码为字符串。 */
async function readTextFile(filePath, options = {}) {
  const { buffer } = await readFileBuffer(filePath, options);
  const decoded = decodeText(buffer);
  if (looksBinary(decoded)) throw new FileError('FILE_UNSUPPORTED', '文件内容看起来不是纯文本，无法按文本读取。');
  const text = normalizeFileText(decoded);
  if (text === '') throw new FileError('FILE_EMPTY', '文件内容为空，没有可读取的文字。');
  return text;
}

// ------------------------------ OOXML（ZIP）解析 ------------------------------
/**
 * 解析 ZIP 中央目录，返回 Map<name, { name, size, read() }>。
 * 防护：条目数上限、单条目/总解压大小上限、压缩比上限、加密标志、ZIP64/未知压缩方式。
 */
function readZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new FileError('FILE_PARSE_FAILED', '文件不是有效的 Office 文档（ZIP 结构不完整）。');
  }
  if (buffer.length >= 8 && OLE_MAGIC.every((b, i) => buffer[i] === b)) {
    throw new FileError('FILE_ENCRYPTED', '文件已加密或受密码保护，请先解除密码后重试。');
  }
  let eocd = -1;
  const minPos = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer[i] === 0x50 && buffer[i + 1] === 0x4b && buffer[i + 2] === 0x05 && buffer[i + 3] === 0x06) { eocd = i; break; }
  }
  if (eocd < 0) throw new FileError('FILE_PARSE_FAILED', '文件不是有效的 Office 文档（找不到 ZIP 目录）。');
  const disk = buffer.readUInt16LE(eocd + 4);
  const cdDisk = buffer.readUInt16LE(eocd + 6);
  const entriesDisk = buffer.readUInt16LE(eocd + 8);
  const entriesTotal = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (disk !== 0 || cdDisk !== 0 || entriesDisk !== entriesTotal) {
    throw new FileError('FILE_PARSE_FAILED', '不支持分卷 ZIP 文档，无法解析该文件。');
  }
  if (entriesTotal === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new FileError('FILE_PARSE_FAILED', '文件结构过大或不受支持（ZIP64），无法解析。');
  }
  if (entriesTotal === 0) throw new FileError('FILE_PARSE_FAILED', '文件是空的 Office 文档。');
  if (entriesTotal > MAX_ZIP_ENTRIES) {
    throw new FileError('FILE_TOO_LARGE', '文件包含的条目过多（超过 ' + MAX_ZIP_ENTRIES + ' 个），已拒绝解析。');
  }
  if (cdOffset + cdSize > buffer.length) {
    throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 目录越界）。');
  }
  const entries = new Map();
  let pos = cdOffset;
  let totalUncomp = 0;
  for (let n = 0; n < entriesTotal; n += 1) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) {
      throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 条目无效）。');
    }
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const uncompSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen + extraLen + commentLen > buffer.length) {
      throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 条目越界）。');
    }
    if (flags & 0x1) throw new FileError('FILE_ENCRYPTED', '文件已加密或受密码保护，请先解除密码后重试。');
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new FileError('FILE_PARSE_FAILED', '文件结构过大或不受支持（ZIP64），无法解析。');
    }
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/^\/+/, '');
    pos += 46 + nameLen + extraLen + commentLen;
    if (uncompSize > MAX_ZIP_ENTRY_BYTES) {
      throw new FileError('FILE_TOO_LARGE', '文件内部条目过大，已拒绝解析。');
    }
    totalUncomp += uncompSize;
    if (totalUncomp > MAX_ZIP_TOTAL_BYTES) {
      throw new FileError('FILE_TOO_LARGE', '文件解压后的总大小过大，已拒绝解析。');
    }
    if (uncompSize > 4 * 1024 * 1024 && (compSize === 0 || uncompSize / compSize > MAX_ZIP_RATIO)) {
      throw new FileError('FILE_TOO_LARGE', '文件压缩比异常，已拒绝解析。');
    }
    if (method !== 0 && method !== 8) {
      throw new FileError('FILE_PARSE_FAILED', '文件使用了不支持的压缩方式，无法解析。');
    }
    if (localOffset + 30 > buffer.length) {
      throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 本地条目越界）。');
    }
    entries.set(name, { name, method, compSize, uncompSize, localOffset });
  }
  const result = new Map();
  for (const entry of entries.values()) {
    if (entry.name.endsWith('/')) continue;
    result.set(entry.name, {
      name: entry.name,
      size: entry.uncompSize,
      read() {
        const off = entry.localOffset;
        if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
          throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 本地条目无效）。');
        }
        const lNameLen = buffer.readUInt16LE(off + 26);
        const lExtraLen = buffer.readUInt16LE(off + 28);
        const start = off + 30 + lNameLen + lExtraLen;
        const end = start + entry.compSize;
        if (start < 0 || end > buffer.length || end < start) {
          throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 数据越界）。');
        }
        const raw = buffer.subarray(start, end);
        if (entry.method === 0) {
          if (raw.length !== entry.uncompSize) throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 条目大小不符）。');
          return Buffer.from(raw);
        }
        let out;
        try {
          out = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ZIP_ENTRY_BYTES });
        } catch (error) {
          const msg = String(error && error.message ? error.message : error);
          if ((error && error.code === 'ERR_BUFFER_TOO_LARGE') || /larger than/i.test(msg)) {
            throw new FileError('FILE_TOO_LARGE', '文件内部条目过大，已拒绝解析。');
          }
          throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 解压失败）。');
        }
        if (out.length !== entry.uncompSize) throw new FileError('FILE_PARSE_FAILED', '文件结构损坏（ZIP 解压大小不符）。');
        return out;
      },
    });
  }
  return result;
}

// ------------------------------ XML / OOXML 文本提取 ------------------------------
function decodeXmlEntities(text) {
  return String(text == null ? '' : text).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, body) => {
    if (body.charAt(0) === '#') {
      const cp = body.charAt(1) === 'x' || body.charAt(1) === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return match; }
      }
      return match;
    }
    switch (body) {
      case 'amp': return '&';
      case 'lt': return '<';
      case 'gt': return '>';
      case 'quot': return '"';
      case 'apos': return "'";
      case 'nbsp': return ' ';
      default: return match;
    }
  });
}

function parseAttrs(tagText) {
  const attrs = {};
  const re = /([A-Za-z_:][A-Za-z0-9_:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tagText)) !== null) {
    attrs[m[1]] = decodeXmlEntities(m[3] !== undefined ? m[3] : m[4]);
  }
  return attrs;
}

function getAttr(tagText, name) {
  const attrs = parseAttrs(tagText);
  return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : '';
}

function tidyExtractedText(text) {
  let s = String(text == null ? '' : text);
  s = s.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
  s = s.replace(/[ \u3000]{2,}/g, ' ');
  s = s.replace(/\t{2,}/g, '\t');
  const lines = s.split('\n').map((line) => line.replace(/[ \t]+$/g, '').replace(/^[ \t]+/g, ''));
  s = lines.join('\n');
  s = s.replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function docxXmlToText(xml) {
  // 末尾 <[^>]+> 兜底：剥掉所有未匹配的 XML 标签（否则 <w:p>/<w:r>/<w:tbl> 等会残留在正文里）。
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:br\b[^>]*\/>|<w:cr\b[^>]*\/>|<\/w:p>|<\/w:tc>|<\/w:tr>|<[^>]+>/g;
  return String(xml).replace(re, (match, run) => {
    if (run !== undefined) return decodeXmlEntities(run);
    if (match === '</w:p>' || match === '</w:tr>' || match === '<w:br/>' || match === '<w:cr/>' || /^<w:br\b/.test(match) || /^<w:cr\b/.test(match)) return '\n';
    if (match === '</w:tc>' || /^<w:tab\b/.test(match)) return '\t';
    return '';
  });
}

/** 读取 .docx（Word OOXML），提取正文纯文本。 */
async function readDocx(filePath, options = {}) {
  const { buffer } = await readFileBuffer(filePath, options);
  const zip = readZip(buffer);
  const main = zip.get('word/document.xml');
  if (!main) throw new FileError('FILE_PARSE_FAILED', '文件不是有效的 Word 文档（缺少正文 word/document.xml）。');
  let xml;
  try {
    xml = main.read().toString('utf8');
  } catch (error) {
    if (error instanceof FileError) throw error;
    throw new FileError('FILE_PARSE_FAILED', 'Word 文档正文解析失败。');
  }
  const text = tidyExtractedText(docxXmlToText(xml));
  if (text === '') throw new FileError('FILE_EMPTY', '文档中没有可读取的文字。');
  return text;
}

function parseSharedStrings(xml) {
  const result = [];
  if (!xml) return result;
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(String(xml))) !== null) {
    let body = m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').replace(/<phoneticPr\b[^>]*\/>/g, '');
    let text = '';
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(body)) !== null) text += decodeXmlEntities(t[1]);
    result.push(text);
  }
  return result;
}

function normalizeZipTarget(target) {
  let t = String(target || '').replace(/\\/g, '/').trim();
  if (t === '') return '';
  if (t.charAt(0) === '/') return t.replace(/^\/+/, '');
  if (/^xl\//i.test(t)) return t;
  return path.posix.normalize('xl/' + t);
}

function parseWorkbookSheets(xml, relsXml) {
  const rels = new Map();
  if (relsXml) {
    const relRe = /<Relationship\b[^>]*\/?>/g;
    let m;
    while ((m = relRe.exec(String(relsXml))) !== null) {
      const attrs = parseAttrs(m[0]);
      if (attrs.Id && attrs.Target) rels.set(attrs.Id, normalizeZipTarget(attrs.Target));
    }
  }
  const sheets = [];
  if (xml) {
    const sheetRe = /<sheet\b[^>]*\/?>/g;
    let m;
    while ((m = sheetRe.exec(String(xml))) !== null) {
      const attrs = parseAttrs(m[0]);
      const name = attrs.name || ('工作表' + (sheets.length + 1));
      const rid = attrs['r:id'] || attrs.id || '';
      const target = rels.get(rid) || '';
      sheets.push({ name, target });
    }
  }
  return sheets;
}

function colIndexFromRef(ref) {
  const m = /^([A-Za-z]+)/.exec(String(ref || ''));
  if (!m) return -1;
  let n = 0;
  const letters = m[1].toUpperCase();
  for (let i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}

function cellTextFromXml(inner, attrs, shared) {
  const type = attrs.t || '';
  let value = '';
  if (type === 'inlineStr') {
    const isMatch = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner);
    const body = isMatch ? isMatch[1] : inner;
    const tRe = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(body)) !== null) value += decodeXmlEntities(t[1]);
    return value;
  }
  const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(inner);
  const raw = vMatch ? decodeXmlEntities(vMatch[1]) : '';
  if (type === 's') {
    const idx = parseInt(raw, 10);
    return Number.isInteger(idx) && idx >= 0 && idx < shared.length ? shared[idx] : '';
  }
  if (type === 'b') return raw === '1' ? 'TRUE' : (raw === '0' ? 'FALSE' : raw);
  if (type === 'str' || type === 'e') return raw;
  return raw;
}

function worksheetXmlToRows(xml, shared) {
  const rows = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(String(xml))) !== null) {
    const row = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    let nextIndex = 0;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const attrs = parseAttrs('<c ' + cm[1] + '>');
      const idx = colIndexFromRef(attrs.r);
      const col = idx >= 0 ? idx : nextIndex;
      nextIndex = col + 1;
      const inner = cm[2] !== undefined ? cm[2] : '';
      while (row.length < col) row.push('');
      row[col] = String(cellTextFromXml(inner, attrs, shared)).replace(/\s*\n\s*/g, ' ');
    }
    while (row.length > 0 && row[row.length - 1] === '') row.pop();
    rows.push(row);
  }
  return rows;
}

/** 读取 .xlsx（Excel OOXML），按工作表提取文本（单元格以制表符分隔，行以换行分隔）。 */
async function readXlsx(filePath, options = {}) {
  const { buffer } = await readFileBuffer(filePath, options);
  const zip = readZip(buffer);
  const sharedEntry = zip.get('xl/sharedStrings.xml');
  const shared = sharedEntry ? parseSharedStrings(sharedEntry.read().toString('utf8')) : [];
  const wbEntry = zip.get('xl/workbook.xml');
  const relsEntry = zip.get('xl/_rels/workbook.xml.rels');
  let sheets = parseWorkbookSheets(wbEntry ? wbEntry.read().toString('utf8') : '', relsEntry ? relsEntry.read().toString('utf8') : '');
  if (sheets.length === 0) {
    const names = Array.from(zip.keys()).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(n)).sort((a, b) => {
      const na = parseInt((/sheet(\d+)\.xml$/i.exec(a) || [])[1] || '0', 10);
      const nb = parseInt((/sheet(\d+)\.xml$/i.exec(b) || [])[1] || '0', 10);
      return na - nb;
    });
    sheets = names.map((target, i) => ({ name: '工作表' + (i + 1), target }));
  }
  if (sheets.length === 0) throw new FileError('FILE_PARSE_FAILED', '文件不是有效的 Excel 工作簿（缺少工作表）。');
  const parts = [];
  let matched = 0;
  for (const sheet of sheets) {
    let entry = sheet.target ? zip.get(sheet.target) : null;
    if (!entry && sheet.target) {
      const alt = sheet.target.replace(/^xl\//i, '');
      entry = zip.get(alt);
    }
    if (!entry) continue;
    matched += 1;
    let xml;
    try {
      xml = entry.read().toString('utf8');
    } catch (error) {
      if (error instanceof FileError) throw error;
      throw new FileError('FILE_PARSE_FAILED', 'Excel 工作表解析失败。');
    }
    const rows = worksheetXmlToRows(xml, shared);
    const lines = rows.map((row) => row.join('\t').replace(/[ \t]+$/g, '')).filter((line) => line.trim() !== '');
    const block = '【工作表：' + sheet.name + '】\n' + lines.join('\n');
    if (lines.length > 0) parts.push(block.trim());
  }
  if (matched === 0) throw new FileError('FILE_PARSE_FAILED', '文件不是有效的 Excel 工作簿（缺少工作表数据）。');
  const text = tidyExtractedText(parts.join('\n\n'));
  if (text === '') throw new FileError('FILE_EMPTY', '表格中没有可读取的文字。');
  return text;
}

// ------------------------------ PowerShell 脚本调用（PDF 渲染 / 图片转码 / OCR） ------------------------------
function resolvePowerShell(explicitPath) {
  if (typeof explicitPath === 'string' && explicitPath !== '') return explicitPath;
  if (process.env.DSH_SCREEN_ASK_POWERSHELL) return process.env.DSH_SCREEN_ASK_POWERSHELL;
  if (process.platform === 'win32') {
    const sysRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
    return path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  }
  return 'powershell';
}

function parseScriptJson(stdout) {
  const s = String(stdout == null ? '' : stdout).trim();
  if (s === '') return null;
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(s.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function runPowerShellScript(scriptPath, args, options = {}) {
  const execFileImpl = options.execFileImpl || execFile;
  const timeout = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 120000;
  const ps = resolvePowerShell(options.powershellPath);
  const fullArgs = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath].concat(args);
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; fn(value); } };
    try {
      execFileImpl(ps, fullArgs, { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
        const parsed = parseScriptJson(stdout);
        if (parsed) { done(resolve, parsed); return; }
        if (error) {
          const msg = String(stderr || error.message || error).replace(/\s+/g, ' ').trim().slice(0, 300);
          done(reject, new FileError('FILE_PARSE_FAILED', '无法调用系统组件处理该文件：' + (msg || '未知错误'), { cause: msg }));
          return;
        }
        done(reject, new FileError('FILE_PARSE_FAILED', '系统组件返回了无法识别的内容。'));
      });
    } catch (error) {
      done(reject, new FileError('FILE_PARSE_FAILED', '无法调用系统组件处理该文件：' + String(error && error.message ? error.message : error).slice(0, 200)));
    }
  });
}

/** 用 WinRT Windows.Data.Pdf 把 PDF 前 maxPages 页渲染为 PNG；返回 { pages:[{page,file,path,width,height}], pagesTotal }。 */
async function renderPdfPages(pdfPath, options = {}) {
  const outDir = options.outDir || await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-screen-ask-pdf-'));
  await fsp.mkdir(outDir, { recursive: true });
  const maxPages = Number.isInteger(options.maxPages) && options.maxPages > 0 ? options.maxPages : DEFAULT_FILE_LIMITS.maxPdfPages;
  const scriptPath = options.scriptPath || path.join(__dirname, 'pdf-render.ps1');
  const result = await runPowerShellScript(scriptPath, ['-Path', pdfPath, '-OutDir', outDir, '-MaxPages', String(maxPages)], options);
  if (!result || result.ok !== true) {
    const code = result && typeof result.code === 'string' ? result.code : '';
    const detail = result && result.message ? '：' + String(result.message).replace(/\s+/g, ' ').trim().slice(0, 200) : '，请确认文件未损坏。';
    if (code === 'PDF_ENCRYPTED') throw new FileError('FILE_ENCRYPTED', 'PDF 已加密或受密码保护，请先解除密码后重试。');
    if (code === 'PDF_NOT_FOUND') throw new FileError('FILE_NOT_FOUND', '文件不存在或已被移动，请重新选择。');
    if (code === 'PDF_NO_PAGES') throw new FileError('FILE_EMPTY', 'PDF 中没有可读取的页面。');
    throw new FileError('FILE_PARSE_FAILED', 'PDF 解析失败' + detail);
  }
  const rawPages = Array.isArray(result.pages) ? result.pages : (result.pages ? [result.pages] : []);
  const pages = [];
  for (const item of rawPages) {
    const file = item && typeof item.file === 'string' ? path.basename(item.file) : '';
    if (!file) continue;
    const pageNo = Number.isFinite(Number(item.page)) && Number(item.page) > 0 ? Math.floor(Number(item.page)) : pages.length + 1;
    pages.push({
      page: pageNo,
      file,
      path: path.join(outDir, file),
      width: Number.isFinite(Number(item.width)) && Number(item.width) > 0 ? Math.floor(Number(item.width)) : null,
      height: Number.isFinite(Number(item.height)) && Number(item.height) > 0 ? Math.floor(Number(item.height)) : null,
    });
  }
  pages.sort((a, b) => a.page - b.page);
  if (pages.length === 0) throw new FileError('FILE_PARSE_FAILED', 'PDF 渲染失败，没有得到可识别的页面。');
  const totalNum = Number(result.pagesTotal);
  const pagesTotal = Number.isFinite(totalNum) && totalNum > 0 ? Math.floor(totalNum) : pages.length;
  return { pages, pagesTotal, maxPages, outDir };
}

function cleanOcrLines(input) {
  let lines = [];
  if (Array.isArray(input)) lines = input;
  else if (input && typeof input === 'object' && Array.isArray(input.lines)) lines = input.lines;
  else if (typeof input === 'string') lines = input.split(/\r?\n/);
  else if (input && typeof input === 'object' && typeof input.text === 'string') lines = input.text.split(/\r?\n/);
  return lines
    .map((line) => String(line == null ? '' : line).replace(/\u00a0/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

/** 默认的 PDF 页 OCR：调用 helper/ocr.ps1，返回 { lines }；失败时抛出带 OCR_* code 的 Error。 */
async function defaultOcrPage(pagePath, options = {}) {
  const scriptPath = options.ocrScriptPath || path.join(__dirname, 'ocr.ps1');
  const language = options.ocrLanguage || 'zh-Hans-CN';
  const result = await runPowerShellScript(scriptPath, ['-Path', pagePath, '-Language', language], {
    execFileImpl: options.execFileImpl,
    powershellPath: options.powershellPath,
    timeoutMs: options.timeoutMs || 60000,
  });
  if (!result || result.ok !== true) {
    const err = new Error(result && result.message ? String(result.message) : 'OCR failed');
    err.code = result && result.code ? String(result.code) : 'OCR_FAILED';
    throw err;
  }
  const lines = Array.isArray(result.lines) ? result.lines : (typeof result.text === 'string' ? result.text.split(/\r?\n/) : []);
  return { lines };
}

/**
 * 读取 PDF 前 maxPages 页：逐页渲染 PNG 后 OCR，返回带【第 N 页】标注的文字。
 * 可注入 ocrPage(path) 便于测试；返回 { text, pagesRead, pagesTotal, pages, pageTexts }。
 */
async function readPdfText(pdfPath, options = {}) {
  const rendered = await renderPdfPages(pdfPath, options);
  const ocrPage = typeof options.ocrPage === 'function'
    ? options.ocrPage
    : (pagePath) => defaultOcrPage(pagePath, options);
  const parts = [];
  const pageTexts = [];
  for (const page of rendered.pages) {
    let lines = [];
    try {
      lines = await ocrPage(page.path);
    } catch {
      lines = [];
    }
    const pageText = cleanOcrLines(lines);
    pageTexts.push({ page: page.page, text: pageText });
    if (pageText !== '') parts.push('【第 ' + page.page + ' 页】\n' + pageText);
  }
  return {
    text: parts.join('\n\n'),
    pagesRead: rendered.pages.length,
    pagesTotal: rendered.pagesTotal,
    pages: rendered.pages,
    pageTexts,
  };
}

/** PNG/JPEG 直接返回原路径；其他图片格式用 WinRT 转成 PNG。返回 { pngPath, converted, format, width, height }。 */
async function convertImageToPng(imagePath, options = {}) {
  const info = classifyFile(imagePath);
  const ext = info.ext || '';
  const format = info.format || 'other';
  if (format === 'png' || format === 'jpeg') {
    return { pngPath: imagePath, converted: false, format, width: null, height: null };
  }
  const outDir = options.outDir || await fsp.mkdtemp(path.join(os.tmpdir(), 'dsh-screen-ask-img-'));
  await fsp.mkdir(outDir, { recursive: true });
  const scriptPath = options.scriptPath || path.join(__dirname, 'image-convert.ps1');
  const result = await runPowerShellScript(scriptPath, ['-Path', imagePath, '-OutDir', outDir], options);
  if (!result || result.ok !== true) {
    const code = result && typeof result.code === 'string' ? result.code : '';
    const detail = result && result.message ? '：' + String(result.message).replace(/\s+/g, ' ').trim().slice(0, 160) : '';
    if (code === 'IMAGE_NOT_FOUND') throw new FileError('FILE_NOT_FOUND', '文件不存在或已被移动，请重新选择。');
    if (WINRT_IMAGE_EXTENSIONS.has(ext)) {
      throw new FileError('FILE_PARSE_FAILED', '无法解码该图片文件（.' + ext + '）' + detail);
    }
    throw new FileError('FILE_UNSUPPORTED', '无法转换该图片格式（.' + (ext || '未知') + '）' + detail + '，请换用 PNG 或 JPEG 格式的图片。');
  }
  const file = typeof result.file === 'string' ? path.basename(result.file) : '';
  if (!file) throw new FileError('FILE_PARSE_FAILED', '图片转换失败：未生成 PNG 文件。');
  return {
    pngPath: path.join(outDir, file),
    converted: true,
    format: 'png',
    width: Number.isFinite(Number(result.width)) && Number(result.width) > 0 ? Math.floor(Number(result.width)) : null,
    height: Number.isFinite(Number(result.height)) && Number(result.height) > 0 ? Math.floor(Number(result.height)) : null,
  };
}

module.exports = {
  FileError,
  DEFAULT_FILE_LIMITS,
  LIMIT_RANGES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  MAX_ZIP_RATIO,
  normalizeFileLimits,
  formatBytes,
  classifyFile,
  statFile,
  truncateChars,
  decodeText,
  readTextFile,
  readZip,
  readDocx,
  readXlsx,
  decodeXmlEntities,
  parseScriptJson,
  runPowerShellScript,
  renderPdfPages,
  readPdfText,
  convertImageToPng,
  cleanOcrLines,
};
