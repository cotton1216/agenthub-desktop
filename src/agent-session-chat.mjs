import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename as basenamePath, dirname as dirnamePath, parse as parsePath, resolve as resolvePath, sep as pathSep } from 'node:path';
import { Fault } from './store.mjs';
import { chatBusy, chatNotRunning } from './chat-errors.mjs';
import { resolveCli, runCliTurn } from './cli-adapters.mjs';
import { listDoubaoCliSessions } from './cli-sessions.mjs';
import { createLiveTurnTracker } from './live-turn-runner.mjs';
import { streamStateSnapshot } from './cli-stream-events.mjs';
import {
  readRuyiSessionById,
  readWorkBuddySessionById,
  readWorkBuddySessionMessages,
  scanRuyiSessions,
  scanWorkBuddySessions,
} from './local-agent-history.mjs';
import { hubEnv } from './env-compat.mjs';

const MAX_EXPORT_BYTES = 8 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 30_000;
const SUPPORTED_CHAT_TYPES = new Set(['codex', 'doubao', 'ruyi']);
const LOCAL_HISTORY_TYPES = new Set(['workbuddy', 'ruyi']);

export const AGENT_TYPE_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy', ruyi: '如意' };

export function formatSyncSummary(sync, doubaoCount = 0, localHistory = null, doubaoBody = null) {
  const parts = [`已同步 ${Number(sync?.synced || 0)} 个会话`];
  if (sync?.skipped) parts.push(`跳过 ${sync.skipped} 个未变化文件`);
  if (sync?.renamed) parts.push(`更新 ${sync.renamed} 个标题`);
  if (sync?.pinUpdated) parts.push(`更新 ${sync.pinUpdated} 个置顶状态`);
  if (sync?.tooLarge) parts.push(`${sync.tooLarge} 个文件超过大小上限`);
  if (sync?.truncated) parts.push(`仅处理最近 ${sync.handledFiles} / ${sync.totalFiles} 个文件`);
  if (sync?.errors?.length) parts.push(`${sync.errors.length} 个文件读取失败`);
  if (doubaoCount) parts.push(`收录 ${doubaoCount} 个豆包会话`);
  if (doubaoBody?.exported) parts.push(`补豆包正文 ${doubaoBody.exported} 个`);
  if (localHistory?.workbuddyCount) parts.push(`收录 ${localHistory.workbuddyCount} 个 WorkBuddy 会话`);
  if (localHistory?.ruyiCount) parts.push(`收录 ${localHistory.ruyiCount} 个如意会话`);
  return parts.join('，');
}

/**
 * 豆包 --export 只输出 [{query,response}] 不带逐条时间戳。
 * 不再把伪造的每分钟倒推时间当作真实时间展示：优先把本机直聊（local: 前缀）或已确认真实时间（meta.timeApprox===false）
 * 的消息按 role+body 匹配回导出序列，继承其真实 at 与 meta；无真实时间的导出消息只在相邻真实锚点间单调插值用于排序，
 * 并写入 meta.timeApprox=true，由客户端隐藏具体时刻，避免错误时间展示与历史时间漂移。
 */
export function withMonotonicTimes(messages, sourceUpdatedAt, existingMessages = []) {
  const list = Array.isArray(messages) ? messages : [];
  const n = list.length;
  if (!n) return [];
  const parseMeta = raw => {
    if (!raw) return {};
    if (typeof raw === 'object') return raw;
    try { const o = JSON.parse(raw); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
  };
  const keyOf = m => `${m?.role || ''}\u0000${String(m?.body ?? '').trim()}`;
  const pool = new Map();
  const existing = (Array.isArray(existingMessages) ? existingMessages : [])
    .slice()
    .sort((a, b) => (Number(a?.seq) || 0) - (Number(b?.seq) || 0));
  for (const row of existing) {
    const at = Number(row?.at) || 0;
    const ext = String(row?.external_id || row?.externalId || '');
    const meta = parseMeta(row?.meta);
    const trusted = row?.kind !== 'progress' && (ext.startsWith('local:') || meta.timeApprox === false);
    if (!trusted || at <= 0) continue;
    const key = keyOf(row);
    if (!pool.has(key)) pool.set(key, []);
    pool.get(key).push({ at, meta });
  }
  const anchors = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const q = pool.get(keyOf(list[i]));
    if (q && q.length) anchors[i] = q.shift();
  }
  let prevAnchor = 0;
  for (let i = 0; i < n; i++) {
    if (anchors[i] != null) {
      if (prevAnchor && anchors[i].at < prevAnchor) anchors[i] = null;
      else prevAnchor = anchors[i].at;
    }
  }
  const anchorIdxs = [];
  for (let i = 0; i < n; i++) if (anchors[i] != null) anchorIdxs.push(i);
  const nowLimit = Date.now();
  const end = Number(sourceUpdatedAt) > 0 ? Number(sourceUpdatedAt) : nowLimit;
  const firstIdx = anchorIdxs.length ? anchorIdxs[0] : -1;
  const lastIdx = anchorIdxs.length ? anchorIdxs[anchorIdxs.length - 1] : -1;
  const minKnown = firstIdx > 0 ? Math.max(1, anchors[firstIdx].at - firstIdx * 60_000) : (end - (n - 1) * 60_000);
  // 最后一个真实锚点之后铺到真实发现终点 end（不再按每条 30s 把数小时对话硬压进几分钟）
  const maxKnown = lastIdx >= 0 && lastIdx < n - 1
    ? Math.max(anchors[lastIdx].at, Math.min(nowLimit, end))
    : end;

  const out = new Array(n);
  let prevOut = 0;
  for (let i = 0; i < n; i++) {
    const real = anchors[i];
    let at = real ? real.at : 0;
    if (!real) {
      let leftI = -1;
      for (let j = i - 1; j >= 0; j--) if (anchors[j] != null) { leftI = j; break; }
      let rightI = -1;
      for (let j = i + 1; j < n; j++) if (anchors[j] != null) { rightI = j; break; }
      const lPos = leftI >= 0 ? leftI : -1;
      const rPos = rightI >= 0 ? rightI : n;
      const lVal = leftI >= 0 ? anchors[leftI].at : minKnown;
      const rVal = rightI >= 0 ? anchors[rightI].at : maxKnown;
      at = Math.round(lVal + (rVal - lVal) * ((i - lPos) / Math.max(1, rPos - lPos)));
    }
    if (at <= prevOut) at = Math.min(nowLimit, prevOut + 1000);
    prevOut = at;
    const inheritedMeta = real ? { ...real.meta } : {};
    const meta = { ...inheritedMeta, ...parseMeta(list[i].meta), timeApprox: !real };
    out[i] = { ...list[i], at, meta };
  }
  return out;
}

export function parseDoubaoExport(stdout) {
  const raw = String(stdout ?? '').trim();
  if (!raw) return [];
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) throw new Fault(502, '豆包会话导出结果不是 JSON 数组');
  let list;
  try {
    list = JSON.parse(raw.slice(start, end + 1));
  } catch {
    throw new Fault(502, '豆包会话导出 JSON 解析失败');
  }
  if (!Array.isArray(list)) throw new Fault(502, '豆包会话导出结果不是 JSON 数组');
  const messages = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const query = typeof item.query === 'string' ? item.query.trim() : '';
    const response = typeof item.response === 'string' ? item.response.trim() : '';
    if (query) messages.push({ role: 'user', body: query });
    if (response) messages.push({ role: 'assistant', body: response });
  }
  return messages;
}

export function exportDoubaoHistory({ bin, cliSession, workdir, env = process.env, timeoutMs = EXPORT_TIMEOUT_MS }) {
  if (!bin || !cliSession) return Promise.reject(new Fault(400, '缺少豆包 CLI 路径或会话 ID'));
  const grouped = process.platform !== 'win32';
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, ['--export', String(cliSession)], {
      cwd: workdir || homedir(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: grouped,
      windowsHide: true,
    });
    let bytes = 0;
    let failure = null;
    let settled = false;
    const chunks = [];
    const kill = signal => {
      if (!child.pid) return;
      try { if (grouped) process.kill(-child.pid, signal); else child.kill(signal); } catch {}
    };
    const timer = setTimeout(() => {
      failure = new Fault(504, '读取豆包会话历史超时');
      kill('SIGTERM');
      setTimeout(() => kill('SIGKILL'), 1000).unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_EXPORT_BYTES && !failure) {
        failure = new Fault(502, '豆包会话导出内容过大，已停止读取');
        kill('SIGTERM');
      } else if (!failure) {
        chunks.push(chunk);
      }
    });
    child.stderr.resume();
    child.once('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(failure || new Fault(400, '无法启动豆包 CLI 读取会话历史'));
    });
    child.once('close', code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (failure) return rejectPromise(failure);
      if (code !== 0) return rejectPromise(new Fault(502, `豆包会话导出失败（退出码 ${code}），请确认已登录`));
      try {
        const stdout = Buffer.concat(chunks).toString('utf8');
        const parsed = parseDoubaoExport(stdout);
        // 保留 CLI 原始导出文本挂在数组上，供原始层留存（不影响 Array.isArray 判定）
        try { if (Array.isArray(parsed)) parsed.rawText = stdout; } catch {}
        resolvePromise(parsed);
      } catch (error) {
        rejectPromise(error);
      }
    });
  });
}

function validWorkdir(candidates) {
  for (const item of candidates) {
    let candidate = item;
    if (typeof candidate === 'function') { try { candidate = candidate(); } catch { continue; } }
    if (!candidate || typeof candidate !== 'string') continue;
    try {
      const real = realpathSync(resolvePath(candidate));
      if (parsePath(real).root === real) continue;
      if (statSync(real).isDirectory()) return real;
    } catch {}
  }
  return null;
}

export function createAgentSessionChat({
  mw,
  env = process.env,
  runTurn = runCliTurn,
  codexBus = null,
  doubaoBus = null,
  ruyiBus = null,
  resolve = resolveCli,
  listDoubao = listDoubaoCliSessions,
  runExport = exportDoubaoHistory,
  timeoutMs = Number(hubEnv('AGENTHUB_CHAT_TIMEOUT_MS', env) || hubEnv('AGENTHUB_BRIDGE_TIMEOUT_MS', env)) > 0
    ? Number(hubEnv('AGENTHUB_CHAT_TIMEOUT_MS', env) || hubEnv('AGENTHUB_BRIDGE_TIMEOUT_MS', env)) : 30 * 60_000,
  idleTimeoutMs = Number(hubEnv('AGENTHUB_CHAT_IDLE_TIMEOUT_MS', env)) > 0 ? Number(hubEnv('AGENTHUB_CHAT_IDLE_TIMEOUT_MS', env)) : 5 * 60_000,
  doubaoPermissionMode = hubEnv('AGENTHUB_DOUBAO_PERMISSION_MODE', env) || 'always_allow',
  doubaoBodyBatch = Number(hubEnv('AGENTHUB_DOUBAO_SYNC_EXPORT_BATCH', env)) > 0 ? Number(hubEnv('AGENTHUB_DOUBAO_SYNC_EXPORT_BATCH', env)) : 24,
  doubaoBodyConcurrency = 3,
  doubaoBodyStaleMs = 90_000,
  doubaoOpenStaleMs = 30_000,
  doubaoHotStaleMs = 30_000,
  liveIntervalMs = 200,
  fallbackWorkdir,
  onChanged,
  onEnabledChanged,
}) {
  const inFlight = new Set();
  const sendQueueDraining = new Set();
  const sendQueueRetryTimers = new Map();
  const runningTurns = new Map();
  const useCodexBus = adapter => adapter === 'codex' && Boolean(codexBus) && hubEnv('AGENTHUB_CODEX_TRANSPORT', env) !== 'exec';
  const useDoubaoAcp = adapter => adapter === 'doubao' && Boolean(doubaoBus) && !['exec', 'cli'].includes(String(hubEnv('AGENTHUB_DOUBAO_TRANSPORT', env) || '').toLowerCase());
  const useRuyiAcp = adapter => adapter === 'ruyi' && Boolean(ruyiBus) && !['off', 'disabled', 'none'].includes(String(hubEnv('AGENTHUB_RUYI_TRANSPORT', env) || '').toLowerCase());
  const emitChanged = payload => { try { onChanged?.(payload); } catch {} };
  const record = data => { try { mw.addNotice?.(data); } catch {} };

  let syncInFlight = null;

  /**
   * 扫描并入库如意本地会话（zstd JSONL）。syncAll 全量轮询与文件监听器定向触发共用本函数。
   * 返回成功入库的会话数；单个会话解析失败跳过，不影响其余会话。
   */
  async function syncRuyiHistory() {
    const ruyi = scanRuyiSessions({ env });
    if (!ruyi.available) return 0;
    if (ruyi.excludedIds?.length) {
      try { mw.removeExternalSessions('ruyi', ruyi.excludedIds); } catch {}
    }
    let ruyiCount = 0;
    for (const item of ruyi.items) {
      try {
        mw.syncExternalSessionHistory({
          agentType: 'ruyi',
          externalId: item.externalId,
          title: item.title,
          cwd: item.cwd,
          startedAt: item.startedAt,
          updatedAt: item.updatedAt,
          sourcePath: item.sourcePath,
          sourceMtime: item.sourceMtime,
          sourceSize: item.sourceSize,
          signature: item.signature,
          loadMessages: () => { const r = readRuyiSessionById(item.externalId, { env }); return { messages: r?.messages || [], toolEvents: r?.toolEvents || [] }; },
        });
        ruyiCount++;
      } catch { /* 单个会话损坏/写入中途：下轮再试 */ }
      if (ruyiCount % 20 === 0) await new Promise(resolve => setImmediate(resolve));
    }
    return ruyiCount;
  }

  let ruyiSyncInFlight = null;
  /** 文件监听防抖后调用：单飞定向同步如意，完成后通知渲染层刷新。 */
  function syncRuyiNow() {
    if (ruyiSyncInFlight) return ruyiSyncInFlight;
    ruyiSyncInFlight = (async () => {
      try {
        if (!mw.agentSessions().enabled) return { skipped: 'disabled', ruyiCount: 0 };
        const ruyiCount = await syncRuyiHistory();
        emitChanged({ reason: 'ruyi-fs', ruyiCount });
        return { ruyiCount };
      } catch (error) {
        record({ kind: 'warn', source: 'sync', title: '如意会话读取失败', body: error?.message || '读取失败' });
        return { ruyiCount: 0, error: error?.message || String(error) };
      } finally {
        ruyiSyncInFlight = null;
      }
    })();
    return ruyiSyncInFlight;
  }

  function syncAll({ includeDoubao = true, notifySummary = true } = {}) {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      const current = mw.agentSessions();
      if (!current.enabled) throw new Fault(409, '请先启用 Agent 会话历史同步');
      let next;
      try {
        next = mw.syncAgentSessions();
      } catch (error) {
        // 未安装 Codex CLI 时目录不存在：不阻断豆包 / WorkBuddy / 如意本地历史同步
        if (String(error?.message || '').includes('未找到 Codex 会话目录')) {
          next = { sync: { synced: 0, skipped: 0, renamed: 0, tooLarge: 0, truncated: false, handledFiles: 0, totalFiles: 0, errors: [] } };
        } else {
          throw error;
        }
      }
      let doubaoCount = 0;
      let doubaoBody = { exported: 0, failed: 0 };
      if (includeDoubao) {
        try {
          const list = await listDoubao({ env });
          rememberDoubaoListTimes(list);
          for (const item of list) {
            mw.upsertExternalSession({
              agentType: 'doubao',
              externalId: item.cliSession,
              title: item.title,
              cwd: item.workdir || undefined,
              updatedAt: item.updatedAt,
            });
            doubaoCount++;
          }
          doubaoBody = await syncDoubaoBodies(list);
        } catch (error) {
          const message = error instanceof Fault ? error.message : (error.message || '读取失败');
          record({ kind: 'warn', source: 'sync', title: '豆包会话列表读取失败', body: message });
        }
      }
      const localHistory = { workbuddyCount: 0, ruyiCount: 0, errors: 0 };
      if (includeDoubao) {
        try {
          const wb = scanWorkBuddySessions({ env });
          if (wb.available) {
            for (const item of wb.items) {
              try {
                mw.syncExternalSessionHistory({
                  agentType: 'workbuddy',
                  externalId: item.externalId,
                  title: item.title || undefined,
                  cwd: item.cwd,
                  updatedAt: item.updatedAt,
                  sourcePath: item.sourcePath,
                  sourceMtime: item.sourceMtime,
                  sourceSize: item.sourceSize,
                  sourcePinned: item.sourcePinned,
                  signature: item.signature,
                  loadMessages: () => readWorkBuddySessionMessages(item.sourcePath),
                });
                localHistory.workbuddyCount++;
              } catch { localHistory.errors++; }
              if (localHistory.workbuddyCount % 20 === 0) await new Promise(resolve => setImmediate(resolve));
            }
          }
        } catch (error) {
          record({ kind: 'warn', source: 'sync', title: 'WorkBuddy 会话读取失败', body: error?.message || '读取失败' });
        }
        try {
          localHistory.ruyiCount = await syncRuyiHistory();
        } catch (error) {
          record({ kind: 'warn', source: 'sync', title: '如意会话读取失败', body: error?.message || '读取失败' });
        }
      }
      const summary = formatSyncSummary(next.sync, doubaoCount, localHistory, doubaoBody);
      mw.setAgentSetting('agent_sync:last_auto_sync_at', Date.now());
      mw.setAgentSetting('agent_sync:last_auto_summary', summary);
      if (notifySummary) {
        const hasWarn = Boolean(next.sync.tooLarge || next.sync.truncated || next.sync.errors?.length);
        record({ kind: hasWarn ? 'warn' : 'success', source: 'sync', title: 'Agent 会话同步', body: summary });
      }
      emitChanged({ reason: 'sync' });
      return { ...mw.agentSessions(), sync: next.sync, doubaoCount, doubaoBodyExported: doubaoBody.exported, workbuddyCount: localHistory.workbuddyCount, ruyiCount: localHistory.ruyiCount, notice: summary };
    })().finally(() => { syncInFlight = null; });
    return syncInFlight;
  }

  async function toggleSync({ enabled }) {
    const nextEnabled = Boolean(enabled);
    mw.setAgentSync({ enabled: nextEnabled });
    try { onEnabledChanged?.(nextEnabled); } catch {}
    if (!nextEnabled) {
      record({ kind: 'info', source: 'sync', title: 'Agent 会话同步已关闭', body: '已关闭本地会话历史同步（Codex / 豆包 / WorkBuddy / 如意），已同步的会话记录仍保留。' });
      return mw.agentSessions();
    }
    try {
      return await syncAll();
    } catch (error) {
      mw.setAgentSync({ enabled: false });
      try { onEnabledChanged?.(false); } catch {}
      const message = error instanceof Fault ? error.message : '开启同步失败';
      record({ kind: 'error', source: 'sync', title: '开启会话同步失败', body: message });
      throw error;
    }
  }

  const exportInFlight = new Map();
  const DOUBAO_META_PREFIX = 'doubao_export_meta:';
  const DOUBAO_EMPTY_REPROBE_MS = 24 * 3600 * 1000;
  // 豆包时间口径版本：3 修正 --list +08:00 误按 UTC 解析（+8h）并改为内容真实变更才推进；4 修正超出前 300 条窗口会话 sourceUpdatedAt 缺失时回退 checkNow 的问题
  const DOUBAO_TIME_VERSION = 5;
  // 未合并本地 MAX 的纯上游 --list 时间缓存（DB source_mtime 被 upsertExternalSession 写成 MAX 后的值，可能残留旧污染，不可直接当纯源时间用）
  const doubaoCleanListTimes = new Map();
  let lastCleanListFetch = { at: 0, items: [] };

  function rememberDoubaoListTimes(list) {
    for (const item of Array.isArray(list) ? list : []) {
      if (item?.cliSession) doubaoCleanListTimes.set(String(item.cliSession), Number(item.updatedAt) || 0);
    }
  }

  async function freshDoubaoListTime(externalId) {
    const key = String(externalId || '');
    if (doubaoCleanListTimes.has(key)) return doubaoCleanListTimes.get(key);
    if (Date.now() - lastCleanListFetch.at < 30_000 && lastCleanListFetch.items.length) {
      const hit = lastCleanListFetch.items.find(x => String(x.cliSession) === key);
      if (hit) return Number(hit.updatedAt) || 0;
    }
    const list = await listDoubao({ env });
    rememberDoubaoListTimes(list);
    lastCleanListFetch = { at: Date.now(), items: Array.isArray(list) ? list : [] };
    return doubaoCleanListTimes.get(key) || 0;
  }

  function readDoubaoMeta(externalId) {
    try {
      const raw = mw.getAgentSetting(DOUBAO_META_PREFIX + externalId);
      if (!raw) return null;
      const parsed = JSON.parse(String(raw));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function writeDoubaoMeta(externalId, meta) {
    try { mw.setAgentSetting(DOUBAO_META_PREFIX + externalId, JSON.stringify(meta)); } catch {}
  }

  /**
   * 判断一个豆包会话是否缺正文或需要重导：
   * 除了源 updatedAt 推进外，还必须支持「内容过期 TTL 重检」——实测豆包云端会话 `--list` 的 updated_at
   * 会长时间停在旧时刻（而 --export 早已有新对话），只看 updatedAt 会导致永不重导、列表摘要停在旧消息。
   * 重导前仍先比对正文 sourceHash，内容未变则不重写消息表，成本只有一次只读导出。
   */
  function shouldExportDoubao({ cliSession, updatedAt }, sessionRow, now = Date.now(), { maxAgeMs = doubaoBodyStaleMs } = {}) {
    const meta = readDoubaoMeta(cliSession);
    const localCount = sessionRow ? Number(sessionRow.message_count || 0) : 0;
    if (!meta) return true;
    if (Number(meta.timeVersion || 0) < DOUBAO_TIME_VERSION) return true;
    if (Number(updatedAt || 0) > Number(meta.sourceUpdatedAt || 0)) return true;
    if (localCount === 0) {
      const lastCount = Number(meta.count || 0);
      if (lastCount > 0) return true;
      return now - Number(meta.exportedAt || 0) >= DOUBAO_EMPTY_REPROBE_MS;
    }
    const lastCheck = Number(meta.checkedAt || meta.exportedAt || 0);
    return maxAgeMs > 0 && now - lastCheck >= maxAgeMs;
  }

  /** 豆包单会话导出落库（单飞去重）：补单调时间戳、写导出签名元数据，空导出不清空已有非空缓存；sourceUpdatedAt 只记列表源时间，不取被 touchUpdated 刷新过的本地行时间 */
  function exportDoubaoIntoCache(sessionRow, listUpdatedAt = null) {
    const running = exportInFlight.get(sessionRow.id);
    if (running) return running;
    const task = (async () => {
      const bin = resolve('doubao', env);
      const cwd = validWorkdir([sessionRow.cwd, fallbackWorkdir, homedir()]);
      const raw = await runExport({ bin, cliSession: sessionRow.external_id, workdir: cwd, env });
      try {
        const rawText = Array.isArray(raw) ? raw.rawText : '';
        if (rawText) {
          mw.mwRawCaptureText?.({
            agentType: 'doubao', format: 'doubao-export-json',
            externalId: sessionRow.external_id, sourcePath: sessionRow.source_path || '',
            mtime: Date.now(), size: Buffer.byteLength(rawText), text: rawText, jsonLines: false,
          });
        }
      } catch {}
      const cleaned = (Array.isArray(raw) ? raw : []).filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.body ?? '').trim());
      const before = mw.agentSession({ id: sessionRow.id });
      const meta = readDoubaoMeta(sessionRow.external_id);
      const sourceHash = createHash('sha256').update(cleaned.map(m => `${m.role}\0${String(m.body)}`).join('\0')).digest('hex');
      const storedCleanListAt = doubaoCleanListTimes.get(String(sessionRow.external_id)) || 0;
      const sourceUpdatedAt = listUpdatedAt != null
        ? (Number(listUpdatedAt) || 0)
        : (storedCleanListAt > 0 ? storedCleanListAt : (Number(meta?.timeVersion) >= DOUBAO_TIME_VERSION ? (Number(meta.sourceUpdatedAt) || 0) : 0));
      const checkNow = Date.now();
      const localRealAt = before.messages.reduce((mx, m) => {
        const ext = String(m?.external_id || m?.externalId || '');
        return ext.startsWith('local:') && m.kind !== 'progress' && Number(m.at) > mx ? Number(m.at) : mx;
      }, 0);
      const timeVersionOk = Number(meta?.timeVersion || 0) >= DOUBAO_TIME_VERSION;
      const hashUnchanged = meta?.sourceHash === sourceHash && before.messages.length > 0;
      if (timeVersionOk && hashUnchanged) {
        // 内容未变的幂等重检：以当前内容首次真实变更到达时刻 meta.contentArrivedAt 为下界，不随检查时刻前漂也不被停滞源时间拉回
        const lastExistingAt = before.messages.reduce((mx, m) => (m.kind !== 'progress' && Number(m.at) > mx ? Number(m.at) : mx), 0);
        const authUpdatedAt = Math.max(sourceUpdatedAt || 0, localRealAt, lastExistingAt, Number(meta.contentArrivedAt) || 0) || checkNow;
        writeDoubaoMeta(sessionRow.external_id, { ...meta, sourceUpdatedAt, timeVersion: DOUBAO_TIME_VERSION, checkedAt: checkNow, exportedAt: meta.exportedAt || checkNow });
        mw.setSessionUpdatedAt(sessionRow.id, authUpdatedAt);
        return { detail: mw.agentSession({ id: sessionRow.id }), wrote: false };
      }
      // 写入路径分两种：
      // 1) 内容确有新增（sourceHash 变化）：新轮次产生在本轮检查窗口内，插值终点取真实发现时刻 checkNow，避免上游 --list 停滞把新消息拉回几小时前；
      // 2) 内容未变但旧口径迁移（timeVersion < 3，含清理旧 +8h 污染）：插值终点仍取真实源时间/本地直聊时间，绝不把老会话刷成当前时间。
      const hashChanged = Boolean(meta?.sourceHash) && meta.sourceHash !== sourceHash;
      const beforeLastAtInit = before.messages.reduce((mx, m) => (m.kind !== 'progress' && Number(m.at) > mx ? Number(m.at) : mx), 0);
      const interpEnd = hashChanged
        ? Math.max(sourceUpdatedAt || 0, localRealAt, checkNow)
        : (Math.max(sourceUpdatedAt || 0, localRealAt, Number(meta?.contentArrivedAt) || 0) || beforeLastAtInit || checkNow);
      const messages = withMonotonicTimes(cleaned, interpEnd, before.messages);
      const beforeLastAt = before.messages.reduce((mx, m) => (m.kind !== 'progress' && Number(m.at) > mx ? Number(m.at) : mx), 0);
      const stableAnchor = Math.max(sourceUpdatedAt || 0, localRealAt) || beforeLastAt || checkNow;
      if (!messages.length && before.messages.length) {
        const fallbackUpdated = stableAnchor;
        writeDoubaoMeta(sessionRow.external_id, { ...(meta || {}), timeVersion: DOUBAO_TIME_VERSION, checkedAt: checkNow, sourceUpdatedAt });
        mw.setSessionUpdatedAt(sessionRow.id, fallbackUpdated);
        return { detail: mw.agentSession({ id: sessionRow.id }), wrote: false };
      }
      const authUpdatedAt = hashChanged
        ? Math.max(sourceUpdatedAt || 0, localRealAt, checkNow)
        : (Math.max(sourceUpdatedAt || 0, localRealAt, Math.min(checkNow, Number(meta?.contentArrivedAt) || 0)) || beforeLastAt || checkNow);
      const updated = mw.replaceSessionMessages(sessionRow.id, messages, { updatedAt: authUpdatedAt });
      writeDoubaoMeta(sessionRow.external_id, {
        sourceUpdatedAt,
        sourceHash,
        timeVersion: DOUBAO_TIME_VERSION,
        contentArrivedAt: hashChanged ? checkNow : (Number(meta?.contentArrivedAt) || 0),
        exportedAt: hashUnchanged ? (meta?.exportedAt || checkNow) : checkNow,
        checkedAt: checkNow,
        count: messages.length,
      });
      return { detail: updated, wrote: messages.length > 0 };
    })().finally(() => {
      if (exportInFlight.get(sessionRow.id) === task) exportInFlight.delete(sessionRow.id);
    });
    exportInFlight.set(sessionRow.id, task);
    return task;
  }

  function doubaoCheckedAt(row) {
    const meta = readDoubaoMeta(row.external_id);
    return Number(meta?.checkedAt || meta?.exportedAt || 0);
  }

  /** 后台增量补齐豆包正文：按 updatedAt 降序优先补最近活跃会话，小并发池执行避免打满本机进程 */
  async function syncDoubaoBodies(list, { maxExports = doubaoBodyBatch, concurrency = doubaoBodyConcurrency } = {}) {
    const result = { exported: 0, failed: 0 };
    const limit = Math.max(0, Number(maxExports) || 0);
    if (!limit || !Array.isArray(list) || !list.length) return result;
    const rowsById = new Map();
    try {
      for (const s of mw.agentSessions().sessions) {
        if (s.agent_type === 'doubao') rowsById.set(s.external_id, s);
      }
    } catch { return result; }

    const now = Date.now();
    const candidates = [];
    for (const item of list) {
      const row = rowsById.get(item.cliSession);
      if (row && shouldExportDoubao({ cliSession: item.cliSession, updatedAt: item.updatedAt }, row, now)) candidates.push({ row, listUpdatedAt: item.updatedAt });
    }
    candidates.sort((a, b) => doubaoCheckedAt(a.row) - doubaoCheckedAt(b.row));
    const batch = candidates.slice(0, limit);
    let index = 0;
    const worker = async () => {
      while (index < batch.length) {
        const { row, listUpdatedAt } = batch[index++];
        try {
          const { wrote } = await exportDoubaoIntoCache(row, listUpdatedAt);
          if (wrote) result.exported++;
        } catch {
          result.failed++;
        }
        await new Promise(resolve => setImmediate(resolve));
      }
    };
    const workers = Array.from({ length: Math.max(1, Math.min(Number(concurrency) || 3, batch.length || 1)) }, () => worker());
    await Promise.all(workers);
    return result;
  }

  async function openSession({ id, refresh = false, includeTools = false } = {}) {
    let detail = mw.agentSession({ id, includeTools });
    // 新建未发首条消息的占位会话（external_id 以 auto: 开头）：直接返回本地空会话，不去上游读不存在的文件
    if (String(detail.session?.external_id || '').startsWith('auto:')) {
      return { ...detail, warning: '' };
    }
    if (LOCAL_HISTORY_TYPES.has(detail.session.agent_type)) {
      if (!refresh && detail.messages.length) return { ...detail, warning: '' };
      const running = exportInFlight.get(detail.session.id);
      if (running) {
        try { await running; } catch {}
        detail = mw.agentSession({ id, includeTools });
        if (detail.messages.length) return { ...detail, warning: '' };
      }
      const agentType = detail.session.agent_type;
      const label = AGENT_TYPE_LABELS[agentType] || agentType;
      const task = (async () => {
        const found = agentType === 'workbuddy'
          ? readWorkBuddySessionById(detail.session.external_id, { env })
          : readRuyiSessionById(detail.session.external_id, { env });
        if (!found) throw new Error('未在本机找到对应的原始会话文件（可能已删除或位于另一台电脑）');
        if (!found.messages.length) throw new Error('本地原始会话文件中未解析到有效对话正文');
        mw.syncExternalSessionHistory({
          agentType,
          externalId: detail.session.external_id,
          title: found.title || detail.session.title,
          cwd: found.cwd || detail.session.cwd,
          startedAt: found.startedAt,
          updatedAt: found.updatedAt,
          sourcePath: found.sourcePath,
          sourceMtime: found.sourceMtime,
          sourceSize: found.sourceSize,
          signature: found.signature,
          messages: found.messages,
          toolEvents: found.toolEvents || [],
          rawText: found.rawText,
        }, { force: true });
        return mw.agentSession({ id: detail.session.id, includeTools });
      })();
      exportInFlight.set(detail.session.id, task);
      try {
        const updated = await task;
        return { ...updated, warning: '' };
      } catch (error) {
        const message = error?.message || '读取本地会话文件失败';
        if (detail.messages.length) return { ...detail, warning: `${label} 历史刷新失败，展示本机缓存：` + message };
        throw new Fault(502, `读取 ${label} 本地会话失败：` + message);
      } finally {
        if (exportInFlight.get(detail.session.id) === task) exportInFlight.delete(detail.session.id);
      }
    }
    if (detail.session.agent_type !== 'doubao') {
      if (refresh && detail.session.agent_type === 'codex') {
        try {
          mw.syncAgentSessions({ paths: detail.session.source_path ? [detail.session.source_path] : [] });
          return { ...mw.agentSession({ id, includeTools }), warning: '' };
        } catch (error) {
          return { ...mw.agentSession({ id, includeTools }), warning: 'Codex 历史重读失败：' + (error?.message || '未知错误') };
        }
      }
      return { ...detail, warning: '' };
    }
    if (!refresh) {
      // 有缓存时先秒回缓存；超过 30 秒未重检（或无导出元数据）才重导一次。列表 updatedAt 由 syncHot/syncAll 比对，这里不拿本地行 updated_at 去比
      if (!shouldExportDoubao({ cliSession: detail.session.external_id, updatedAt: 0 }, detail.session, Date.now(), { maxAgeMs: doubaoOpenStaleMs })) {
        return { ...detail, warning: '' };
      }
      // 空会话刚确认过无正文（10 分钟内）不反复打 CLI
      const meta = readDoubaoMeta(detail.session.external_id);
      if (!detail.messages.length && meta && Number(meta.count) === 0 && Date.now() - Number(meta.exportedAt || 0) < 10 * 60_000) {
        return { ...detail, warning: '' };
      }
    }
    try {
      const cleanListAt = await freshDoubaoListTime(detail.session.external_id).catch(() => 0);
      const { detail: updated } = await exportDoubaoIntoCache(detail.session, cleanListAt > 0 ? cleanListAt : null);
      return { ...updated, warning: '' };
    } catch (error) {
      const message = error instanceof Fault ? error.message : (error.message || '导出失败');
      if (detail.messages.length) return { ...detail, warning: '豆包历史刷新失败，展示本机缓存：' + message };
      record({ kind: 'error', source: 'conversation', title: '会话历史读取失败', body: `${detail.session.title}：${message}` });
      throw new Fault(502, '读取豆包会话历史失败：' + message);
    }
  }

  function linkAbortSignal(externalSignal, controller) {
    if (!externalSignal) return () => {};
    const forward = () => controller.abort(externalSignal.reason || '执行已中止');
    if (externalSignal.aborted) forward();
    else externalSignal.addEventListener('abort', forward, { once: true });
    return () => externalSignal.removeEventListener('abort', forward);
  }

  async function executeSendTurn({ id, body, workdir, signal, userKind, userMeta, attachments, cliSessionOverride, lockStrategy } = {}) {
    const text = typeof body === 'string' ? body.trim() : '';
    const files = Array.isArray(attachments)
      ? attachments.filter(a => a && typeof a.path === 'string' && a.path).slice(0, 9)
      : [];
    if (!text && files.length === 0) throw new Fault(400, '请输入要发送的消息内容');
    if (text.length > 20000) throw new Fault(400, '消息内容不能超过 20000 字');
    const detail = mw.agentSession({ id });
    const session = detail.session;
    const adapter = session.agent_type;
    if (!SUPPORTED_CHAT_TYPES.has(adapter)) {
      throw new Fault(400, `${AGENT_TYPE_LABELS[adapter] || adapter} 类型会话暂不支持直接 CLI 通信（当前支持 Codex、豆包与如意）`);
    }
    if (adapter === 'ruyi' && !useRuyiAcp('ruyi')) {
      throw new Fault(503, '如意 ACP 通道未启用或不可用，请重启 Compere 桌面端后重试');
    }
    if (inFlight.has(session.id)) { const e = chatBusy('该会话上一条消息还在处理中，请稍候'); e.fromQueueGate = true; throw e; }
    const viaCodexBus = useCodexBus(adapter);
    const viaDoubaoAcp = useDoubaoAcp(adapter);
    const viaRuyiAcp = useRuyiAcp(adapter);
    const rawTargetSession = cliSessionOverride || session.external_id;
    const isPendingPlaceholder = String(rawTargetSession || '').startsWith('auto:');
    const targetCliSession = isPendingPlaceholder ? 'auto' : rawTargetSession;
    if (viaCodexBus) {
      const busy = codexBus.isThreadBusy(targetCliSession);
      if (busy) { const e = codexBus.busyError(targetCliSession, busy); if (e && !e.code) e.code = 'chat-busy'; throw e; }
    }
    if (viaDoubaoAcp && targetCliSession && targetCliSession !== 'auto' && doubaoBus.isSessionBusy?.(targetCliSession)) {
      throw chatBusy('豆包会话 ' + String(targetCliSession).slice(0, 8) + ' 正在处理上一条消息，请稍候再发送');
    }
    if (viaRuyiAcp && targetCliSession && targetCliSession !== 'auto' && ruyiBus.isSessionBusy?.(targetCliSession)) {
      throw chatBusy('如意会话正在处理上一条消息，请稍候再发送');
    }
    const targetDir = validWorkdir([workdir, session.cwd, fallbackWorkdir, homedir()]);
    if (!targetDir) throw new Fault(400, '找不到可用的工作目录来续接该 CLI 会话');
    const label = AGENT_TYPE_LABELS[adapter];
    const bin = adapter === 'ruyi' ? '' : resolve(adapter, env);
    const turnId = randomUUID();
    const liveExternalId = `local:turn-live-${turnId}`;
    const controller = new AbortController();
    const lockSkipController = new AbortController();
    const unlink = linkAbortSignal(signal, controller);
    inFlight.add(session.id);
    runningTurns.set(session.id, {
      controller,
      turnId,
      skipLockWait: () => {
        if (lockSkipController.signal.aborted) return false;
        lockSkipController.abort('skip-lock-wait');
        try {
          mw.updateLocalMessage(liveExternalId, {
            body: '⏭️ 已跳过等待，正在继续；若原线程仍被占用，将立即改用临时分支代跑…\n回复仍会写回本会话，不会新建可见会话。',
            kind: 'progress',
            meta: { turnId, status: 'running', steps: [], lockWaiting: false, lockSkipped: true, startedAt },
          });
          emitLive(false);
        } catch {}
        return true;
      },
    });

    const isImgFile = f => String(f.mime || '').toLowerCase().startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name || f.path);
    const displayBody = text || files.map(f => `${isImgFile(f) ? '[图片]' : '[文件]'} ${f.name}`).join('\n');
    const mergedUserMeta = files.length
      ? {
          ...(userMeta && typeof userMeta === 'object' ? userMeta : {}),
          images: files.filter(isImgFile).map(f => ({ src: f.path, name: f.name })),
          files: files.map(f => ({ name: f.name, path: f.path, size: Number(f.size) || 0, mime: String(f.mime || '') })),
        }
      : userMeta;
    const effectiveUserKind = files.length ? 'chat' : userKind;
    const attachmentPrompt = files.length
      ? [
          `${text ? '\n\n' : ''}[用户从手机发送了 ${files.length} 个附件，文件已保存到本机电脑磁盘，请使用本地工具读取/查看后处理：]`,
          ...files.map((f, i) => `${i + 1}. 文件名：${f.name}（大小 ${Number(f.size) || 0} 字节${isImgFile(f) ? '，图片可用 view_image 等工具直接查看' : ''}）\n   本机绝对路径：${f.path}`),
          ...(text ? [] : ['请查看并处理上述附件（概括核心内容或按文件类型提取关键信息），如有不清楚的先说明。']),
        ].join('\n')
      : '';
    const cliPrompt = text + attachmentPrompt;

    mw.appendSessionMessages(session.id, [
      { role: 'user', body: displayBody, at: Date.now(), externalId: `local:turn-user-${turnId}`, ...(effectiveUserKind ? { kind: effectiveUserKind, meta: mergedUserMeta } : {}) },
      {
        role: 'assistant', body: viaDoubaoAcp ? '豆包 ACP 常驻通道正在思考与回复…（实时同步执行过程，可随时打断）' : viaRuyiAcp ? '如意 ACP 通道正在思考与回复…（实时同步执行过程，可随时打断）' : '正在通过本机 CLI 思考与回复…（下方将实时同步执行过程）', kind: 'progress',
        externalId: liveExternalId,
        at: Date.now() + 1,
        meta: { turnId, status: 'running', steps: [], startedAt: Date.now() },
      },
    ]);
    emitChanged({ reason: 'chat-start', sessionId: session.id, turnId });

    const startedAt = Date.now();
    let usedDoubaoCliFallback = false;
    // 流式快照落库后节流推送渲染层（默认 400ms），让 Hub 发消息后无需等整轮结束即可看到过程与增量回复；
    // 完成帧立即推送，最终全量结果仍以 sendMessage 返回值与 chat 事件为准。
    let lastLiveEmitAt = 0;
    const emitLive = (finished) => {
      const nowTs = Date.now();
      if (!finished && nowTs - lastLiveEmitAt < 400) return;
      lastLiveEmitAt = nowTs;
      emitChanged({ reason: finished ? 'chat-live-done' : 'chat-live', sessionId: session.id, turnId, live: !finished });
    };
    const tracker = createLiveTurnTracker({
      adapter: (viaDoubaoAcp || viaRuyiAcp) ? 'doubao-acp' : adapter,
      intervalMs: liveIntervalMs,
      onUpdate: ({ body: liveBody, meta, live }) => {
        const finished = live === false;
        mw.updateLocalMessage(liveExternalId, {
          body: liveBody,
          kind: meta?.status === 'running' && !finished ? 'progress' : 'chat',
          at: finished ? Math.max(startedAt + 1, Date.now()) : undefined,
          meta: finished ? { ...(meta || {}), timeApprox: false } : meta,
        });
        emitLive(finished);
      },
    });

    // Hub 直聊默认 chat-auto：先等原线程写锁释放，超时只用 ephemeral 临时分支代跑，
    // 绝不在 Codex 桌面侧边栏创建持久「· 手机分支」会话。可用环境变量回退旧策略。
    const codexLockStrategy = String(lockStrategy || hubEnv('COMPERE_CODEX_CHAT_LOCK_STRATEGY', env) || 'chat-auto').toLowerCase();
    const codexLockWaitMs = Number(hubEnv('COMPERE_CODEX_CHAT_LOCK_WAIT_MS', env)) || 15_000;
    const onCodexLockWait = viaCodexBus ? info => {
      try {
        const waitedSec = Math.round((info?.waitedMs || 0) / 1000);
        const budgetSec = Math.round((info?.budgetMs || codexLockWaitMs) / 1000);
        mw.updateLocalMessage(liveExternalId, {
          body: `⏳ 原会话正被 Codex 桌面端占用写锁，正在等待释放（已等 ${waitedSec}s / 上限 ${budgetSec}s）…\n`
            + '超时将自动改用不会出现在 Codex 侧边栏的临时分支代跑，回复仍写回本会话，不会新建可见会话。',
          kind: 'progress',
          meta: { turnId, status: 'running', steps: [], lockWaiting: true, lockWaitAt: Date.now(), startedAt },
        });
        emitLive(false);
      } catch {}
    } : null;
    try {
      const invokeTurn = viaCodexBus
        ? args => codexBus.runTurn({ ...args, source: 'chat', label: session.title })
        : viaDoubaoAcp
          ? args => doubaoBus.runTurn({ ...args, label: session.title })
          : viaRuyiAcp
            ? args => ruyiBus.runTurn({ ...args, label: session.title })
            : runTurn;
      const turnArgs = {
        adapter,
        bin,
        cliSession: targetCliSession,
        workdir: viaRuyiAcp ? (session.cwd || targetDir) : targetDir,
        prompt: cliPrompt,
        env,
        timeoutMs,
        idleTimeoutMs,
        ...(adapter === 'codex' || viaRuyiAcp ? { model: session.model || '', effort: session.effort || '' } : {}),
        permissionMode: adapter === 'doubao' ? doubaoPermissionMode : undefined,
        outputFormat: adapter === 'doubao' ? 'stream-json' : undefined,
        signal: controller.signal,
        onEvent: tracker.onLine,
        // 仅供写锁自动 fork 临时分支时补充最近 Hub 轮次上下文（平时直连原线程不消费）。
        contextFallback: (viaCodexBus || viaRuyiAcp) ? buildHubContextFallback(detail.messages, `local:turn-user-${turnId}`) : '',
        ...(viaCodexBus ? {
          lockStrategy: codexLockStrategy,
          queueTimeoutMs: codexLockWaitMs,
          onLockWait: onCodexLockWait,
          skipLockWaitSignal: lockSkipController.signal,
        } : {}),
      };
      let result;
      try {
        result = await invokeTurn(turnArgs);
      } catch (turnErr) {
        // 云端/跨设备豆包会话不在本设备 ACP 索引（session/load -32002）且尚未发出 prompt：安全回退旧 --resume 通道。
        if (viaDoubaoAcp && !controller.signal.aborted && turnErr?.status === 404 && turnErr.acpFallbackSafe !== false && turnArgs.cliSession !== 'auto') {
          usedDoubaoCliFallback = true;
          tracker.onLine(JSON.stringify({ sessionId: turnArgs.cliSession, acpFallbackNote: '该会话不在本机 ACP 索引（云端/跨设备会话），已自动改用 CLI --resume 续接' }));
          record({
            kind: 'info', source: 'conversation', title: '豆包会话已自动改用 CLI 续接',
            body: `${session.title}：不在本机 ACP 索引（云端或跨设备会话），已自动使用豆包 CLI --resume 执行。`,
          });
          result = await runTurn(turnArgs);
        } else {
          throw turnErr;
        }
      }
      const reply = String(typeof result === 'string' ? result : result?.text ?? '').trim();
      if (!reply) throw new Fault(502, `${label} CLI 没有返回文本回复，未写入会话记录`);
      const durationMs = Date.now() - startedAt;
      let currentSessionId = session.id;
      let boundExternalId = session.external_id;
      if (String(session.external_id || '').startsWith('auto:')) {
        const upstreamId = String(result?.sessionId || result?.cliSession || tracker.state?.sessionId || '').trim();
        if (upstreamId && upstreamId !== 'auto' && !upstreamId.startsWith('auto:')) {
          const bound = mw.bindPendingSessionExternalId({ id: session.id, externalId: upstreamId });
          if (bound?.id) currentSessionId = bound.id;
          boundExternalId = upstreamId;
        }
      }
      await tracker.finish(reply, {
        status: 'completed',
        durationMs,
        ...(result && typeof result === 'object' && result.viaFork
          ? {
              forked: true,
              forkThreadId: String(result.forkThreadId || ''),
              ephemeralFork: Boolean(result.ephemeralFork),
            }
          : {}),
      });
      if (viaRuyiAcp && !controller.signal.aborted) {
        // 写句柄已由 ruyiBus 释放、会话日志已落盘：立即回读原始文件同步正文与工具块（与 local: 消息按 role+body 去重）
        try {
          const found = readRuyiSessionById(boundExternalId, { env });
          if (found?.messages?.length) {
            mw.syncExternalSessionHistory({
              agentType: 'ruyi', externalId: boundExternalId,
              title: found.title || session.title, cwd: found.cwd || session.cwd,
              startedAt: found.startedAt, updatedAt: found.updatedAt,
              sourcePath: found.sourcePath, sourceMtime: found.sourceMtime, sourceSize: found.sourceSize,
              signature: found.signature, messages: found.messages, toolEvents: found.toolEvents || [],
            }, { force: true });
          }
        } catch {}
      }
      const updated = mw.agentSession({ id: currentSessionId });
      emitChanged({ reason: 'chat', sessionId: currentSessionId });
      return { ...updated, reply, turnId };
    } catch (error) {
      if (viaRuyiAcp && error?.orphanSession && session.external_id) {
        // 原始会话文件已被删除（不可恢复）：连同本地残留消息一并从列表移除，不再往已失效会话写失败气泡以免重建记录
        try { mw.removeExternalSessions('ruyi', [session.external_id]); } catch {}
        try {
          record({
            kind: 'info', source: 'conversation', title: '如意失效会话已清理',
            body: `${session.title}：原始会话文件已不存在，已自动从会话列表移除。`,
          });
        } catch {}
        emitChanged({ reason: 'chat', sessionId: session.id });
        throw new Fault(404, error.message || '这条如意会话的原始文件已不存在，无法继续对话，请新建如意会话');
      }
      const aborted = controller.signal.aborted || error?.status === 499;
      const timedOut = !aborted && error?.status === 504;
      const rawMsg = error instanceof Fault ? error.message : `${label} CLI 通信异常，请稍后重试`;
      const snap = tracker.state ? streamStateSnapshot(tracker.state) : { currentText: '', steps: [] };
      let note = aborted
        ? '已被手动打断，本轮已停止'
        : timedOut
          ? `${label} ${useCodexBus(adapter) ? 'app-server' : usedDoubaoCliFallback ? 'CLI' : (viaDoubaoAcp || viaRuyiAcp) ? 'ACP' : 'CLI'} 超时已自动停止，可检查后重试或继续发送`
          : rawMsg;
      if (!aborted && !timedOut && error?.status === 409 && /正在 Codex 桌面|active writer|占用写锁/.test(rawMsg)) {
        const shortId = String(session.external_id || '').slice(0, 8);
        note = `Codex 会话 ${shortId} 占用写锁（由 Codex 桌面或其他客户端后台进程以文件锁常驻持有，仅切走标签页不会释放写锁）。默认已支持自动在临时分支带完整上下文代执行，本次为临时分支也执行失败或未开启；可稍后点「重试」或「重试交接」，也可先在 Codex 桌面关闭该会话标签页后重新发送，或通过「@ 智能体交接」选择「新建 Codex 会话」派发到独立新线程执行。`;
      }
      const partial = String(snap.currentText || '').trim();
      const finalBody = partial ? `${partial}\n\n> ⚠️ ${note}` : `> ⚠️ ${note}`;
      await tracker.finish(finalBody, { status: aborted ? 'interrupted' : 'failed', error: note, partial: Boolean(partial), durationMs: Date.now() - startedAt });
      record({
        kind: aborted ? 'info' : 'error', source: 'conversation',
        title: aborted ? `${label} 会话回复已被打断` : `${label} 会话消息发送失败`,
        body: `${session.title}：${note}`,
      });
      throw new Fault(aborted ? 499 : (timedOut ? 504 : (error instanceof Fault ? error.status || 502 : 502)), note);
    } finally {
      unlink();
      inFlight.delete(session.id);
      if (runningTurns.get(session.id)?.turnId === turnId) runningTurns.delete(session.id);
      emitChanged({ reason: 'chat-done', sessionId: session.id });
      queueMicrotask(() => { void drainSendQueue(session.id); });
    }
  }


  function recentProjectWorkdir() {
    try {
      const home = homedir();
      for (const item of mw.agentSessions({})?.sessions || []) {
        const c = item?.cwd;
        if (!c || c === home) continue;
        const real = validWorkdir([c]);
        if (real && real !== home) return real;
      }
    } catch {}
    return '';
  }

  function defaultWorkdir() {
    return validWorkdir([fallbackWorkdir, recentProjectWorkdir(), homedir()]) || homedir();
  }

  /** 解析新建会话的显式工作目录：已存在的目录原样使用；不存在的新目录只允许建在电脑用户目录内并自动创建。 */
  function resolveExplicitWorkdir(rawWorkdir) {
    const text = String(rawWorkdir || '').trim();
    if (!text) return defaultWorkdir();
    const existing = validWorkdir([text]);
    if (existing) return existing;
    if (text.includes('\0') || text.length > 1000) throw new Fault(400, '目录路径不合法');
    const home = realpathSync(homedir());
    const candidate = resolvePath(text === '~' ? home : text.startsWith('~/') ? resolvePath(home, text.slice(2)) : text);
    let ancestor = candidate;
    let st = null;
    for (;;) {
      try { st = statSync(ancestor); break; } catch {}
      const parent = dirnamePath(ancestor);
      if (parent === ancestor) throw new Fault(403, '新建目录只能创建在电脑用户目录内');
      ancestor = parent;
    }
    if (!st.isDirectory()) throw new Fault(400, '上级路径不是文件夹');
    const realAnc = realpathSync(ancestor);
    if (realAnc !== home && !realAnc.startsWith(home + pathSep)) throw new Fault(403, '新建目录只能创建在电脑用户目录内');
    const leaf = basenamePath(candidate);
    if (!leaf || leaf === '.' || leaf === '..' || leaf.startsWith('.')) throw new Fault(400, '目录名不能为特殊目录或以点号开头');
    try { mkdirSync(candidate, { recursive: true }); } catch { throw new Fault(400, '创建目录失败：无权限或路径不可用'); }
    const realNew = realpathSync(candidate);
    if (realNew !== home && !realNew.startsWith(home + pathSep)) throw new Fault(403, '新建目录只能创建在电脑用户目录内');
    return realNew;
  }

  function createWorkdir({ parent = '', name = '' } = {}) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Fault(400, '请输入文件夹名称');
    if (cleanName.length > 100) throw new Fault(400, '文件夹名称不能超过 100 个字符');
    if (/[/\\]/.test(cleanName) || cleanName === '.' || cleanName === '..' || cleanName.startsWith('.')) {
      throw new Fault(400, '文件夹名称不能包含斜杠或以点号开头');
    }
    const home = realpathSync(homedir());
    const base = typeof parent === 'string' && parent.trim() ? resolveExplicitWorkdir(parent.trim()) : defaultWorkdir();
    if (base !== home && !base.startsWith(home + pathSep)) throw new Fault(403, '只能在电脑用户目录内新建文件夹');
    const full = resolvePath(base, cleanName);
    let existed = false;
    try { existed = statSync(full).isDirectory(); } catch {}
    const real = resolveExplicitWorkdir(full);
    return { path: real, current: real, parent: base, existed };
  }

  function browseWorkdir({ path: rawPath } = {}) {
    const home = realpathSync(homedir());
    const fallback = defaultWorkdir();
    let target = typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : fallback;
    if (target === '~') target = home;
    else if (target.startsWith('~/')) target = resolvePath(home, target.slice(2));
    let real;
    try { real = realpathSync(resolvePath(target)); } catch { throw new Fault(400, '该目录在电脑上不存在'); }
    if (real !== home && !real.startsWith(home + pathSep)) throw new Fault(403, '为保护隐私，仅支持浏览电脑用户目录内的文件夹');
    if (!statSync(real).isDirectory()) throw new Fault(400, '所选路径不是文件夹');
    const parentDir = real === home ? null : dirnamePath(real);
    const safeParent = parentDir && (parentDir === home || parentDir.startsWith(home + pathSep)) ? parentDir : null;
    const entries = [];
    for (const ent of readdirSync(real, { withFileTypes: true })) {
      if (ent.name.startsWith('.') || ent.name === 'node_modules') continue;
      const full = resolvePath(real, ent.name);
      let isDir = ent.isDirectory();
      if (!isDir && ent.isSymbolicLink()) { try { isDir = statSync(full).isDirectory(); } catch {} }
      if (!isDir) continue;
      // 符号链接若指向用户目录外则跳过，防越界
      try { const rp = realpathSync(full); if (rp !== home && !rp.startsWith(home + pathSep)) continue; } catch { continue; }
      let isGit = false;
      try { isGit = statSync(resolvePath(full, '.git')).isDirectory(); } catch {}
      entries.push({ name: ent.name, path: full, isGit });
    }
    entries.sort((a, b) => Number(b.isGit) - Number(a.isGit) || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    const recents = [];
    const seen = new Set();
    try {
      for (const item of mw.agentSessions({})?.sessions || []) {
        const c = item?.cwd;
        if (!c || c === home) continue;
        const realC = validWorkdir([c]);
        if (!realC || realC === home || seen.has(realC)) continue;
        seen.add(realC);
        recents.push(realC);
        if (recents.length >= 10) break;
      }
    } catch {}
    return { current: real, parent: safeParent, home, defaultDir: fallback, recents, dirs: entries.slice(0, 100), truncated: entries.length > 100 };
  }

  async function createSession({ agentType = 'codex', title = '', workdir = '' } = {}) {
    const adapter = String(agentType || '').trim();
    if (!SUPPORTED_CHAT_TYPES.has(adapter)) {
      throw new Fault(400, `${AGENT_TYPE_LABELS[adapter] || adapter || '该'} 类型暂不支持新建直聊会话（当前支持 Codex、豆包与如意；WorkBuddy 仅同步只读）`);
    }
    const targetDir = resolveExplicitWorkdir(workdir) || homedir();
    const row = mw.createPendingSession({
      agentType: adapter,
      title: String(title || '').trim().slice(0, 80),
      cwd: targetDir,
    });
    emitChanged({ reason: 'session-created', sessionId: row.id });
    return mw.agentSession({ id: row.id });
  }

  async function sendNewSessionTurn({ agentType = 'codex', title, body, workdir, signal, userKind, userMeta } = {}) {
    const adapter = agentType === 'doubao' ? 'doubao' : 'codex';
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new Fault(400, '请输入要发送的消息内容');
    if (text.length > 20000) throw new Fault(400, '消息内容不能超过 20000 字');
    const targetDir = validWorkdir([workdir, fallbackWorkdir, homedir()]);
    if (!targetDir) throw new Fault(400, '找不到可用的工作目录来启动新会话');
    const label = AGENT_TYPE_LABELS[adapter];
    const bin = resolve(adapter, env);
    const controller = new AbortController();
    const unlink = linkAbortSignal(signal, controller);
    const startedAt = Date.now();
    const viaDoubaoAcp = useDoubaoAcp(adapter);
    const tracker = createLiveTurnTracker({ adapter: viaDoubaoAcp ? 'doubao-acp' : adapter, intervalMs: liveIntervalMs, onUpdate: () => {} });
    try {
      const invokeTurn = useCodexBus(adapter)
        ? args => codexBus.runTurn({ ...args, source: 'chat', label: String(title || text).slice(0, 60) })
        : viaDoubaoAcp
          ? args => doubaoBus.runTurn({ ...args, label: String(title || text).slice(0, 60) })
          : runTurn;
      const result = await invokeTurn({
        adapter, bin, cliSession: 'auto', workdir: targetDir, prompt: text, env,
        threadTitle: String(title || text).slice(0, 60),
        timeoutMs, idleTimeoutMs,
        permissionMode: adapter === 'doubao' ? doubaoPermissionMode : undefined,
        outputFormat: adapter === 'doubao' ? 'stream-json' : undefined,
        signal: controller.signal,
        onEvent: tracker.onLine,
      });
      const reply = String(typeof result === 'string' ? result : result?.text ?? '').trim();
      const cliSession = String(result?.cliSession || tracker.state.sessionId || '').trim();
      if (!reply || !cliSession || cliSession === 'auto') throw new Fault(502, `${label} CLI 未返回完整的新会话回复或会话 ID`);
      await tracker.finish(reply, { status: 'completed', durationMs: Date.now() - startedAt });
      const row = mw.upsertExternalSession({ agentType: adapter, externalId: cliSession, title: String(title || text).slice(0, 60), cwd: targetDir });
      const finishedAt = Math.max(startedAt + 1, Date.now());
      const turnTag = `n${startedAt.toString(36)}`;
      mw.appendSessionMessages(row.id, [
        { role: 'user', body: text, at: startedAt, externalId: `local:turn-user-${turnTag}`, ...(userKind ? { kind: userKind } : {}), meta: { timeApprox: false, ...(userMeta && typeof userMeta === 'object' ? userMeta : {}) } },
        { role: 'assistant', body: reply, at: finishedAt, externalId: `local:turn-live-${turnTag}`, meta: { steps: tracker.state.steps.slice(-40), durationMs: finishedAt - startedAt, status: 'completed', timeApprox: false } },
      ]);
      emitChanged({ reason: 'chat', sessionId: row.id });
      return { sessionId: row.id, sessionTitle: row.title, reply, cliSession };
    } catch (error) {
      const aborted = controller.signal.aborted || error?.status === 499;
      const rawMsg = error instanceof Fault ? error.message : `${label} CLI 通信异常`;
      throw new Fault(aborted ? 499 : (error instanceof Fault ? error.status || 502 : 502), aborted ? '已被手动打断' : rawMsg);
    } finally {
      unlink();
    }
  }

  function interrupt({ id } = {}) {
    const entry = runningTurns.get(String(id || ''));
    if (!entry) return { interrupted: false, sessionId: String(id || '') };
    entry.controller.abort('已被用户在 Hub 手动打断');
    return { interrupted: true, sessionId: id, turnId: entry.turnId };
  }

  function skipLockWait({ id } = {}) {
    const entry = runningTurns.get(String(id || ''));
    if (!entry?.skipLockWait) return { skipped: false, sessionId: String(id || '') };
    const skipped = entry.skipLockWait();
    return { skipped, sessionId: id, turnId: entry.turnId };
  }

  let hotSyncInFlight = null;

  /**
   * 热会话轻量高频同步（默认由桌面主进程每 20 秒调用）：
   * 只查豆包第一页 50 条元数据并对源有新消息的活跃会话补导（单轮最多 maxDoubao 个），
   * 同时按签名检查最近 hotWindowMs 内有更新的 WorkBuddy/如意本地文件；不写消息中心通知。
   */
  function syncHot({ maxDoubao = 4, hotWindowMs = 10 * 60 * 1000 } = {}) {
    if (hotSyncInFlight) return hotSyncInFlight;
    if (syncInFlight) return Promise.resolve({ skipped: 'sync-running' });
    hotSyncInFlight = (async () => {
      if (!mw.agentSessions().enabled) return { skipped: 'disabled' };
      const now = Date.now();
      const stats = { doubaoChecked: 0, doubaoExported: 0, localChanged: 0 };
      try {
        const list = await listDoubao({ env, maxPages: 1, pageSize: 50 });
        rememberDoubaoListTimes(list);
        const firstPage = (Array.isArray(list) ? list : []).slice(0, 50);
        for (const item of firstPage) {
          mw.upsertExternalSession({ agentType: 'doubao', externalId: item.cliSession, title: item.title, cwd: item.workdir || undefined, updatedAt: item.updatedAt });
        }
        stats.doubaoChecked = firstPage.length;
        const rowsById = new Map();
        for (const s of mw.agentSessions().sessions) {
          if (s.agent_type === 'doubao') rowsById.set(s.external_id, s);
        }
        const candidates = firstPage
          .map(i => ({ row: rowsById.get(i.cliSession), listUpdatedAt: i.updatedAt }))
          .filter(c => c.row && shouldExportDoubao({ cliSession: c.row.external_id, updatedAt: c.listUpdatedAt }, c.row, now, { maxAgeMs: doubaoHotStaleMs }))
          .sort((a, b) => doubaoCheckedAt(a.row) - doubaoCheckedAt(b.row))
          .slice(0, Math.max(1, maxDoubao));
        for (const { row, listUpdatedAt } of candidates) {
          try { const { wrote } = await exportDoubaoIntoCache(row, listUpdatedAt); if (wrote) stats.doubaoExported++; } catch {}
          await new Promise(resolve => setImmediate(resolve));
        }
      } catch {}

      for (const kind of ['workbuddy', 'ruyi']) {
        try {
          const scan = kind === 'workbuddy' ? scanWorkBuddySessions({ env }) : scanRuyiSessions({ env });
          if (!scan.available) continue;
          for (const item of (scan.items || [])) {
            if (now - Number(item.updatedAt || 0) > hotWindowMs) continue;
            try {
              const r = mw.syncExternalSessionHistory({
                agentType: kind,
                externalId: item.externalId,
                title: item.title || undefined,
                cwd: item.cwd,
                startedAt: item.startedAt,
                updatedAt: item.updatedAt,
                sourcePath: item.sourcePath,
                sourceMtime: item.sourceMtime,
                sourceSize: item.sourceSize,
                sourcePinned: item.sourcePinned,
                signature: item.signature,
                loadMessages: kind === 'workbuddy'
                  ? () => readWorkBuddySessionMessages(item.sourcePath)
                  : () => { const r = readRuyiSessionById(item.externalId, { env }); return { messages: r?.messages || [], toolEvents: r?.toolEvents || [], rawText: r?.rawText || '' }; },
              });
              if (r.changed) stats.localChanged++;
            } catch {}
          }
        } catch {}
      }
      if (stats.doubaoExported || stats.localChanged) emitChanged({ reason: 'hot-sync' });
      return stats;
    })().finally(() => { hotSyncInFlight = null; });
    return hotSyncInFlight;
  }


  function peekExternalBusy(session, targetCliSession) {
    const adapter = session.agent_type;
    if (useCodexBus(adapter) && targetCliSession && codexBus.isThreadBusy(targetCliSession)) return true;
    if (useDoubaoAcp(adapter) && targetCliSession && targetCliSession !== 'auto' && doubaoBus.isSessionBusy?.(targetCliSession)) return true;
    if (useRuyiAcp(adapter) && targetCliSession && targetCliSession !== 'auto' && ruyiBus.isSessionBusy?.(targetCliSession)) return true;
    return false;
  }

  function scheduleQueueRetry(sessionId, delayMs = 5000) {
    if (sendQueueRetryTimers.has(sessionId)) return;
    const t = setTimeout(() => {
      sendQueueRetryTimers.delete(sessionId);
      void drainSendQueue(sessionId);
    }, delayMs);
    t.unref?.();
    sendQueueRetryTimers.set(sessionId, t);
  }

  async function drainSendQueue(sessionId) {
    if (!sessionId || sendQueueDraining.has(sessionId) || typeof mw.nextQueuedSend !== 'function') return;
    sendQueueDraining.add(sessionId);
    let deferToTimer = false;
    try {
      while (!inFlight.has(sessionId)) {
        const next = mw.nextQueuedSend(sessionId);
        if (!next) break;
        let detail;
        try { detail = mw.agentSession({ id: sessionId }); } catch { mw.markSendQueueStatus(next.id, 'failed', '会话不存在'); continue; }
        // 外部总线占用时不写失败气泡，保持 queued 并 5 秒后重试
        if (peekExternalBusy(detail.session, detail.session.external_id)) {
          deferToTimer = true;
          scheduleQueueRetry(sessionId, 5000);
          break;
        }
        mw.markSendQueueStatus(next.id, 'running');
        try {
          await executeSendTurn({
            id: sessionId, body: next.body, workdir: next.workdir || undefined,
            attachments: Array.isArray(next.attachments) ? next.attachments : [],
            userKind: next.user_kind || undefined,
            userMeta: next.user_meta_json ? (() => { try { return JSON.parse(next.user_meta_json); } catch { return undefined; } })() : undefined,
          });
          mw.markSendQueueStatus(next.id, 'done');
        } catch (err) {
          if (err?.fromQueueGate) {
            deferToTimer = true;
            mw.requeueSendQueueItem(next.id);
            scheduleQueueRetry(sessionId, 5000);
            break;
          }
          mw.markSendQueueStatus(next.id, 'failed', err?.message || '队列消息执行失败');
        }
      }
    } finally {
      sendQueueDraining.delete(sessionId);
      // 若执行失败或外部提前插入了消息，仍有剩余队列且当前无 inFlight 时兜底继续
      if (!deferToTimer && !inFlight.has(sessionId) && typeof mw.countQueuedAgentSends === 'function' && mw.countQueuedAgentSends(sessionId) > 0) {
        queueMicrotask(() => { void drainSendQueue(sessionId); });
      }
    }
  }

  async function sendMessage(options = {}) {
    const { id, body, attachments, queue = false } = options;
    const text = typeof body === 'string' ? body.trim() : '';
    const files = Array.isArray(attachments) ? attachments : [];
    if (!text && files.length === 0) throw new Fault(400, '请输入要发送的消息内容');
    if (text.length > 20000) throw new Fault(400, '消息内容不能超过 20000 字');
    let detail;
    try { detail = mw.agentSession({ id: String(id || '') }); } catch { throw chatNotRunning('会话不存在或尚未建立（chat-not-running），请先新建会话'); }
    const session = detail.session;
    if (!SUPPORTED_CHAT_TYPES.has(session.agent_type)) {
      throw new Fault(400, `${AGENT_TYPE_LABELS[session.agent_type] || session.agent_type} 类型会话暂不支持直接 CLI 通信（当前支持 Codex、豆包与如意）`);
    }
    if (session.agent_type === 'ruyi' && !useRuyiAcp('ruyi')) {
      throw new Fault(503, '如意 ACP 通道未启用或不可用，请重启 Compere 桌面端后重试');
    }
    const targetCliSession = options.cliSessionOverride || session.external_id;
    if (!targetCliSession) throw chatNotRunning('会话尚未绑定上游 CLI 会话 ID（chat-not-running），请先新建或续接会话后再发送');

    const busyNow = inFlight.has(session.id) || peekExternalBusy(session, targetCliSession);
    if (busyNow) {
      if (queue) {
        if (files.length > 9) throw new Fault(400, '单次排队附件不能超过 9 个');
        const row = mw.enqueueAgentSend({
          sessionId: session.id, body: String(body || ''), workdir: options.workdir || session.cwd || '',
          attachments: files, userKind: options.userKind || null, userMeta: options.userMeta || null,
        });
        emitChanged({ reason: 'send-queue-enqueued', sessionId: session.id, queueId: row.id });
        return { queued: true, queueId: row.id, position: row.position, session };
      }
      return executeSendTurn(options); // 走统一 chat-busy 错误文案
    }
    return executeSendTurn(options);
  }

  /** 先起后发契约：幂等确保会话可继续（运行中直接返回不重启，未运行返回续接状态） */
  async function continueConversation({ id } = {}) {
    let detail;
    try { detail = mw.agentSession({ id: String(id || '') }); } catch { throw chatNotRunning('会话不存在（chat-not-running），请先新建会话'); }
    const session = detail.session;
    if (!session.external_id && !inFlight.has(session.id)) {
      throw chatNotRunning('会话尚未绑定上游 CLI 线程 ID（chat-not-running），请先新建会话或打开会话完成续接');
    }
    return { running: true, continued: !inFlight.has(session.id), session, queuedCount: typeof mw.countQueuedAgentSends === 'function' ? mw.countQueuedAgentSends(session.id) : 0 };
  }

  // 进程重启/异常退出后残留的 progress running 卡片不会再被 tracker.finish 收尾，
  // 凡不在当前进程 inFlight/runningTurns 中的 running 卡片统一收敛为 interrupted 终态。
  function reconcileOrphanProgress({ sessionId = null } = {}) {
    if (typeof mw.listRunningProgressMessages !== 'function') return 0;
    const note = '本轮执行已中断（桌面端或后台进程退出，执行状态未收尾），可重新发送或继续对话';
    let cleaned = 0;
    for (const row of mw.listRunningProgressMessages(sessionId)) {
      if (inFlight.has(row.sessionId) || runningTurns.has(row.sessionId)) continue;
      if (sessionId && row.sessionId !== sessionId) continue;
      let meta = {};
      try { meta = row.meta ? JSON.parse(row.meta) : {}; } catch {}
      const partial = String(meta.currentText || '').trim();
      const body = partial ? `${partial}\n\n> ⚠️ ${note}` : `> ⚠️ ${note}`;
      mw.updateLocalMessage(row.externalId, {
        body,
        kind: 'chat',
        meta: { ...meta, status: 'interrupted', error: meta.error || note, partial: Boolean(partial) },
      });
      cleaned += 1;
    }
    if (cleaned > 0) emitChanged({ reason: 'progress-reconciled', cleaned });
    return cleaned;
  }

  // 启动恢复：上次进程退出时处于 running 的队列项重置为 queued 并自动续跑
  try {
    const recoverIds = mw.recoverInterruptedSendQueue?.() || [];
    if (recoverIds.length) {
      const t = setTimeout(() => recoverIds.forEach(sid => void drainSendQueue(sid)), 2500);
      t.unref?.();
    }
  } catch {}

  return { syncAll, syncHot, syncRuyiNow, toggleSync, openSession, createSession, browseWorkdir, createWorkdir, continueConversation, sendMessage, sendNewSessionTurn, interrupt, skipLockWait, listSendQueue: args => mw.listAgentSendQueue(args || {}), cancelQueuedSend: args => mw.cancelAgentSendQueue(String(args?.queueId || '')), isBusy: id => inFlight.has(id), activeTurnCount: () => runningTurns.size, reconcileOrphanProgress, runningTurns: () => [...runningTurns.entries()].map(([id, v]) => ({ sessionId: id, turnId: v.turnId })) };
}


/** 提取最近几条已完成对话文本，供写锁 fork 临时分支补齐原线程之外的历史上下文。 */
export function buildHubContextFallback(messages, currentExternalId = '') {
  if (!Array.isArray(messages) || !messages.length) return '';
  const rows = messages
    .filter(m => {
      const id = String(m?.externalId || '');
      if (!m || id === currentExternalId || m.kind === 'progress') return false;
      // 只取 Hub 本地直聊产生的轮次（用户提问与已完成的直聊回复），原线程 rollout 已有历史不重复附带。
      return id.startsWith('local:turn-user-') || (id.startsWith('local:turn-live-') && m.kind === 'chat');
    })
    .map(m => ({ role: m.role, body: String(m.body || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() }))
    .filter(m => m.body && !m.body.startsWith('> ⚠️'))
    .slice(-6);
  if (!rows.length) return '';
  return rows.map(m => (m.role === 'user' ? '用户：' : '助手：') + m.body.slice(0, 1200)).join('\n');
}
