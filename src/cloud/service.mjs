import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { networkInterfaces, homedir } from 'node:os';
import { createCloudHttpClient, pushLocalSessionsToCloud, pullCloudSessionsToLocal } from './cloud-client.mjs';
import { createCloudEventsClient } from './events-client.mjs';
import { pushRawSourcesToCloud, pullRawSourcesToLocal, downloadRawSourceToLocal } from './raw-sync.mjs';
import { restoreCodexRawForResume } from './raw-restore.mjs';
import { createResumeManager } from './resume-manager.mjs';
import { defaultCodexHome } from '../codex-sessions.mjs';
import { hubEnv } from '../env-compat.mjs';

const DEFAULT_RELAY = 'https://ah-relay.kfxh.work';

function defaultDeviceId() {
  return 'dev-' + randomUUID().replace(/-/g, '').slice(0, 16);
}

function detectLanIp() {
  try {
    for (const addrs of Object.values(networkInterfaces())) {
      for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) return a.address;
    }
  } catch {}
  return '';
}

export function normalizeCloudSessionRow(row) {
  if (!row) return null;
  const deviceId = row.deviceId || row.device_id || '';
  const originId = row.originId || row.origin_id || '';
  return {
    key: row.key || `${deviceId}:${originId}`,
    deviceId, deviceName: row.deviceName || row.device_name || deviceId.slice(0, 12),
    platform: row.platform || '',
    originId,
    agentType: row.agentType || row.agent_type || 'codex',
    title: row.title || '未命名会话',
    cwd: row.cwd || '',
    updatedAt: Number(row.updatedAt || row.updated_at) || 0,
    messageCount: Number(row.messageCount ?? row.message_count) || 0,
    preview: row.preview || '',
    pinned: Boolean(row.pinned),
    rev: Number(row.rev) || 1,
    sourceExternalId: row.sourceExternalId || '',
  };
}

/**
 * 云端会话同步 + 跨机恢复统一服务（桌面进程内运行，亦可独立注入 mw/agentChat 实例化测试）。
 */
export function createCloudSyncService({
  mw,
  agentChat,
  homeDir = hubEnv('AGENTHUB_HOME') || join(homedir(), '.compere'),
  log = (...args) => console.log('[cloud-sync]', ...args),
  onSessionsChanged = null,
} = {}) {
  const cfgFile = join(homeDir, 'cloud-sync.json');
  let timer = null;
  let webSendTimer = null;
  let webSendRunning = false;
  let tickRunning = false;
  let cachedClient = null;
  let cachedClientSig = '';
  let eventsClient = null;
  let eventsConnected = false;
  let eventPullTimer = null;
  let eventWebSendTimer = null;

  const defaults = () => ({
    serverUrl: DEFAULT_RELAY,
    token: '',
    accountId: '',
    deviceId: defaultDeviceId(),
    deviceName: `${process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'Windows' : 'Linux'}-${(detectLanIp() || 'local').split('.').slice(-2).join('.')}`,
    platform: process.platform,
    enabled: true,
    autoPush: true,
    autoPull: true,
    redactSecrets: true,
    // M3b 原始层 raw 上云默认关闭：含上游原始事件流，体积大且隐私敏感，需用户显式开启
    rawSyncEnabled: false,
    intervalSec: 60,
    webSendPollMs: 4000,
    lastPushAt: 0,
    lastPullAt: 0,
    lastError: '',
    lastResult: null,
  });

  function loadRawConfig() {
    let data = {};
    try {
      if (existsSync(cfgFile)) data = JSON.parse(readFileSync(cfgFile, 'utf8'));
    } catch (err) { log('读取 cloud-sync.json 失败，使用默认配置', err?.message); }
    const merged = { ...defaults(), ...data };
    if (hubEnv('AGENTHUB_CLOUD_SERVER_URL')) merged.serverUrl = hubEnv('AGENTHUB_CLOUD_SERVER_URL');
    if (hubEnv('AGENTHUB_CLOUD_TOKEN')) { merged.token = hubEnv('AGENTHUB_CLOUD_TOKEN'); merged.enabled = true; }
    return merged;
  }

  let cfg = loadRawConfig();

  function persistRawConfig(next) {
    mkdirSync(dirname(cfgFile), { recursive: true });
    const tmp = cfgFile + '.tmp-' + process.pid;
    writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, cfgFile);
    chmodSync(cfgFile, 0o600);
  }

  function getClient(override = {}) {
    const url = String(override.serverUrl || cfg.serverUrl || '').trim().replace(/\/+$/, '');
    const token = String(override.token !== undefined ? override.token : cfg.token || '').trim();
    if (!url || !token) throw Object.assign(new Error('请先在「设置」中配置云端服务器地址和账号令牌（ahcs_ 开头）'), { status: 400 });
    const sig = `${url}\u0000${token}`;
    if (override.forceNew || sig !== cachedClientSig) {
      cachedClient = createCloudHttpClient({ baseUrl: url, token });
      cachedClientSig = sig;
    }
    return cachedClient;
  }

  const resumeManager = createResumeManager({
    mw, agentChat, homeDir: homedir(),
    ensureCloudSession: async (key) => {
      const idx = String(key).indexOf(':');
      if (idx <= 0) return;
      const deviceId = key.slice(0, idx);
      const originId = key.slice(idx + 1);
      const client = getClient();
      const out = await client.getMessages({ deviceId, originId, fromSeq: 0, limit: 500 });
      if (out?.session) {
        let allMsgs = [...(out.messages || [])];
        let fromSeq = (out.messages || []).reduce((mx, m) => Math.max(mx, m.seq), 0) + 1;
        for (let i = 0; i < 20 && fromSeq <= out.maxSeq; i += 1) {
          const page = await client.getMessages({ deviceId, originId, fromSeq, limit: 500 });
          if (!page?.messages?.length) break;
          allMsgs = allMsgs.concat(page.messages);
          fromSeq = page.messages[page.messages.length - 1].seq + 1;
        }
        const k = mw.upsertCloudMirrorSession(out.session);
        mw.upsertCloudMirrorMessages(k, allMsgs, { fullSnapshot: true });
      }
    },
    // M3c 同平台 raw 回放：下载原始事件 → 重建 Codex rollout → 建本地会话行 → 官方 app-server thread/resume 首发。
    // 任何一步不可用（非 Codex / 云端无 raw / 重建失败 / 官方续接失败）都返回 handled:false，
    // 由 resume-manager 自动回退到 canonical 上下文恢复包，绝不阻断恢复。
    rawRestorer: async ({ source, plan, userPrompt }) => {
      if (plan.adapter !== 'codex' || source.session.agentType !== 'codex') {
        return { handled: false, reason: '仅 Codex 同平台支持 raw 原始回放，已改用 canonical 恢复包' };
      }
      const client = getClient();
      const restored = await restoreCodexRawForResume({
        mw,
        client,
        source,
        codexHome: defaultCodexHome(process.env, homedir()),
      });
      if (!restored.supported) return { handled: false, reason: restored.reason };

      const row = mw.upsertExternalSession({
        agentType: 'codex',
        externalId: restored.sessionId,
        title: source.session.title || `Codex 会话 ${restored.sessionId.slice(0, 8)}`,
        cwd: plan.wd.path,
        updatedAt: Date.now(),
      });
      try {
        const sent = await agentChat.sendMessage({ id: row.id, body: userPrompt });
        return {
          handled: true,
          sessionId: row.id,
          sent: true,
          reply: sent?.reply || '',
          session: sent?.session || row,
          restored,
        };
      } catch (err) {
        const rawMsg = String(err?.message || err);
        // 真机探针实测的两类可预期失败：fork 血缘父文件缺失、目标机缺少同名 provider 配置
        let hint = '';
        if (/missing source rollout|paginated history lineage|lineage/i.test(rawMsg)) {
          hint = '该会话是分叉/续接会话，云端缺少关联的父 rollout 或分页链，已改用 canonical 恢复包';
        } else if (/modelProviderNotConfigured|model provider|provider.*not.*config/i.test(rawMsg)) {
          hint = '目标机 Codex 缺少该会话使用的 model provider 配置（如自定义 provider），已改用 canonical 恢复包；同机回放请先在 Codex 配置好同一 provider';
        }
        const fileHint = restored.pageCount > 1
          ? `已重建 ${restored.pageCount} 个分页到 ${restored.files?.[0]?.filePath || restored.filePath} 等目录`
          : `raw rollout 已重建到 ${restored.filePath}`;
        return {
          handled: false,
          reason: `${hint ? `${hint}；` : ''}${fileHint}，但官方续接首发失败：${rawMsg}`,
          restored,
          error: rawMsg,
        };
      }
    },
  });

  function publicConfig({ revealToken = false } = {}) {
    const mirror = mw.cloudMirrorStats ? mw.cloudMirrorStats() : { sessions: 0, messages: 0 };
    return {
      serverUrl: cfg.serverUrl,
      configured: Boolean(cfg.serverUrl && cfg.token),
      tokenHint: cfg.token ? (cfg.token.slice(0, 10) + '••••' + cfg.token.slice(-4)) : '',
      token: revealToken ? cfg.token : undefined,
      accountId: cfg.accountId,
      deviceId: cfg.deviceId,
      deviceName: cfg.deviceName,
      enabled: cfg.enabled !== false,
      autoPush: cfg.autoPush !== false,
      autoPull: cfg.autoPull !== false,
      redactSecrets: cfg.redactSecrets !== false,
      rawSyncEnabled: cfg.rawSyncEnabled === true,
      intervalSec: Number(cfg.intervalSec) || 60,
      lastPushAt: cfg.lastPushAt || 0,
      lastPullAt: cfg.lastPullAt || 0,
      lastError: cfg.lastError || '',
      lastResult: cfg.lastResult || null,
      timerActive: Boolean(timer),
      webSendPollActive: Boolean(webSendTimer),
      eventsConnected,
      localMirror: mirror,
    };
  }

  async function saveConfig(patch = {}) {
    const next = { ...cfg };
    if (patch.serverUrl !== undefined) next.serverUrl = String(patch.serverUrl || '').trim().replace(/\/+$/, '') || DEFAULT_RELAY;
    if (patch.token !== undefined) next.token = String(patch.token || '').trim();
    if (patch.accountId !== undefined) next.accountId = String(patch.accountId || '').trim();
    if (patch.deviceName !== undefined) next.deviceName = String(patch.deviceName || '').trim() || next.deviceName;
    for (const b of ['enabled', 'autoPush', 'autoPull', 'redactSecrets', 'rawSyncEnabled']) {
      if (patch[b] !== undefined) next[b] = Boolean(patch[b]);
    }
    if (patch.intervalSec !== undefined) next.intervalSec = Math.max(15, Math.min(600, Number(patch.intervalSec) || 60));

    // 若填了新令牌，立即验证一次（失败则拒绝保存并给出明确错误）
    if (patch.token !== undefined || patch.serverUrl !== undefined) {
      const url = next.serverUrl || DEFAULT_RELAY;
      if (url && next.token) {
        const testClient = createCloudHttpClient({ baseUrl: url, token: next.token });
        const me = await testClient.me();
        next.accountId = me.accountId || me.account?.id || next.accountId || '';
        next.lastError = '';
      }
    }
    cfg = next;
    persistRawConfig(cfg);
    cachedClientSig = ''; // 下次重新建 client
    startTimer();
    return publicConfig();
  }

  async function syncNow({ direction = 'both', maxSessions = 60, fullPull = false } = {}) {
    if (tickRunning) return { ok: false, busy: true, message: '已有同步任务正在运行，请稍候' };
    tickRunning = true;
    const result = { ok: true, startedAt: Date.now(), push: null, rawPush: null, pull: null, error: '' };
    try {
      const client = getClient();
      if (direction === 'push' || direction === 'both') {
        if (cfg.autoPush !== false || direction === 'push') {
          try {
            result.push = await pushLocalSessionsToCloud({
              mw, client,
              device: { deviceId: cfg.deviceId, name: cfg.deviceName, platform: cfg.platform || process.platform },
              redactEnabled: cfg.redactSecrets !== false,
              maxSessionsPerRun: maxSessions,
              dataDir: homeDir,
            });
            cfg.lastPushAt = Date.now();
          } catch (err) { result.error = err?.message || String(err); }
        }
        // M3b 原始层 raw 仅在用户显式开启后随推送同步；失败不影响会话正文同步
        if (cfg.rawSyncEnabled === true) {
          try {
            result.rawPush = await pushRawSourcesToCloud({
              mw, client,
              redactEnabled: cfg.redactSecrets !== false,
              maxSourcesPerRun: Math.max(5, Math.min(50, maxSessions)),
            });
          } catch (err) { result.error = (result.error ? result.error + '；' : '') + 'raw 同步失败：' + (err?.message || String(err)); }
        }
      }
      if (direction === 'pull' || direction === 'both') {
        if (cfg.autoPull !== false || direction === 'pull') {
          try {
            result.pull = await pullCloudSessionsToLocal({ mw, client, maxSessionsPerRun: Math.max(120, maxSessions * 2), fullSync: fullPull });
            cfg.lastPullAt = Date.now();
          } catch (err) { result.error = (result.error ? result.error + '；' : '') + (err?.message || String(err)); }
        }
      }
      cfg.lastResult = { at: Date.now(), push: result.push, pull: result.pull };
      cfg.lastError = result.error;
      result.ok = !result.error;
      persistRawConfig(cfg);
      return result;
    } catch (err) {
      cfg.lastError = err?.message || String(err);
      persistRawConfig(cfg);
      return { ...result, ok: false, error: cfg.lastError };
    } finally {
      tickRunning = false;
    }
  }

  async function tick() {
    if (cfg.enabled === false || !cfg.token || tickRunning) return;
    await syncNow({ direction: 'both' });
  }

  /** SSE 推送到达：合并抖动后触发一次增量拉取（60s 定时轮询仍作兜底）。 */
  function schedulePullFromEvent() {
    if (eventPullTimer) clearTimeout(eventPullTimer);
    eventPullTimer = setTimeout(() => {
      eventPullTimer = null;
      if (cfg.enabled === false || !cfg.token) return;
      syncNow({ direction: 'pull' }).catch(err => log('事件触发拉取失败', err?.message || err));
    }, 1500);
    eventPullTimer.unref?.();
  }

  /** 网页控制台发来新消息：立即认领，不必等 4s 轮询。 */
  function scheduleWebSendPoll() {
    if (eventWebSendTimer) clearTimeout(eventWebSendTimer);
    eventWebSendTimer = setTimeout(() => {
      eventWebSendTimer = null;
      pollWebSends().catch(err => log('事件触发网页消息认领失败', String(err?.message || err).slice(0, 120)));
    }, 300);
    eventWebSendTimer.unref?.();
  }

  function handleCloudEvent(evt) {
    if (!evt || typeof evt !== 'object' || !evt.reason) return;
    if (evt.reason === 'send-task') {
      scheduleWebSendPoll();
      return;
    }
    // 本机自己推送产生的事件无需立刻再拉一遍（syncNow 推送后本就会拉取）
    if (evt.deviceId && cfg.deviceId && evt.deviceId === cfg.deviceId) return;
    if (['push', 'assets', 'raw', 'send-complete'].includes(evt.reason)) schedulePullFromEvent();
  }

  function startEvents() {
    if (eventsClient || !cfg.token || cfg.enabled === false) return;
    eventsClient = createCloudEventsClient({
      baseUrl: cfg.serverUrl,
      getToken: () => cfg.token,
      onEvent: handleCloudEvent,
      onStateChange: connected => { eventsConnected = connected; },
      log,
    });
    eventsClient.start();
  }

  function stopEvents() {
    eventsClient?.stop();
    eventsClient = null;
    eventsConnected = false;
  }

  function startTimer() {
    stopTimer();
    const sec = Math.max(15, Number(cfg.intervalSec) || 60);
    timer = setInterval(() => { tick().catch(err => log('自动同步异常', err?.message)); }, sec * 1000);
    timer.unref?.();
    const pollMs = cfg.webSendPollMs === 0 ? 0 : Math.max(1500, Number(cfg.webSendPollMs) || 4000);
    if (pollMs > 0 && cfg.token) {
      webSendTimer = setInterval(() => { pollWebSends().catch(err => log('网页消息轮询异常', String(err?.message || err).slice(0, 120))); }, pollMs);
      webSendTimer.unref?.();
    }
    startEvents();
    return timer;
  }

  function stopTimer() {
    if (timer) { clearInterval(timer); timer = null; }
    if (webSendTimer) { clearInterval(webSendTimer); webSendTimer = null; }
    if (eventPullTimer) { clearTimeout(eventPullTimer); eventPullTimer = null; }
    if (eventWebSendTimer) { clearTimeout(eventWebSendTimer); eventWebSendTimer = null; }
    stopEvents();
  }

  function isBusySendError(err) {
    if (err?.fromQueueGate || Number(err?.status) === 409 || err?.code === 'chat-busy') return true;
    return /正在处理|处理中|已排队|chat-busy/i.test(String(err?.message || ''));
  }

  async function pushSingleSessionNow(sessionId) {
    if (!cfg.token || !sessionId) return null;
    try {
      return await pushLocalSessionsToCloud({
        mw, client: getClient(),
        device: { deviceId: cfg.deviceId, name: cfg.deviceName, platform: cfg.platform || process.platform },
        redactEnabled: cfg.redactSecrets !== false,
        maxSessionsPerRun: 3,
        onlySessionIds: [sessionId],
        dataDir: homeDir,
      });
    } catch (err) {
      log('网页消息结果回推失败（本地回复已保留，后台自动同步会补推）', err?.message || err);
      return null;
    }
  }

  async function executeOneWebTask(task) {
    const taskId = String(task?.id || '');
    const body = String(task?.body || '').trim();
    if (!taskId || !body || typeof agentChat?.sendMessage !== 'function') {
      if (taskId) await getClient().completeWebSend({ id: taskId, ok: false, error: '桌面 Hub 未启用会话直聊通道' }).catch(() => {});
      return;
    }
    // 只执行本地真实存在的会话（mw.agentSession 会自动处理会话别名重定向）
    let local = null;
    try { local = mw.agentSession({ id: task.originId }); } catch {}
    if (!local?.session) {
      await getClient().completeWebSend({ id: taskId, ok: false, error: '该会话尚未同步到本机本地表，请先在桌面端打开一次该会话后再重发' }).catch(() => {});
      return;
    }
    const localId = local.session.id;
    let res = null;
    try {
      res = await agentChat.sendMessage({ id: localId, body, queue: false });
    } catch (err) {
      if (isBusySendError(err)) {
        await getClient().completeWebSend({ id: taskId, requeue: true }).catch(() => {});
        return;
      }
      const msg = String(err?.message || err || '发送失败').slice(0, 500);
      await getClient().completeWebSend({ id: taskId, ok: false, error: msg }).catch(() => {});
      await pushSingleSessionNow(localId);
      try { onSessionsChanged?.({ reason: 'cloud-web-send', sessionId: localId }); } catch {}
      return;
    }
    const reply = String(res?.reply?.body ?? res?.reply ?? '').slice(0, 12000);
    // 先把新消息推上云端再回报 completed，网页看到完成时立即能拉到真实回复
    await pushSingleSessionNow(res?.sessionId || res?.session?.id || localId);
    await getClient().completeWebSend({ id: taskId, ok: true, result: reply || '已完成' }).catch(() => {});
    try { onSessionsChanged?.({ reason: 'cloud-web-send', sessionId: localId }); } catch {}
  }

  async function pollWebSends() {
    if (webSendRunning) return { skipped: true };
    if (!cfg.token || cfg.webSendPollMs === 0 || typeof agentChat?.sendMessage !== 'function') return { skipped: true };
    webSendRunning = true;
    try {
      const out = await getClient().claimWebSends(cfg.deviceId, 2);
      const tasks = Array.isArray(out?.tasks) ? out.tasks : [];
      for (const t of tasks) await executeOneWebTask(t);
      return { claimed: tasks.length };
    } finally {
      webSendRunning = false;
    }
  }

  async function loginWithPassword({ username, password, serverUrl } = {}) {
    const url = String(serverUrl || cfg.serverUrl || DEFAULT_RELAY).trim().replace(/\/+$/, '');
    const temp = createCloudHttpClient({ baseUrl: url, token: '' });
    const res = await temp.login(String(username || '').trim(), String(password || ''));
    const saved = await saveConfig({ token: res.token, accountId: res.accountId, serverUrl: url });
    return { ok: true, config: saved, account: { accountId: res.accountId, username: res.username, displayName: res.displayName, role: res.role } };
  }

  async function changePassword({ oldPassword, newPassword } = {}) {
    return getClient().changeCloudPassword(String(oldPassword || ''), String(newPassword || ''));
  }

  async function searchSessions({ query = '', agentType = '', deviceId = '', limit = 60, offset = 0, source = 'cloud' } = {}) {
    const opts = { query, agentType, deviceId, limit, offset };
    if (source === 'local') {
      const local = mw.listCloudMirrorSessions(opts);
      return { sessions: local.sessions, total: local.total, source: 'local-cache' };
    }
    try {
      const client = getClient();
      const res = await client.listSessions(opts);
      const mapped = (res.sessions || []).map(normalizeCloudSessionRow);
      // 顺手把会话元数据缓存进本地镜像，方便断网时兜底查看
      for (const s of mapped) {
        if (s) mw.upsertCloudMirrorSession(s);
      }
      return { sessions: mapped, total: Number(res.total) || 0, source: 'cloud' };
    } catch (err) {
      const local = mw.listCloudMirrorSessions(opts);
      if (local.total > 0) return { sessions: local.sessions, total: local.total, source: 'local-cache', warning: `云端暂不可达，展示本地缓存：${err.message}` };
      throw err;
    }
  }

  async function getMessages({ key, refresh = true } = {}) {
    const k = String(key || '');
    const idx = k.indexOf(':');
    if (idx <= 0) throw Object.assign(new Error('会话 key 格式不正确'), { status: 400 });
    const deviceId = k.slice(0, idx);
    const originId = k.slice(idx + 1);
    if (refresh !== false) {
      try {
        const client = getClient();
        const first = await client.getMessages({ deviceId, originId, fromSeq: 0, limit: 500 });
        if (first?.session) {
          let msgs = [...(first.messages || [])];
          let fromSeq = (first.messages || []).reduce((mx, m) => Math.max(mx, m.seq), 0) + 1;
          for (let i = 0; i < 20 && fromSeq <= Number(first.maxSeq || 0); i += 1) {
            const page = await client.getMessages({ deviceId, originId, fromSeq, limit: 500 });
            if (!page?.messages?.length) break;
            msgs = msgs.concat(page.messages);
            fromSeq = page.messages[page.messages.length - 1].seq + 1;
          }
          mw.upsertCloudMirrorSession(first.session);
          mw.upsertCloudMirrorMessages(k, msgs, { fullSnapshot: true });
        }
      } catch (err) {
        const cached = mw.getCloudMirrorSession(k);
        if (cached) return { ...cached, offline: true, warning: `未能连接云端（${err.message}），当前显示本地已缓存副本` };
        throw err;
      }
    }
    const out = mw.getCloudMirrorSession(k);
    if (!out) throw Object.assign(new Error('未找到该会话内容'), { status: 404 });
    return out;
  }

  // ===== M3b 原始层 raw 手动管理（桌面端 IPC；不进手机 RPC 白名单） =====
  async function pushRawNow({ sourceIds = null } = {}) {
    if (!cfg.token) throw Object.assign(new Error('请先配置云端令牌'), { status: 400 });
    return pushRawSourcesToCloud({
      mw, client: getClient(),
      redactEnabled: cfg.redactSecrets !== false,
      onlySourceIds: Array.isArray(sourceIds) ? sourceIds : null,
    });
  }

  async function listCloudRawSources({ limit = 200 } = {}) {
    return getClient().listRawSources(limit);
  }

  async function downloadCloudRawSource(sourceId, { force = false } = {}) {
    return downloadRawSourceToLocal({ mw, client: getClient(), sourceId: String(sourceId || ''), force });
  }

  async function pullRawNow({ onlySourceIds = null } = {}) {
    return pullRawSourcesToLocal({
      mw, client: getClient(),
      onlySourceIds: Array.isArray(onlySourceIds) ? onlySourceIds : null,
    });
  }

  return {
    publicConfig, saveConfig, syncNow, searchSessions, getMessages, loginWithPassword, changePassword, pollWebSends,
    previewResume: args => resumeManager.previewResume(args),
    executeResume: args => resumeManager.executeResume(args),
    sendWithPendingRecovery: args => resumeManager.sendWithPendingRecovery(args),
    pushRawNow, listCloudRawSources, downloadCloudRawSource, pullRawNow,
    startTimer,
    stopTimer,
    tick,
  };
}
