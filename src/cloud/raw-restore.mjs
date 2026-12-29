/**
 * M3c 同平台 raw 回放：
 * 把云端下载的原始事件（mw_raw_event.payload 即上游原始 JSONL 行/导出全文）按 line_no 还原为
 * 智能体本地原始会话文件，再交由对应 CLI/app-server 以官方 resume 通道续接。
 *
 * 当前支持：
 * - Codex rollout JSONL：校验首行 session_meta，重建到 <codexHome>/sessions/YYYY/MM/DD/rollout-*.jsonl，
 *   永不覆盖已有文件（冲突时追加 -restored-N），原子写入 0600。
 * - 如意 JSONL：事件格式同为 JSONL，通用重建可用；但落盘目录与 session/resume 由 ruyi-session-fork
 *   链路负责，本模块对其返回 supported:false，上层自动回退 canonical 恢复包，不做半吊子回放。
 *
 * 安全：只写 codexHome 下 sessions 目录；不删除/覆盖任何已有文件；不把源机绝对路径写进新文件名。
 */
import { mkdirSync, writeFileSync, renameSync, chmodSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { downloadRawSourceToLocal } from './raw-sync.mjs';

export const CODEX_RAW_FORMATS = new Set(['codex-rollout-jsonl', 'codex-jsonl']);

/** 在云端 raw 源列表中匹配当前会话：优先 externalId 精确匹配，其次同类型唯一源 */
export function matchRawSource(rawSources, { agentType = '', externalId = '' } = {}) {
  const list = Array.isArray(rawSources) ? rawSources : [];
  const ext = String(externalId || '').trim();
  if (ext) {
    const hit = list.find(s => s.agentType === agentType && String(s.externalId || '') === ext);
    if (hit) return hit;
  }
  const sameType = list.filter(s => s.agentType === agentType);
  return sameType.length === 1 ? sameType[0] : null;
}

/** 按 line_no 排序还原 JSONL 全文（payload 已是原始行文本） */
export function reconstructJsonl(events = []) {
  const sorted = [...events].sort((a, b) => {
    const na = Number(a.lineNo ?? a.line_no);
    const nb = Number(b.lineNo ?? b.line_no);
    return na - nb;
  });
  const lines = sorted.map(e => (typeof e.payload === 'string' ? e.payload : JSON.stringify(e.payload ?? '')));
  return lines.length ? lines.join('\n') + '\n' : '';
}

/** 校验 Codex rollout 首行 session_meta 并取出会话 ID / cwd */
export function parseCodexSessionMeta(text) {
  const firstLine = String(text || '').split('\n').find(l => l.trim());
  if (!firstLine) return null;
  let rec;
  try { rec = JSON.parse(firstLine); } catch { return null; }
  if (rec?.type !== 'session_meta') return null;
  const id = String(rec?.payload?.id || rec?.payload?.session_id || rec?.id || '').trim();
  if (!id) return null;
  return { sessionId: id, cwd: String(rec?.payload?.cwd || rec?.cwd || ''), raw: rec };
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** 生成不与现有文件冲突的 Codex rollout 目标路径（按当前日期分目录，Codex 递归扫描） */
export function codexRolloutTargetPath({ codexHome = join(homedir(), '.codex'), now = Date.now(), sessionId = '' } = {}) {
  const d = new Date(now);
  const dayDir = join(codexHome, 'sessions', String(d.getFullYear()), pad2(d.getMonth() + 1), pad2(d.getDate()));
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}`;
  const safeId = String(sessionId || randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || randomUUID();
  // 对齐本机 Codex 实际命名：rollout-<时间戳>-<session_meta.id>_<uuid>.jsonl
  const stem = `rollout-${stamp}-${safeId}_${randomUUID()}`;
  let file = join(dayDir, `${stem}.jsonl`);
  let n = 1;
  while (existsSync(file)) {
    file = join(dayDir, `${stem}-restored-${n}.jsonl`);
    n += 1;
  }
  return file;
}

/** 重建并原子写入 Codex rollout 文件；不覆盖已有文件 */
export function writeRestoredCodexRollout({ events = [], codexHome, now = Date.now(), writeFile = writeFileSync } = {}) {
  const text = reconstructJsonl(events);
  if (!text.trim()) throw Object.assign(new Error('raw 事件为空，无法重建 rollout'), { status: 400 });
  const meta = parseCodexSessionMeta(text);
  if (!meta) {
    throw Object.assign(new Error('raw 首行不是有效的 Codex session_meta，为避免破坏会话索引已停止回放'), { status: 422 });
  }
  const target = codexRolloutTargetPath({ codexHome, now, sessionId: meta.sessionId });
  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${randomUUID().slice(0, 6)}`;
  writeFile(tmp, text, { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, target);
  return {
    filePath: target,
    sessionId: meta.sessionId,
    sourceCwd: meta.cwd,
    eventCount: events.length,
    bytes: Buffer.byteLength(text, 'utf8'),
  };
}

/** 从本机 mw_raw_event 分页读取一个源的全部事件 */
export function readAllLocalRawEvents(mw, sourceId, { pageSize = 500 } = {}) {
  const out = [];
  let afterLine = 0;
  for (let page = 0; page < 2000; page += 1) {
    const events = mw.mwRawListEvents?.({ sourceId, afterLine, limit: pageSize })?.events || [];
    if (!events.length) break;
    out.push(...events);
    afterLine = Number(events[events.length - 1].line_no);
    if (events.length < pageSize) break;
  }
  return out;
}

/**
 * 完整编排：匹配云端 raw 源 → 下载到本机 → 重建 Codex rollout 文件。
 * 不负责 CLI resume（由调用方拿 sessionId 走官方通道）。
 * @returns {Promise<{supported:boolean, reason?:string, ...}>}
 */
export async function restoreCodexRawForResume({
  mw,
  client,
  source,
  codexHome = join(homedir(), '.codex'),
  now = Date.now(),
} = {}) {
  const agentType = source?.session?.agentType || source?.agentType || '';
  if (agentType !== 'codex') {
    return { supported: false, reason: `当前仅 Codex 支持同平台 raw 回放（${agentType || '未知类型'} 走 canonical 恢复包）` };
  }
  if (!client) return { supported: false, reason: '缺少云端客户端，无法下载 raw' };

  const listed = await client.listRawSources(1000);
  const matched = matchRawSource(listed.sources || [], {
    agentType,
    externalId: source?.session?.sourceExternalId || source?.sourceExternalId || '',
  });
  if (!matched) {
    return { supported: false, reason: '云端未找到该会话对应的 raw 原始事件源（可能尚未开启 raw 同步），改用 canonical 恢复包' };
  }
  if (!CODEX_RAW_FORMATS.has(matched.format)) {
    return { supported: false, reason: `raw 格式 ${matched.format} 暂不支持文件回放，改用 canonical 恢复包` };
  }

  await downloadRawSourceToLocal({ mw, client, sourceId: matched.sourceId });
  const events = readAllLocalRawEvents(mw, matched.sourceId);
  const restored = writeRestoredCodexRollout({ events, codexHome, now });
  return {
    supported: true,
    mode: 'raw-codex-rollout',
    sourceId: matched.sourceId,
    ...restored,
  };
}
