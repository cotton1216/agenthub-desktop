import { randomUUID } from 'node:crypto';
import { Fault } from './store.mjs';

const TERMINAL_STATES = new Set(['completed', 'failed', 'canceled', 'cancelled', 'rejected']);
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Fault(499, 'A2A 请求已取消'));
  const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  const onAbort = () => { cleanup(); reject(new Fault(499, 'A2A 请求已取消')); };
  const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

export function textFromParts(parts = []) {
  return (Array.isArray(parts) ? parts : [])
    .map(part => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

export function extractTaskReplyText(task) {
  if (!task) return '';
  const artifactText = (task.artifacts || []).map(a => textFromParts(a?.parts)).filter(Boolean).join('\n\n');
  if (artifactText) return artifactText;
  const statusText = textFromParts(task.status?.message?.parts);
  if (statusText) return statusText;
  if (task.kind === 'message') return textFromParts(task.parts);
  return '';
}

export function createA2aClient({ fetchImpl = globalThis.fetch, timeoutMs = 180_000, pollIntervalMs = 800, token } = {}) {
  if (typeof fetchImpl !== 'function') throw new Fault(500, '当前环境不支持 fetch');

  async function rpc(endpoint, method, params, { signal, bearer } = {}) {
    const headers = { 'content-type': 'application/json' };
    const authToken = bearer || token;
    if (authToken) headers.authorization = `Bearer ${authToken}`;
    let res;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: randomUUID(), method, params }),
        signal: signal || AbortSignal.timeout(Math.min(timeoutMs, 120_000)),
      });
    } catch (error) {
      if (error instanceof Fault) throw error;
      throw new Fault(502, `无法连接 A2A 服务 ${endpoint}：${error?.cause?.code || error?.message || '网络异常'}`);
    }
    const raw = await res.text();
    if (!res.ok) throw new Fault(res.status === 401 ? 401 : 502, `A2A HTTP ${res.status}：${raw.slice(0, 200)}`);
    let body;
    try { body = JSON.parse(raw); } catch { throw new Fault(502, 'A2A 响应不是合法 JSON'); }
    if (body?.error) throw new Fault(502, `A2A 错误 ${body.error.code}：${body.error.message || '未知错误'}`);
    if (!body || body.result === undefined) throw new Fault(502, 'A2A 响应缺少 result 字段');
    return body.result;
  }

  async function fetchAgentCard(inputUrl, { token: tokenOverride, signal } = {}) {
    if (typeof inputUrl !== 'string' || !inputUrl.trim()) throw new Fault(400, '请填写 A2A 智能体地址');
    let u;
    try { u = new URL(inputUrl.trim()); } catch { throw new Fault(400, 'A2A 地址不是合法 URL'); }
    if (!['http:', 'https:'].includes(u.protocol)) throw new Fault(400, 'A2A 地址仅支持 http 或 https');
    const cleanPath = u.pathname.replace(/\/+$/, '');
    const candidates = [...new Set([
      u.pathname.endsWith('agent-card.json') || u.pathname.endsWith('agent.json') ? u.href : '',
      `${u.origin}/.well-known/agent-card.json`,
      cleanPath && cleanPath !== '/' && !cleanPath.endsWith('agent.json') && !cleanPath.endsWith('agent-card.json')
        ? `${u.origin}${cleanPath}/.well-known/agent-card.json` : '',
    ].filter(Boolean))];
    const headers = {};
    const auth = tokenOverride || token;
    if (auth) headers.authorization = `Bearer ${auth}`;
    let lastError;
    for (const url of candidates) {
      try {
        const res = await fetchImpl(url, { headers, signal: signal || AbortSignal.timeout(10_000) });
        if (!res.ok) { lastError = new Fault(502, `Agent Card HTTP ${res.status}`); continue; }
        const card = await res.json();
        if (!card || typeof card.name !== 'string' || typeof card.url !== 'string' || !card.url) {
          lastError = new Fault(502, 'Agent Card 缺少 name 或 url 字段');
          continue;
        }
        return { card, cardUrl: url, origin: u.origin };
      } catch (error) {
        lastError = error instanceof Fault ? error : new Fault(502, `读取 Agent Card 失败：${error?.message || '网络异常'}`);
      }
    }
    throw lastError || new Fault(502, '读取 Agent Card 失败');
  }

  async function sendA2aTask({ card, text, contextId, metadata, files = [], token: tokenOverride, signal, timeoutMs: budgetMs, pollIntervalMs: intervalMs } = {}) {
    const endpoint = card?.url;
    if (typeof endpoint !== 'string' || !endpoint) throw new Fault(400, 'Agent Card 缺少服务端点 url');
    const parts = [{ kind: 'text', text: String(text || '') }];
    for (const file of Array.isArray(files) ? files : []) {
      if (!file?.content) continue;
      parts.push({
        kind: 'file',
        file: {
          name: String(file.name || 'context.md'),
          mimeType: String(file.mimeType || 'text/markdown'),
          bytes: Buffer.from(String(file.content), 'utf8').toString('base64'),
        },
      });
    }
    const message = {
      kind: 'message',
      role: 'user',
      messageId: randomUUID(),
      ...(contextId ? { contextId } : {}),
      parts,
      ...(metadata ? { metadata } : {}),
    };
    const callRpc = (method, params) => rpc(endpoint, method, params, { signal, bearer: tokenOverride });

    let result = await callRpc('message/send', { message, configuration: { blocking: false } });
    if (result?.kind === 'message') {
      return { text: extractTaskReplyText(result), taskId: null, contextId: result.contextId || contextId || null, state: 'completed' };
    }
    const taskId = result?.id;
    if (!taskId) throw new Fault(502, 'A2A message/send 返回结果缺少任务 id');
    const budget = Number(budgetMs) > 0 ? Number(budgetMs) : timeoutMs;
    const interval = Number(intervalMs) > 0 ? Number(intervalMs) : pollIntervalMs;
    const deadline = Date.now() + budget;
    let task = result;
    while (true) {
      const state = task?.status?.state || 'unknown';
      if (TERMINAL_STATES.has(state)) {
        if (state === 'completed') {
          const reply = extractTaskReplyText(task);
          return { text: reply, taskId, contextId: task.contextId || contextId || null, state };
        }
        throw new Fault(502, `A2A 任务未成功（${state}）：${textFromParts(task.status?.message?.parts) || '对方未返回详情'}`);
      }
      if (Date.now() >= deadline) throw new Fault(504, '等待 A2A 智能体回执超时，对方可能仍在执行');
      await sleep(interval, signal);
      task = await callRpc('tasks/get', { id: taskId });
    }
  }

  return { rpc, fetchAgentCard, sendA2aTask };
}
