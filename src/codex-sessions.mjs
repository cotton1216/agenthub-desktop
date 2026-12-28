import { closeSync, existsSync, lstatSync, openSync, readSync, realpathSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { parseDataImageUrl } from './image-safety.mjs';
import { reasoningSummaryText, toolValueToText, withChatBlocks } from './mw/journal-blocks.mjs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hubEnv } from './env-compat.mjs';

export const MAX_CODEX_FILES = 500;
export const MAX_CODEX_FILE_BYTES = 20 * 1024 * 1024;
export const LARGE_CODEX_TAIL_BYTES = 8 * 1024 * 1024;
export const MAX_CODEX_MESSAGES = 2000;
export const MAX_CODEX_TOOL_EVENTS = 400;
export const MAX_CODEX_BODY_CHARS = 20000;
const MAX_DEPTH = 5;
const SECRET = '[已隐藏]';

export function defaultCodexSessionsDir(env = process.env, home = homedir()) {
  if (hubEnv('AGENTHUB_CODEX_SESSIONS', env)) return hubEnv('AGENTHUB_CODEX_SESSIONS', env);
  if (env.CODEX_HOME) return join(env.CODEX_HOME, 'sessions');
  return join(home, '.codex', 'sessions');
}

export function defaultCodexHome(env = process.env, home = homedir()) {
  return env.CODEX_HOME || join(home, '.codex');
}

function cleanTitle(raw) {
  if (typeof raw !== 'string') return '';
  const text = redactSecrets(raw).replace(/\s+/g, ' ').trim();
  if (!text) return '';
  return text.length > 200 ? text.slice(0, 200) + '…' : text;
}

function codexStateFile(codexHome) {
  let entries = [];
  try {
    entries = readdirSync(codexHome, { withFileTypes: true });
  } catch {
    return null;
  }
  const candidates = entries
    .filter(entry => entry.isFile() && /^state(?:_(\d+))?\.sqlite$/.test(entry.name))
    .map(entry => ({ file: join(codexHome, entry.name), version: Number(entry.name.match(/^state(?:_(\d+))?\.sqlite$/)[1] || 0) }))
    .sort((left, right) => right.version - left.version);
  return candidates[0]?.file ?? null;
}

export function loadCodexThreadPins(codexHome = defaultCodexHome()) {
  const pins = new Map();
  if (!codexHome) return pins;
  const stateFile = codexStateFile(codexHome);
  if (!stateFile) return pins;
  try {
    const db = new DatabaseSync(stateFile, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=1500');
      const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(column => column.name));
      if (!columns.has('id') || !columns.has('is_pinned')) return pins;
      const rows = db.prepare('SELECT id,is_pinned FROM threads').all();
      for (const row of rows) {
        if (typeof row.id === 'string' && row.id) pins.set(row.id, Boolean(row.is_pinned));
      }
    } finally {
      db.close();
    }
  } catch {}
  return pins;
}

const NOISE_TEXT_PREFIXES = [
  '# agents.md instructions',
  '<environment_context',
  '<external_automation_run',
  '<heartbeat',
  '<turn_aborted',
  'runtime-owned execution context',
];

export function isCodexNoiseText(text) {
  if (typeof text !== 'string' || !text.trim()) return true;
  const head = text.trimStart().toLowerCase();
  return NOISE_TEXT_PREFIXES.some(prefix => head.startsWith(prefix));
}

/** Codex thread/start 会注入独立的 <environment_context> 系统消息；纯环境块整条丢弃，若与真实输入同条则剥离环境块保留正文。 */
export function stripEnvironmentContextBlocks(text) {
  if (typeof text !== 'string' || !text.toLowerCase().includes('<environment_context')) return text;
  return text.replace(/<environment_context\b[^>]*>[\s\S]*?<\/environment_context>/gi, '').replace(/<environment_context\b[^>]*$/gi, '').trim();
}

function cleanHumanTitle(raw) {
  const text = cleanTitle(raw);
  return text && !isCodexNoiseText(text) ? text : '';
}

export function loadCodexThreadTitleIndex(codexHome = defaultCodexHome()) {
  const byPath = new Map();
  const byId = new Map();
  if (!codexHome) return { byPath, byId };
  const stateFile = codexStateFile(codexHome);
  if (!stateFile) return { byPath, byId };
  const entries = [];
  try {
    const db = new DatabaseSync(stateFile, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=1500');
      const columns = new Set(db.prepare('PRAGMA table_info(threads)').all().map(column => column.name));
      const selectName = columns.has('name') ? 'name' : "'' AS name";
      const selectTitle = columns.has('title') ? 'title' : "'' AS title";
      const rows = db.prepare(`SELECT id,rollout_path,${selectName},${selectTitle} FROM threads`).all();
      for (const row of rows) {
        const id = typeof row.id === 'string' && row.id ? row.id : '';
        const path = typeof row.rollout_path === 'string' && row.rollout_path
          ? resolve(isAbsolute(row.rollout_path) ? row.rollout_path : join(codexHome, row.rollout_path))
          : '';
        entries.push({ id, path, name: cleanHumanTitle(row.name), rawTitle: cleanHumanTitle(row.title) });
      }
    } finally {
      db.close();
    }
  } catch {
    return { byPath, byId };
  }
  const catalogById = new Map();
  const catalogFile = join(codexHome, 'sqlite', 'codex.db');
  if (existsSync(catalogFile)) {
    try {
      const db = new DatabaseSync(catalogFile, { readOnly: true });
      try {
        db.exec('PRAGMA busy_timeout=1500');
        const columns = new Set(db.prepare('PRAGMA table_info(local_thread_catalog)').all().map(column => column.name));
        if (columns.has('thread_id') && columns.has('display_title')) {
          for (const row of db.prepare('SELECT thread_id,display_title FROM local_thread_catalog').all()) {
            const title = cleanHumanTitle(row.display_title);
            if (typeof row.thread_id === 'string' && row.thread_id && title) catalogById.set(row.thread_id, title);
          }
        }
      } finally {
        db.close();
      }
    } catch {}
  }
  for (const item of entries) {
    const title = item.name || item.rawTitle || (item.id ? catalogById.get(item.id) || '' : '');
    if (item.id && title) byId.set(item.id, title);
    if (item.path && title) byPath.set(item.path, title);
  }
  return { byPath, byId };
}

export function loadCodexThreadTitles(codexHome = defaultCodexHome()) {
  return loadCodexThreadTitleIndex(codexHome).byPath;
}

export function codexThreadIdFromPath(filePath) {
  const name = basename(String(filePath || ''));
  const match = name.match(/^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[^_]+)?\.jsonl$/i);
  return match ? match[1] : '';
}

export function redactSecrets(input) {
  if (typeof input !== 'string' || !input) return '';
  return input
    .replace(/\b(bearer\s+)[a-z0-9._~+/=-]{12,}/gi, `$1${SECRET}`)
    .replace(/\bsk-[a-z0-9_-]{16,}\b/gi, SECRET)
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[a-z0-9]{20,}\b/gi, SECRET)
    .replace(/\bgithub_pat_[a-z0-9_]{20,}\b/gi, SECRET)
    .replace(/\bxox[baprs]-[a-z0-9-]{10,}\b/gi, SECRET)
    .replace(/([?&](?:token|key|secret|password|access_token)=)[^&\s#]+/gi, `$1${SECRET}`)
    .replace(/\b((?:api[_-]?key|access[_-]?token|secret|password|passwd|token)\s*[:=]\s*)(?:"[^"]+"|'[^']+'|[^\s,;]+)/gi, `$1${SECRET}`);
}

export function listCodexSessionFiles(directory, { limit = MAX_CODEX_FILES } = {}) {
  const files = [];
  const walk = (dir, depth) => {
    if (depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      try {
        const stat = statSync(full);
        files.push({ path: full, mtime: Math.trunc(stat.mtimeMs), size: stat.size });
      } catch {}
    }
  };
  walk(directory, 0);
  files.sort((left, right) => right.mtime - left.mtime || right.path.localeCompare(left.path));
  const max = Math.max(1, Number(limit) || MAX_CODEX_FILES);
  return { total: files.length, files: files.slice(0, max), truncated: files.length > max };
}

export function listSpecificCodexFiles(directory, paths = []) {
  const base = resolve(directory);
  const baseReal = (() => { try { return realpathSync(base); } catch { return base; } })();
  const seen = new Set();
  const files = [];
  for (const raw of Array.isArray(paths) ? paths : []) {
    if (typeof raw !== 'string' || !raw || !raw.endsWith('.jsonl') || basename(raw).startsWith('.')) continue;
    const full = resolve(raw);
    const rel = full.startsWith(baseReal + sep) ? full : (full.startsWith(base + sep) ? full : null);
    if (!rel || seen.has(full)) continue;
    try {
      const lst = lstatSync(full);
      if (!lst.isFile() || lst.isSymbolicLink()) continue;
      seen.add(full);
      files.push({ path: full, mtime: Math.trunc(lst.mtimeMs), size: lst.size });
    } catch {}
  }
  return files;
}

function parseTime(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? Math.trunc(value) : Math.trunc(value * 1000);
  if (typeof value !== 'string' || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function messageText(payload) {
  if (!Array.isArray(payload?.content)) return '';
  return payload.content
    .map(block => (typeof block === 'string' ? block : typeof block?.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

const MAX_CODEX_IMAGES_PER_MESSAGE = 4;

function messageImages(payload) {
  if (!Array.isArray(payload?.content)) return [];
  const images = [];
  for (const block of payload.content) {
    if (!block || block.type !== 'input_image') continue;
    const parsed = parseDataImageUrl(block.image_url);
    if (!parsed) continue;
    images.push({ src: parsed.dataUrl, mime: parsed.mime });
    if (images.length >= MAX_CODEX_IMAGES_PER_MESSAGE) break;
  }
  return images;
}

export function codexTitleFromMessages(messages, fallback) {
  const list = Array.isArray(messages) ? messages : [];
  const first = list.find(message => message.role === 'user' && !isCodexNoiseText(message.text))
    ?? list.find(message => message.text && !isCodexNoiseText(message.text));
  const flat = first?.text?.replace(/\s+/g, ' ').trim();
  if (!flat) return fallback;
  return flat.length > 80 ? flat.slice(0, 80) + '…' : flat;
}

function parseRolloutText(raw, { fileMtime, initialMeta = null }) {
  let meta = initialMeta || {};
  const hasFixedMeta = Boolean(initialMeta);
  let firstMessageAt = null;
  let latestAt = null;
  const messages = [];
  const toolEvents = [];
  let pendingReasoning = '';
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const at = parseTime(record?.timestamp);
    if (at) latestAt = Math.max(latestAt ?? 0, at);
    if (record?.type === 'session_meta' && record.payload && typeof record.payload === 'object') {
      if (!hasFixedMeta) meta = record.payload;
      continue;
    }
    if (record?.type !== 'response_item' || !record.payload) continue;
    const p = record.payload;
    if (p.type === 'reasoning') {
      const rs = reasoningSummaryText(p.summary);
      if (rs) pendingReasoning = pendingReasoning ? pendingReasoning + '\n' + rs : rs;
      continue;
    }
    if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      const input = toolValueToText(p.arguments ?? p.input, 2000);
      toolEvents.push({ at, type: 'tool-call', callId: p.call_id ? String(p.call_id) : null, name: String(p.name || 'tool').slice(0, 120), input, externalId: p.call_id ? String(p.call_id) : null });
      continue;
    }
    if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const output = toolValueToText(p.output, 4000);
      toolEvents.push({ at, type: 'tool-result', callId: p.call_id ? String(p.call_id) : null, output, isError: Boolean(p.is_error), externalId: p.call_id ? `out:${p.call_id}` : null });
      continue;
    }
    if (p.type !== 'message') continue;
    const role = p.role;
    if (role !== 'user' && role !== 'assistant') continue;
    const rawText = role === 'user' ? stripEnvironmentContextBlocks(messageText(p)) : messageText(p);
    const images = messageImages(p);
    if (!rawText && !images.length) continue;
    let text = redactSecrets(rawText);
    if (text.length > MAX_CODEX_BODY_CHARS) text = text.slice(0, MAX_CODEX_BODY_CHARS) + '\n…（内容过长，已截断）';
    firstMessageAt ??= at;
    const reasoning = role === 'assistant' ? pendingReasoning : '';
    if (role === 'assistant') pendingReasoning = '';
    const baseMeta = images.length ? { images } : null;
    const messageMeta = withChatBlocks(baseMeta, { text, reasoning });
    messages.push({
      role, text, at,
      externalId: typeof p.id === 'string' ? p.id : null,
      ...(messageMeta ? { meta: messageMeta } : {}),
    });
  }
  return { meta, firstMessageAt, latestAt, messages, toolEvents };
}

function buildParsedResult(parsedState, file, fileMtime) {
  const { meta, firstMessageAt, latestAt, messages, toolEvents = [] } = parsedState;
  const metaAt = parseTime(meta.timestamp);
  const externalId = String(meta.id || meta.session_id || basename(file, '.jsonl'));
  const title = codexTitleFromMessages(messages, basename(file, '.jsonl'));
  const startedAt = metaAt ?? firstMessageAt ?? fileMtime;
  const updatedAt = latestAt ?? fileMtime;
  const kept = messages.length > MAX_CODEX_MESSAGES ? messages.slice(-MAX_CODEX_MESSAGES) : messages;
  return {
    externalId,
    title,
    cwd: typeof meta.cwd === 'string' ? meta.cwd : null,
    modelProvider: typeof meta.model_provider === 'string' ? meta.model_provider : null,
    originator: typeof meta.originator === 'string' ? meta.originator : null,
    cliVersion: typeof meta.cli_version === 'string' ? meta.cli_version : null,
    startedAt,
    updatedAt,
    messages: kept,
    toolEvents: toolEvents.length > MAX_CODEX_TOOL_EVENTS ? toolEvents.slice(-MAX_CODEX_TOOL_EVENTS) : toolEvents,
    totalMessages: messages.length,
  };
}

export function parseCodexSessionFile(file, { size, mtime } = {}) {
  const stat = statSync(file);
  const fileSize = size ?? stat.size;
  if (fileSize > MAX_CODEX_FILE_BYTES) throw Error('文件超过大小上限');
  const fileMtime = mtime ?? Math.trunc(stat.mtimeMs);
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch {
    throw Error('文件无法读取');
  }
  return buildParsedResult(parseRolloutText(raw, { fileMtime }), file, fileMtime);
}

/**
 * 超长 Codex rollout 文件的尾部增量解析：不读全文件（动辄几十 MB 含大量 base64 图片导致解析与写库膨胀），
 * 只读文件头部 session_meta 元信息 + 末尾 tailBytes（默认 8MB）完整 JSONL 行，解析出最近 MAX_CODEX_MESSAGES 条消息。
 * 上层 syncAgentSessions 按文件 mtime+size 签名缓存并统一截取最近 400 条写库，保证长会话新消息持续实时同步。
 */
export function parseCodexSessionTail(file, { size, mtime, tailBytes = LARGE_CODEX_TAIL_BYTES } = {}) {
  const stat = statSync(file);
  const fileSize = size ?? stat.size;
  const fileMtime = mtime ?? Math.trunc(stat.mtimeMs);
  let fd = null;
  try {
    fd = openSync(file, 'r');
    const headLen = Math.min(fileSize, 256 * 1024);
    const headBuf = Buffer.alloc(headLen);
    const headRead = headLen > 0 ? readSync(fd, headBuf, 0, headLen, 0) : 0;
    const headText = headBuf.subarray(0, headRead).toString('utf8');
    const headEnd = headText.indexOf('\n');
    const metaLine = (headEnd >= 0 ? headText.slice(0, headEnd) : headText).trim();
    let initialMeta = null;
    try {
      const rec = JSON.parse(metaLine);
      if (rec?.type === 'session_meta' && rec.payload) initialMeta = rec.payload;
    } catch {}

    const readLen = Math.min(fileSize, Math.max(64 * 1024, Number(tailBytes) || LARGE_CODEX_TAIL_BYTES));
    const tailBuf = Buffer.alloc(readLen);
    const tailRead = readLen > 0 ? readSync(fd, tailBuf, 0, readLen, fileSize - readLen) : 0;
    let tailText = tailBuf.subarray(0, tailRead).toString('utf8');
    if (readLen < fileSize) {
      const firstNl = tailText.indexOf('\n');
      tailText = firstNl >= 0 ? tailText.slice(firstNl + 1) : '';
    }
    const combined = (metaLine ? metaLine + '\n' : '') + tailText;
    return buildParsedResult(parseRolloutText(combined, { fileMtime, initialMeta }), file, fileMtime);
  } catch {
    throw Error('文件无法读取');
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch {} }
  }
}
