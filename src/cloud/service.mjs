import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { networkInterfaces, homedir } from 'node:os';
import { createCloudHttpClient, pushLocalSessionsToCloud, pullCloudSessionsToLocal } from './cloud-client.mjs';
import { createResumeManager } from './resume-manager.mjs';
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
} = {}) {
  const cfgFile = join(homeDir, 'cloud-sync.json');
  let timer = null;
  let tickRunning = false;
  let cachedClient = null;
  let cachedClientSig = '';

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
    intervalSec: 60,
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
      intervalSec: Number(cfg.intervalSec) || 60,
      lastPushAt: cfg.lastPushAt || 0,
      lastPullAt: cfg.lastPullAt || 0,
      lastError: cfg.lastError || '',
      lastResult: cfg.lastResult || null,
      timerActive: Boolean(timer),
      localMirror: mirror,
    };
  }

  async function saveConfig(patch = {}) {
    const next = { ...cfg };
    if (patch.serverUrl !== undefined) next.serverUrl = String(patch.serverUrl || '').trim().replace(/\/+$/, '') || DEFAULT_RELAY;
    if (patch.token !== undefined) next.token = String(patch.token || '').trim();
    if (patch.accountId !== undefined) next.accountId = String(patch.accountId || '').trim();
    if (patch.deviceName !== undefined) next.deviceName = String(patch.deviceName || '').trim() || next.deviceName;
    for (const b of ['enabled', 'autoPush', 'autoPull', 'redactSecrets']) {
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
    const result = { ok: true, startedAt: Date.now(), push: null, pull: null, error: '' };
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
            });
            cfg.lastPushAt = Date.now();
          } catch (err) { result.error = err?.message || String(err); }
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

  function startTimer() {
    if (timer) { clearInterval(timer); timer = null; }
    const sec = Math.max(15, Number(cfg.intervalSec) || 60);
    timer = setInterval(() => { tick().catch(err => log('自动同步异常', err?.message)); }, sec * 1000);
    timer.unref?.();
    return timer;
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

  return {
    publicConfig, saveConfig, syncNow, searchSessions, getMessages,
    previewResume: args => resumeManager.previewResume(args),
    executeResume: args => resumeManager.executeResume(args),
    sendWithPendingRecovery: args => resumeManager.sendWithPendingRecovery(args),
    startTimer,
    stopTimer: () => { if (timer) { clearInterval(timer); timer = null; } },
    tick,
  };
}
