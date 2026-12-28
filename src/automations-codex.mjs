import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { describeRrule, nextRunFromRrule } from './schedule-rrule.mjs';
import { hubEnv } from './env-compat.mjs';

const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export function defaultCodexHome(env = process.env) {
  return hubEnv('AGENTHUB_CODEX_HOME', env) || env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

function decodeTomlString(raw) {
  const s = raw.trim();
  if (s.startsWith('"')) {
    let esc = false;
    for (let i = 1; i < s.length; i++) {
      const ch = s[i];
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') {
        const token = s.slice(0, i + 1);
        try { return JSON.parse(token); } catch {
          return token.slice(1, -1).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
        }
      }
    }
    throw new Error('TOML 字符串未闭合');
  }
  if (s.startsWith("'")) {
    const end = s.indexOf("'", 1);
    if (end === -1) throw new Error('TOML 字面字符串未闭合');
    return s.slice(1, end);
  }
  throw new Error('非字符串值');
}

/** 解析 Codex automation.toml 的扁平键值（仅顶层 key = value，支持带转义的字符串/整数/布尔） */
export function parseAutomationToml(text) {
  const out = {};
  for (const lineRaw of String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line || line.startsWith('#') || line.startsWith('[')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const rest = line.slice(eq + 1).trim();
    if (!rest) continue;
    if (rest.startsWith('"') || rest.startsWith("'")) {
      try { out[key] = decodeTomlString(rest); } catch { /* 跳过坏字段 */ }
    } else {
      const val = rest.split('#')[0].trim();
      if (val === 'true') out[key] = true;
      else if (val === 'false') out[key] = false;
      else if (/^-?\d+$/.test(val)) out[key] = Number(val);
    }
  }
  return out;
}

function safeAutomationFile(codexHome, id) {
  if (!UUID_RE.test(String(id || ''))) return null;
  const root = path.resolve(codexHome, 'automations');
  const dir = path.resolve(root, id);
  if (path.dirname(dir) !== root) return null;
  const file = path.join(dir, 'automation.toml');
  try {
    if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) return null;
  } catch { return null; }
  return file;
}

function atomicWriteText(file, content) {
  const tmp = path.join(path.dirname(file), `.automation.toml.tmp-${process.pid}-${randomUUID()}`);
  fs.writeFileSync(tmp, content, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw error;
  }
}

function readDbRowMap(codexHome) {
  const dbPath = path.join(codexHome, 'sqlite', 'codex.db');
  if (!fs.existsSync(dbPath)) return new Map();
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT id,next_run_at,last_run_at,account_id,model FROM automations').all();
    return new Map(rows.map(r => [String(r.id), r]));
  } catch {
    return new Map();
  } finally {
    try { db?.close(); } catch {}
  }
}

function toCodexDto(item, dbRow, sessionLookup, nowMs) {
  const rrule = String(item.rrule || '');
  const parsedUpdated = Number(item.updated_at) || 0;
  const status = String(item.status || 'PAUSED').toUpperCase() === 'ACTIVE' ? 'ACTIVE' : 'PAUSED';
  const lastRunAt = Number(dbRow?.last_run_at) || null;
  let nextRunAt = null;
  if (status === 'ACTIVE') {
    const dbNext = Number(dbRow?.next_run_at) || null;
    // DB 中的 next_run_at 是未来时间且未过期时直接采用，否则按 RRULE 实时推算下一次未来时间
    if (dbNext && dbNext > nowMs - 60_000 && (!lastRunAt || dbNext >= lastRunAt - 60_000)) nextRunAt = dbNext;
    else nextRunAt = nextRunFromRrule(rrule, nowMs, { anchorMs: Number(item.created_at) || nowMs });
  }
  const targetThreadId = item.target_thread_id ? String(item.target_thread_id) : '';
  const hubSession = targetThreadId && sessionLookup ? sessionLookup(targetThreadId) : null;
  return {
    source: 'codex',
    id: String(item.id),
    name: String(item.name || (item.prompt ? String(item.prompt).slice(0, 32) : '') || 'Codex 定时任务').slice(0, 200),
    prompt: String(item.prompt || ''),
    kind: String(item.kind || 'heartbeat'),
    status,
    enabled: status === 'ACTIVE',
    rrule,
    scheduleText: describeRrule(rrule),
    targetThreadId,
    sessionId: hubSession?.id || null,
    sessionTitle: hubSession?.title || '',
    model: item.model ? String(item.model) : (dbRow?.model ? String(dbRow.model) : ''),
    lastRunAt: lastRunAt || null,
    nextRunAt,
    updatedAt: parsedUpdated,
    cloudBound: Boolean(dbRow?.account_id),
  };
}

/** 读取全部 Codex 原生定时任务（合并 legacy TOML 与 SQLite codex.db 元数据，并按 updated_at 倒序） */
export function listCodexAutomations({ codexHome = defaultCodexHome(), sessionLookup = null, nowMs = Date.now() } = {}) {
  const root = path.join(codexHome, 'automations');
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; }
  const dbMap = readDbRowMap(codexHome);
  const items = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !UUID_RE.test(entry.name)) continue;
    const file = path.join(root, entry.name, 'automation.toml');
    try {
      if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) continue;
      const item = parseAutomationToml(fs.readFileSync(file, 'utf8'));
      if (!item.id || String(item.id) !== entry.name) continue;
      const status = String(item.status || '').toUpperCase();
      if (status === 'DELETED') continue;
      items.push(toCodexDto(item, dbMap.get(item.id), sessionLookup, nowMs));
    } catch {
      // 单条损坏不影响其它任务
    }
  }
  return items.sort((a, b) => (b.updatedAt - a.updatedAt) || a.name.localeCompare(b.name));
}

export function getCodexAutomation(id, options = {}) {
  return listCodexAutomations(options).find(x => x.id === String(id || '')) || null;
}

/**
 * 开关 Codex 原生定时任务：与 Codex 桌面 updateAutomation 对齐——
 * 1) 外科手术式原子改写 automation.toml 的 status / updated_at（不动 prompt 与 model_prompt_sha256）；
 * 2) 同步更新 ~/.codex/sqlite/codex.db 中对应行（status 与 next_run_at）。
 * Codex 调度器每轮都会重新读 TOML 并校准内存状态，因此无需重启 Codex 即刻生效。
 */
export function setCodexAutomationStatus({ id, status, codexHome = defaultCodexHome(), sessionLookup = null, nowMs = Date.now() }) {
  const targetStatus = String(status || '').toUpperCase();
  if (targetStatus !== 'ACTIVE' && targetStatus !== 'PAUSED') {
    throw new Error('Codex 定时任务状态仅支持 ACTIVE 或 PAUSED');
  }
  const file = safeAutomationFile(codexHome, id);
  if (!file) {
    const err = new Error('Codex 定时任务不存在或 ID 非法');
    err.status = 404;
    throw err;
  }
  const beforeText = fs.readFileSync(file, 'utf8');
  const parsed = parseAutomationToml(beforeText);
  if (String(parsed.status || '').toUpperCase() === 'DELETED') {
    const err = new Error('该 Codex 定时任务已删除');
    err.status = 404;
    throw err;
  }

  const now = Math.round(nowMs);
  const nextRunAt = targetStatus === 'ACTIVE' ? nextRunFromRrule(String(parsed.rrule || ''), now, { anchorMs: now }) : null;

  // 读取 account_id 决定是否也同步 TOML（非账号绑定本地任务均保留 TOML）
  const dbPath = path.join(codexHome, 'sqlite', 'codex.db');
  let dbRow = null;
  if (fs.existsSync(dbPath)) {
    let ro;
    try {
      ro = new DatabaseSync(dbPath, { readOnly: true });
      dbRow = ro.prepare('SELECT account_id FROM automations WHERE id=?').get(String(id)) || null;
    } catch {} finally { try { ro?.close(); } catch {} }
  }

  if (!dbRow || !dbRow.account_id) {
    let text = beforeText;
    if (/^status\s*=/m.test(text)) {
      text = text.replace(/^status\s*=\s*.*$/m, `status = "${targetStatus}"`);
    } else if (/^name\s*=/m.test(text)) {
      text = text.replace(/^(name\s*=.*)$/m, `$1\nstatus = "${targetStatus}"`);
    } else {
      text = `status = "${targetStatus}"\n` + text;
    }
    if (/^updated_at\s*=\s*\d+\s*$/m.test(text)) {
      text = text.replace(/^updated_at\s*=\s*\d+\s*$/m, `updated_at = ${now}`);
    } else {
      text = text.replace(/\s*$/, '') + `\nupdated_at = ${now}\n`;
    }
    atomicWriteText(file, text);
  }

  // 同步 SQLite 主库（失败不阻断：Codex 调度轮询 uR 会按 TOML 自动校准 DB）
  if (fs.existsSync(dbPath)) {
    let db;
    try {
      db = new DatabaseSync(dbPath);
      db.exec('PRAGMA busy_timeout=3000;');
      db.prepare('UPDATE automations SET status=?, next_run_at=?, next_run_nominal_at=?, updated_at=? WHERE id=?')
        .run(targetStatus, nextRunAt, nextRunAt, now, String(id));
    } catch (error) {
      try { console.warn('[automations] 同步 codex.db 状态失败（调度器会按 TOML 自愈）：', error?.message || error); } catch {}
    } finally {
      try { db?.close(); } catch {}
    }
  }

  const updated = getCodexAutomation(id, { codexHome, sessionLookup, nowMs: now });
  if (!updated || updated.status !== targetStatus) {
    throw new Error('Codex 定时任务状态写入后校验失败');
  }
  return updated;
}
