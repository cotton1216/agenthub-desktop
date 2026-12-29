/**
 * WorkBuddy 与如意（xianxingtong / dsh）桌面端本地会话只读采集器。
 * - 只读解析，绝不修改第三方客户端的任何文件或数据库（SQLite 一律 readOnly 打开）。
 * - WorkBuddy：元数据在 ~/.workbuddy/workbuddy.db 的 sessions 表，正文在 ~/.workbuddy/projects/<dir>/<id>.jsonl。
 * - 如意：正文与标题事件在 ~/.xianxingtong/sessions/<cwd>/session-xxx/session.v4.jsonl.zstd（多帧追加 zstd 压缩）。
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs';
import { defaultRuyiForkMapFile, loadKnownRuyiForkIds } from './ruyi-fork-map.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as nodeZlib from 'node:zlib';
import { isCodexNoiseText, redactSecrets } from './codex-sessions.mjs';
import { toolValueToText, withChatBlocks } from './mw/journal-blocks.mjs';
import { hubEnv } from './env-compat.mjs';

export const MAX_LOCAL_SESSIONS = 500;
export const MAX_LOCAL_MESSAGES = 2000;
export const MAX_LOCAL_BODY_CHARS = 20000;
export const MAX_LOCAL_FILE_BYTES = 20 * 1024 * 1024;
export const LARGE_LOCAL_TAIL_BYTES = 8 * 1024 * 1024;
const MAX_DECOMPRESSED_CHARS = 64 * 1024 * 1024;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

export function toEpochMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) return toEpochMs(num);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function cleanTitleText(raw, maxChars = 200) {
  if (typeof raw !== 'string') return '';
  const text = redactSecrets(raw).replace(/\s+/g, ' ').trim();
  if (!text || isCodexNoiseText(text)) return '';
  return text.length > maxChars ? text.slice(0, maxChars) + '…' : text;
}

function pushMessage(list, role, text, at, externalId = null, reasoning = '') {
  const stripped = role === 'user'
    ? String(text || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
    : String(text || '');
  const clean = redactSecrets(stripped).trim();
  if (!clean) return;
  if (role === 'user' && isCodexNoiseText(clean)) return;
  const body = clean.length > MAX_LOCAL_BODY_CHARS ? clean.slice(0, MAX_LOCAL_BODY_CHARS) + '\n…（内容过长，已截断）' : clean;
  const meta = withChatBlocks(null, { text: body, reasoning });
  list.push({ role, body, at: at || null, externalId: externalId ? String(externalId) : null, ...(meta ? { meta } : {}) });
}

function finishToolEvents(list) {
  return list.length > 400 ? list.slice(-400) : list;
}

function finishMessages(list) {
  return list.length > MAX_LOCAL_MESSAGES ? list.slice(-MAX_LOCAL_MESSAGES) : list;
}

function fallbackTitle(messages, fallback) {
  for (const m of messages) {
    if (m.role === 'user' && m.body) return cleanTitleText(m.body, 80);
  }
  return fallback;
}

function readFileTextWindow(filePath) {
  const st = statSync(filePath);
  if (st.size <= MAX_LOCAL_FILE_BYTES) return readFileSync(filePath, 'utf8');
  const fd = openSync(filePath, 'r');
  try {
    const length = Math.min(st.size, LARGE_LOCAL_TAIL_BYTES);
    const buf = Buffer.allocUnsafe(length);
    readSync(fd, buf, 0, length, st.size - length);
    const text = buf.toString('utf8');
    const nl = text.indexOf('\n');
    return nl >= 0 ? text.slice(nl + 1) : '';
  } finally {
    closeSync(fd);
  }
}

/* ------------------------------ WorkBuddy ------------------------------ */

export function workbuddyHomeDir(env = process.env, homeDir = homedir()) {
  return hubEnv('AGENTHUB_WORKBUDDY_HOME', env) || join(homeDir, '.workbuddy');
}

function indexWorkBuddyJsonlFiles(projectsDir) {
  const map = new Map();
  const addFile = full => {
    try {
      const st = statSync(full);
      if (!st.isFile()) return;
      const id = full.slice(full.lastIndexOf('/') + 1, -'.jsonl'.length);
      if (!id) return;
      const existing = map.get(id);
      if (!existing || st.mtimeMs >= existing.mtimeMs) map.set(id, { path: full, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
    } catch {}
  };
  let entries = [];
  try { entries = readdirSync(projectsDir, { withFileTypes: true }); } catch { return map; }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const p = join(projectsDir, entry.name);
    if (entry.isDirectory()) {
      try {
        for (const sub of readdirSync(p, { withFileTypes: true })) {
          if (sub.isFile() && sub.name.endsWith('.jsonl')) addFile(join(p, sub.name));
        }
      } catch {}
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      addFile(p);
    }
  }
  return map;
}

function workbuddyCacheKey(env, homeDir) {
  return workbuddyHomeDir(env, homeDir);
}

// externalId -> { path, mtimeMs } 索引缓存（仅作 openSession 快速定位；未命中会自动重扫）
const wbPathIndex = new Map();

export function scanWorkBuddySessions({ env = process.env, homeDir = homedir(), limit = MAX_LOCAL_SESSIONS } = {}) {
  const root = workbuddyHomeDir(env, homeDir);
  const dbFile = join(root, 'workbuddy.db');
  if (!existsSync(dbFile)) {
    wbPathIndex.delete(workbuddyCacheKey(env, homeDir));
    return { available: false, items: [], jsonlIndexed: 0 };
  }
  const files = indexWorkBuddyJsonlFiles(join(root, 'projects'));
  const dirCache = new Map();
  for (const [id, info] of files) dirCache.set(id, info);
  wbPathIndex.set(workbuddyCacheKey(env, homeDir), dirCache);

  const items = [];
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    try { db.exec('PRAGMA busy_timeout=1500'); } catch {}
    const rows = db.prepare(`
      SELECT id, title, custom_title, cwd, created_at, updated_at, last_activity_at, pin_order
      FROM sessions
      WHERE (deleted_at IS NULL OR deleted_at < 0)
      ORDER BY COALESCE(last_activity_at, updated_at, created_at) DESC
    `).all();
    const maxItems = Math.max(1, Number(limit) || MAX_LOCAL_SESSIONS);
    for (const row of rows) {
      const fileInfo = files.get(row.id);
      if (!fileInfo) continue; // 仅云端会话或无本地正文文件的会话不在本地正文同步范围内
      const updatedAt = Math.max(Number(row.last_activity_at || 0), Number(row.updated_at || 0), fileInfo.mtimeMs || 0);
      const title = cleanTitleText(row.custom_title) || cleanTitleText(row.title);
      items.push({
        externalId: String(row.id),
        title,
        cwd: typeof row.cwd === 'string' && row.cwd.trim() ? row.cwd.trim() : null,
        updatedAt: updatedAt || Date.now(),
        sourcePath: fileInfo.path,
        sourceMtime: fileInfo.mtimeMs,
        sourceSize: fileInfo.size,
        // 签名同时考虑正文文件 mtime/size 与 DB 标题/置顶变化
        signature: `wb:m${MAX_LOCAL_MESSAGES}:${fileInfo.mtimeMs}:${fileInfo.size}:${title}`,
        sourcePinned: Number(row.pin_order) > 0 ? 1 : 0,
      });
      if (items.length >= maxItems) break;
    }
  } finally {
    db.close();
  }
  return { available: true, items, jsonlIndexed: files.size };
}

export function findWorkBuddySessionFile(externalId, { env = process.env, homeDir = homedir() } = {}) {
  const key = workbuddyCacheKey(env, homeDir);
  let cache = wbPathIndex.get(key);
  const hit = cache?.get(externalId);
  if (hit && existsSync(hit.path)) return hit.path;
  const scanned = scanWorkBuddySessions({ env, homeDir });
  return wbPathIndex.get(key)?.get(externalId)?.path || (scanned.available ? null : null);
}

export function readWorkBuddySessionMessages(sourcePath) {
  const raw = readFileTextWindow(sourcePath);
  const messages = [];
  const toolEvents = [];
  let pendingReasoning = '';
  let latestAt = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const at = toEpochMs(row.timestamp);
    if (at) latestAt = Math.max(latestAt || 0, at);
    if (row?.type === 'reasoning') {
      const rText = toolValueToText(row.content || row.rawContent, 12000);
      if (rText) pendingReasoning = pendingReasoning ? pendingReasoning + '\n' + rText : rText;
      continue;
    }
    if (row?.type === 'function_call') {
      toolEvents.push({ at, type: 'tool-call', name: String(row.name || 'tool').slice(0, 120), input: toolValueToText(row.arguments, 2000), callId: row.callId ? String(row.callId) : null });
      continue;
    }
    if (row?.type === 'function_call_result') {
      const status = String(row.status || '').toLowerCase();
      toolEvents.push({ at, type: 'tool-result', name: row.name ? String(row.name).slice(0, 120) : null, output: toolValueToText(row.output ?? row.result, 4000), isError: ['error', 'failed', 'failure'].includes(status), callId: row.callId ? String(row.callId) : null });
      continue;
    }
    if (row?.type !== 'message' || (row.role !== 'user' && row.role !== 'assistant')) continue;
    const content = Array.isArray(row.content) ? row.content : [];
    const wanted = row.role === 'user' ? ['input_text', 'text'] : ['output_text', 'text'];
    const text = content
      .filter(b => b && typeof b === 'object' && wanted.includes(b.type) && typeof b.text === 'string')
      .map(b => b.text)
      .join('\n');
    const reasoning = row.role === 'assistant' ? pendingReasoning : '';
    if (row.role === 'assistant') pendingReasoning = '';
    pushMessage(messages, row.role, text, at, row.id, reasoning);
  }
  const kept = finishMessages(messages);
  return { messages: kept, toolEvents: finishToolEvents(toolEvents), title: fallbackTitle(kept, ''), updatedAt: latestAt };
}

/* ------------------------------ 如意（xianxingtong / dsh） ------------------------------ */

export function ruyiSessionDirs(env = process.env, homeDir = homedir()) {
  if (hubEnv('AGENTHUB_RUYI_SESSIONS_DIR', env)) return [hubEnv('AGENTHUB_RUYI_SESSIONS_DIR', env)];
  return [join(homeDir, '.xianxingtong', 'sessions'), join(homeDir, '.dsh', 'sessions')];
}

/**
 * 解压多帧追加写入的 zstd 流：按 zstd 魔数 28 B5 2F FD 切分独立帧逐帧解压后拼接。
 * 注意 zstd 魔数极小概率在压缩流内部出现，单帧失败时跳过该切片不影响后续正常帧。
 */
export function decompressZstdFrames(buffer, zlibImpl = nodeZlib) {
  if (typeof zlibImpl?.zstdDecompressSync !== 'function') {
    throw new Error('当前 Node 运行时不支持 zlib.zstdDecompressSync（需 Node ≥ 22.15）');
  }
  let positions = [];
  let idx = 0;
  while ((idx = buffer.indexOf(ZSTD_MAGIC, idx)) !== -1) {
    positions.push(idx);
    idx += ZSTD_MAGIC.length;
  }
  if (!positions.length) {
    return zlibImpl.zstdDecompressSync(buffer).toString('utf8');
  }
  let out = '';
  for (let i = 0; i < positions.length; i++) {
    if (out.length > MAX_DECOMPRESSED_CHARS) throw new Error('如意会话解压后内容过大，已中止读取');
    const start = positions[i];
    const end = i + 1 < positions.length ? positions[i + 1] : buffer.length;
    try {
      out += zlibImpl.zstdDecompressSync(buffer.subarray(start, end)).toString('utf8');
    } catch {
      // 忽略被误识别魔数的切片，后续帧继续解析
    }
  }
  return out;
}

// externalId -> { path, mtimeMs } 快速索引 + 文件级元数据缓存（mtimeMs+size 不变则跳过重解压）
const ruyiPathIndex = new Map();
const ruyiMetaCache = new Map();

function listRuyiSessionFiles(dirs) {
  const files = [];
  for (const dir of dirs) {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const cwdDir = join(dir, entry.name);
      let subs = [];
      try { subs = readdirSync(cwdDir, { withFileTypes: true }); } catch { continue; }
      for (const sub of subs) {
        if (!sub.isDirectory()) continue;
        const f = join(cwdDir, sub.name, 'session.v4.jsonl.zstd');
        try {
          if (existsSync(f)) {
            const st = statSync(f);
            if (st.size > 0) files.push({ path: f, mtimeMs: Math.floor(st.mtimeMs), size: st.size });
          }
        } catch {}
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs || b.path.localeCompare(a.path));
  return files;
}

function parseRuyiV4Text(text) {
  const messages = [];
  const toolEvents = [];
  let header = null;
  let title = '';
  let latestAt = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch { continue; }
    const at = toEpochMs(row.time);
    if (at) latestAt = Math.max(latestAt || 0, at);
    if (row.type === 'session') {
      if (!header) header = { id: typeof row.id === 'string' ? row.id : '', cwd: typeof row.cwd === 'string' ? row.cwd : null, createdAt: toEpochMs(row.createdAt) };
      continue;
    }
    if (row.type === 'session/title') {
      const t = cleanTitleText(row.data?.title);
      if (t) title = t;
      continue;
    }
    if (row.type === 'user/message') {
      const d = row.data || {};
      const kind = d.source && typeof d.source.kind === 'string' ? d.source.kind : 'user';
      // 只收真人用户输入（source.kind=user），排除 runtime-context / time-context / skill-catalog / schedule 等注入噪音
      if (d.role && d.role !== 'user') continue;
      if (kind !== 'user') continue;
      const blocks = Array.isArray(d.content) ? d.content : [];
      const text = blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
      pushMessage(messages, 'user', text, at, d.id);
      continue;
    }
    if (row.type === 'tool/call') {
      const d = row.data || {};
      toolEvents.push({ at, type: 'tool-call', name: String(d.name || 'tool').slice(0, 120), input: toolValueToText(d.arguments ?? d.args, 2000), callId: d.callId ? String(d.callId) : null });
      continue;
    }
    if (row.type === 'tool/result') {
      const d = row.data || {};
      toolEvents.push({ at, type: 'tool-result', name: d.name ? String(d.name).slice(0, 120) : null, output: toolValueToText(d.output ?? d.content ?? d.result ?? d.text ?? '', 4000), isError: Boolean(d.isError ?? d.is_error ?? (d.status === 'error')), callId: d.callId ? String(d.callId) : null });
      continue;
    }
    if (row.type === 'assistant/message') {
      const m = row.data?.message;
      if (!m || m.role !== 'assistant') continue;
      const blocks = Array.isArray(m.content) ? m.content : [];
      const text = blocks.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');
      const reasoning = blocks.filter(b => b && (b.type === 'thinking' || b.type === 'reasoning')).map(b => String(b.text || b.thinking || '')).filter(Boolean).join('\n');
      pushMessage(messages, 'assistant', text, at, m.id || row.data?.id, reasoning);
    }
  }
  const kept = finishMessages(messages);
  return { header, title, messages: kept, toolEvents: finishToolEvents(toolEvents), latestAt };
}

function isRuyiNonChatSession({ externalId, cwd, dirName, env }) {
  const id = String(externalId || '');
  const dir = String(dirName || '');
  // 记忆摘要消化器（digest-*）与导入暂存（import-*）都是后台转储会话，不属于如意桌面真实聊天会话
  if (id.startsWith('digest-') || dir.startsWith('digest-')) return true;
  if (hubEnv('AGENTHUB_RUYI_INCLUDE_IMPORTED', env) !== '1') {
    if (id.startsWith('import-') || dir.startsWith('import-')) return true;
    if (String(cwd || '').includes('dsh-chat-import-workspace')) return true;
  }
  return false;
}

export function scanRuyiSessions({ env = process.env, homeDir = homedir(), limit = MAX_LOCAL_SESSIONS } = {}) {
  const dirs = ruyiSessionDirs(env, homeDir).filter(d => existsSync(d));
  if (!dirs.length) {
    return { available: false, items: [], totalFiles: 0, excludedIds: [] };
  }
  // 先扫描全部文件的元数据（按 mtime+size 缓存），过滤导入暂存与空会话后再截断 limit，
  // 避免 chat-import 导入的数百条「当前时间」转储会话把真实桌面交互会话挤出前 500。
  const allFiles = listRuyiSessionFiles(dirs);
  const knownForkIds = loadKnownRuyiForkIds(defaultRuyiForkMapFile(env));
  const alive = new Set();
  const candidates = [];
  const excludedIds = [];
  for (const f of allFiles) {
    alive.add(f.path);
    const cached = ruyiMetaCache.get(f.path);
    let meta = cached && cached.mtimeMs === f.mtimeMs && cached.size === f.size ? cached.meta : null;
    if (!meta) {
      try {
        const text = decompressZstdFrames(readFileSync(f.path));
        const parsed = parseRuyiV4Text(text);
        const subDir = f.path.split('/').slice(-2, -1)[0];
        const externalId = parsed.header?.id || subDir.replace(/^session-/, '');
        meta = {
          externalId,
          title: parsed.title || fallbackTitle(parsed.messages, `如意会话 ${externalId.slice(-8)}`),
          cwd: parsed.header?.cwd || null,
          updatedAt: Math.max(Number(parsed.latestAt || 0), f.mtimeMs) || Date.now(),
          startedAt: parsed.header?.createdAt || null,
          messageCount: parsed.messages.length,
          isNonChat: isRuyiNonChatSession({ externalId, cwd: parsed.header?.cwd, dirName: subDir, env }),
          signature: `ruyi:m${MAX_LOCAL_MESSAGES}:${f.mtimeMs}:${f.size}`,
        };
        ruyiMetaCache.set(f.path, { mtimeMs: f.mtimeMs, size: f.size, meta });
      } catch {
        continue; // 压缩包损坏或写入中途的半帧跳过，下个周期再试
      }
    }
    if (!meta.externalId) continue;
    if (meta.isNonChat || meta.messageCount === 0 || knownForkIds.has(meta.externalId)) {
      excludedIds.push(meta.externalId); // 非真实聊天会话、空壳会话或代跑影子 fork，一并清理库中旧残留
      continue;
    }
    ruyiPathIndex.set(meta.externalId, { path: f.path, mtimeMs: f.mtimeMs, size: f.size });
    candidates.push({ ...meta, sourcePath: f.path, sourceMtime: f.mtimeMs, sourceSize: f.size });
  }
  candidates.sort((a, b) => b.updatedAt - a.updatedAt || b.sourceMtime - a.sourceMtime);
  const items = candidates.slice(0, Math.max(1, Number(limit) || MAX_LOCAL_SESSIONS));
  for (const key of ruyiMetaCache.keys()) {
    if (!alive.has(key)) ruyiMetaCache.delete(key);
  }
  return { available: true, items, totalFiles: allFiles.length, excludedIds };
}

export function readRuyiSessionById(externalId, { env = process.env, homeDir = homedir() } = {}) {
  let entry = ruyiPathIndex.get(externalId);
  if (!entry || !existsSync(entry.path)) {
    scanRuyiSessions({ env, homeDir });
    entry = ruyiPathIndex.get(externalId);
  }
  if (!entry || !existsSync(entry.path)) return null;
  const rawText = decompressZstdFrames(readFileSync(entry.path));
  const parsed = parseRuyiV4Text(rawText);
  if (isRuyiNonChatSession({ externalId: parsed.header?.id || externalId, cwd: parsed.header?.cwd, dirName: entry.path.split('/').slice(-2, -1)[0], env })) return null;
  const meta = entry && ruyiMetaCache.get(entry.path)?.meta;
  const st = statSync(entry.path);
  return {
    externalId: parsed.header?.id || externalId,
    title: parsed.title || meta?.title || fallbackTitle(parsed.messages, `如意会话 ${externalId.slice(-8)}`),
    cwd: parsed.header?.cwd || null,
    updatedAt: Math.max(Number(parsed.latestAt || 0), st.mtimeMs) || Date.now(),
    startedAt: parsed.header?.createdAt || null,
    messages: parsed.messages,
    toolEvents: parsed.toolEvents || [],
    signature: `ruyi:m${MAX_LOCAL_MESSAGES}:${Math.floor(st.mtimeMs)}:${st.size}`,
    sourcePath: entry.path,
    sourceMtime: Math.floor(st.mtimeMs),
    sourceSize: st.size,
    rawText,
  };
}

export function readWorkBuddySessionById(externalId, { env = process.env, homeDir = homedir() } = {}) {
  const sourcePath = findWorkBuddySessionFile(externalId, { env, homeDir });
  if (!sourcePath || !existsSync(sourcePath)) return null;
  const parsed = readWorkBuddySessionMessages(sourcePath);
  // 优先从 DB 再取一次最新标题（若不存在则用正文兜底标题）
  let title = parsed.title;
  let cwd = null;
  try {
    const db = new DatabaseSync(join(workbuddyHomeDir(env, homeDir), 'workbuddy.db'), { readOnly: true });
    try {
      const row = db.prepare('SELECT title, custom_title, cwd, last_activity_at, updated_at, pin_order FROM sessions WHERE id=?').get(externalId);
      if (row) {
        title = cleanTitleText(row.custom_title) || cleanTitleText(row.title) || title;
        cwd = row.cwd || null;
      }
    } finally { db.close(); }
  } catch {}
  const st = statSync(sourcePath);
  return {
    externalId,
    title: title || `WorkBuddy 会话 ${externalId.slice(0, 8)}`,
    cwd,
    startedAt: null,
    updatedAt: parsed.updatedAt || Math.floor(st.mtimeMs),
    messages: parsed.messages,
    toolEvents: parsed.toolEvents || [],
    signature: `wb:m${MAX_LOCAL_MESSAGES}:${Math.floor(st.mtimeMs)}:${st.size}:${title || ''}`,
    sourcePath,
    sourceMtime: Math.floor(st.mtimeMs),
    sourceSize: st.size,
    sourcePinned: 0,
  };
}
