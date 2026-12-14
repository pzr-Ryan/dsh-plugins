/** 图像分析输入校验：只接受助手截图的 JPEG/PNG/WebP base64，限制大小并校验文件头。 */
import { AppError } from './errors.js';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED = new Map([
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function invalid(message = '图像数据无效，请重新选取。') {
  return new AppError('IMAGE_INVALID', message);
}

function hasMagic(mimeType, bytes) {
  if (mimeType === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mimeType === 'image/png') {
    return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a;
  }
  if (mimeType === 'image/webp') {
    return bytes.length > 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

/**
 * 规范化图像输入。
 * @param {{mimeType?:string, mediaType?:string, data?:string, dataUrl?:string}} input
 * @returns {{mimeType:string, mediaType:string, data:string, bytes:number, dataUrl:string}}
 */
export function normalizeVisionImage(input) {
  if (!input || typeof input !== 'object') throw invalid('未识别到有效文字，且截图图像不可用，请重新选取。');
  let mimeType = typeof input.mimeType === 'string' ? input.mimeType : (typeof input.mediaType === 'string' ? input.mediaType : '');
  let data = typeof input.data === 'string' ? input.data : '';
  if (!data && typeof input.dataUrl === 'string' && input.dataUrl.startsWith('data:')) {
    const comma = input.dataUrl.indexOf(',');
    if (comma > 5) {
      const header = input.dataUrl.slice(5, comma);
      mimeType = header.split(';')[0] || mimeType;
      data = input.dataUrl.slice(comma + 1);
    }
  }
  mimeType = mimeType.toLowerCase().trim();
  if (!ALLOWED.has(mimeType)) throw invalid('不支持的图像格式（仅支持 JPEG/PNG/WebP），请重新选取。');
  data = data.replace(/\s+/g, '');
  if (data === '' || data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw invalid('截图图像数据无效，请重新选取。');
  }
  let bytes;
  try { bytes = Buffer.from(data, 'base64'); } catch { throw invalid(); }
  if (bytes.length === 0) throw invalid('截图图像为空，请重新选取。');
  if (bytes.length > MAX_IMAGE_BYTES) throw invalid('截图图像过大，无法进行图像分析，请框选更小的区域。');
  if (!hasMagic(mimeType, bytes)) throw invalid('截图图像格式与内容不符，请重新选取。');
  return { mimeType, mediaType: mimeType, mediaTypeLabel: ALLOWED.get(mimeType), data, bytes: bytes.length, dataUrl: 'data:' + mimeType + ';base64,' + data };
}

export { ALLOWED as IMAGE_MEDIA_TYPES };
