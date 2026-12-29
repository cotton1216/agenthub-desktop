import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { buildRecoveryPackage } from './recovery-package.mjs';
import { redactSecrets } from './redact.mjs';

const TARGET_ADAPTERS = new Set(['codex', 'ruyi', 'doubao']);
const sha256Hex = v => createHash('sha256').update(v).digest('hex');

function checkWorkdir(rawPath, home = homedir()) {
  const p = String(rawPath || '').trim();
  if (!p) return { path: '', exists: false, insideHome: false, error: '请指定目标工作目录' };
  if (!existsSync(p)) return { path: p, exists: false, insideHome: false, error: `目标目录不存在：${p}（请先在本地创建该目录或选择已有目录）` };
  try {
    const st = statSync(p);
    if (!st.isDirectory()) return { path: p, exists: false, insideHome: false, error: `目标路径不是目录：${p}` };
    const real = realpathSync(p);
    const rel = real === home ? '' : real.startsWith(home + '/') || real.startsWith(home + '\\') ? real.slice(home.length + 1) : null;
    if (rel === null) return { path: real, exists: true, insideHome: false, error: `目标目录必须在当前用户主目录（${home}）下，出于安全限制不能选到主目录之外` };
    return { path: real, exists: true, insideHome: true, error: '' };
  } catch (err) {
    return { path: p, exists: false, insideHome: false, error: `无法访问目标目录：${err?.message || '未知错误'}` };
  }
}

/**
 * 跨机「在此设备恢复」执行器：
 * - 默认策略：在本机目标适配器（Codex/如意/豆包）新建独立底层会话并注入上下文恢复包；
 * - 绝不复用源机 cliSession / external_id / rollout 文件，不触碰源设备数据；
 * - 若首发失败，恢复包保留为 pending，用户下次在该会话发消息会自动携带恢复上下文。
 */
export function createResumeManager({ mw, agentChat, homeDir = homedir(), ensureCloudSession = null, rawRestorer = null } = {}) {
  if (!mw || !agentChat) throw new Error('resume-manager 需要 mw 与 agentChat');

  async function resolveSource({ key = '', sessionId = '' } = {}) {
    if (key) {
      let mirror = mw.getCloudMirrorSession(String(key));
      if ((!mirror || !mirror.messages.length) && ensureCloudSession) {
        try { await ensureCloudSession(String(key)); } catch {}
        mirror = mw.getCloudMirrorSession(String(key));
      }
      if (!mirror) throw Object.assign(new Error('找不到该云端会话，请先从云端拉取或确认会话仍存在于云端'), { status: 404 });
      return mirror;
    }
    if (sessionId) {
      const detail = mw.agentSession({ id: String(sessionId) });
      if (!detail?.session) throw Object.assign(new Error('本地会话不存在'), { status: 404 });
      const s = detail.session;
      return {
        session: {
          key: `local:${s.id}`, deviceId: 'local', deviceName: '本机', platform: process.platform,
          originId: s.id, agentType: s.agent_type, title: s.title, cwd: s.cwd || '',
          messageCount: detail.messages?.length || s.message_count || 0,
          sourceExternalId: String(s.external_id || ''),
        },
        messages: (detail.messages || []).filter(m => m.kind !== 'progress').map(m => ({
          seq: Number(m.seq), role: m.role, kind: m.kind || 'chat', body: m.body, at: Number(m.at) || 0, meta: m.meta,
        })),
        devices: [{ deviceId: 'local', deviceName: '本机' }],
      };
    }
    throw Object.assign(new Error('缺少 key 或 sessionId 参数'), { status: 400 });
  }

  function preparePlan({ source, targetAdapter, workdir, cwdMap = [], recentRounds = 8, maxChars = 13000, requireExistingWorkdir = false }) {
    const adapter = TARGET_ADAPTERS.has(targetAdapter) ? targetAdapter : (TARGET_ADAPTERS.has(source.session.agentType) ? source.session.agentType : 'codex');
    const targetW = workdir || source.session.cwd || '';
    const wd = checkWorkdir(targetW, homeDir);
    const pkg = buildRecoveryPackage({
      session: source.session,
      messages: source.messages,
      targetAdapter: adapter,
      targetWorkdir: wd.path || targetW,
      cwdMap,
      recentRounds,
      maxChars,
    });
    const warnings = [...pkg.warnings];
    if (requireExistingWorkdir && wd.error) warnings.unshift(wd.error);
    else if (wd.error && !wd.exists) warnings.push(`提示：${wd.error}`);
    if (source.session.cwd && wd.path && source.session.cwd !== wd.path && !cwdMap.length) {
      warnings.push(`源工作目录（${source.session.cwd}）与本机目标目录不同且未配置路径映射；若会话内引用了旧机器绝对路径，建议补充 cwdMap。`);
    }
    return { adapter, targetW, wd, pkg, warnings };
  }

  async function previewResume(args = {}) {
    const source = await resolveSource(args);
    const plan = preparePlan({ source, ...args, requireExistingWorkdir: false });
    const workdirReady = !plan.wd.error;
    return {
      ok: true,
      workdirReady,
      workdirError: plan.wd.error || '',
      source: {
        key: source.session.key,
        title: source.session.title,
        agentType: source.session.agentType,
        deviceName: source.session.deviceName,
        messageCount: source.session.messageCount || source.messages.length,
        cwd: source.session.cwd || '',
      },
      target: { adapter: plan.adapter, workdir: plan.targetW, resolvedWorkdir: plan.wd.path, exists: plan.wd.exists },
      packageText: plan.pkg.text,
      stats: plan.pkg.stats,
      warnings: plan.warnings,
      // M3c：raw 回放由桌面注入的 rawRestorer 执行（同平台 Codex 重建 rollout 后官方 resume）；
      // 未注入或不可用时自动走 canonical 上下文恢复包。
      rawRestoreAvailable: typeof rawRestorer === 'function',
      restoreModes: ['auto', 'raw', 'canonical'],
    };
  }

  async function executeResume(args = {}) {
    const source = await resolveSource(args);
    const plan = preparePlan({ source, ...args, requireExistingWorkdir: true, maxChars: Math.min(13000, Number(args.maxChars) || 13000) });
    if (plan.wd.error) {
      const err = new Error(plan.wd.error);
      err.status = 400;
      throw err;
    }
    if (!TARGET_ADAPTERS.has(plan.adapter)) {
      throw Object.assign(new Error(`不支持的恢复目标：${plan.adapter}`), { status: 400 });
    }

    const initialPrompt = redactSecrets(String(args.initialPrompt || '').trim());
    const userPrompt = initialPrompt || '请先阅读以上跨机交接上下文，用不超过 5 条要点简要总结当前进展、关键目录/分支和下一步待办，并确认你已准备好继续工作。';
    if (userPrompt.length > 6500) throw Object.assign(new Error('恢复首条指令不能超过 6500 字'), { status: 400 });

    // M3c 恢复分叉：mode=raw 强制同平台原始回放；canonical 强制上下文恢复包；auto 优先 raw，失败自动回退
    const mode = ['auto', 'raw', 'canonical'].includes(args.mode) ? args.mode : 'auto';
    let rawFallbackReason = '';
    if (mode !== 'canonical' && typeof rawRestorer === 'function') {
      let rawResult = null;
      try {
        rawResult = await rawRestorer({ source, plan, userPrompt, mode });
      } catch (err) {
        if (mode === 'raw') throw err;
        rawFallbackReason = err?.message || String(err);
      }
      if (rawResult?.handled) {
        const now = Date.now();
        const link = {
          localSessionId: rawResult.sessionId, sourceKey: String(source.session.key || ''), originAgentType: source.session.agentType,
          targetAdapter: plan.adapter, sourceCwd: source.session.cwd || '', targetWorkdir: plan.wd.path,
          mode: 'raw', rawFile: rawResult.restored?.filePath || '', upstreamSessionId: rawResult.restored?.sessionId || '',
          packageHash: '', packageChars: 0, status: rawResult.sent === false ? 'send-failed' : 'active', createdAt: now,
          note: `同平台 raw 原始事件回放：${rawResult.restored?.filePath || ''}`,
        };
        mw.saveCloudResumeLink(link);
        if (rawResult.sent === false) mw.updateCloudResumeStatus(rawResult.sessionId, 'send-failed', String(rawResult.error || 'raw 回放后首发失败'));
        else mw.updateCloudResumeStatus(rawResult.sessionId, 'active');
        return {
          ok: rawResult.sent !== false, sent: rawResult.sent !== false, mode: 'raw',
          sessionId: rawResult.sessionId, initialSessionId: rawResult.sessionId,
          session: rawResult.session || null, reply: rawResult.reply || '',
          recoveryLink: mw.getCloudResumeLink(rawResult.sessionId) || link,
          restored: rawResult.restored || null, stats: plan.pkg.stats, warnings: plan.warnings,
        };
      }
      // mode=raw 是用户显式选择「仅原始回放」：hook 未成功（无源/下载失败/首发失败等）
      // 必须直接报错，不能静默改走 canonical；auto 模式才记录原因并回退。
      if (mode === 'raw') {
        const err = new Error(rawResult?.reason || 'raw 原始回放未成功，已按要求不切换恢复方式');
        err.code = 'raw_unavailable';
        if (rawResult?.restored) err.restored = rawResult.restored;
        throw err;
      }
      if (rawResult?.reason) rawFallbackReason = rawResult.reason;
    }

    const baseTitle = String(source.session.title || '云端会话').replace(/（云端恢复）/g, '').slice(0, 60);
    const created = await agentChat.createSession({ agentType: plan.adapter, title: `${baseTitle}（云端恢复）`, workdir: plan.wd.path });
    const createdId = created?.session?.id;
    if (!createdId) throw new Error('在目标适配器新建会话失败：未返回会话 ID');

    const now = Date.now();
    const warnings = rawFallbackReason ? [...plan.warnings, `raw 回放未采用，已改用 canonical 上下文恢复包：${rawFallbackReason}`] : plan.warnings;
    const link = {
      localSessionId: createdId, sourceKey: String(source.session.key || ''), originAgentType: source.session.agentType,
      targetAdapter: plan.adapter, sourceCwd: source.session.cwd || '', targetWorkdir: plan.wd.path,
      mode: 'canonical', packageHash: sha256Hex(plan.pkg.text), packageChars: plan.pkg.text.length, status: 'created', createdAt: now,
      note: `来自设备「${source.session.deviceName}」的上下文交接`,
    };
    mw.saveCloudResumeLink(link);
    mw.setAgentSetting(`cloud_resume_pending:${createdId}`, JSON.stringify({ packageText: plan.pkg.text, createdAt: now }));

    try {
      const sent = await sendWithPendingRecovery({ id: createdId, body: userPrompt });
      const finalId = sent?.session?.id || createdId;
      return {
        ok: true, sent: true, mode: 'canonical', sessionId: finalId, initialSessionId: createdId,
        session: sent?.session || null, reply: sent?.reply || '',
        recoveryLink: mw.getCloudResumeLink(finalId) || link, stats: plan.pkg.stats, warnings,
      };
    } catch (err) {
      mw.updateCloudResumeStatus(createdId, 'send-failed', String(err?.message || '首发失败'));
      return {
        ok: false, sent: false, mode: 'canonical', sessionId: createdId, initialSessionId: createdId,
        recoveryPending: true, error: String(err?.message || '恢复会话已创建，但首次上下文发送失败'),
        stats: plan.pkg.stats, warnings,
      };
    }
  }

  async function sendWithPendingRecovery({ id, body, ...rest } = {}) {
    const sid = String(id || '');
    // 同时查传入 id 与 mw 解析后的真实 id 对应的 pending key
    let detailId = '';
    try { detailId = mw.agentSession({ id: sid })?.session?.id || ''; } catch {}
    const candidates = [...new Set([`cloud_resume_pending:${sid}`, detailId ? `cloud_resume_pending:${detailId}` : ''].filter(Boolean))];
    let pendingKey = '';
    let pending = null;
    for (const k of candidates) {
      try {
        const raw = mw.getAgentSetting(k);
        if (raw) { pending = JSON.parse(raw); pendingKey = k; break; }
      } catch {}
    }
    if (!pending?.packageText) {
      return agentChat.sendMessage({ id: sid, body, ...rest });
    }
    const userPart = `\n\n---\n\n## 用户当前指令（承接上方历史交接）\n\n${body}`;
    const budget = Math.max(2000, 19500 - userPart.length);
    const pkgText = pending.packageText.length > budget
      ? pending.packageText.slice(0, budget - 30) + '\n…（恢复包尾部长度受限已截断）'
      : pending.packageText;
    const combined = pkgText + userPart;
    try {
      const result = await agentChat.sendMessage({ id: sid, body: combined, ...rest });
      const finalId = result?.session?.id || sid;
      mw.setAgentSetting(pendingKey, '');
      mw.setAgentSetting(`cloud_resume_pending:${finalId}`, '');
      if (finalId !== sid) mw.rebindCloudResumeLink(sid, finalId);
      mw.updateCloudResumeStatus(finalId, 'active');
      return result;
    } catch (err) {
      mw.updateCloudResumeStatus(sid, 'send-failed', String(err?.message || '发送失败'));
      throw err;
    }
  }

  return { previewResume, executeResume, sendWithPendingRecovery };
}
