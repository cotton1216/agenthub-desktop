import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { Fault } from './store.mjs';

const TERMINAL = new Set(['completed', 'failed', 'canceled', 'rejected']);

function textOfParts(parts = []) {
  const chunks = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    if (part && typeof part.text === 'string') { chunks.push(part.text); continue; }
    if (part?.kind === 'file' && part.file?.bytes) {
      try {
        const decoded = Buffer.from(String(part.file.bytes), 'base64').toString('utf8');
        if (decoded.trim()) chunks.push(`附件「${part.file.name || 'file'}」内容：\n${decoded.slice(0, 30000)}`);
      } catch {}
    }
  }
  return chunks.join('\n\n').trim();
}

export function createA2aServer({
  mw,
  runTask,
  port = 43820,
  host = '127.0.0.1',
  token = '',
  publicUrl = '',
  name = 'AgentHub Desktop',
} = {}) {
  let server = null;
  let boundPort = 0;
  const active = new Map(); // taskId -> { controller, listeners:Set }
  const openStreams = new Set();

  function agentCardUrl() {
    if (publicUrl) return publicUrl.replace(/\/+$/, '');
    return `http://${host}:${boundPort || Number(port) || 43820}/a2a`;
  }

  function card() {
    return {
      name,
      description: '本机多智能体协作 Hub：通过 A2A 与 Codex、豆包等已接入会话对话或发起任务，支持任务查询、取消与流式状态。',
      url: agentCardUrl(),
      version: '1.0.0',
      protocolVersion: '0.3.0',
      capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: true },
      defaultInputModes: ['text/plain', 'text/markdown'],
      defaultOutputModes: ['text/plain', 'text/markdown'],
      skills: [
        { id: 'session-chat', name: '会话对话', description: '向指定 Hub 会话（metadata.sessionId）发送消息并取回回复', tags: ['chat', 'codex', 'doubao'] },
        { id: 'task-delegate', name: '任务委派', description: '按 agentType（codex/doubao）新建或续接会话执行任务并回传结果', tags: ['task', 'delegate'] },
      ],
    };
  }

  function toA2aTask(row) {
    const text = row.error || row.output_text || (TERMINAL.has(row.state) ? '' : '任务处理中…');
    return {
      kind: 'task',
      id: row.id,
      contextId: row.context_id || undefined,
      status: {
        state: row.state,
        ...(text ? { message: { kind: 'message', role: 'agent', messageId: randomUUID(), parts: [{ kind: 'text', text }] } } : {}),
        timestamp: new Date(row.updated_at).toISOString(),
      },
      ...(row.output_text
        ? { artifacts: [{ artifactId: 'reply', name: 'reply', parts: [{ kind: 'text', text: row.output_text }] }] }
        : {}),
      history: row.input_text
        ? [{ kind: 'message', role: 'user', messageId: row.id + '-in', ...(row.context_id ? { contextId: row.context_id } : {}), parts: [{ kind: 'text', text: row.input_text }] }]
        : [],
      metadata: row.session_id ? { sessionId: row.session_id, kind: row.kind } : { kind: row.kind },
    };
  }

  function emit(taskId, event) {
    const entry = active.get(taskId);
    if (!entry) return;
    for (const listener of [...entry.listeners]) {
      try { listener(event); } catch {}
    }
  }

  function launch({ id, contextId, text, metadata, kind }) {
    const controller = new AbortController();
    const listeners = new Set();
    const entry = { controller, listeners };
    active.set(id, entry);
    emit(id, { kind: 'status-update', taskId: id, contextId, status: { state: 'working' }, final: false });

    return Promise.resolve()
      .then(() => runTask({ taskId: id, contextId, text, metadata, signal: controller.signal }))
      .then(out => {
        if (controller.signal.aborted || mw.getA2aTask(id)?.state === 'canceled') {
          mw.upsertA2aTask({ id, contextId, sessionId: out?.sessionId, kind, state: 'canceled', outputText: out?.reply || '' });
        } else {
          mw.upsertA2aTask({ id, contextId, sessionId: out?.sessionId, kind, state: 'completed', outputText: out?.reply || '' });
        }
        const row = mw.getA2aTask(id);
        if (row.state === 'completed' && row.output_text) {
          emit(id, { kind: 'artifact-update', taskId: id, contextId, artifact: { artifactId: 'reply', name: 'reply', parts: [{ kind: 'text', text: row.output_text }] } });
        }
        emit(id, { kind: 'status-update', taskId: id, contextId, status: toA2aTask(row).status, final: true });
      })
      .catch(error => {
        const canceled = controller.signal.aborted || mw.getA2aTask(id)?.state === 'canceled';
        const message = error?.message || (canceled ? '任务已取消' : '执行失败');
        mw.upsertA2aTask({ id, contextId, kind, state: canceled ? 'canceled' : 'failed', error: canceled ? '' : message, outputText: '' });
        const row = mw.getA2aTask(id);
        emit(id, { kind: 'status-update', taskId: id, contextId, status: toA2aTask(row).status, final: true });
      })
      .finally(() => { active.delete(id); })
      .then(() => mw.getA2aTask(id));
  }

  function createTaskFromMessage(params) {
    const msg = params?.message;
    if (!msg || typeof msg !== 'object' || !Array.isArray(msg.parts)) throw Object.assign(new Fault(400, 'params.message.parts 必填'), { rpcCode: -32602 });
    const text = textOfParts(msg.parts);
    if (!text) throw Object.assign(new Fault(400, 'message 至少需要一个非空文本内容'), { rpcCode: -32602 });
    const contextId = typeof msg.contextId === 'string' && msg.contextId ? msg.contextId : randomUUID();
    const metadata = msg.metadata && typeof msg.metadata === 'object' ? msg.metadata : {};
    const requestedId = typeof msg.taskId === 'string' && msg.taskId.length <= 128 ? msg.taskId : null;
    const id = requestedId && !mw.getA2aTask(requestedId) ? requestedId : randomUUID();
    mw.upsertA2aTask({ id, contextId, sessionId: metadata.sessionId || metadata.session_id || null, kind: metadata.handoff ? 'handoff' : 'chat', state: 'working', inputText: text.slice(0, 60000) });
    return { id, contextId, text: text.slice(0, 60000), metadata };
  }

  async function dispatchRpc({ method, params }) {
    if (method === 'message/send') {
      const created = createTaskFromMessage(params);
      const done = launch({ ...created, kind: params.message.metadata?.handoff ? 'handoff' : 'chat' });
      const row = params?.configuration?.blocking === true ? await done : mw.getA2aTask(created.id);
      return toA2aTask(row || mw.getA2aTask(created.id));
    }
    if (method === 'tasks/get') {
      const id = params?.id;
      const row = typeof id === 'string' ? mw.getA2aTask(id) : null;
      if (!row) throw Object.assign(new Fault(404, 'Task not found'), { rpcCode: -32001 });
      return toA2aTask(row);
    }
    if (method === 'tasks/cancel') {
      const id = params?.id;
      const row = typeof id === 'string' ? mw.getA2aTask(id) : null;
      if (!row) throw Object.assign(new Fault(404, 'Task not found'), { rpcCode: -32001 });
      if (!TERMINAL.has(row.state)) {
        const entry = active.get(id);
        if (entry) entry.controller.abort('A2A 客户端取消任务');
        mw.upsertA2aTask({ id: row.id, contextId: row.context_id, sessionId: row.session_id, kind: row.kind, state: 'canceled', inputText: row.input_text, outputText: row.output_text });
      }
      return toA2aTask(mw.getA2aTask(id));
    }
    throw Object.assign(new Fault(400, '不支持的方法：' + method), { rpcCode: -32601 });
  }

  function handleStream(req, res, rpcId, params) {
    let created;
    try { created = createTaskFromMessage(params); } catch (error) {
      res.writeHead(error.status || 400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: rpcId ?? null, error: { code: error.rpcCode || -32600, message: error.message } }));
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    openStreams.add(res);
    let closed = false;
    const send = payload => {
      if (closed || res.writableEnded) return;
      try { res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpcId, result: payload })}\n\n`); } catch {}
    };
    send({ kind: 'task', id: created.id, contextId: created.contextId, status: { state: 'submitted' } });
    const listener = event => {
      send(event);
      if (event.kind === 'status-update' && event.final) cleanup();
    };
    const cleanup = () => {
      if (closed) return;
      closed = true;
      const entry = active.get(created.id);
      entry?.listeners.delete(listener);
      openStreams.delete(res);
      try { res.end(); } catch {}
    };
    req.on('close', () => {
      openStreams.delete(res);
      if (!closed) { closed = true; active.get(created.id)?.listeners.delete(listener); }
    });

    launch({ ...created, kind: params.message.metadata?.handoff ? 'handoff' : 'chat' });
    const entry = active.get(created.id);
    if (entry) {
      entry.listeners.add(listener);
      const row = mw.getA2aTask(created.id);
      if (row && TERMINAL.has(row.state)) {
        send({ kind: 'status-update', taskId: row.id, contextId: row.context_id, status: toA2aTask(row).status, final: true });
        cleanup();
      }
    } else {
      cleanup();
    }
  }

  async function readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw new Fault(413, 'A2A 请求体过大');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Fault(400, '请求不是有效 JSON'); }
  }

  function checkAccess(req) {
    const expectedPort = boundPort || server?.address()?.port;
    const hostHeader = String(req.headers.host || '').toLowerCase();
    if (hostHeader !== `${host}:${expectedPort}` || req.headers.origin) throw new Fault(403, '仅接受本机非浏览器 A2A 请求');
    if (token) {
      const bearer = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] || '';
      if (bearer !== token) throw new Fault(401, 'A2A 需要有效的 Bearer 令牌');
    }
  }

  function start() {
    if (server) return Promise.resolve(info());
    server = createServer(async (req, res) => {
      const sendJson = (status, body) => {
        if (res.writableEnded) return;
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(body));
      };
      try {
        checkAccess(req);
        const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
        if (req.method === 'GET' && (pathname === '/.well-known/agent-card.json' || pathname === '/.well-known/agent.json')) {
          return sendJson(200, card());
        }
        if (req.method === 'POST' && (pathname === '/a2a' || pathname === '/')) {
          const body = await readBody(req);
          const rpcId = body?.id;
          if (!body || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
            return sendJson(400, { jsonrpc: '2.0', id: rpcId ?? null, error: { code: -32600, message: '无效的 JSON-RPC 2.0 请求' } });
          }
          if (body.method === 'message/stream') {
            handleStream(req, res, rpcId, body.params);
            return;
          }
          try {
            const result = await dispatchRpc({ method: body.method, params: body.params || {} });
            return sendJson(200, { jsonrpc: '2.0', id: rpcId ?? null, result });
          } catch (error) {
            return sendJson(200, { jsonrpc: '2.0', id: rpcId ?? null, error: { code: error.rpcCode || (error instanceof Fault ? -32000 : -32603), message: error.message || '执行失败' } });
          }
        }
        return sendJson(404, { error: 'Not Found' });
      } catch (error) {
        return sendJson(error.status || 500, { error: error.message || '请求失败' });
      }
    });
    server.requestTimeout = 0;
    server.headersTimeout = 60_000;
    return new Promise((resolve, reject) => {
      const onErr = error => { server = null; reject(error); };
      server.once('error', onErr);
      server.listen(Number(port) || 0, host, () => {
        server.off('error', onErr);
        server.on('error', () => {});
        boundPort = server.address().port;
        resolve(info());
      });
    });
  }

  async function stop() {
    for (const res of openStreams) { try { res.end(); } catch {} }
    openStreams.clear();
    for (const entry of active.values()) { try { entry.controller.abort('服务停止'); } catch {} }
    active.clear();
    if (!server) return;
    const srv = server;
    server = null;
    await new Promise(resolve => { try { srv.close(resolve); } catch { resolve(); } });
    srv.closeAllConnections?.();
  }

  function info() {
    return { running: Boolean(server), host, port: boundPort || Number(port), url: agentCardUrl(), cardUrl: `http://${host}:${boundPort || Number(port)}/.well-known/agent-card.json`, activeTasks: active.size };
  }

  return { start, stop, info, card, handleRpc: dispatchRpc };
}
