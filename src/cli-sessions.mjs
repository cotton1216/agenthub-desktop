import { openSync, readSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { defaultCodexHome, defaultCodexSessionsDir, listCodexSessionFiles, loadCodexThreadTitles } from './codex-sessions.mjs';
import { AUTO_CLI_SESSION, resolveCli } from './cli-adapters.mjs';
import { hubEnv } from './env-compat.mjs';

const MAX_LIST_BYTES = 512_000;
const LIST_TIMEOUT_MS = 15_000;
const SESSION_ID_RE = /^[a-zA-Z0-9_-]{1,200}$/;

function readCodexHeader(file) {
  const fd = openSync(file, 'r');
  try {
    const size = 16 * 1024;
    const buf = Buffer.alloc(size);
    const read = readSync(fd, buf, 0, size, 0);
    return buf.subarray(0, read).toString('utf8');
  } finally {
    closeSync(fd);
  }
}

export function listCodexCliSessions(env = process.env) {
  const { files } = listCodexSessionFiles(defaultCodexSessionsDir(env), { limit: 100 });
  const titles = loadCodexThreadTitles(defaultCodexHome(env));
  const result = [];
  for (const file of files) {
    try {
      let meta = null;
      let firstUser = '';
      for (const line of readCodexHeader(file.path).split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const record = JSON.parse(line);
          if (record?.type === 'session_meta' && record.payload && typeof record.payload === 'object') {
            meta = record.payload;
          } else if (!firstUser && record?.type === 'response_item' && record.payload?.type === 'message' && record.payload.role === 'user') {
            const parts = Array.isArray(record.payload.content) ? record.payload.content : [];
            firstUser = parts.map(part => (typeof part === 'string' ? part : part?.text || '')).join(' ').replace(/\s+/g, ' ').trim();
          }
        } catch {}
      }
      const id = String(meta?.id || meta?.session_id || '').trim();
      if (!SESSION_ID_RE.test(id)) continue;
      const shortTitle = firstUser ? (firstUser.length > 60 ? firstUser.slice(0, 60) + '…' : firstUser) : 'Codex 会话 ' + id.slice(0, 8);
      result.push({
        adapter: 'codex',
        cliSession: id,
        title: titles.get(file.path) || shortTitle,
        workdir: typeof meta?.cwd === 'string' ? meta.cwd : '',
        updatedAt: file.mtime,
      });
    } catch {}
  }
  return result.sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * 解析豆包 CLI `--list --json` 的 updated_at：
 * 实测（2026-12-27 受控建会话 22:47:09 即返回 `2026-12-27T22:47:09+08:00`，且与 ACP session/list 的 UTC `updatedAt` 逐一等价），
 * 无论带 `cwd` 的本地会话还是不带 `cwd` 的云端会话，`+08:00` 都是真实有效的时区偏移，直接按字符串自带偏移解析即可。
 * 旧逻辑对云端会话把 `+08:00` 换成 `Z` 按 UTC 解释，导致墙上时间被整体加 8 小时（如 10:27 变 18:27）。
 * 无时区后缀的裸时间按本地 CST（+08:00）处理，返回值不超过 now。
 */
export function parseDoubaoUpdatedAt(value, { now = Date.now() } = {}) {
  const s = String(value ?? '').trim();
  if (!s) return 0;
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
  const normalized = s.includes('T') ? s : s.replace(' ', 'T');
  const ms = Date.parse(hasZone ? normalized : `${normalized}+08:00`);
  return Number.isFinite(ms) ? Math.min(ms, now) : 0;
}

export function parseDoubaoSessionListPage(stdout, { now } = {}) {
  const text = String(stdout ?? '');
  // 优先整段（或首个 { 到最后一个 }）解析，兼容 pretty-print 多行 JSON 与末尾带日志前缀/后缀
  const candidates = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith('{')) candidates.push(trimmed);
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) candidates.push(text.slice(firstBrace, lastBrace + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      const list = parsed?.result?.sessions;
      if (parsed?.type !== 'result' || !Array.isArray(list)) continue;
      const items = list
        .filter(item => item && SESSION_ID_RE.test(String(item.session_id ?? '')))
        .map(item => ({
          adapter: 'doubao',
          cliSession: String(item.session_id),
          title: String(item.title || '豆包会话 ' + String(item.session_id).slice(0, 8)),
          workdir: typeof item.cwd === 'string' && item.cwd.trim() ? item.cwd.trim() : '',
          updatedAt: parseDoubaoUpdatedAt(item.updated_at, { now }),
        }));
      const nextCursor = typeof parsed.result.next_cursor === 'string' ? parsed.result.next_cursor.trim() : '';
      const hasMore = Boolean(parsed.result.has_more) && Boolean(nextCursor);
      return { items, nextCursor, hasMore };
    } catch {}
  }
  throw new Error('豆包会话列表未返回有效 JSON');
}

export function parseDoubaoSessionList(stdout) {
  return parseDoubaoSessionListPage(stdout).items;
}

function listDoubaoPage(bin, { cursor = '', pageSize = 100, env, timeoutMs }) {
  const args = ['--list', '--limit', String(pageSize)];
  if (cursor) args.push('--cursor', cursor);
  args.push('--json');
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, args, {
      env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    });
    let bytes = 0;
    let failure;
    const chunks = [];
    const timer = setTimeout(() => {
      failure = new Error('获取豆包旧会话列表超时');
      child.kill('SIGTERM');
    }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_LIST_BYTES) {
        failure = new Error('豆包会话列表单页输出超限');
        child.kill('SIGTERM');
      } else {
        chunks.push(chunk);
      }
    });
    child.stderr.resume();
    child.once('error', () => {
      clearTimeout(timer);
      rejectPromise(failure || new Error('无法启动豆包 CLI 读取会话列表'));
    });
    child.once('close', code => {
      clearTimeout(timer);
      if (failure) return rejectPromise(failure);
      if (code !== 0) return rejectPromise(new Error('豆包会话列表读取失败（退出码 ' + code + '），请确认豆包 CLI 已登录'));
      try {
        resolvePromise(parseDoubaoSessionListPage(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        rejectPromise(error);
      }
    });
  });
}

/** 游标分页拉取豆包未归档会话：默认最多 3 页（300 条），打破单页 100 条硬上限 */
export async function listDoubaoCliSessions({
  env = process.env,
  resolve = resolveCli,
  timeoutMs = LIST_TIMEOUT_MS,
  pageSize = 100,
  maxPages,
} = {}) {
  const bin = resolve('doubao', env);
  const pages = Math.max(1, Math.min(20, Number(maxPages || hubEnv('AGENTHUB_DOUBAO_LIST_PAGES', env) || 5)));
  const size = Math.max(10, Math.min(200, Number(pageSize) || 100));
  const merged = new Map();
  let cursor = '';
  for (let page = 0; page < pages; page++) {
    let result;
    try {
      result = await listDoubaoPage(bin, { cursor, pageSize: size, env, timeoutMs });
    } catch (error) {
      // 第一页失败直接报错；后续页失败保留已拉到的列表，不让单页超时清空本轮同步
      if (page === 0) throw error;
      break;
    }
    for (const item of result.items) {
      if (!merged.has(item.cliSession)) merged.set(item.cliSession, item);
    }
    if (!result.hasMore || result.nextCursor === cursor) break;
    cursor = result.nextCursor;
  }
  return [...merged.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function listCliSessions({ adapter, env = process.env } = {}) {
  if (adapter === 'codex') return listCodexCliSessions(env);
  if (adapter === 'doubao') return listDoubaoCliSessions({ env });
  throw new Error('不支持的 CLI 类型');
}

export function adapterForAgent(agent) {
  return /豆包|doubao/i.test(String(agent || '')) ? 'doubao' : 'codex';
}

export function matchDefaultBindings({
  sessions = [], existing = [], candidates = [], adapter = 'auto', workdir, overwrite = false, preferNewCodex = false,
}) {
  const targetIds = new Set((overwrite ? sessions : sessions.filter(s => !existing.some(b => b.session === s.id))).map(s => s.id));
  const used = new Set();
  for (const binding of existing) {
    if (!targetIds.has(binding.session)) {
      if (binding.cliSession && binding.cliSession !== AUTO_CLI_SESSION) used.add(binding.cliSession);
    }
  }
  const assignments = [];
  for (const session of sessions) {
    if (!targetIds.has(session.id)) continue;
    const targetAdapter = adapter === 'codex' || adapter === 'doubao' ? adapter : adapterForAgent(session.agent);
    const pool = preferNewCodex && targetAdapter === 'codex' ? [] : candidates
      .filter(c => c.adapter === targetAdapter && SESSION_ID_RE.test(String(c.cliSession || '')) && !used.has(c.cliSession))
      .map(c => {
        const cwd = c.workdir || '';
        const cwdMatch = cwd && workdir && (cwd === workdir || cwd.startsWith(workdir + '/') || workdir.startsWith(cwd + '/'));
        const nameHit = session.name && c.title && c.title.includes(session.name);
        const agentHit = session.agent && c.title && c.title.toLowerCase().includes(String(session.agent).toLowerCase());
        return { item: c, score: (cwdMatch ? 4 : 0) + (nameHit ? 6 : agentHit ? 2 : 0), updatedAt: c.updatedAt || 0 };
      })
      .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt || String(a.item.cliSession).localeCompare(String(b.item.cliSession)));
    const chosen = pool[0]?.item;
    const cliSession = chosen ? chosen.cliSession : AUTO_CLI_SESSION;
    if (chosen) used.add(cliSession);
    assignments.push({ session: session.id, adapter: targetAdapter, cliSession, workdir });
  }
  return assignments;
}
