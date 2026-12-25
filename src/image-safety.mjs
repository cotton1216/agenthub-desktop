// 光栅图片安全识别：仅放行 PNG / JPEG / WebP / GIF（不放行 SVG，避免矢量脚本与外链风险）
const MAX_DATA_IMAGE_CHARS = 3_000_000; // 单张 base64 data URL 长度上限（约 2.2MB 原图）

export function sniffRasterMime(buf) {
  if (!buf || buf.length < 6) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.length >= 12 && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  const head6 = buf.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  return null;
}

export function extForMime(mime) {
  return { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }[mime] || '.png';
}

const DATA_IMAGE_PREFIX = /^data:image\/(png|jpe?g|webp|gif);base64,/i;

export function isAllowedDataImage(value, maxChars = MAX_DATA_IMAGE_CHARS) {
  return typeof value === 'string' && value.length <= maxChars && DATA_IMAGE_PREFIX.test(value);
}

/**
 * 校验 data:image/...;base64 字符串并核对文件头魔数，返回规范化后的 dataUrl；不合法返回 null。
 */
export function parseDataImageUrl(value, { maxChars = MAX_DATA_IMAGE_CHARS } = {}) {
  if (!isAllowedDataImage(value, maxChars)) return null;
  const comma = value.indexOf(',');
  const b64 = value.slice(comma + 1).replace(/\s+/g, '');
  if (!b64 || b64.length % 4 === 1 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  let head;
  try {
    head = Buffer.from(b64.slice(0, 64), 'base64');
  } catch {
    return null;
  }
  const sniffed = sniffRasterMime(head);
  if (!sniffed) return null;
  const mimeMatch = /^data:(image\/[a-z+]+);base64,/i.exec(value);
  const declared = mimeMatch?.[1]?.toLowerCase().replace('image/jpg', 'image/jpeg');
  if (declared !== sniffed) return null;
  return { dataUrl: `data:${sniffed};base64,${b64}`, mime: sniffed };
}
