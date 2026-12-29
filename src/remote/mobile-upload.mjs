import { closeSync, existsSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { basename, extname, join, sep } from 'node:path';

const UPLOAD_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;

/** 单个移动端附件大小上限：照片 / 短视频 / 文档统一 100MB（分片上传，服务端只落盘并把路径交给智能体，不整文件读入内存） */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

function fault(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/** 清洗文件名：去掉目录部分与控制字符，限制长度并保留扩展名 */
export function sanitizeUploadName(raw) {
  let name = basename(String(raw || '').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"|?*]/g, '').trim();
  if (!name || name === '.' || name === '..') name = 'attachment.bin';
  if (Buffer.byteLength(name, 'utf8') > 160) {
    const ext = extname(name).slice(0, 16);
    const base = name.slice(0, Math.max(1, name.length - ext.length));
    name = Buffer.from(base, 'utf8').toString('utf8').slice(0, 90) + ext;
    // 兜底防止截断产生非法字符
    name = name.replace(/\uFFFD/g, '_');
  }
  return name;
}

export function isImageAttachment(item) {
  return String(item?.mime || '').toLowerCase().startsWith('image/') || IMAGE_EXT_RE.test(String(item?.name || item?.path || ''));
}

/**
 * 校验附件路径必须位于桌面端 mobile-uploads 根目录内（防伪造任意本机路径读取敏感文件）。
 */
export function resolveVerifiedAttachments(attachments, rootDir) {
  if (!Array.isArray(attachments) || attachments.length === 0) return [];
  if (!rootDir) throw fault(500, '移动端上传目录未初始化');
  mkdirSync(rootDir, { recursive: true });
  const realRoot = realpathSync(rootDir);
  const list = attachments.slice(0, 9);
  return list.map(raw => {
    const p = String(raw?.path || '');
    if (!p || p.length > 1024) throw fault(400, '附件路径无效');
    let real;
    try { real = realpathSync(p); } catch { throw fault(404, `附件文件不存在，请重新上传：${sanitizeUploadName(raw?.name)}`); }
    if (real !== realRoot && !real.startsWith(realRoot + sep)) {
      throw fault(403, '附件路径不在允许的上传目录内，请重新上传文件');
    }
    const st = statSync(real);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_ATTACHMENT_BYTES) {
      throw fault(400, `附件大小不合法（需为 1B ~ ${Math.floor(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB 的文件）`);
    }
    return {
      name: sanitizeUploadName(raw?.name || basename(real)),
      path: real,
      size: st.size,
      mime: String(raw?.mime || '').slice(0, 100),
    };
  });
}

/**
 * 基于 WebSocket RPC 的分块文件上传管理器（兼容局域网直连与公网中继隧道，无需修改 Nginx 上传限制）。
 * 客户端按 offset 从 0 开始串行上传 base64 分块（建议单块原始 512KB），支持重复块幂等与断点偏移查询。
 */
export function createMobileUploadManager({
  rootDir,
  maxFileBytes = MAX_ATTACHMENT_BYTES,
  maxChunkBytes = 1024 * 1024,
  ttlMs = 30 * 60 * 1000,
  now = () => Date.now(),
}) {
  const records = new Map(); // key = `${deviceKey}:${uploadId}`
  const touchedAt = new Map(); // dir -> last cleanup check

  function deviceKeyFrom(meta) {
    const raw = String(meta?.mobileDeviceId || meta?.sessionId || 'default').replace(/[^A-Za-z0-9_-]/g, '');
    return raw.slice(0, 64) || 'default';
  }

  function cleanupStaleDeviceDir(dir) {
    const last = touchedAt.get(dir) || 0;
    if (now() - last < 5 * 60 * 1000) return;
    touchedAt.set(dir, now());
    try {
      for (const fname of readdirSync(dir)) {
        if (!fname.endsWith('.part')) continue;
        const p = join(dir, fname);
        try {
          if (now() - statSync(p).mtimeMs > ttlMs) rmSync(p, { force: true });
        } catch {}
      }
    } catch {}
  }

  function pruneMemory() {
    for (const [k, rec] of records) {
      if (now() - rec.updatedAt > ttlMs) {
        records.delete(k);
        try { if (existsSync(rec.tmpPath)) rmSync(rec.tmpPath, { force: true }); } catch {}
      }
    }
  }

  function handleChunk(args = {}, meta = {}) {
    pruneMemory();
    const uploadId = String(args.uploadId || '');
    if (!UPLOAD_ID_RE.test(uploadId)) throw fault(400, 'uploadId 格式不合法');
    const size = Number(args.size);
    if (!Number.isInteger(size) || size <= 0 || size > maxFileBytes) {
      throw fault(413, `单个附件大小需在 1B ~ ${Math.floor(maxFileBytes / 1024 / 1024)}MB 之间`);
    }
    const offset = Number(args.offset);
    if (!Number.isInteger(offset) || offset < 0 || offset > size) throw fault(400, '分片偏移 offset 不合法');
    const dataBase64 = String(args.dataBase64 || '');
    if (!dataBase64 || dataBase64.length > Math.ceil(maxChunkBytes * 1.4)) throw fault(413, '单个分片数据过大');
    let buf;
    try { buf = Buffer.from(dataBase64, 'base64'); } catch { throw fault(400, '分片 base64 解码失败'); }
    if (!buf.length || buf.length > maxChunkBytes) throw fault(400, `分片字节数不合法（最大 ${maxChunkBytes} 字节）`);
    if (offset + buf.length > size) throw fault(400, '分片写入后超过声明的文件总大小');

    const deviceKey = deviceKeyFrom(meta);
    const key = `${deviceKey}:${uploadId}`;
    let rec = records.get(key);
    if (!rec) {
      // 若同名已完成分片不存在 rec（例如服务重启后），拒绝未从 0 开始的上传
      if (offset !== 0) throw fault(409, `上传会话已失效，请从头重新上传`, { });
      const dir = join(rootDir, deviceKey);
      mkdirSync(dir, { recursive: true });
      cleanupStaleDeviceDir(dir);
      const name = sanitizeUploadName(args.name);
      const tmpPath = join(dir, `${uploadId}.part`);
      if (existsSync(tmpPath)) rmSync(tmpPath, { force: true });
      rec = { key, dir, tmpPath, name, mime: String(args.mime || '').slice(0, 100), size, received: 0, updatedAt: now(), done: false };
      records.set(key, rec);
    }

    if (rec.size !== size) throw fault(409, '上传总大小与首次声明不一致');
    rec.updatedAt = now();

    if (rec.done) {
      return { uploadId, name: rec.name, path: rec.finalPath, size: rec.size, mime: rec.mime, received: rec.size, done: true };
    }

    // 重复分片幂等忽略；跳块拒绝
    if (offset + buf.length <= rec.received) {
      return { uploadId, name: rec.name, received: rec.received, done: false };
    }
    if (offset !== rec.received) {
      throw fault(409, `分片偏移不连续（期望 offset=${rec.received}，收到 ${offset}）`);
    }

    let fd;
    try {
      fd = openSync(rec.tmpPath, existsSync(rec.tmpPath) ? 'r+' : 'w+');
      writeSync(fd, buf, 0, buf.length, offset);
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
    rec.received = offset + buf.length;

    if (rec.received === rec.size) {
      const st = statSync(rec.tmpPath);
      if (st.size !== rec.size) throw fault(500, `落盘大小校验失败（${st.size} != ${rec.size}）`);
      const ext = extname(rec.name);
      const base = ext ? rec.name.slice(0, -ext.length) : rec.name;
      const uniqueName = `${base}-${uploadId.slice(0, 6)}${ext}`;
      rec.finalPath = join(rec.dir, uniqueName);
      renameSync(rec.tmpPath, rec.finalPath);
      rec.done = true;
      return { uploadId, name: rec.name, path: rec.finalPath, size: rec.size, mime: rec.mime, received: rec.size, done: true };
    }

    return { uploadId, name: rec.name, received: rec.received, done: false };
  }

  return { rootDir, handleChunk, maxFileBytes };
}
