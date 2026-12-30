import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep, relative, isAbsolute } from 'node:path';
import { buildRecoveryPackage } from './recovery-package.mjs';
import { redactSecrets } from './redact.mjs';
import { checkRuyiCredentials } from '../ruyi-credentials.mjs';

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
    let homeReal = resolve(home || homedir());
    // home 自身可能是符号链接（macOS 临时目录 /var -> /private/var），比较前同样 realpath，避免误判越界。
    try { if (existsSync(homeReal)) homeReal = realpathSync(homeReal); } catch {}
    const rel = relative(homeReal, real);
    const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    if (!inside) return { path: real, exists: true, insideHome: false, error: `目标目录必须在当前用户主目录（${homeReal}）下，出于安全限制不能选到主目录之外` };
    return { path: real, exists: true, insideHome: true, error: '' };
  } catch (err) {
    return { path: p, exists: false, insideHome: false, error: `无法访问目标目录：${err?.message || '未知错误'}` };
  }
}

function isInsideHomePath(target, home) {
  const abs = resolve(String(target || ''));
  const base = resolve(home || homedir());
  if (abs === base || abs.startsWith(base + sep)) return true;
  // 兼容 home 为符号链接（macOS /var -> /private/var）：home 存在时 realpath 后再比一次。
  try {
    if (existsSync(base)) {
      const realBase = realpathSync(base);
      return abs === realBase || abs.startsWith(realBase + sep);
    }
  } catch {}
  return false;
}

/** 跨机恢复在没有可用源目录时的安全默认目录：~/Compere/恢复/<标题>-<时间戳>。 */
export function autoRestoreDir(home, title, now = Date.now()) {
  const slug = String(title || '云端会话')
    .replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || '云端会话';
  const d = new Date(now);
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
  return join(home, 'Compere', '恢复', `${slug}-${stamp}`);
}

/**
 * 决策恢复工作目录：显式选择 > 源会话 cwd > 自动目录。
 * - 目录缺失且在 home 内：autoCreate=true 时递归创建（仅用于恢复，且严格限制在 home 下）；
 * - 源 cwd 来自另一台机器/用户（缺失且在 home 外）：回退到自动目录，避免把安全错误甩给用户；
 * - 用户显式选择的 home 外路径：不静默改写，保留安全报错。
 */
function resolveResumeWorkdir({ explicit = '', sourceCwd = '', sourceTitle = '', home = homedir(), autoCreate = true, now = Date.now() } = {}) {
  const explicitTrim = String(explicit || '').trim();
  const sourceTrim = String(sourceCwd || '').trim();
  let candidate = explicitTrim || sourceTrim || autoRestoreDir(home, sourceTitle, now);
  let source = explicitTrim ? 'explicit' : sourceTrim ? 'source-cwd' : 'auto';
  let created = false;
  let wd = checkWorkdir(candidate, home);

  if (wd.error && /不存在/.test(wd.error)) {
    const inside = isInsideHomePath(candidate, home);
    if (inside && autoCreate) {
      try {
        mkdirSync(candidate, { recursive: true });
        created = true;
        wd = checkWorkdir(candidate, home);
      } catch (err) {
        wd = { ...wd, error: `自动创建工作目录失败：${err?.message || err}` };
      }
    } else if (!inside && source !== 'explicit') {
      candidate = autoRestoreDir(home, sourceTitle, now);
      source = 'auto-fallback';
      wd = checkWorkdir(candidate, home);
      if (autoCreate) {
        try {
          mkdirSync(candidate, { recursive: true });
          created = true;
          wd = checkWorkdir(candidate, home);
        } catch (err) {
          wd = { ...wd, error: `自动创建工作目录失败：${err?.message || err}` };
        }
      }
    } else if (!inside) {
      wd = { ...wd, error: `目标目录必须在当前用户主目录（${home}）下，不能选择主目录之外的路径：${candidate}` };
    }
  }
  return { path: wd.path || candidate, candidate, source, created, wd };
}

/** 识别如意后台会话（小通记忆摘要 digest-* / 导入暂存 import-*），它们不是可恢复的聊天会话。 */
export function isBackgroundAgentSession(session) {
  const rawId = String(session?.sourceExternalId || session?.originId || session?.key || '');
  const tail = rawId.split(':').pop() || '';
  const title = String(session?.title || '');
  return /^(digest|import)[-_]/i.test(tail)
    || /[-_](digest|import)-[0-9a-fA-F-]{8,}/.test(tail)
    || /(小通.*(摘要|记忆)|记忆摘要器|导入暂存)/.test(title);
}

function credentialHint(adapter) {
  if (adapter === 'ruyi') {
    return '请打开「如意AI」桌面端确认已登录、能正常发起对话（Compere 直接复用如意的登录凭证，不会单独保存账号密码），然后点「重试发送上下文」。';
  }
  if (adapter === 'doubao') {
    return '豆包登录态或模型权限可能已过期，请在豆包桌面端 / CLI 重新登录并确认模型可用，然后重试。';
  }
  return 'Codex 登录态或模型权限可能不可用，请在 Codex 中重新登录后重试。';
}

/** 把底层各类错误归类成用户能看懂、可操作、可重试的恢复结果（不改变原始 error 文本）。 */
export function classifyResumeError(err, { adapter = '' } = {}) {
  const status = Number(err?.status || 0);
  const raw = [err?.message, err?.rpcError?.data?.details, err?.rpcError?.message, err?.code].filter(Boolean).join(' ');
  if (err?.ruyiCredentialMissing
    || /no credential|missing_credential|api[ _-]?key|unauthorized|\b401\b|invalid.*credential|authentication|not logged in|login required|which is not set/i.test(raw)
    || status === 401) {
    return { errorCode: 'credential', title: '智能体登录或模型凭证不可用', hint: credentialHint(adapter), retryable: true };
  }
  if (err?.ruyiResumeLockHeld || /already owned by an active write handle|active write handle|writer-held|write handle|write lock|写锁|正在.*(打开|占用)/i.test(raw) || status === 409) {
    return {
      errorCode: 'lock', title: '目标会话正被桌面端占用',
      hint: '请在对应智能体桌面端关闭该会话的标签页（关闭标签页即释放写锁，历史记录不会丢失），然后点「重试发送上下文」。',
      retryable: true,
    };
  }
  if (/目标目录|工作目录|ENOENT|no such file|not a directory|目录不存在|主目录之外|outside.*home/i.test(raw)) {
    return {
      errorCode: 'workdir', title: '工作目录不可用',
      hint: '请选择一个位于当前用户主目录下、真实存在的文件夹；也可以留空，让 Compere 自动在「~/Compere/恢复」下创建。',
      retryable: false,
    };
  }
  if (status === 504 || /timeout|timed out|超时/i.test(raw)) {
    return { errorCode: 'timeout', title: '模型响应超时', hint: '恢复上下文已保留在本机，无需重新新建会话，直接点「重试发送上下文」即可。', retryable: true };
  }
  if (err?.ruyiBackgroundSession || /digest-|import-|session not found|session\/not-found|not found/i.test(raw) || status === 404) {
    return {
      errorCode: 'session_not_found', title: '目标会话不存在，或它是后台会话',
      hint: '该 ID 可能是如意的后台记忆摘要 / 导入暂存会话（digest- / import- 开头），不能作为聊天会话恢复。请选择正常的对话会话，或改用「新建会话并注入上下文」。',
      retryable: false,
    };
  }
  return {
    errorCode: 'unknown', title: '恢复发送未完成',
    hint: '恢复上下文已保存在本机，可稍后点「重试发送上下文」；若多次失败，请展开「技术详情」并反馈给开发者。',
    retryable: true,
  };
}

const defaultCheckTargetReadiness = async (adapter, { homeDir = homedir() } = {}) => {
  if (adapter === 'ruyi') {
    try { return checkRuyiCredentials({ homeDir }); } catch { return { ready: true, unknown: true }; }
  }
  return { ready: true };
};

/**
 * 跨机「在此设备恢复」执行器：
 * - 默认策略：在本机目标适配器（Codex/如意/豆包）新建独立底层会话并注入上下文恢复包；
 * - 绝不复用源机 cliSession / external_id / rollout 文件，不触碰源设备数据；
 * - 若首发失败，恢复包保留为 pending，用户下次在该会话发消息会自动携带恢复上下文。
 */
export function createResumeManager({ mw, agentChat, homeDir = homedir(), ensureCloudSession = null, rawRestorer = null, checkTargetReadiness = defaultCheckTargetReadiness } = {}) {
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
    // 预览只做决策、不落盘创建目录；执行时才真正 mkdir。
    const wdRes = resolveResumeWorkdir({
      explicit: args.workdir, sourceCwd: source.session.cwd, sourceTitle: source.session.title,
      home: homeDir, autoCreate: false,
    });
    const plan = preparePlan({ source, ...args, workdir: wdRes.path, requireExistingWorkdir: false });
    const workdirReady = !plan.wd.error;
    let warnings = plan.warnings;
    if (wdRes.source === 'auto' && wdRes.wd.error && !wdRes.wd.exists) {
      warnings = warnings.filter(w => !String(w).includes('目标目录不存在'));
      warnings.push(`将在恢复时自动创建工作目录：${wdRes.candidate}（位于用户主目录下）`);
    }
    const backgroundSession = isBackgroundAgentSession(source.session);
    let targetReadiness = null;
    if (typeof checkTargetReadiness === 'function') {
      try { targetReadiness = await checkTargetReadiness(plan.adapter, { homeDir }); } catch { targetReadiness = null; }
    }
    const effectiveMode = plan.adapter === 'codex' ? (['auto', 'raw', 'canonical'].includes(args.mode) ? args.mode : 'auto') : 'canonical';
    return {
      ok: true,
      workdirReady,
      workdirError: plan.wd.error || '',
      suggestedWorkdir: wdRes.candidate,
      workdirSource: wdRes.source,
      workdirAutoCreate: wdRes.source === 'auto' || wdRes.source === 'auto-fallback',
      backgroundSession,
      targetReadiness,
      effectiveMode,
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
      warnings,
      // M3c：raw 回放仅 Codex 同平台有意义，由桌面注入的 rawRestorer 执行；其余平台固定 canonical。
      rawRestoreAvailable: plan.adapter === 'codex' && typeof rawRestorer === 'function',
      restoreModes: plan.adapter === 'codex' ? ['auto', 'raw', 'canonical'] : ['canonical'],
    };
  }

  async function executeResume(args = {}) {
    const source = await resolveSource(args);
    // 智能工作目录：显式选择 > 源 cwd（缺失且在 home 内则创建；跨机不可达则回退自动目录）> ~/Compere/恢复。
    const wdRes = resolveResumeWorkdir({
      explicit: args.workdir,
      sourceCwd: source.session.cwd,
      sourceTitle: source.session.title,
      home: homeDir,
      autoCreate: args.autoWorkdir !== false,
    });
    if (wdRes.wd.error) {
      const err = new Error(wdRes.wd.error);
      err.status = 400;
      Object.assign(err, classifyResumeError(err, { adapter: '' }));
      throw err;
    }
    const plan = preparePlan({ source, ...args, workdir: wdRes.wd.path, requireExistingWorkdir: true, maxChars: Math.min(13000, Number(args.maxChars) || 13000) });
    if (plan.wd.error) {
      const err = new Error(plan.wd.error);
      err.status = 400;
      Object.assign(err, classifyResumeError(err, { adapter: plan.adapter }));
      throw err;
    }
    if (!TARGET_ADAPTERS.has(plan.adapter)) {
      throw Object.assign(new Error(`不支持的恢复目标：${plan.adapter}`), { status: 400 });
    }
    const backgroundSession = isBackgroundAgentSession(source.session);

    const initialPrompt = redactSecrets(String(args.initialPrompt || '').trim());
    const userPrompt = initialPrompt || '请先阅读以上跨机交接上下文，用不超过 5 条要点简要总结当前进展、关键目录/分支和下一步待办，并确认你已准备好继续工作。';
    if (userPrompt.length > 6500) throw Object.assign(new Error('恢复首条指令不能超过 6500 字'), { status: 400 });

    // M3c 恢复分叉：raw 仅 Codex 同平台有意义；其他适配器固定 canonical，避免无意义的 raw 尝试与误导性回退警告。
    const requestedMode = ['auto', 'raw', 'canonical'].includes(args.mode) ? args.mode : 'auto';
    const mode = plan.adapter === 'codex' ? requestedMode : 'canonical';
    let rawFallbackReason = '';
    if (mode !== 'canonical' && plan.adapter === 'codex' && typeof rawRestorer === 'function') {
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
    const extraWarnings = [];
    if (rawFallbackReason) extraWarnings.push(`raw 回放未采用，已改用 canonical 上下文恢复包：${rawFallbackReason}`);
    if (backgroundSession) extraWarnings.push('该云端会话来自如意后台自动会话（小通记忆摘要 / 导入暂存），已按云端消息内容新建普通会话恢复；原始后台 ID 无法在如意中直接打开。');
    if (wdRes.created) extraWarnings.push(`已自动创建本机工作目录：${wdRes.wd.path}`);
    const warnings = [...plan.warnings, ...extraWarnings];
    const link = {
      localSessionId: createdId, sourceKey: String(source.session.key || ''), originAgentType: source.session.agentType,
      targetAdapter: plan.adapter, sourceCwd: source.session.cwd || '', targetWorkdir: plan.wd.path,
      mode: 'canonical', packageHash: sha256Hex(plan.pkg.text), packageChars: plan.pkg.text.length, status: 'created', createdAt: now,
      note: `来自设备「${source.session.deviceName}」的上下文交接`,
    };
    mw.saveCloudResumeLink(link);
    mw.setAgentSetting(`cloud_resume_pending:${createdId}`, JSON.stringify({ packageText: plan.pkg.text, createdAt: now }));

    const meta = { workdirCreated: wdRes.created, workdirSource: wdRes.source, backgroundSession };
    // 首条消息以一行简短标题开头：如意/豆包等上游会用首条用户消息自动命名会话，
    // 若直接以整段恢复包标题开头，会话名会变成截断的「【跨机历史会话恢复包 · Comper」。
    const titleLead = `${baseTitle}（云端恢复）`;
    try {
      const sent = await sendWithPendingRecovery({ id: createdId, body: userPrompt, lead: titleLead });
      const finalId = sent?.session?.id || createdId;
      return {
        ok: true, sent: true, mode: 'canonical', sessionId: finalId, initialSessionId: createdId,
        session: sent?.session || null, reply: sent?.reply || '',
        recoveryLink: mw.getCloudResumeLink(finalId) || link, stats: plan.pkg.stats, warnings, ...meta,
      };
    } catch (err) {
      const classified = classifyResumeError(err, { adapter: plan.adapter });
      mw.updateCloudResumeStatus(createdId, 'send-failed', String(err?.message || '首发失败'));
      return {
        ok: false, sent: false, mode: 'canonical', sessionId: createdId, initialSessionId: createdId,
        recoveryPending: true, error: String(err?.message || '恢复会话已创建，但首次上下文发送失败'),
        errorCode: classified.errorCode, errorTitle: classified.title, hint: classified.hint, retryable: classified.retryable,
        stats: plan.pkg.stats, warnings, ...meta,
      };
    }
  }

  async function sendWithPendingRecovery({ id, body, lead = '', ...rest } = {}) {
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
    const leadText = String(lead || '').trim();
    const combined = (leadText ? `${leadText}\n\n` : '') + pkgText + userPart;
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
