import { spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { parse as parsePath, resolve as resolvePath } from 'node:path';
import { Fault } from './store.mjs';
import { resolveCli, runCliTurn } from './cli-adapters.mjs';
import { listDoubaoCliSessions } from './cli-sessions.mjs';

const MAX_EXPORT_BYTES = 8 * 1024 * 1024;
const EXPORT_TIMEOUT_MS = 30_000;
const SUPPORTED_CHAT_TYPES = new Set(['codex', 'doubao']);

export const AGENT_TYPE_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy' };

export function formatSyncSummary(sync, doubaoCount = 0) {
  const parts = [`已同步 ${Number(sync?.synced || 0)} 个会话`];
  if (sync?.skipped) parts.push(`跳过 ${sync.skipped} 个未变化文件`);
  if (sync?.renamed) parts.push(`更新 ${sync.renamed} 个标题`);
  if (sync?.pinUpdated) parts.push(`更新 ${sync.pinUpdated} 个置顶状态`);
  if (sync?.tooLarge) parts.push(`${sync.tooLarge} 个文件超过大小上限`);
  if (sync?.truncated) parts.push(`仅处理最近 ${sync.handledFiles} / ${sync.totalFiles} 个文件`);
  if (sync?.errors?.length) parts.push(`${sync.errors.length} 个文件读取失败`);
  if (doubaoCount) parts.push(`收录 ${doubaoCount} 个豆包会话`);
  return parts.join('，');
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
        resolvePromise(parseDoubaoExport(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        rejectPromise(error);
      }
    });
  });
}

function validWorkdir(candidates) {
  for (const candidate of candidates) {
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
  resolve = resolveCli,
  listDoubao = listDoubaoCliSessions,
  runExport = exportDoubaoHistory,
  timeoutMs = Number(env.AGENTHUB_BRIDGE_TIMEOUT_MS) > 0 ? Number(env.AGENTHUB_BRIDGE_TIMEOUT_MS) : 10 * 60_000,
  fallbackWorkdir,
}) {
  const inFlight = new Set();
  const record = data => { try { mw.addNotice?.(data); } catch {} };

  let syncInFlight = null;

  function syncAll({ includeDoubao = true, notifySummary = true } = {}) {
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      const current = mw.agentSessions();
      if (!current.enabled) throw new Fault(409, '请先启用 Codex 本地会话同步');
      const next = mw.syncAgentSessions();
      let doubaoCount = 0;
      if (includeDoubao) {
        try {
          const list = await listDoubao({ env });
          for (const item of list) {
            mw.upsertExternalSession({
              agentType: 'doubao',
              externalId: item.cliSession,
              title: item.title,
              updatedAt: item.updatedAt,
            });
            doubaoCount++;
          }
        } catch (error) {
          const message = error instanceof Fault ? error.message : (error.message || '读取失败');
          record({ kind: 'warn', source: 'sync', title: '豆包会话列表读取失败', body: message });
        }
      }
      const summary = formatSyncSummary(next.sync, doubaoCount);
      mw.setAgentSetting('agent_sync:last_auto_sync_at', Date.now());
      mw.setAgentSetting('agent_sync:last_auto_summary', summary);
      if (notifySummary) {
        const hasWarn = Boolean(next.sync.tooLarge || next.sync.truncated || next.sync.errors?.length);
        record({ kind: hasWarn ? 'warn' : 'success', source: 'sync', title: 'Agent 会话同步', body: summary });
      }
      return { ...mw.agentSessions(), sync: next.sync, doubaoCount, notice: summary };
    })().finally(() => { syncInFlight = null; });
    return syncInFlight;
  }

  async function toggleSync({ enabled }) {
    const nextEnabled = Boolean(enabled);
    mw.setAgentSync({ enabled: nextEnabled });
    if (!nextEnabled) {
      record({ kind: 'info', source: 'sync', title: 'Agent 会话同步已关闭', body: '已关闭 Codex 本地会话同步，已同步的会话记录仍保留。' });
      return mw.agentSessions();
    }
    try {
      return await syncAll();
    } catch (error) {
      mw.setAgentSync({ enabled: false });
      const message = error instanceof Fault ? error.message : '开启同步失败';
      record({ kind: 'error', source: 'sync', title: '开启会话同步失败', body: message });
      throw error;
    }
  }

  const exportInFlight = new Map();

  async function openSession({ id, refresh = false } = {}) {
    let detail = mw.agentSession({ id });
    if (detail.session.agent_type !== 'doubao') return { ...detail, warning: '' };
    if (!refresh && detail.messages.length) return { ...detail, warning: '' };
    const running = exportInFlight.get(detail.session.id);
    if (running) {
      try { await running; } catch {}
      detail = mw.agentSession({ id });
      if (detail.messages.length) return { ...detail, warning: '' };
    }
    const task = (async () => {
      const bin = resolve('doubao', env);
      const cwd = validWorkdir([detail.session.cwd, fallbackWorkdir, homedir()]);
      const messages = await runExport({ bin, cliSession: detail.session.external_id, workdir: cwd, env });
      return mw.replaceSessionMessages(detail.session.id, messages);
    })();
    exportInFlight.set(detail.session.id, task);
    try {
      const updated = await task;
      return { ...updated, warning: '' };
    } catch (error) {
      const message = error instanceof Fault ? error.message : (error.message || '导出失败');
      if (detail.messages.length) return { ...detail, warning: '豆包历史刷新失败，展示本机缓存：' + message };
      record({ kind: 'error', source: 'conversation', title: '会话历史读取失败', body: `${detail.session.title}：${message}` });
      throw new Fault(502, '读取豆包会话历史失败：' + message);
    } finally {
      if (exportInFlight.get(detail.session.id) === task) exportInFlight.delete(detail.session.id);
    }
  }

  async function sendMessage({ id, body, workdir } = {}) {
    const text = typeof body === 'string' ? body.trim() : '';
    if (!text) throw new Fault(400, '请输入要发送的消息内容');
    if (text.length > 20000) throw new Fault(400, '消息内容不能超过 20000 字');
    const detail = mw.agentSession({ id });
    const session = detail.session;
    const adapter = session.agent_type;
    if (!SUPPORTED_CHAT_TYPES.has(adapter)) {
      throw new Fault(400, `${AGENT_TYPE_LABELS[adapter] || adapter} 类型会话暂不支持直接 CLI 通信（当前支持 Codex 与豆包）`);
    }
    if (inFlight.has(session.id)) throw new Fault(409, '该会话上一条消息还在处理中，请稍候');
    const targetDir = validWorkdir([session.cwd, workdir, fallbackWorkdir, homedir()]);
    if (!targetDir) throw new Fault(400, '找不到可用的工作目录来续接该 CLI 会话');
    const label = AGENT_TYPE_LABELS[adapter];
    const bin = resolve(adapter, env);
    inFlight.add(session.id);
    try {
      const result = await runTurn({
        adapter,
        bin,
        cliSession: session.external_id,
        workdir: targetDir,
        prompt: text,
        env,
        timeoutMs,
      });
      const reply = String(typeof result === 'string' ? result : result?.text ?? '').trim();
      if (!reply) throw new Fault(502, `${label} CLI 没有返回文本回复，未写入会话记录`);
      const updated = mw.appendSessionMessages(session.id, [
        { role: 'user', body: text, at: Date.now() },
        { role: 'assistant', body: reply, at: Date.now() },
      ]);
      return { ...updated, reply };
    } catch (error) {
      const message = error instanceof Fault ? error.message : `${label} CLI 通信异常，请稍后重试`;
      record({ kind: 'error', source: 'conversation', title: `${label} 会话消息发送失败`, body: `${session.title}：${message}` });
      throw new Fault(error instanceof Fault ? error.status || 502 : 502, message);
    } finally {
      inFlight.delete(session.id);
    }
  }

  return { syncAll, toggleSync, openSession, sendMessage };
}
