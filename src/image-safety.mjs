// 图片安全识别：放行 PNG / JPEG / WebP / GIF 光栅图，以及经清洗的 SVG（仅用于 <img> 安全静态模式渲染）
const MAX_DATA_IMAGE_CHARS = 3_000_000; // 单张 base64 data URL 长度上限（约 2.2MB 原图）
const MAX_SVG_BYTES = 2 * 1024 * 1024; // SVG 原文件上限 2MB

export function sniffRasterMime(buf) {
  if (!buf || buf.length < 6) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.length >= 12 && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  const head6 = buf.subarray(0, 6).toString('ascii');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  return null;
}

/**
 * SVG 安全清洗：
 * - 去脚本、on* 事件属性、foreignObject、DOCTYPE/ENTITY（防 XXE）
 * - 去外部引用（http/https/javascript/file/协议相对 // 的 href/src，仅保留 #本地锚点 与 data:image 内嵌光栅图）
 * - 去 CSS @import 外链（保留 <style> 内声明式动画，雨/风/水波纹等可继续在 <img> 内播放）
 */
export function sanitizeSvgText(input) {
  const raw = String(input || '');
  if (Buffer.byteLength(raw, 'utf8') > MAX_SVG_BYTES) return null;
  if (!/<svg[\s>]/i.test(raw.slice(0, 8192))) return null;
  let svg = raw.replace(/^\uFEFF/, '');
  svg = svg.replace(/<!DOCTYPE[\s\S]*?>/gi, '').replace(/<!ENTITY[\s\S]*?>/gi, '');
  svg = svg.replace(/<!--[\s\S]*?-->/g, '');
  svg = svg.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '').replace(/<script\b[^>]*\/>/gi, '');
  svg = svg.replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject\s*>/gi, '').replace(/<foreignObject\b[^>]*\/>/gi, '');
  svg = svg.replace(/\son[a-zA-Z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/g, '');
  svg = svg.replace(/\s(?:href|xlink:href|src)\s*=\s*(["'])(?:(?!#|data:image\/(?:png|jpe?g|webp|gif);base64,)[\s\S]*?)\1/gi, '');
  svg = svg.replace(/@import\s+[^;]+;/gi, '');
  if (!/<svg[\s>]/i.test(svg) || !/<\/svg\s*>|<svg\b[^>]*\/>\s*$/i.test(svg)) return null;
  return svg.trim();
}

export function parseSvgImage(input) {
  const svg = sanitizeSvgText(input);
  if (!svg) return null;
  return { dataUrl: `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`, mime: 'image/svg+xml' };
}

export function extForMime(mime) {
  return { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/svg+xml': '.svg' }[mime] || '.png';
}

const DATA_IMAGE_PREFIX = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,/i;

export function isAllowedDataImage(value, maxChars = MAX_DATA_IMAGE_CHARS) {
  return typeof value === 'string' && value.length <= maxChars && DATA_IMAGE_PREFIX.test(value);
}

/**
 * 校验 data:image/...;base64 字符串并核对内容（光栅图核对魔数，SVG 清洗后规范化重编码）；不合法返回 null。
 */
export function parseDataImageUrl(value, { maxChars = MAX_DATA_IMAGE_CHARS } = {}) {
  if (!isAllowedDataImage(value, maxChars)) return null;
  const comma = value.indexOf(',');
  const b64 = value.slice(comma + 1).replace(/\s+/g, '');
  if (!b64 || b64.length % 4 === 1 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return null;
  const mimeMatch = /^data:(image\/[a-z+]+);base64,/i.exec(value);
  const declared = mimeMatch?.[1]?.toLowerCase().replace('image/jpg', 'image/jpeg');
  if (declared === 'image/svg+xml') {
    try {
      const text = Buffer.from(b64, 'base64').toString('utf8');
      return parseSvgImage(text);
    } catch {
      return null;
    }
  }
  let head;
  try {
    head = Buffer.from(b64.slice(0, 64), 'base64');
  } catch {
    return null;
  }
  const sniffed = sniffRasterMime(head);
  if (!sniffed || declared !== sniffed) return null;
  return { dataUrl: `data:${sniffed};base64,${b64}`, mime: sniffed };
}
