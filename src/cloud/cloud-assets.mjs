import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDataImageUrl, sniffRasterMime, extForMime } from '../image-safety.mjs';
import { redactSecrets } from './redact.mjs';

/**
 * 会话图片与本地产物云端上传准备：
 * - 把本地 data:image / 本机图片路径上传为服务端 cloud_blobs，正文与 meta.images 改写为 `cloud-blob:<sha256>`；
 * - 把正文 Markdown 中引用的本地产物文件（.md 文档、代码、表格、PDF 等）读取并脱敏后上传，登记 cloud_artifacts 索引；
 * - 严格过滤隐藏文件/目录、敏感凭据命名、符号链接越界外的非普通文件与超大文件；代码围栏内的链接不替换；
 * - 全程预算受控（默认单次运行最多上传 32MB 新 blob），未传完资产标 assetDone=false 留给下一轮补齐。
 */

// v3：放行 dataDir/mobile-uploads 等 Hub 托管目录内的附件（此前 .compere 隐藏段导致手机上传图片无法上云），
// 升级版本号强制全量快照一次，把历史消息里漏传的图片补齐。
export const CLOUD_ASSET_VERSION = 3;
export const MAX_ASSET_FILE_BYTES = 8 * 1024 * 1024; // 单文件 8MB（低于服务端 12MB 路由上限）
export const DEFAULT_ASSET_BUDGET_BYTES = 32 * 1024 * 1024; // 单轮全机新增上传字节预算
export const MAX_SESSION_ARTIFACTS = 80;

const sha256Hex = buf => createHash('sha256').update(buf).digest('hex');
const RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const EXT_INFO = {
  md: { kind: 'markdown', mime: 'text/markdown' },
  markdown: { kind: 'markdown', mime: 'text/markdown' },
  txt: { kind: 'doc', mime: 'text/plain' },
  log: { kind: 'doc', mime: 'text/plain' },
  csv: { kind: 'doc', mime: 'text/csv' },
  tsv: { kind: 'doc', mime: 'text/tab-separated-values' },
  html: { kind: 'doc', mime: 'text/html' },
  htm: { kind: 'doc', mime: 'text/html' },
  pdf: { kind: 'doc', mime: 'application/pdf', binary: true },
  json: { kind: 'code', mime: 'application/json' },
  jsonc: { kind: 'code', mime: 'application/json' },
  yaml: { kind: 'code', mime: 'text/yaml' },
  yml: { kind: 'code', mime: 'text/yaml' },
  xml: { kind: 'code', mime: 'application/xml' },
  toml: { kind: 'code', mime: 'text/plain' },
  ini: { kind: 'code', mime: 'text/plain' },
  py: { kind: 'code', mime: 'text/x-python' },
  js: { kind: 'code', mime: 'text/javascript' },
  mjs: { kind: 'code', mime: 'text/javascript' },
  cjs: { kind: 'code', mime: 'text/javascript' },
  ts: { kind: 'code', mime: 'text/javascript' },
  tsx: { kind: 'code', mime: 'text/javascript' },
  jsx: { kind: 'code', mime: 'text/javascript' },
  kt: { kind: 'code', mime: 'text/plain' },
  java: { kind: 'code', mime: 'text/x-java-source' },
  go: { kind: 'code', mime: 'text/plain' },
  rs: { kind: 'code', mime: 'text/plain' },
  sh: { kind: 'code', mime: 'text/x-sh' },
  css: { kind: 'code', mime: 'text/css' },
  sql: { kind: 'code', mime: 'application/sql' },
  patch: { kind: 'code', mime: 'text/x-diff' },
  diff: { kind: 'code', mime: 'text/x-diff' },
  zip: { kind: 'other', mime: 'application/zip', binary: true },
};
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);

function extOf(name) {
  const m = /\.([a-z0-9]{1,8})$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

export function cleanAssetName(raw, fallback = '附件') {
  let name = String(raw || '').trim().replace(/[\\/\u0000-\u001f<>:"|?*]/g, '_').slice(0, 180);
  if (!name || name === '.' || name === '..') name = fallback;
  return name;
}

/** 把正文按代码围栏切开，非代码段合并，保证代码块里的 Markdown 示例不被替换 */
export function splitOutsideFences(text) {
  const lines = String(text || '').split(/(?<=\n)/);
  const segs = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  const push = (part, code) => {
    if (!part) return;
    if (segs.length && segs[segs.length - 1].code === code) segs[segs.length - 1].text += part;
    else segs.push({ text: part, code });
  };
  for (const line of lines) {
    const m = line.replace(/\r?\n$/, '').match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/);
    if (!inFence && m) {
      inFence = true; fenceChar = m[1][0]; fenceLen = m[1].length;
      push(line, true);
    } else if (inFence && m && m[1][0] === fenceChar && m[1].length >= fenceLen && !m[2].trim()) {
      inFence = false;
      push(line, true);
    } else {
      push(line, inFence);
    }
  }
  return segs;
}

function parseDest(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('<')) {
    const end = s.indexOf('>');
    return end > 1 ? s.slice(1, end).trim() : '';
  }
  return s.split(/\s+/)[0];
}

function isLocalPathRef(raw) {
  const s = String(raw || '').trim();
  if (!s || /^(?:https?:|mailto:|tel:|javascript:|data:|#|cloud-blob:)/i.test(s)) return false;
  return true;
}

function decodeLocalPath(raw) {
  let value = String(raw || '').trim();
  if (value.startsWith('file://')) {
    try { value = fileURLToPath(value); } catch { return ''; }
  } else {
    if (value.startsWith('~/')) value = homedir() + value.slice(1);
    try { value = decodeURIComponent(value); } catch {}
  }
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  return value.trim();
}

function isInsidePath(child, parent) {
  if (!child || !parent) return false;
  const c = resolve(child);
  const p = resolve(parent);
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}
function realRoot(root) { try { return realpathSync(root); } catch { return resolve(root); } }

/**
 * 安全解析并读取本地普通文件；默认拒绝隐藏目录/文件、凭据命名与超限文件。
 * allowedRoots 为 Hub 托管目录（如 <dataDir>/mobile-uploads）时，其内部文件可豁免“隐藏段”拦截
 * （.compere 本身是隐藏目录，但手机上传的附件就落在 .compere/mobile-uploads 下）；
 * 凭据命名、node_modules/.git 与大小/魔数校验仍然保留。
 */
export function readSafeLocalFile(rawPath, cwd, { maxBytes = MAX_ASSET_FILE_BYTES, allowedRoots = [] } = {}) {
  const decoded = decodeLocalPath(rawPath);
  if (!decoded || decoded.includes('\0') || decoded.length > 1024) return null;
  const abs = isAbsolute(decoded) ? decoded : (cwd ? resolve(cwd, decoded) : null);
  if (!abs) return null;
  let real, st;
  try { real = realpathSync(abs); st = statSync(real); } catch { return null; }
  if (!st.isFile() || st.size < 8 || st.size > maxBytes) return null;

  const managedAllowed = Array.isArray(allowedRoots) && allowedRoots.length > 0 &&
    allowedRoots.some(root => root && isInsidePath(real, realRoot(root)));

  // 隐藏目录或隐藏文件默认不传（覆盖 .ssh/.env/.git/.codex 等）；Hub 托管上传目录豁免
  const home = homedir();
  const checkRel = real.startsWith(home + '/') ? real.slice(home.length + 1) : real.slice(1);
  const parts = checkRel.split(/[\\/]+/).filter(Boolean);
  if (parts.some(seg => seg.startsWith('.')) && !managedAllowed) return null;
  const base = basename(real);
  if (/secret|password|credential|token\.json$|^id_(?:rsa|ed25519)|\.pem$|\.key$/i.test(base)) return null;
  if (real.includes('/node_modules/') || real.includes('/.git/')) return null;
  return { path: real, name: base, size: st.size };
}

function decodeDataImage(src) {
  const parsed = parseDataImageUrl(src);
  if (!parsed || !RASTER_MIMES.has(parsed.mime)) return null; // SVG 不同步到网页 <img>
  const b64 = parsed.dataUrl.slice(parsed.dataUrl.indexOf(',') + 1);
  const buffer = Buffer.from(b64, 'base64');
  if (sniffRasterMime(buffer) !== parsed.mime) return null;
  return { buffer, mime: parsed.mime };
}

const LINK_RE = /(!?)\[([^\]\n]{0,300})\]\(([^)\n]+)\)/g;

function extractFromBody(body, cwd, sink, allowedRoots = []) {
  for (const seg of splitOutsideFences(body)) {
    if (seg.code) continue;
    let m;
    LINK_RE.lastIndex = 0;
    while ((m = LINK_RE.exec(seg.text)) !== null) {
      const isBang = m[1] === '!';
      const label = m[2] || '';
      const dest = parseDest(m[3]);
      if (!dest || !isLocalPathRef(dest)) continue;
      if (dest.startsWith('data:image/')) {
        const img = decodeDataImage(dest);
        if (img) sink.push({ type: 'body-image', dest, label, buffer: img.buffer, mime: img.mime, name: cleanAssetName(label, `图片.${img.mime.split('/')[1]}`) });
        continue;
      }
      const cleanDestForExt = dest.split(/[?#]/)[0];
      const ext = extOf(cleanDestForExt);
      if (IMAGE_EXTS.has(ext)) {
        const local = readSafeLocalFile(dest, cwd, { allowedRoots });
        if (!local) continue;
        let buf;
        try { buf = readFileSync(local.path); } catch { continue; }
        const sniffed = sniffRasterMime(buf);
        if (!sniffed || !RASTER_MIMES.has(sniffed)) continue;
        sink.push({ type: 'body-image', dest, label, buffer: buf, mime: sniffed, name: cleanAssetName(local.name, label || '图片') });
      } else if (!isBang && EXT_INFO[ext]) {
        const local = readSafeLocalFile(dest, cwd, { allowedRoots });
        if (!local) continue;
        sink.push({ type: 'body-file', dest, label, ext, info: EXT_INFO[ext], path: local.path, name: cleanAssetName(local.name, label || ext) });
      }
    }
  }
}

/**
 * 提取并上传一个会话的所有候选资产，返回消息重写映射与会话产物索引。
 */
export async function prepareSessionCloudAssets({
  detail,
  cwd = '',
  dataDir = '',
  allowedRoots = null,
  redactEnabled = true,
  uploadBlob,
  budget = { usedBytes: 0, maxBytes: DEFAULT_ASSET_BUDGET_BYTES, quotaFull: false },
  shaCache = new Map(), // 单次运行内 sha -> Promise<ok:boolean>，避免重复上传同一图片/文件
  maxArtifacts = MAX_SESSION_ARTIFACTS,
} = {}) {
  const bodyBySeq = new Map(); // seq -> 重写后 body
  const metaBySeq = new Map(); // seq -> 重写后 meta 对象
  const artifactsMap = new Map(); // sha256 -> artifact
  if (!detail || typeof uploadBlob !== 'function') return { bodyBySeq, metaBySeq, artifacts: [], complete: true };

  const rawMsgs = Array.isArray(detail.messages) ? detail.messages : [];
  const effectiveCwd = cwd || detail?.session?.cwd || '';
  // Hub 托管目录（手机/桌面上传附件）默认豁免隐藏段拦截；显式传入 allowedRoots 时以其为准
  const managedRoots = Array.isArray(allowedRoots) && allowedRoots.length
    ? allowedRoots
    : (dataDir ? [join(dataDir, 'mobile-uploads'), join(dataDir, 'images')] : []);
  let complete = true;

  const doUpload = async (sha, buffer, mime) => {
    if (shaCache.has(sha)) return shaCache.get(sha);
    const p = (async () => {
      if (budget.quotaFull || budget.usedBytes + buffer.length > budget.maxBytes) return false;
      try {
        await uploadBlob(sha, buffer, mime);
        budget.usedBytes += buffer.length;
        return true;
      } catch (err) {
        if (Number(err?.status) === 507) budget.quotaFull = true;
        return false;
      }
    })();
    shaCache.set(sha, p);
    return p;
  };

  // 按消息时间从新到旧处理，预算有限时优先保住最新产物
  const ordered = [...rawMsgs].sort((a, b) => (Number(b.seq) || 0) - (Number(a.seq) || 0));
  for (const m of ordered) {
    const seq = Number(m.seq) || 0;
    if (!['user', 'assistant'].includes(m.role) || m.kind === 'progress') continue;

    // 1) meta.images 中的 data:image 或本地图片路径
    let metaObj = null;
    if (m.meta && typeof m.meta === 'object') metaObj = m.meta;
    else if (typeof m.meta === 'string' && m.meta) { try { metaObj = JSON.parse(m.meta); } catch {} }
    if (metaObj && Array.isArray(metaObj.images) && metaObj.images.length) {
      const nextImages = [];
      let metaChanged = false;
      for (const im of metaObj.images) {
        const src = String(im?.src || '');
        if (/^cloud-blob:[a-f0-9]{64}$/.test(src) || /^https:\/\//i.test(src)) { nextImages.push(im); continue; }
        let cand = null;
        if (src.startsWith('data:image/')) {
          const decoded = decodeDataImage(src);
          if (decoded) {
            const ext = decoded.mime === 'image/jpeg' ? 'jpg' : decoded.mime.split('/')[1];
            cand = { buffer: decoded.buffer, mime: decoded.mime, name: cleanAssetName(im?.name, `图片-${seq}.${ext}`) };
          }
        } else if (isLocalPathRef(src)) {
          const local = readSafeLocalFile(src, effectiveCwd, { allowedRoots: managedRoots });
          if (local) {
            try {
              const buf = readFileSync(local.path);
              const mime = sniffRasterMime(buf);
              if (mime && RASTER_MIMES.has(mime)) cand = { buffer: buf, mime, name: cleanAssetName(im?.name || local.name, `图片.${mime.split('/')[1]}`) };
            } catch {}
          }
        }
        if (cand) {
          const sha = sha256Hex(cand.buffer);
          const ok = await doUpload(sha, cand.buffer, cand.mime);
          if (ok) {
            const ref = `cloud-blob:${sha}`;
            nextImages.push({ src: ref, name: cand.name, mime: cand.mime });
            metaChanged = true;
            if (!artifactsMap.has(sha)) {
              artifactsMap.set(sha, { seq, name: cand.name, sha256: sha, size: cand.buffer.length, mime: cand.mime, kind: 'image' });
            }
            continue;
          } else complete = false;
        }
        nextImages.push(im); // 未传成功的保留原 meta，由 cleanMetaForSync 按白名单过滤
      }
      if (metaChanged) metaBySeq.set(seq, { ...metaObj, images: nextImages });
    }

    // 2) 正文中的本地 Markdown 图片与本地文件链接
    const body = String(m.body ?? m.text ?? '');
    const candidates = [];
    extractFromBody(body, effectiveCwd, candidates, managedRoots);
    const destMap = new Map();
    const uniqueBySha = new Map(); // dest -> { sha, kind, name }
    for (const cand of candidates) {
      let buffer, mime, name, kind;
      if (cand.type === 'body-image') {
        buffer = cand.buffer; mime = cand.mime;
        name = cand.name || `图片.${mime.split('/')[1]}`;
        if (!extOf(name)) name += mime === 'image/jpeg' ? '.jpg' : '.' + mime.split('/')[1];
        kind = 'image';
      } else {
        try { buffer = readFileSync(cand.path); } catch { complete = false; continue; }
        const isText = !cand.info.binary;
        const text = isText ? (redactEnabled ? redactSecrets(buffer.toString('utf8')) : buffer.toString('utf8')) : '';
        buffer = isText ? Buffer.from(text, 'utf8') : buffer;
        mime = cand.info.mime;
        name = cleanAssetName(cand.name, basename(cand.path));
        kind = cand.info.kind;
      }
      const sha = sha256Hex(buffer);
      const ok = await doUpload(sha, buffer, mime);
      if (!ok) { complete = false; continue; }
      if (uniqueBySha.has(cand.dest)) continue;
      uniqueBySha.set(cand.dest, { sha, kind, name });
      destMap.set(cand.dest, `cloud-blob:${sha}`);
      if (!artifactsMap.has(sha)) {
        artifactsMap.set(sha, { seq, name, sha256: sha, size: buffer.length, mime, kind });
      }
      if (artifactsMap.size >= maxArtifacts) break;
    }
    if (destMap.size) {
      const curBody = bodyBySeq.get(seq) ?? body;
      const segs = splitOutsideFences(curBody);
      const nextBody = segs.map(seg => {
        if (seg.code) return seg.text;
        return seg.text.replace(LINK_RE, (full, bang, label, rawDest) => {
          const d = parseDest(rawDest);
          if (!destMap.has(d)) return full;
          return `${bang}[${label}](${destMap.get(d)})`;
        });
      }).join('');
      bodyBySeq.set(seq, nextBody);
    }
    if (artifactsMap.size >= maxArtifacts) { complete = false; break; }
  }

  return {
    bodyBySeq,
    metaBySeq,
    artifacts: [...artifactsMap.values()].slice(0, maxArtifacts),
    complete,
  };
}

export function assetKindLabel(kind) {
  return ({ image: '图片', markdown: '文档', doc: '文档', code: '代码', other: '文件' })[kind] || '文件';
}

export { extForMime };
