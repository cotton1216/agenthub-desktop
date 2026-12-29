import { join } from 'node:path';
import { createMobileUploadManager, resolveVerifiedAttachments } from './mobile-upload.mjs';

/**
 * 移动端远程可调用的 RPC 白名单。
 * 禁止：清空会话数据、原生文件/目录选择弹窗、剪贴板写入、文件系统写入、手机再签发配对码等。
 */
export const MOBILE_RPC_METHODS = new Set([
  'mwAgentSessions',
  'mwAgentSession',
  'mwAgentSessionOpen',
  'mwAgentSessionSend',
  'mwAgentSessionCreate',
  'mwAgentBrowseWorkdir',
  'mwAgentCreateWorkdir',
  'mwAgentSessionModels',
  'mwAgentSessionSetModel',
  'mwAgentSessionContinue',
  'mwAgentSendQueue',
  'mwAgentSendQueueCancel',
  'mwAgentHandoffWorktree',
  'mwAgentUploadChunk',
  'mwAgentSessionInterrupt',
  'mwAgentSessionPin',
  'mwAgentSessionRename',
  'mwAgentSessionFollowSourceTitle',
  'mwAgentSessionOrderGet',
  'mwAgentSessionOrderSave',
  'mwAgentSessionMarkRead',
  'mwAgentSessionsSync',
  'mwAgentSessionsToggle',
  'mwAgentHandoffTargets',
  'mwAgentHandoffStart',
  'mwAgentHandoffs',
  'mwAgentLogo',
  'mwAgentSessionImage',
  'mwNotices',
  'mwNoticeSummary',
  'mwNoticeRead',
  'mwList',
  'mwAutomationList',
  'mwAutomationCodexToggle',
  'mwAutomationHubCreate',
  'mwAutomationHubUpdate',
  'mwAutomationHubToggle',
  'mwAutomationHubDelete',
  'mwAutomationHubRunNow',
  'mwAutomationTargetSessions',
  // 项目进展看板：只读，不接收 root（固定扫描本机 ~/worktrees）
  'mwWorktreeBoard',
  'mwWorktreeBoardProgress',
]);

const sanitizeAutomationSchedule = s => {
  if (!s || typeof s !== 'object') return undefined;
  const out = { freq: String(s.freq || '').trim().toUpperCase().slice(0, 12) };
  for (const k of ['interval', 'hour', 'minute']) {
    if (s[k] !== undefined && s[k] !== null && s[k] !== '') out[k] = Math.floor(Number(s[k]) || 0);
  }
  if (Array.isArray(s.weekdays)) out.weekdays = s.weekdays.slice(0, 7).map(x => String(x).slice(0, 2).toUpperCase());
  return out;
};
const hubPayloadSanitizer = (arg, requireEnabled = false) => {
  const schedule = sanitizeAutomationSchedule(arg?.schedule);
  return {
    ...(arg?.id ? { id: String(arg.id).slice(0, 64) } : {}),
    ...(arg?.title !== undefined ? { title: String(arg.title || '').slice(0, 120) } : {}),
    ...(arg?.sessionId !== undefined ? { sessionId: String(arg.sessionId || '').slice(0, 200) } : {}),
    ...(arg?.body !== undefined ? { body: String(arg.body || '').slice(0, 10000) } : {}),
    ...(schedule ? { schedule } : {}),
    ...(arg?.enabled !== undefined ? { enabled: Boolean(arg.enabled) } : (requireEnabled ? { enabled: true } : {})),
  };
};


const ARG_SANITIZERS = {
  mwAgentSessions: arg => ({
    query: typeof arg?.query === 'string' ? arg.query.slice(0, 200) : '',
    agentType: typeof arg?.agentType === 'string' ? arg.agentType : 'all',
    pinnedOnly: Boolean(arg?.pinnedOnly),
    unreadOnly: Boolean(arg?.unreadOnly),
    ...(arg?.hideEmpty ? { hideEmpty: true } : {}),
  }),
  mwAgentSession: arg => ({
    id: String(arg?.id || '').slice(0, 200),
    ...(Number.isFinite(Number(arg?.fromSeq)) && Number(arg.fromSeq) > 0
      ? { fromSeq: Math.min(2_000_000_000, Math.floor(Number(arg.fromSeq))) } : {}),
    ...(arg?.anchorExternalId ? { anchorExternalId: String(arg.anchorExternalId).slice(0, 300) } : {}),
    ...(arg?.refresh ? { refresh: true } : {}),
    ...(arg?.includeTools ? { includeTools: true } : {}),
  }),
  mwAgentSessionModels: arg => ({ refresh: Boolean(arg?.refresh), ...(arg?.agentType ? { agentType: String(arg.agentType).slice(0, 32) } : {}) }),
  mwAgentSessionSetModel: arg => ({
    id: String(arg?.id || '').slice(0, 200),
    model: String(arg?.model || '').trim().slice(0, 80),
    effort: String(arg?.effort || '').trim().slice(0, 20),
  }),
  mwAgentSessionContinue: arg => ({ id: String(arg?.id || '') }),
  mwAgentSendQueue: arg => ({ ...(arg?.sessionId || arg?.id ? { sessionId: String(arg?.sessionId || arg?.id) } : {}) }),
  mwAgentSendQueueCancel: arg => ({ queueId: String(arg?.queueId || '') }),
  mwAgentHandoffWorktree: arg => ({ id: String(arg?.id || '') }),
  // 移动端 @ 智能体交接：目标最多 5 个、任务正文 8000 字上限；隔离工作树仅桌面端可用，不向手机开放
  mwAgentHandoffStart: arg => ({
    sourceSessionId: String(arg?.sourceSessionId || '').slice(0, 200),
    body: String(arg?.body ?? '').slice(0, 8000),
    targets: (Array.isArray(arg?.targets) ? arg.targets : []).slice(0, 5).map(t => ({
      kind: String(t?.kind || '').slice(0, 16),
      ref: String(t?.ref || '').slice(0, 500),
      ...(t?.sessionId ? { sessionId: String(t.sessionId).slice(0, 200) } : {}),
      ...(t?.label ? { label: String(t.label).slice(0, 200) } : {}),
      ...(t?.agentType ? { agentType: String(t.agentType).slice(0, 32) } : {}),
    })),
    ...(arg?.workdir ? { workdir: String(arg.workdir).slice(0, 500) } : {}),
    ...(Array.isArray(arg?.docPaths) ? { docPaths: arg.docPaths.slice(0, 20).map(x => String(x).slice(0, 500)) } : {}),
    ...(arg?.includeContext !== undefined ? { includeContext: Boolean(arg.includeContext) } : {}),
    ...(arg?.needReceipt !== undefined ? { needReceipt: Boolean(arg.needReceipt) } : {}),
    ...(arg?.injectCli !== undefined ? { injectCli: Boolean(arg.injectCli) } : {}),
    ...(arg?.acceptTask !== undefined ? { acceptTask: Boolean(arg.acceptTask) } : {}),
  }),
  mwAgentSessionOpen: arg => ({ id: String(arg?.id || ''), refresh: Boolean(arg?.refresh), ...(arg?.includeTools ? { includeTools: true } : {}) }),
  mwAgentBrowseWorkdir: arg => ({ path: String(arg?.path || '').slice(0, 500) }),
  mwAgentCreateWorkdir: arg => ({ parent: String(arg?.parent || '').slice(0, 500), name: String(arg?.name || '').slice(0, 120) }),
  mwAgentSessionCreate: arg => ({
    agentType: String(arg?.agentType || 'codex').trim().slice(0, 32),
    title: String(arg?.title || '').trim().slice(0, 80),
    workdir: String(arg?.workdir || '').trim().slice(0, 400),
  }),
  mwAgentSessionSend: arg => ({
    id: String(arg?.id || ''),
    ...(arg?.queue ? { queue: true } : {}),
    body: String(arg?.body ?? arg?.text ?? '').slice(0, 20000),
    ...(Array.isArray(arg?.attachments) && arg.attachments.length
      ? { attachments: arg.attachments.slice(0, 9).map(a => ({
          name: String(a?.name || '附件').slice(0, 200),
          path: String(a?.path || '').slice(0, 1024),
          size: Number(a?.size) || 0,
          mime: String(a?.mime || '').slice(0, 100),
        })) }
      : {}),
  }),
  mwAgentUploadChunk: arg => ({
    uploadId: String(arg?.uploadId || '').slice(0, 64),
    name: String(arg?.name || 'file').slice(0, 200),
    size: Number(arg?.size || 0),
    offset: Number(arg?.offset || 0),
    mime: String(arg?.mime || '').slice(0, 100),
    dataBase64: String(arg?.dataBase64 || ''),
  }),
  mwAgentSessionsToggle: arg => ({ enabled: Boolean(arg?.enabled) }),
  mwAgentSessionInterrupt: arg => ({ id: String(arg?.id || '') }),
  mwAgentSessionPin: arg => ({ id: String(arg?.id || ''), pinned: Boolean(arg?.pinned), followSource: Boolean(arg?.followSource) }),
  mwAgentSessionOrderGet: () => ({}),
  mwAgentSessionOrderSave: arg => ({
    scope: String(arg?.scope || '').slice(0, 40),
    ids: Array.isArray(arg?.ids) ? arg.ids.slice(0, 600).map(x => String(x || '').slice(0, 300)) : [],
  }),
  mwAgentSessionMarkRead: arg => ({ id: String(arg?.id || ''), all: Boolean(arg?.all) }),
  mwAgentLogo: arg => ({ type: String(arg?.type || 'other'), url: String(arg?.url || '').slice(0, 500) }),
  mwAgentSessionImage: arg => ({ src: String(arg?.src || '').slice(0, 2000), sessionId: String(arg?.sessionId || '') }),
  mwNotices: arg => ({ unreadOnly: Boolean(arg?.unreadOnly), limit: Math.min(100, Math.max(1, Number(arg?.limit) || 50)) }),
  mwNoticeRead: arg => ({ ...(Array.isArray(arg?.ids) ? { ids: arg.ids.slice(0, 200).map(String) } : {}), ...(arg?.id ? { id: String(arg.id) } : {}), all: Boolean(arg?.all) }),

  mwAutomationList: () => ({}),
  mwAutomationCodexToggle: arg => ({ id: String(arg?.id || '').slice(0, 64), enabled: Boolean(arg?.enabled) }),
  mwAutomationHubCreate: arg => hubPayloadSanitizer(arg, true),
  mwAutomationHubUpdate: arg => ({ ...hubPayloadSanitizer(arg, false), id: String(arg?.id || '').slice(0, 64) }),
  mwAutomationHubToggle: arg => ({ id: String(arg?.id || '').slice(0, 64), enabled: Boolean(arg?.enabled) }),
  mwAutomationHubDelete: arg => ({ id: String(arg?.id || '').slice(0, 64) }),
  mwAutomationHubRunNow: arg => ({ id: String(arg?.id || '').slice(0, 64) }),
  mwAutomationTargetSessions: arg => ({ query: String(arg?.query || '').slice(0, 100) }),
  mwWorktreeBoardProgress: () => ({}),
  mwWorktreeBoard: arg => ({
    ...(arg?.force ? { force: true } : {}),
    ...(arg?.keyword ? { keyword: String(arg.keyword).slice(0, 120) } : {}),
    ...(Number.isFinite(Number(arg?.maxAgeMs))
      ? { maxAgeMs: Math.min(3_600_000, Math.max(0, Math.floor(Number(arg.maxAgeMs)))) }
      : {}),
  }),
};

/**
 * 创建面向远程/手机端的安全 RPC 调用器：
 * - 白名单校验
 * - 参数收敛
 * - mwAgentSessionSend 按 clientMsgId 幂等去重（防止弱网重试重复发消息给 CLI）
 */
export function createMobileRpcInvoker({ actions, dataDir, dedupeLimit = 200, now = () => Date.now() }) {
  const sentCache = new Map();
  const uploadManager = dataDir ? createMobileUploadManager({ rootDir: join(dataDir, 'mobile-uploads') }) : null; // clientMsgId -> { at, promise }

  return async function invokeMobileRpc(method, params = {}, meta = {}) {
    const isUpload = method === 'mwAgentUploadChunk' && uploadManager;
    if (!MOBILE_RPC_METHODS.has(method) || (!isUpload && typeof actions[method] !== 'function')) {
      const err = new Error('该操作未对移动端开放：' + method);
      err.status = 403;
      throw err;
    }
    const clean = (ARG_SANITIZERS[method] || (x => (x && typeof x === 'object' ? x : {})))(params);
    if (method === 'mwAgentUploadChunk') return uploadManager.handleChunk(clean, meta);
    if (method === 'mwAgentSessionSend' || method === 'mwAgentHandoffStart') {
      if (method === 'mwAgentSessionSend' && clean.attachments?.length) {
        clean.attachments = resolveVerifiedAttachments(clean.attachments, uploadManager?.rootDir);
      }
      const clientMsgId = String(params?.clientMsgId || '').slice(0, 80) || `srv-${Date.now()}`;
      const cacheKey = `${method}:${clientMsgId}`;
      const cached = sentCache.get(cacheKey);
      if (cached) return cached.promise;
      const promise = Promise.resolve().then(() => actions[method](clean));
      sentCache.set(cacheKey, { at: now(), promise });
      while (sentCache.size > dedupeLimit) sentCache.delete(sentCache.keys().next().value);
      return await promise;
    }
    return actions[method](clean, meta);
  };
}
