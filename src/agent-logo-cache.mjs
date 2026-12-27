import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { extname, join } from 'node:path';

export function builtinLogoName(type) {
  const t = String(type || '').toLowerCase();
  if (t === 'codex' || t === 'doubao' || t === 'workbuddy') return t;
  if (t === 'ruyi' || t === 'dsh') return 'ruyi';
  return '';
}

const MAX_BYTES = 512 * 1024;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ALLOWED_MIME = new Set([
  'image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/svg+xml', 'image/avif', 'image/x-icon', 'image/vnd.microsoft.icon',
]);
const EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
};

function mimeOf(url) {
  const ext = extname(new URL(url).pathname || '').toLowerCase();
  const map = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.avif': 'image/avif' };
  return map[ext] || 'image/png';
}

function validateUrl(target) {
  if (typeof target !== 'string' || !target.trim()) return { kind: 'builtin' };
  const value = target.trim();
  if (value.startsWith('data:image/')) return { kind: 'data', url: value };
  let u;
  try { u = new URL(value); } catch { throw new Error('图标地址不是合法 URL'); }
  if (u.protocol === 'https:') return { kind: 'remote', url: u.href };
  if (u.protocol === 'http:') {
    const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    const loopback = host === 'localhost' || (isIP(host) === 4 && host.startsWith('127.')) || host === '::1';
    if (!loopback) throw new Error('HTTP 图标仅允许本机地址，远程图标请使用 HTTPS');
    return { kind: 'remote', url: u.href };
  }
  throw new Error('图标地址仅支持 https、本机 http 或 data:image');
}

function sanitizeSvg(text) {
  // 去掉脚本、外部引用与事件属性，保证以 data:image/svg+xml 渲染安全
  return String(text)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*"(?!#)[^"]*"/gi, '')
    .replace(/(?:href|xlink:href)\s*=\s*'((?!#)[^']*)'/gi, '')
    .replace(/javascript:/gi, '');
}

function svgDataUrl(svgText) {
  return `data:image/svg+xml;base64,${Buffer.from(svgText, 'utf8').toString('base64')}`;
}

/**
 * 智能体图标磁盘缓存：data URL 或远程图标落盘到 <dataDir>/logos，
 * 返回给前端的永远是 data:image/...;base64 形式，前端 CSP 无需放开远程 img-src。
 */
export function createAgentLogoCache({ dataDir, builtinDir = '', fetchImpl = globalThis.fetch, ttlMs = DEFAULT_TTL_MS } = {}) {
  const dir = join(dataDir, 'logos');
  let ensured = false;
  function ensureDir() {
    if (ensured) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    ensured = true;
  }

  function keyFor(type, url) {
    return createHash('sha256').update(`${String(type || '')}|${String(url || '')}`).digest('hex').slice(0, 32);
  }

  function readMeta(base) {
    try { return JSON.parse(readFileSync(base + '.json', 'utf8')); } catch { return null; }
  }

  function writeCache(base, bytes, mime, sourceUrl) {
    ensureDir();
    const ext = EXT_BY_MIME[mime] || '.img';
    const binPath = `${base}${ext}`;
    const tmp = `${base}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, binPath);
    writeFileSync(`${base}.json`, JSON.stringify({ mime, ext, sourceUrl, cachedAt: Date.now() }), { mode: 0o600 });
    return `${binPath.slice(0, -ext.length)}${ext}`;
  }

  function entryToDataUrl(base) {
    const meta = readMeta(base);
    if (!meta || !meta.ext || !meta.mime) return null;
    const binPath = `${base}${meta.ext}`;
    if (!existsSync(binPath)) return null;
    let bytes = readFileSync(binPath);
    if (meta.mime === 'image/svg+xml') {
      const clean = sanitizeSvg(bytes.toString('utf8'));
      return { dataUrl: svgDataUrl(clean), cached: true, stale: false, cachedAt: meta.cachedAt || 0 };
    }
    return { dataUrl: `data:${meta.mime};base64,${bytes.toString('base64')}`, cached: true, stale: false, cachedAt: meta.cachedAt || 0 };
  }

  async function fetchRemote(url, fetcher) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    timer.unref?.();
    try {
      const res = await fetcher(url, { signal: ctrl.signal, redirect: 'follow' });
      if (!res.ok) throw new Error(`图标下载失败 HTTP ${res.status}`);
      const contentType = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      const mime = ALLOWED_MIME.has(contentType) ? contentType : mimeOf(url);
      if (!ALLOWED_MIME.has(mime)) throw new Error(`不支持的图标格式 ${contentType || 'unknown'}`);
      const reader = res.body?.getReader ? res.body.getReader() : null;
      const chunks = [];
      let total = 0;
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_BYTES) throw new Error('图标大小超过 512 KB 限制');
          chunks.push(Buffer.from(value));
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        total = buf.length;
        if (total > MAX_BYTES) throw new Error('图标大小超过 512 KB 限制');
        chunks.push(buf);
      }
      let bytes = Buffer.concat(chunks);
      if (bytes.length === 0) throw new Error('图标内容为空');
      if (mime === 'image/svg+xml' && !bytes.toString('utf8').includes('<svg')) throw new Error('SVG 图标内容无效');
      if (mime !== 'image/svg+xml' && mime.startsWith('image/') && mime !== 'image/x-icon' && mime !== 'image/vnd.microsoft.icon') {
        // 简单魔数校验，避免把 HTML 当图片缓存
        const head = bytes.subarray(0, 16).toString('ascii');
        if (/<\s*(html|!doctype|head|body)\b/i.test(head)) throw new Error('返回内容不是图片');
      }
      return { bytes, mime };
    } finally {
      clearTimeout(timer);
    }
  }

  async function getLogo({ type = 'other', url = '' } = {}, { forceRefresh = false } = {}) {
    const parsed = validateUrl(url);
    if (parsed.kind === 'builtin') {
      // 未传远端 iconUrl 时优先返回仓库内置的官方 Logo（离线可读、无跨域与网络延迟）
      const name = builtinLogoName(type);
      if (builtinDir && name) {
        const p = join(builtinDir, `${name}.png`);
        if (existsSync(p)) {
          const bytes = readFileSync(p);
          return { dataUrl: `data:image/png;base64,${bytes.toString('base64')}`, cached: true, builtin: true };
        }
      }
      return { dataUrl: '', cached: false, builtin: true };
    }
    const base = join(dir, keyFor(type, url));
    const cached = entryToDataUrl(base);
    const fresh = cached && Date.now() - (cached.cachedAt || 0) < ttlMs;
    if (cached && fresh && !forceRefresh) return cached;

    try {
      if (parsed.kind === 'data') {
        const match = parsed.url.match(/^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i);
        if (!match || !ALLOWED_MIME.has(match[1].toLowerCase())) throw new Error('无效的 data:image 图标');
        const bytes = Buffer.from(match[2], 'base64');
        if (!bytes.length || bytes.length > MAX_BYTES) throw new Error('图标大小超出限制');
        const mime = match[1].toLowerCase();
        if (mime === 'image/svg+xml' && !bytes.toString('utf8').includes('<svg')) throw new Error('SVG 图标无效');
        writeCache(base, bytes, mime, parsed.url);
        return { ...entryToDataUrl(base), cached: true };
      }
      if (typeof fetchImpl !== 'function') throw new Error('当前环境不支持网络下载');
      const { bytes, mime } = await fetchRemote(parsed.url, fetchImpl);
      writeCache(base, bytes, mime, parsed.url);
      return { ...entryToDataUrl(base), cached: true };
    } catch (error) {
      if (cached) return { ...cached, stale: true };
      throw error instanceof Error ? error : new Error('图标缓存失败');
    }
  }

  function cachedPathFor(type, url) {
    const base = join(dir, keyFor(type, url));
    const meta = readMeta(base);
    if (!meta) return null;
    const p = `${base}${meta.ext}`;
    return existsSync(p) ? p : null;
  }

  return { getLogo, cachedPathFor, directory: () => { ensureDir(); return dir; } };
}
