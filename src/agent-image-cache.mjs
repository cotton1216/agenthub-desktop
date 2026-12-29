import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDataImageUrl, parseSvgImage, sniffRasterMime } from './image-safety.mjs';
import { Fault } from './store.mjs';

const MAX_LOCAL_BYTES = 20 * 1024 * 1024;
const MAX_REMOTE_BYTES = 12 * 1024 * 1024;
const MEM_CACHE_LIMIT = 64;

function isLoopbackHost(hostRaw) {
  const host = String(hostRaw || '').replace(/^\[|\]$/g, '').toLowerCase();
  return host === 'localhost' || host === '::1' || (isIP(host) === 4 && host.startsWith('127.'));
}

function assertHttpUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Fault(400, '图片地址不是合法 URL'); }
  if (u.protocol === 'https:') return u.href;
  if (u.protocol === 'http:' && isLoopbackHost(u.hostname)) return u.href;
  throw new Fault(400, '远程图片仅支持 HTTPS（HTTP 仅限本机回环地址）');
}

function cleanLocalPath(raw) {
  let value = String(raw || '').trim();
  if (value.startsWith('file://')) {
    try { value = fileURLToPath(value); } catch { throw new Fault(400, '本地图片 file:// 地址无效'); }
  }
  if (value === '~' || value.startsWith('~/')) value = value === '~' ? homedir() : join(homedir(), value.slice(2));
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  try { value = decodeURIComponent(value); } catch {}
  if (!value || value.includes('\0') || value.length > 1024) throw new Fault(400, '本地图片路径无效');
  return value;
}

/**
 * 会话图片安全读取与缓存：本地文件校验真实路径/大小/图片魔数，远程图片走白名单协议拉取并落盘缓存。
 * 对外一律返回 data:image/...;base64 URL，前端 CSP 保持 img-src data: 不放宽。
 */
export function createAgentImageCache({ dataDir, resolveSessionCwd, fetchImpl = globalThis.fetch, timeoutMs = 10_000 } = {}) {
  const diskDir = join(dataDir, 'images');
  const mem = new Map();
  const inflight = new Map();
  let ensured = false;

  function ensureDiskDir() {
    if (ensured) return;
    mkdirSync(diskDir, { recursive: true, mode: 0o700 });
    ensured = true;
  }

  function memGet(key) {
    if (!mem.has(key)) return null;
    const val = mem.get(key);
    mem.delete(key);
    mem.set(key, val);
    return val;
  }

  function memSet(key, value) {
    if (mem.size >= MEM_CACHE_LIMIT) mem.delete(mem.keys().next().value);
    mem.set(key, value);
  }

  function keyOf(input) {
    return createHash('sha256').update(String(input || '')).digest('hex');
  }

  function isInsidePath(child, parent) {
    if (!child || !parent) return false;
    const c = resolve(child);
    const p = resolve(parent);
    return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
  }
  function realRoot(root) { try { return realpathSync(root); } catch { return resolve(root); } }
  // 手机/远程 RPC 属于不完全可信入口：只允许读取 Hub 托管上传目录、图片缓存目录与当前会话工作目录内的图片，
  // 避免已配对设备借 mwAgentSessionImage 读取任意本机文件（内容仍需通过图片魔数校验）。
  function remoteAllowedRoots(sessionId) {
    const roots = [join(dataDir, 'mobile-uploads'), join(dataDir, 'images')];
    if (typeof resolveSessionCwd === 'function' && sessionId) {
      const cwd = resolveSessionCwd(sessionId);
      if (cwd) roots.push(cwd);
    }
    return roots;
  }

  function loadLocal(src, sessionId, { remote = false } = {}) {
    const clean = cleanLocalPath(src);
    const baseDir = (typeof resolveSessionCwd === 'function' && sessionId ? resolveSessionCwd(sessionId) : null) || dataDir || homedir();
    const abs = isAbsolute(clean) ? clean : resolve(baseDir, clean);
    let real;
    try { real = realpathSync(abs); } catch { throw new Fault(404, '本地图片文件不存在或临时文件已被系统清理'); }
    let st;
    try { st = statSync(real); } catch { throw new Fault(404, '本地图片文件无法读取'); }
    if (!st.isFile()) throw new Fault(400, '目标路径不是图片文件');
    if (remote) {
      const allowed = remoteAllowedRoots(sessionId).some(root => isInsidePath(real, realRoot(root)));
      if (!allowed) throw new Fault(403, '远程取图仅允许访问移动端上传目录、图片缓存或当前会话目录内的图片');
    }
    if (st.size < 8) throw new Fault(400, '图片文件为空');
    if (st.size > MAX_LOCAL_BYTES) throw new Fault(413, '本地图片超过 20MB 预览上限');
    const cacheKey = `local|${real}|${st.size}|${Math.trunc(st.mtimeMs)}`;
    const cached = memGet(cacheKey);
    if (cached) return cached;
    const bytes = readFileSync(real);
    const mime = sniffRasterMime(bytes);
    let result;
    if (mime) result = { dataUrl: `data:${mime};base64,${bytes.toString('base64')}`, mime };
    else result = parseSvgImage(bytes.toString('utf8'));
    if (!result) throw new Fault(400, '文件内容不是支持的图片格式（PNG/JPEG/WebP/GIF/SVG）');
    memSet(cacheKey, result);
    return result;
  }

  async function fetchRemoteOnce(url) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
    if (res.status >= 300 && res.status < 400 && res.headers?.get('location')) {
      return { redirect: new URL(res.headers.get('location'), url).href };
    }
    if (!res.ok) throw new Fault(502, `远程图片下载失败（HTTP ${res.status}）`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 8) throw new Fault(502, '远程图片内容为空');
    if (buf.length > MAX_REMOTE_BYTES) throw new Fault(413, '远程图片超过 12MB 预览上限');
    const mime = sniffRasterMime(buf);
    if (mime) return { dataUrl: `data:${mime};base64,${buf.toString('base64')}`, mime };
    const svg = parseSvgImage(buf.toString('utf8'));
    if (!svg) throw new Fault(400, '远程地址返回的内容不是支持的图片格式');
    return svg;
  }

  async function loadRemote(src) {
    let url = assertHttpUrl(src);
    const cacheKey = `remote|${url}`;
    const cached = memGet(cacheKey);
    if (cached) return cached;
    ensureDiskDir();
    const base = join(diskDir, keyOf(url));
    const metaPath = `${base}.json`;
    if (existsSync(metaPath)) {
      try {
        const saved = JSON.parse(readFileSync(metaPath, 'utf8'));
        const parsed = parseDataImageUrl(saved.dataUrl);
        if (parsed) { memSet(cacheKey, { dataUrl: parsed.dataUrl, mime: parsed.mime }); return { dataUrl: parsed.dataUrl, mime: parsed.mime }; }
      } catch {}
    }
    for (let hop = 0; hop < 4; hop++) {
      const out = await fetchRemoteOnce(url);
      if (out.redirect) { url = assertHttpUrl(out.redirect); continue; }
      const result = { dataUrl: out.dataUrl, mime: out.mime };
      const dataUrl = out.dataUrl;
      memSet(cacheKey, result);
      try {
        const tmp = `${metaPath}.${process.pid}.tmp`;
        writeFileSync(tmp, JSON.stringify({ dataUrl, mime: out.mime }), { mode: 0o600 });
        renameSync(tmp, metaPath);
      } catch {}
      return result;
    }
    throw new Fault(502, '远程图片重定向次数过多');
  }

  function load({ src, sessionId } = {}, opts = {}) {
    const remote = opts.remote === true;
    const raw = typeof src === 'string' ? src.trim() : '';
    if (!raw) return Promise.reject(new Fault(400, '图片地址为空'));
    if (raw.startsWith('data:')) {
      const parsed = parseDataImageUrl(raw);
      if (!parsed) return Promise.reject(new Fault(400, '图片 data URL 格式或内容不合法'));
      return Promise.resolve({ dataUrl: parsed.dataUrl, mime: parsed.mime });
    }
    // 远程入口不代理在线 URL，避免配对设备借 Hub 发起内网/外网图片拉取（SSRF 面）；在线图由客户端自行加载
    if (remote && /^https?:\/\//i.test(raw)) {
      return Promise.reject(new Fault(403, '远程取图不支持在线 URL，仅可读取本机图片'));
    }
    const promiseKey = `${remote ? 'r' : 'l'}|${sessionId || ''}|${raw}`;
    if (inflight.has(promiseKey)) return inflight.get(promiseKey);
    const task = (async () => raw.startsWith('http://') || raw.startsWith('https://')
      ? loadRemote(raw)
      : loadLocal(raw, sessionId, { remote }))()
      .finally(() => inflight.delete(promiseKey));
    inflight.set(promiseKey, task);
    return task;
  }

  return { load };
}
