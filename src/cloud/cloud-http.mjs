import { createReadStream } from 'node:fs';
import { CLOUD_CONSOLE_HTML, CLOUD_CONSOLE_JS, CLOUD_CONSOLE_CSS } from './cloud-console-assets.mjs';
import { renderCloudMessageHtml } from './cloud-markdown.mjs';
import { createCloudEventHub } from './cloud-events.mjs';

const STATIC_MAP = {
  '/cloud': [CLOUD_CONSOLE_HTML, 'text/html; charset=utf-8'],
  '/cloud/': [CLOUD_CONSOLE_HTML, 'text/html; charset=utf-8'],
  '/cloud/app.js': [CLOUD_CONSOLE_JS, 'application/javascript; charset=utf-8'],
  '/cloud/styles.css': [CLOUD_CONSOLE_CSS, 'text/css; charset=utf-8'],
};

function writeJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  res.end(body);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', chunk => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        reject(Object.assign(new Error('请求体超过大小限制'), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', err => { if (!done) { done = true; reject(err); } });
  });
}

/**
 * 创建 /cloud 路径命名空间处理器：
 * - 静态网页 /cloud、/cloud/、/cloud/app.js、/cloud/styles.css（严格 CSP，无外部依赖）
 * - 鉴权 REST API /cloud/v1/*（Bearer 令牌 → 账号维度隔离）
 * 返回 handle(req, res, url) -> Promise<boolean>，非 /cloud 路径返回 false 交给外层路由。
 */
export function createCloudHttpHandler({
  store,
  maxBodyBytes = 16 * 1024 * 1024,
  ratePerMinute = 900,
  log = () => {},
} = {}) {
  if (!store) throw new Error('createCloudHttpHandler requires store');
  const buckets = new Map(); // ip -> { count, resetAt }
  const loginBuckets = new Map(); // key(ip|username 或 ip) -> { count, resetAt }
  // 账号维度 SSE 事件枢纽：跨设备 push / 网页发消息后即时通知在线客户端
  const events = createCloudEventHub();
  const emitSync = (accountId, reason, extra = {}) => {
    try { events.publish(accountId, { at: Date.now(), reason, ...extra }); } catch {}
  };

  function loginRateOk(key, max) {
    const now = Date.now();
    const b = loginBuckets.get(key);
    if (!b || now > b.resetAt) {
      loginBuckets.set(key, { count: 1, resetAt: now + 60_000 });
      if (loginBuckets.size > 10000) for (const [k, v] of loginBuckets) if (now > v.resetAt) loginBuckets.delete(k);
      return true;
    }
    b.count += 1;
    return b.count <= max;
  }

  function rateCheck(ip) {
    const now = Date.now();
    const b = buckets.get(ip);
    if (!b || now > b.resetAt) {
      buckets.set(ip, { count: 1, resetAt: now + 60_000 });
      if (buckets.size > 5000) {
        for (const [k, v] of buckets) if (now > v.resetAt) buckets.delete(k);
      }
      return true;
    }
    b.count += 1;
    return b.count <= ratePerMinute;
  }

  return async function handleCloudRequest(req, res, url) {
    const pathname = url.pathname;
    if (pathname !== '/cloud' && !pathname.startsWith('/cloud/')) return false;

    const method = req.method || 'GET';
    try {
      const entry = STATIC_MAP[pathname];
      if (entry && method === 'GET') {
        res.writeHead(200, {
          'content-type': entry[1],
          'cache-control': pathname === '/cloud/app.js' || pathname === '/cloud/styles.css' ? 'public, max-age=60' : 'no-cache',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        });
        res.end(entry[0]);
        return true;
      }

      // 同源校验：若请求带 Origin（浏览器场景），必须与请求 Host 一致，防止恶意网页调用云端/本机回环接口
      const originHeader = String(req.headers.origin || '').trim();
      if (originHeader) {
        try {
          const originHost = new URL(originHeader).host.toLowerCase();
          const reqHost = String(req.headers.host || '').toLowerCase();
          if (!reqHost || originHost !== reqHost) {
            writeJson(res, 403, { ok: false, error: '拒绝跨站来源请求（Origin 不匹配）' });
            return true;
          }
        } catch {
          writeJson(res, 403, { ok: false, error: '无效的 Origin 请求头' });
          return true;
        }
      }

      const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
      if (!rateCheck(ip)) { writeJson(res, 429, { ok: false, error: '请求过于频繁，请稍后再试' }); return true; }

      // 匿名账号密码登录：独立严格限流，绝不打印明文密码或返回的 token
      if (pathname === '/cloud/v1/auth/login' && method === 'POST') {
        const buf = await readBody(req, 32 * 1024);
        let payload = {};
        try { payload = JSON.parse(buf.toString('utf8')); } catch { writeJson(res, 400, { ok: false, error: '请求 JSON 格式错误' }); return true; }
        const u = String(payload?.username || '').trim().toLowerCase().slice(0, 64);
        if (!loginRateOk(`u:${ip}|${u}`, 8) || !loginRateOk(`ip:${ip}`, 30)) {
          writeJson(res, 429, { ok: false, error: '登录尝试过于频繁，请 1 分钟后再试' });
          return true;
        }
        const acc = store.loginWithPassword({ username: u, password: String(payload?.password || '') });
        if (!acc) { writeJson(res, 401, { ok: false, error: '用户名或密码错误（或账号已停用）' }); return true; }
        const label = '登录:' + (String(payload?.deviceLabel || '').trim() || 'web').slice(0, 60);
        const issued = store.issueToken({ accountId: acc.accountId, label });
        writeJson(res, 200, { ok: true, token: issued.token, accountId: acc.accountId, username: acc.username, displayName: acc.displayName, role: acc.role });
        return true;
      }

      const authHeader = String(req.headers.authorization || '');
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      const auth = store.authenticate(token);
      if (!auth) {
        writeJson(res, 401, { ok: false, error: '云端访问令牌无效或已吊销' });
        return true;
      }
      const accountId = auth.accountId;

      // SSE 长连接：云端变更即时推送（Bearer 头鉴权，避免令牌进 URL/访问日志）。
      // 仅推送事件元数据；客户端收到后自行走 /changes、/sessions、/messages 增量拉取。
      if (pathname === '/cloud/v1/events' && method === 'GET') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write('retry: 3000\n: connected\n\n');
        try { req.socket?.setTimeout?.(0); } catch {}
        try { res.setTimeout?.(0); } catch {}
        events.subscribe(accountId, res);
        return true;
      }

      if (pathname === '/cloud/v1/me' && method === 'GET') {
        writeJson(res, 200, { ok: true, accountId, label: auth.label, role: auth.role || 'user', username: auth.username || '', displayName: auth.displayName || '', serverTime: Date.now() });
        return true;
      }
      if (pathname === '/cloud/v1/auth/logout' && method === 'POST') {
        store.revokeToken({ token });
        writeJson(res, 200, { ok: true });
        return true;
      }
      if (pathname === '/cloud/v1/accounts/bootstrap' && method === 'POST') {
        const payload = JSON.parse((await readBody(req, 32 * 1024)).toString('utf8') || '{}');
        const acc = store.bootstrapAdmin({ accountId, username: payload?.username, password: payload?.password, displayName: payload?.displayName });
        writeJson(res, 200, { ok: true, account: acc });
        return true;
      }
      if (pathname === '/cloud/v1/accounts/password' && method === 'POST') {
        const payload = JSON.parse((await readBody(req, 32 * 1024)).toString('utf8') || '{}');
        const r = store.changePassword({ accountId, oldPassword: String(payload?.oldPassword || ''), newPassword: String(payload?.newPassword || '') });
        writeJson(res, 200, r);
        return true;
      }
      if (pathname === '/cloud/v1/accounts' && method === 'GET') {
        const isAdmin = auth.role === 'admin';
        const out = store.listAccounts({ accountId, isAdmin });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/accounts' && method === 'POST') {
        if (auth.role !== 'admin') { writeJson(res, 403, { ok: false, error: '需要管理员权限才能创建账号' }); return true; }
        const payload = JSON.parse((await readBody(req, 32 * 1024)).toString('utf8') || '{}');
        const acc = store.createAccount({ username: payload?.username, password: payload?.password, accountId: payload?.accountId, displayName: payload?.displayName, role: payload?.role });
        writeJson(res, 200, { ok: true, account: acc });
        return true;
      }
      if (pathname === '/cloud/v1/accounts/update' && method === 'POST') {
        if (auth.role !== 'admin') { writeJson(res, 403, { ok: false, error: '需要管理员权限才能管理账号' }); return true; }
        const payload = JSON.parse((await readBody(req, 32 * 1024)).toString('utf8') || '{}');
        const targetAccountId = String(payload?.targetAccountId || '');
        const acc = payload?.action === 'reset-password'
          ? store.adminResetAccountPassword({ targetAccountId, newPassword: payload?.newPassword || payload?.password, revokeTokens: payload?.revokeTokens !== false })
          : store.adminUpdateAccount({ actorAccountId: accountId, targetAccountId, password: payload?.password, role: payload?.role, status: payload?.status, displayName: payload?.displayName, revokeTokens: Boolean(payload?.revokeTokens) });
        writeJson(res, 200, { ok: true, account: acc });
        return true;
      }
      // 网页发消息与桌面 Hub 认领执行（全部强制绑定当前 token 的 account_id）
      if (pathname === '/cloud/v1/send' && method === 'POST') {
        const payload = JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');
        const out = store.enqueueSendTask({ accountId, deviceId: payload?.deviceId, originId: payload?.originId, body: payload?.body, clientMsgId: payload?.clientMsgId });
        emitSync(accountId, 'send-task', { taskId: out?.id || '', deviceId: String(payload?.deviceId || ''), originId: String(payload?.originId || '') });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/send-tasks' && method === 'GET') {
        const out = store.listSendTasks({
          accountId,
          deviceId: url.searchParams.get('deviceId') || '',
          originId: url.searchParams.get('originId') || '',
          limit: Number(url.searchParams.get('limit') || 30),
        });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/send-tasks/claim' && method === 'POST') {
        const payload = JSON.parse((await readBody(req, 32 * 1024)).toString('utf8') || '{}');
        const out = store.claimSendTasks({ accountId, deviceId: payload?.deviceId, limit: payload?.limit });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/send-tasks/complete' && method === 'POST') {
        const payload = JSON.parse((await readBody(req, 128 * 1024)).toString('utf8') || '{}');
        const out = store.completeSendTask({ accountId, id: payload?.id, ok: Boolean(payload?.ok), result: String(payload?.result || ''), error: String(payload?.error || ''), requeue: Boolean(payload?.requeue) });
        emitSync(accountId, 'send-complete', { taskId: String(payload?.id || ''), ok: Boolean(payload?.ok) });
        writeJson(res, 200, out);
        return true;
      }
      if (pathname === '/cloud/v1/stats' && method === 'GET') {
        writeJson(res, 200, { ok: true, stats: store.stats({ accountId }) });
        return true;
      }
      if (pathname === '/cloud/v1/sessions' && method === 'GET') {
        const out = store.listSessions({
          accountId,
          query: url.searchParams.get('query') || '',
          agentType: url.searchParams.get('agentType') || 'all',
          deviceId: url.searchParams.get('deviceId') || '',
          limit: Number(url.searchParams.get('limit') || 50),
          offset: Number(url.searchParams.get('offset') || 0),
        });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/messages' && method === 'GET') {
        const out = store.getMessages({
          accountId,
          deviceId: url.searchParams.get('deviceId') || '',
          originId: url.searchParams.get('originId') || '',
          fromSeq: Number(url.searchParams.get('fromSeq') || 0),
          limit: Number(url.searchParams.get('limit') || 500),
        });
        if (!out) { writeJson(res, 404, { ok: false, error: '云端会话不存在或不属于当前账号' }); return true; }
        // 附带服务端安全富文本渲染结果（Markdown/GFM 表格/代码高亮/图片/心跳卡），原始 body 不变兼容旧客户端与导出
        const messages = Array.isArray(out.messages)
          ? out.messages.map(m => ({ ...m, html: renderCloudMessageHtml(m.body) }))
          : out.messages;
        writeJson(res, 200, { ok: true, ...out, messages });
        return true;
      }
      if (pathname === '/cloud/v1/artifacts' && method === 'GET') {
        const out = store.listArtifacts({
          accountId,
          query: url.searchParams.get('query') || '',
          kind: url.searchParams.get('kind') || 'all',
          deviceId: url.searchParams.get('deviceId') || '',
          originId: url.searchParams.get('originId') || '',
          limit: Number(url.searchParams.get('limit') || 100),
          offset: Number(url.searchParams.get('offset') || 0),
        });
        writeJson(res, 200, out);
        return true;
      }
      if (pathname === '/cloud/v1/artifact-preview' && method === 'GET') {
        const prev = store.getArtifactPreview({
          accountId,
          sha256: url.searchParams.get('sha') || '',
          renderMarkdown: renderCloudMessageHtml,
        });
        if (!prev) { writeJson(res, 404, { ok: false, error: '产物附件不存在' }); return true; }
        writeJson(res, 200, prev);
        return true;
      }
      if (pathname === '/cloud/v1/changes' && method === 'GET') {
        const out = store.pullChanges({
          accountId,
          since: Number(url.searchParams.get('since') || 0),
          limit: Number(url.searchParams.get('limit') || 200),
        });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/push' && method === 'POST') {
        const buf = await readBody(req, maxBodyBytes);
        let payload;
        try { payload = JSON.parse(buf.toString('utf8')); } catch { writeJson(res, 400, { ok: false, error: '请求 JSON 格式错误' }); return true; }
        const out = store.pushSessions({ accountId, device: payload?.device || {}, sessions: payload?.sessions || [] });
        emitSync(accountId, 'push', {
          deviceId: String(payload?.device?.deviceId || ''),
          deviceName: String(payload?.device?.name || ''),
          sessionCount: Array.isArray(payload?.sessions) ? payload.sessions.length : 0,
          pushed: Number(out?.pushed || out?.upserted || 0),
        });
        writeJson(res, 200, out);
        return true;
      }
      if (pathname === '/cloud/v1/blobs' && method === 'POST') {
        const buf = await readBody(req, 12 * 1024 * 1024);
        const sha = String(req.headers['x-content-sha256'] || '').toLowerCase();
        const mime = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0];
        const out = store.putBlob({ accountId, sha256: sha, mime, buffer: buf });
        emitSync(accountId, 'assets', { sha256: sha.slice(0, 12) });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      // M3b 原始层 raw 上云/下载（账号隔离；仅桌面端恢复链路调用，不进网页控制台与手机 RPC）
      if (pathname === '/cloud/v1/raw/prepare' && method === 'POST') {
        const buf = await readBody(req, 2 * 1024 * 1024);
        let payload;
        try { payload = JSON.parse(buf.toString('utf8')); } catch { writeJson(res, 400, { ok: false, error: '请求 JSON 格式错误' }); return true; }
        const out = store.prepareRawSources({ accountId, sources: payload?.sources || [] });
        emitSync(accountId, 'raw', { phase: 'prepare', count: Array.isArray(payload?.sources) ? payload.sources.length : 0 });
        writeJson(res, 200, out);
        return true;
      }
      if (pathname === '/cloud/v1/raw/events' && method === 'POST') {
        const buf = await readBody(req, 10 * 1024 * 1024);
        let payload;
        try { payload = JSON.parse(buf.toString('utf8')); } catch { writeJson(res, 400, { ok: false, error: '请求 JSON 格式错误' }); return true; }
        const out = store.putRawEvents({ accountId, sourceId: payload?.sourceId, events: payload?.events || [] });
        emitSync(accountId, 'raw', { phase: 'events', sourceId: String(payload?.sourceId || ''), events: Array.isArray(payload?.events) ? payload.events.length : 0 });
        writeJson(res, 200, out);
        return true;
      }
      if (pathname === '/cloud/v1/raw/sources' && method === 'GET') {
        const out = store.listRawSources({ accountId, limit: Number(url.searchParams.get('limit') || 200) });
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname === '/cloud/v1/raw/events' && method === 'GET') {
        const out = store.getRawEvents({
          accountId,
          sourceId: url.searchParams.get('sourceId') || '',
          afterLine: Number(url.searchParams.get('afterLine') || 0),
          limit: Number(url.searchParams.get('limit') || 200),
        });
        if (!out) { writeJson(res, 404, { ok: false, error: 'raw 源不存在或不属于当前账号' }); return true; }
        writeJson(res, 200, { ok: true, ...out });
        return true;
      }
      if (pathname.startsWith('/cloud/v1/blobs/') && method === 'GET') {
        const sha = pathname.slice('/cloud/v1/blobs/'.length);
        const blob = store.getBlob({ accountId, sha256: sha });
        if (!blob) { writeJson(res, 404, { ok: false, error: '附件不存在' }); return true; }
        res.writeHead(200, {
          'content-type': blob.mime,
          'content-length': blob.size,
          'cache-control': 'private, max-age=3600',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; sandbox",
        });
        createReadStream(blob.path).pipe(res);
        return true;
      }

      writeJson(res, 404, { ok: false, error: '云端接口不存在' });
      return true;
    } catch (err) {
      const status = Number(err?.status) || 500;
      if (status >= 500) log('cloud request error', pathname, err?.message);
      writeJson(res, status, { ok: false, error: status >= 500 ? '云端服务内部错误' : String(err?.message || '请求失败') });
      return true;
    }
  };
  handleCloudRequest.events = events;
  handleCloudRequest.emitSync = emitSync;
  return handleCloudRequest;
}
