import { openSync, readSync, closeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { defaultCodexHome, defaultCodexSessionsDir, listCodexSessionFiles, loadCodexThreadTitles } from './codex-sessions.mjs';
import { AUTO_CLI_SESSION, resolveCli } from './cli-adapters.mjs';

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

export function parseDoubaoSessionList(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    try {
      const parsed = JSON.parse(lines[i]);
      const list = parsed?.result?.sessions;
      if (parsed?.type !== 'result' || !Array.isArray(list)) continue;
      return list
        .filter(item => item && SESSION_ID_RE.test(String(item.session_id ?? '')))
        .map(item => ({
          adapter: 'doubao',
          cliSession: String(item.session_id),
          title: String(item.title || '豆包会话 ' + String(item.session_id).slice(0, 8)),
          workdir: '',
          updatedAt: Date.parse(item.updated_at || '') || 0,
        }));
    } catch {}
  }
  throw new Error('豆包会话列表未返回有效 JSON');
}

export function listDoubaoCliSessions({ env = process.env, resolve = resolveCli, timeoutMs = LIST_TIMEOUT_MS } = {}) {
  const bin = resolve('doubao', env);
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, ['--list', '--limit', '100', '--json'], {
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
        failure = new Error('豆包会话列表输出超限');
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
        resolvePromise(parseDoubaoSessionList(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        rejectPromise(error);
      }
    });
  });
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
