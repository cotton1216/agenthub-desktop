import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { renderMarkdownPreview } from '../../components/markdown-preview.mjs';
import { workdirSummaryModel } from './resume-workdir-model.mjs';

const TYPE_LABEL = { codex: 'Codex', doubao: '豆包', ruyi: '如意', workbuddy: 'WorkBuddy', all: '全部' };
const TARGETS = [
  { key: 'codex', label: 'Codex', desc: '新建 Codex 线程并携带上下文续接' },
  { key: 'ruyi', label: '如意', desc: '新建如意会话并注入交接上下文' },
  { key: 'doubao', label: '豆包', desc: '新建豆包会话并注入交接上下文' },
];

function fmtDateTime(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtFull(ms) {
  if (!ms) return '—';
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-CN', { hour12: false });
}

function iconSpan(svgPath, cls = '') {
  const span = make('span', '', `csm-icon ${cls}`.trim());
  span.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${svgPath}</svg>`;
  return span;
}

export function openCloudSyncModal({ initialKey = '', onOpenLocalSession = null } = {}) {
  if (document.querySelector('.csm-overlay')) return document.querySelector('.csm-overlay');

  const overlay = make('div', '', 'csm-overlay');
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', '云端同步与跨机恢复');

  const modal = make('div', '', 'csm-modal');
  const state = {
    tab: 'library', // library | resume | settings
    cfg: null,
    sessions: [],
    total: 0,
    offset: 0,
    limit: 40,
    query: '',
    agentType: 'all',
    source: 'cloud',
    selectedKey: initialKey || '',
    detail: null,
    loadingList: false,
    loadingDetail: false,
    resumeForm: {
      targetAdapter: '',
      workdir: '',
      cwdMapText: '',
      recentRounds: 8,
      initialPrompt: '',
      mode: 'auto', // auto：同平台优先 raw 回放，失败回退 canonical 恢复包；raw：强制原始回放；canonical：仅上下文包
    },
    resumePreview: null,
    resumePreviewError: '',
    resumeResult: null,
    resumeAdvancedOpen: false,
    resumeDirEditing: false, // 工作目录手动覆盖区默认折叠：目录默认全自动匹配，避免让用户误以为必填
    resumeBusy: null, // { startedAt, stage } 仅用于分阶段进度观感（不伪造百分比）
    busyAction: '',
    banner: null, // { kind: 'ok'|'warn'|'err', text }
    showToken: false,
    settingsDraft: null,
  };

  let autoRefreshTimer = null;
  const closeModal = () => {
    if (autoRefreshTimer) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; }
    document.removeEventListener('keydown', onKey);
    overlay.remove();
  };
  const onKey = e => {
    if (e.key === 'Escape' && !state.busyAction) closeModal();
  };
  document.addEventListener('keydown', onKey);
  overlay.addEventListener('mousedown', e => { if (e.target === overlay && !state.busyAction) closeModal(); });
  overlay.append(modal);
  document.body.append(overlay);
  // 弹窗停留期间定时刷新自动同步状态（设置编辑页除外，避免输入打断），直观体现「自动在跑」
  autoRefreshTimer = setInterval(() => {
    if (!document.body.contains(overlay)) { clearInterval(autoRefreshTimer); autoRefreshTimer = null; return; }
    if (state.tab !== 'settings' && !state.busyAction) loadConfig().then(() => { if (state.tab !== 'settings' && !state.busyAction) draw(); }).catch(() => {});
  }, 15000);
  autoRefreshTimer.unref?.();

  function parseCwdMap(text) {
    return String(text || '').split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#')).map(line => {
      const idx = line.indexOf('=>');
      if (idx < 0) return null;
      const from = line.slice(0, idx).trim();
      const to = line.slice(idx + 2).trim();
      return from && to ? { from, to } : null;
    }).filter(Boolean);
  }

  async function loadConfig() {
    state.cfg = await call('cloudSyncGetConfig', {});
    if (!state.settingsDraft) {
      state.settingsDraft = {
        serverUrl: state.cfg.serverUrl, token: '', deviceName: state.cfg.deviceName,
        enabled: state.cfg.enabled, autoPush: state.cfg.autoPush, autoPull: state.cfg.autoPull,
        redactSecrets: state.cfg.redactSecrets, rawSyncEnabled: state.cfg.rawSyncEnabled === true,
        intervalSec: state.cfg.intervalSec,
      };
    }
  }

  async function loadSessions({ resetPage = false } = {}) {
    if (resetPage) state.offset = 0;
    state.loadingList = true;
    draw();
    try {
      const res = await call('cloudSyncSearchSessions', {
        query: state.query, agentType: state.agentType, source: state.source,
        limit: state.limit, offset: state.offset,
      });
      state.sessions = res.sessions || [];
      state.total = Number(res.total) || 0;
      if (res.source !== state.source) state.effectiveSource = res.source; else state.effectiveSource = '';
      state.sourceWarning = res.warning || '';
      if (!state.selectedKey && state.sessions.length) state.selectedKey = state.sessions[0].key;
    } catch (err) {
      state.banner = { kind: 'warn', text: err.message || String(err) };
      state.sessions = [];
      state.total = 0;
    } finally {
      state.loadingList = false;
      draw();
    }
  }

  async function loadDetail(key, { refresh = true } = {}) {
    if (!key) { state.detail = null; return; }
    state.loadingDetail = true;
    draw();
    try {
      state.detail = await call('cloudSyncGetMessages', { key, refresh });
    } catch (err) {
      state.banner = { kind: 'err', text: `读取会话失败：${err.message}` };
      state.detail = null;
    } finally {
      state.loadingDetail = false;
      draw();
    }
  }

  async function doSync(direction) {
    state.busyAction = direction;
    state.banner = { kind: 'ok', text: '正在与云端同步会话数据…' };
    draw();
    try {
      const r = await call('cloudSyncNow', { direction });
      await loadConfig();
      const rawText = r.rawPush ? `；raw 上传 ${r.rawPush.pushedSources ?? 0} 源 / ${r.rawPush.pushedEvents ?? 0} 事件` : '';
      state.banner = r.ok
        ? { kind: 'ok', text: `同步完成：推送变更 ${r.push?.changedOnServer ?? 0} 个会话（本机候选 ${r.push?.pushedSessionsCount ?? 0} 个）；拉取更新 ${r.pull?.pulledSessions ?? 0} 个会话${rawText}` }
        : { kind: 'err', text: `同步未完成：${r.error || '请检查配置'}` };
      await loadSessions({ resetPage: direction === 'push' ? false : true });
      if (state.selectedKey) await loadDetail(state.selectedKey, { refresh: true });
    } catch (err) {
      state.banner = { kind: 'err', text: err.message || String(err) };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  async function openWebConsole() {
    state.busyAction = 'web';
    draw();
    try {
      const r = await call('cloudSyncOpenWebConsole');
      state.banner = {
        kind: 'ok',
        text: r?.tokenCopied
          ? '已在默认浏览器打开网页控制台，并将登录令牌复制到剪贴板：在网页「账号访问令牌」处粘贴登录即可（云端服务地址留空）。'
          : `已打开网页控制台：${r?.url || ''}（请粘贴你的账号访问令牌登录）`,
      };
    } catch (err) {
      state.banner = { kind: 'err', text: err.message || '打开网页控制台失败' };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  async function saveSettings() {
    state.busyAction = 'settings';
    state.banner = null;
    draw();
    try {
      const draft = { ...state.settingsDraft };
      if (!draft.token) delete draft.token; // 留空表示不修改已保存令牌
      state.cfg = await call('cloudSyncSaveConfig', draft);
      state.settingsDraft.token = '';
      state.settingsDraft = { ...state.settingsDraft, token: '' };
      state.banner = { kind: 'ok', text: `配置已保存并通过令牌校验（账号：${state.cfg.accountId || '已识别'}），配置文件权限 0600` };
      state.tab = 'library';
      await loadSessions({ resetPage: true });
    } catch (err) {
      state.banner = { kind: 'err', text: `保存失败：${err.message}` };
    } finally {
      state.busyAction = '';
      draw();
    }
  }

  function currentSourceSession() {
    return state.detail?.session || state.sessions.find(s => s.key === state.selectedKey) || null;
  }

  function defaultTargetAdapter(cur) {
    if (!cur) return 'codex';
    return cur.agentType === 'workbuddy' ? 'codex' : (cur.agentType || 'codex');
  }

  // 统一构造预览/执行参数：优先高级选项里的本机会话 ID（本机跨智能体交接），否则用选中的云端会话。
  function buildResumeArgs() {
    const cur = currentSourceSession();
    const localId = String(state.resumeForm.localSessionId || '').trim();
    if (!cur && !localId) return { error: '请先在「云端会话库」选择一个会话，或在高级选项填写本机会话 ID。' };
    const adapter = state.resumeForm.targetAdapter || defaultTargetAdapter(cur);
    return {
      source: localId ? { sessionId: localId } : { key: cur.key },
      adapter,
      args: {
        ...(localId ? { sessionId: localId } : { key: cur.key }),
        targetAdapter: adapter,
        // 留空表示交给后端智能决策：源 cwd（存在时）→ ~/Compere/恢复 自动目录。
        workdir: String(state.resumeForm.workdir || '').trim(),
        cwdMap: parseCwdMap(state.resumeForm.cwdMapText),
        recentRounds: Number(state.resumeForm.recentRounds) || 8,
        initialPrompt: state.resumeForm.initialPrompt || '',
        mode: state.resumeForm.mode || 'auto',
      },
    };
  }

  function selectSession(s) {
    state.selectedKey = s.key;
    // 切换来源会话时重置来源相关字段；目标默认同源（WorkBuddy 只读历史 → Codex 承接），目录回到自动。
    state.resumeForm.targetAdapter = defaultTargetAdapter(s);
    state.resumeForm.workdir = '';
    state.resumeDirEditing = false;
    state.resumeForm.cwdMapText = '';
    state.resumeForm.localSessionId = '';
    state.resumePreview = null;
    state.resumePreviewError = '';
    state.resumeResult = null;
    state.resumeBusy = null;
    loadDetail(s.key);
  }

  // 与后端 classifyResumeError 对齐的轻量客户端兜底（重试走 mwAgentSessionSend 时错误可能直接抛出）。
  function classifyClientResumeError(err, adapter = '') {
    const raw = [err?.message, err?.code, err?.status].filter(Boolean).join(' ');
    if (/no credential|missing_credential|api[ _-]?key|unauthorized|\b401\b|invalid.*credential|authentication|not logged in|which is not set/i.test(raw) || err?.status === 401) {
      return {
        errorCode: 'credential', errorTitle: '智能体登录或模型凭证不可用', retryable: true,
        hint: adapter === 'ruyi'
          ? '请打开「如意AI」桌面端确认已登录、能正常发起对话（Compere 直接复用如意登录凭证，不单独保存账号密码），然后点「重试发送上下文」。'
          : '请在对应智能体桌面端重新登录并确认模型可用，然后重试。',
      };
    }
    if (/already owned by an active write handle|write handle|write lock|写锁|占用/i.test(raw) || err?.status === 409) {
      return { errorCode: 'lock', errorTitle: '目标会话正被桌面端占用', retryable: true, hint: '请在对应智能体桌面端关闭该会话标签页（关闭即释放写锁，历史不会丢失），然后重试。' };
    }
    if (/目标目录|工作目录|ENOENT|no such file|not a directory|目录不存在|主目录之外/i.test(raw)) {
      return { errorCode: 'workdir', errorTitle: '工作目录不可用', retryable: false, hint: '请选择当前用户主目录下真实存在的文件夹，或留空让 Compere 自动创建。' };
    }
    if (err?.status === 504 || /timeout|timed out|超时/i.test(raw)) {
      return { errorCode: 'timeout', errorTitle: '模型响应超时', retryable: true, hint: '恢复上下文已保留在本机，无需重新新建会话，直接点「重试发送上下文」即可。' };
    }
    if (/digest-|import-|session not found|session\/not-found|not found/i.test(raw) || err?.status === 404) {
      return { errorCode: 'session_not_found', errorTitle: '目标会话不存在，或它是后台会话', retryable: false, hint: 'digest- / import- 开头通常是如意后台记忆摘要 / 导入暂存会话，不能作为聊天会话恢复；请选择正常对话会话。' };
    }
    return { errorCode: 'unknown', errorTitle: '恢复发送未完成', retryable: true, hint: '恢复上下文已保存在本机，可稍后点「重试发送上下文」；多次失败请展开技术详情反馈。' };
  }

  // 重绘前把高级折叠面板的当前展开态写回 state，避免预览/执行后被折叠（程序化展开时 toggle 事件可能晚于同步重绘）。
  function syncAdvancedOpen() {
    const el = document.querySelector('.csm-g-advanced');
    if (el) state.resumeAdvancedOpen = el.open;
  }

  let resumeProgressTimer = null;
  // 进入向导/切换目标后自动做一次只读预检（凭证、智能目录、恢复包统计），避免用户必须展开高级选项点预览。
  let previewLoading = false;
  let autoPreviewTimer = null;
  let autoPreviewSeq = 0;
  let lastPreviewSig = '';
  function stopResumeProgress() {
    if (resumeProgressTimer) { clearInterval(resumeProgressTimer); resumeProgressTimer = null; }
  }
  function startResumeProgress() {
    stopResumeProgress();
    const startedAt = Date.now();
    const stages = ['新建本机会话', '生成上下文恢复包', '发送上下文并等待智能体响应'];
    const tick = () => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      const el = document.querySelector('[data-csm-elapsed]');
      if (el) el.textContent = `已用时 ${elapsed}s（首次推理可能需要十几秒，请勿关闭窗口）`;
      // 纯观感：随时间推进高亮步骤，不代表真实进度百分比。
      const active = Math.min(stages.length - 1, Math.floor(elapsed / 4));
      document.querySelectorAll('[data-csm-step]').forEach((li, i) => {
        li.classList.toggle('is-active', i === active);
        li.classList.toggle('is-done', i < active);
      });
    };
    tick();
    resumeProgressTimer = setInterval(tick, 1000);
  }

  function previewSignature(built) {
    const a = built?.args || {};
    return JSON.stringify([a.key || a.sessionId || '', a.targetAdapter || '', a.workdir || '', JSON.stringify(a.cwdMap || {}), a.recentRounds || 8, a.mode || 'auto', a.initialPrompt || '']);
  }

  function currentTargetAdapter() {
    const cur = currentSourceSession();
    return state.resumeForm.targetAdapter || defaultTargetAdapter(cur) || 'ruyi';
  }

  // 预检条内容模型：如意展示本机凭证来源；其它适配器只给中性登录态提示，避免误报“凭证文件”。
  function readinessModel(adapter) {
    const label = TYPE_LABEL[adapter] || adapter || '智能体';
    if (previewLoading || state.busyAction === 'preview') {
      return { kind: 'loading', text: `正在检测本机${label}登录状态并生成恢复预览…` };
    }
    const rd = state.resumePreview?.targetReadiness;
    if (rd) {
      if (rd.ready) {
        if (adapter === 'ruyi') {
          const src = rd.source === 'env' ? '环境变量' : rd.source === 'dotenv' ? '.env 配置' : '本机凭证文件';
          return { kind: 'ok', text: `已检测到如意登录凭证（${src}），可直接一键恢复。` };
        }
        return { kind: 'info', text: `将使用本机${label}的登录与模型配置发送；若尚未登录，请先打开${label}桌面端完成登录。` };
      }
      return { kind: 'warn', text: `未检测到${label}登录凭证：${rd.reason || '请先在对应桌面端登录'}。登录完成后可点「重新检测」。` };
    }
    if (state.resumePreviewError) {
      return { kind: 'warn', text: `预检未完成：${state.resumePreviewError}（可展开下方高级选项手动生成预览）。` };
    }
    return { kind: 'idle', text: '选择来源与目标后会自动检测本机登录状态；工作目录已自动匹配，无需手动选择。' };
  }

  function paintReadinessSlot(slot, adapter) {
    if (!slot) return;
    const m = readinessModel(adapter);
    slot.className = `csm-g-readiness csm-g-readiness-slot is-${m.kind}`;
    slot.textContent = m.text;
  }

  // 静默自动预检：只更新预检条，不整树 draw，避免打断滚动/焦点；带序号与签名防止快速切换时旧结果覆盖新选择。
  function scheduleAutoPreview() {
    clearTimeout(autoPreviewTimer);
    const built = buildResumeArgs();
    if (built.error || state.resumeResult || state.busyAction) return;
    const sig = previewSignature(built);
    if (state.resumePreview && sig === lastPreviewSig) return;
    autoPreviewTimer = setTimeout(() => { void runAutoPreview(sig); }, 320);
  }

  // 后台预检完成后整树刷新（让高级区统计/恢复包同步出现），但保留向导滚动位置，避免把用户拽回顶部。
  function drawPreserveGuidedScroll() {
    const g = document.querySelector('.csm-guided');
    const top = g?.scrollTop || 0;
    draw();
    if (top > 0) requestAnimationFrame(() => { const ng = document.querySelector('.csm-guided'); if (ng) ng.scrollTop = top; });
  }

  async function runAutoPreview(sig) {
    const built = buildResumeArgs();
    if (built.error || state.resumeResult || state.busyAction) return;
    if (previewSignature(built) !== sig) return;
    const seq = ++autoPreviewSeq;
    previewLoading = true;
    paintReadinessSlot(document.querySelector('[data-csm-readiness-slot]'), built.adapter);
    try {
      const res = await call('cloudSyncPreviewResume', built.args);
      if (seq !== autoPreviewSeq || previewSignature(buildResumeArgs()) !== sig) return;
      state.resumePreview = res;
      state.resumePreviewError = '';
      lastPreviewSig = sig;
    } catch (err) {
      if (seq !== autoPreviewSeq) return;
      state.resumePreview = null;
      state.resumePreviewError = err.message || String(err);
    } finally {
      previewLoading = false;
      drawPreserveGuidedScroll();
    }
  }

  async function refreshResumePreview() {
    syncAdvancedOpen();
    const keepTop = document.querySelector('.csm-guided')?.scrollTop || 0;
    const restoreScroll = () => {
      if (keepTop > 0) requestAnimationFrame(() => { const ng = document.querySelector('.csm-guided'); if (ng) ng.scrollTop = keepTop; });
    };
    const built = buildResumeArgs();
    if (built.error) { state.resumePreviewError = built.error; draw(); restoreScroll(); return; }
    state.busyAction = 'preview';
    state.resumePreviewError = '';
    draw();
    restoreScroll();
    try {
      state.resumePreview = await call('cloudSyncPreviewResume', built.args);
      lastPreviewSig = previewSignature(built);
    } catch (err) {
      state.resumePreview = null;
      state.resumePreviewError = err.message || String(err);
    } finally {
      state.busyAction = '';
      draw();
      restoreScroll();
    }
  }

  async function runResume() {
    syncAdvancedOpen();
    const built = buildResumeArgs();
    if (built.error) {
      state.banner = { kind: 'warn', text: built.error };
      draw();
      return;
    }
    const adapter = built.adapter;
    state.busyAction = 'resume';
    state.banner = null;
    state.resumeResult = null;
    state.resumeBusy = { startedAt: Date.now(), stage: 0 };
    draw();
    startResumeProgress();
    try {
      const r = await call('cloudSyncExecuteResume', built.args);
      state.resumeResult = r;
    } catch (err) {
      const classified = classifyClientResumeError(err, adapter);
      state.resumeResult = {
        ok: false, sent: false, recoveryPending: true, sessionId: '',
        error: err.message || String(err), ...classified,
      };
    } finally {
      stopResumeProgress();
      state.resumeBusy = null;
      state.busyAction = '';
      draw();
      requestAnimationFrame(() => document.querySelector('.csm-g-result')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }
  }

  // 首发失败后的重试：走 mwAgentSessionSend → sendWithPendingRecovery 自动携带已保存的恢复包，
  // 绝不重新 executeResume（那会再建一个重复会话）。
  async function retryResumeSend() {
    syncAdvancedOpen();
    const sid = state.resumeResult?.sessionId;
    if (!sid) {
      state.banner = { kind: 'warn', text: '尚未生成本机会话 ID，请重新点击「一键恢复」。' };
      draw();
      return;
    }
    state.busyAction = 'retry';
    state.banner = null;
    draw();
    try {
      const r = await call('mwAgentSessionSend', {
        id: sid,
        body: '请继续完成跨设备恢复：上面是从其他设备同步的云端会话上下文，请基于它继续当前工作；若上下文已完整则简要确认你已就绪。',
      });
      if (r?.interrupted) {
        state.resumeResult = { ...state.resumeResult, ok: false, sent: false, error: '已手动打断本次发送，恢复包仍保留，可再次重试。', errorTitle: '发送已打断', retryable: true };
      } else {
        const finalId = r?.session?.id || sid;
        state.resumeResult = {
          ...state.resumeResult, ok: true, sent: true, recovered: true,
          sessionId: finalId, reply: r?.reply || '', error: '', errorTitle: '', hint: '',
        };
      }
    } catch (err) {
      const classified = classifyClientResumeError(err, state.resumeResult?.targetAdapter || state.resumeForm.targetAdapter);
      state.resumeResult = { ...state.resumeResult, ok: false, sent: false, recoveryPending: true, error: err.message || String(err), ...classified };
    } finally {
      state.busyAction = '';
      draw();
      requestAnimationFrame(() => document.querySelector('.csm-g-result')?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    }
  }

  // 凭证类失败后，用户在如意桌面端登录完成，点此重新只读检测并刷新预览。
  async function recheckResumeReadiness() {
    await refreshResumePreview();
    const ready = state.resumePreview?.targetReadiness?.ready;
    if (ready) state.banner = { kind: 'ok', text: '已检测到如意登录凭证，可以点「重试发送上下文」。' };
    else if (state.resumePreview) state.banner = { kind: 'warn', text: '仍未检测到如意凭证，请确认已在如意AI桌面端登录并能正常对话。' };
  }

  function drawHeader() {
    const head = make('div', '', 'csm-head');
    const brand = make('div', '', 'csm-brand');
    brand.append(iconSpan('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>'));
    const titles = make('div');
    titles.append(make('h2', '云端同步与跨机恢复'), make('p', '历史消息库上云：任何终端登录同一账号即可查看与检索；跨机恢复会在本机新建独立会话并注入上下文。'));
    brand.append(titles);
    const closeBtn = btn('✕', () => closeModal());
    closeBtn.className = 'csm-close';
    closeBtn.setAttribute('aria-label', '关闭');
    closeBtn.disabled = Boolean(state.busyAction);
    head.append(brand, closeBtn);
    return head;
  }

  function drawStatusBar() {
    const bar = make('div', '', 'csm-statusbar');
    const cfg = state.cfg;
    const left = make('div', '', 'csm-status-left');
    const autoOn = Boolean(cfg?.configured && cfg.enabled !== false && (cfg.autoPush !== false || cfg.autoPull !== false));
    const dot = make('span', '', `csm-dot ${autoOn ? 'is-ok' : 'is-idle'}`);
    const lastAt = Math.max(Number(cfg?.lastPushAt || 0), Number(cfg?.lastPullAt || 0));
    const statusText = !cfg?.configured
      ? '尚未配置云端令牌 · 配置后即可自动同步与跨机恢复'
      : autoOn
        ? `自动同步中（每 ${cfg.intervalSec || 60} 秒双向增量同步） · 账号 ${cfg.accountId || '已认证'} · 最近同步 ${lastAt ? fmtDateTime(lastAt) : '排队中'}`
        : `后台自动同步已暂停 · 账号 ${cfg.accountId || '已认证'}`;
    const statusEl = make('span', statusText);
    statusEl.title = cfg?.configured
      ? `设备：${cfg.deviceName || ''}（${cfg.deviceId || ''}）\n自动推送：${cfg.autoPush !== false ? '开' : '关'} · 自动拉取：${cfg.autoPull !== false ? '开' : '关'}\n最近推送：${fmtFull(cfg.lastPushAt)}\n最近拉取：${fmtFull(cfg.lastPullAt)}${cfg.lastError ? '\n上次错误：' + cfg.lastError : ''}`
      : '';
    left.append(dot, statusEl);
    if (cfg?.localMirror) left.append(make('span', `本地镜像 ${cfg.localMirror.sessions} 个会话`, 'csm-muted-pill'));
    bar.append(left);

    const right = make('div', '', 'csm-status-actions');
    right.append(btn('同步设置', () => { state.tab = state.tab === 'settings' ? 'library' : 'settings'; draw(); }));
    right.lastElementChild.className = state.tab === 'settings' ? 'csm-btn csm-btn-soft is-active' : 'csm-btn csm-btn-soft';
    if (cfg?.configured) {
      const nowBtn = btn(state.busyAction === 'both' ? '同步中…' : '立即同步', () => doSync('both'));
      nowBtn.className = 'csm-btn csm-btn-soft csm-sync-now-btn';
      nowBtn.title = '手动立即触发一次双向同步（日常无需点击，后台已自动每 60 秒同步）';
      nowBtn.disabled = Boolean(state.busyAction);
      right.append(nowBtn);
    }
    const webBtn = btn('网页查看 ↗', openWebConsole);
    webBtn.className = 'csm-btn csm-btn-primary csm-web-btn';
    webBtn.title = '在默认浏览器打开云端 Web 控制台并自动复制本机登录令牌，粘贴即可登录';
    webBtn.disabled = Boolean(state.busyAction);
    right.append(webBtn);
    bar.append(right);
    return bar;
  }

  function drawTabs() {
    const nav = make('div', '', 'csm-tabs');
    nav.setAttribute('role', 'tablist');
    const items = [['library', '云端会话库'], ['resume', '恢复到本机（向导）']];
    for (const [key, label] of items) {
      const b = btn(label, () => { state.tab = key; draw(); if (key === 'resume') scheduleAutoPreview(); });
      b.className = `csm-tab${state.tab === key ? ' is-active' : ''}`;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(state.tab === key));
      nav.append(b);
    }
    return nav;
  }

  function drawBanner() {
    if (!state.banner) return null;
    const el = make('div', '', `csm-banner is-${state.banner.kind}`);
    el.setAttribute('role', 'status');
    el.textContent = state.banner.text;
    return el;
  }

  function drawSettingsPanel() {
    const wrap = make('div', '', 'csm-settings');
    const card = make('div', '', 'csm-card');
    card.append(make('h3', '云端连接与同步策略'));
    card.append(make('p', '令牌保存在本机 <COMPERE_HOME>/cloud-sync.json（权限 0600），绝不上传或写入日志。没有令牌时可在云服务器本机运行 node scripts/cloud-token.mjs issue --account <账号ID> --dir /var/lib/agenthub-cloud 签发。', 'csm-help'));

    const formGrid = make('div', '', 'csm-form-grid');
    const d = state.settingsDraft || (state.settingsDraft = {
      serverUrl: state.cfg?.serverUrl || '', token: '', deviceName: state.cfg?.deviceName || '',
      enabled: true, autoPush: true, autoPull: true, redactSecrets: true, rawSyncEnabled: false, intervalSec: 60,
    });

    const addField = (label, control, hint = '', span2 = false) => {
      const box = make('label', '', `csm-field${span2 ? ' span2' : ''}`);
      box.append(make('span', label, 'csm-field-label'), control);
      if (hint) box.append(make('small', hint, 'csm-hint'));
      formGrid.append(box);
    };

    const urlInput = make('input');
    urlInput.value = d.serverUrl || '';
    urlInput.placeholder = 'https://ah-relay.kfxh.work';
    urlInput.oninput = e => { d.serverUrl = e.target.value; };
    addField('云端服务器地址', urlInput, '', true);

    const tokenRow = make('div', '', 'csm-inline');
    const tokenInput = make('input');
    tokenInput.type = state.showToken ? 'text' : 'password';
    tokenInput.placeholder = state.cfg?.configured ? `已保存（${state.cfg.tokenHint}），留空则保持不变` : 'ahcs_ 开头的访问令牌';
    tokenInput.value = d.token || '';
    tokenInput.oninput = e => { d.token = e.target.value; };
    const eyeBtn = btn(state.showToken ? '隐藏' : '显示', () => { state.showToken = !state.showToken; draw(); });
    eyeBtn.className = 'csm-btn csm-btn-ghost';
    tokenRow.append(tokenInput, eyeBtn);
    addField('账号访问令牌（Bearer Token）', tokenRow, '不同电脑填同一个令牌即属于同一账号；不同令牌彼此完全隔离。', true);

    const nameInput = make('input');
    nameInput.value = d.deviceName || '';
    nameInput.oninput = e => { d.deviceName = e.target.value; };
    addField('本机显示名称（云端列表里展示）', nameInput, '例如「小徐的Mac」或「公司Windows台式机」');

    const secInput = make('input');
    secInput.type = 'number';
    secInput.min = '15'; secInput.max = '600';
    secInput.value = d.intervalSec || 60;
    secInput.oninput = e => { d.intervalSec = Number(e.target.value) || 60; };
    addField('自动同步间隔（秒，最小 15）', secInput);

    card.append(formGrid);

    const toggles = make('div', '', 'csm-toggles');
    const toggleDefs = [
      ['enabled', '启用后台自动同步'], ['autoPush', '自动推送本机会话到云端'],
      ['autoPull', '自动拉取其他设备变更'], ['redactSecrets', '同步前脱敏密钥/令牌（强烈建议开启）'],
      ['rawSyncEnabled', '上传原始事件流 raw（用于同平台精确回放恢复；体积较大，默认关闭，上传前仍会脱敏）'],
    ];
    for (const [k, label] of toggleDefs) {
      const lb = make('label', '', 'csm-check');
      const cb = make('input');
      cb.type = 'checkbox';
      cb.checked = Boolean(d[k]);
      cb.onchange = e => { d[k] = e.target.checked; };
      lb.append(cb, document.createTextNode(label));
      toggles.append(lb);
    }
    card.append(toggles);

    // M3b 原始层手动管理：立即上传一次（不受自动开关影响），展示本轮统计
    const rawBox = make('div', '', 'csm-raw-box');
    rawBox.append(make('strong', '原始层 raw 手动同步（高级）'));
    rawBox.append(make('p', 'raw 保存各智能体的原始事件流/导出全文，仅用于同平台精确回放与跨平台恢复包编译；不进入网页消息库，也不会下发到手机。云端按账号隔离并设独立容量配额。', 'csm-help'));
    const rawActions = make('div', '', 'csm-actions-right');
    const rawPushBtn = btn(state.busyAction === 'rawPush' ? '正在上传原始层…' : '立即上传 raw（本轮最多 20 个源 / 32MB）', async () => {
      state.busyAction = 'rawPush';
      state.banner = { kind: 'ok', text: '正在分批上传本机 raw 原始事件…' };
      draw();
      try {
        const r = await call('cloudSyncRawPush', {});
        state.banner = r.quotaExceeded
          ? { kind: 'warn', text: `raw 云端配额已满，已暂停：上传 ${r.pushedSources} 个源 / ${r.pushedEvents} 条事件；可在服务端清理后重试。` }
          : { kind: 'ok', text: `raw 上传完成：新传 ${r.pushedSources} 个源、${r.pushedEvents} 条事件（约 ${(r.pushedBytes / 1024 / 1024).toFixed(1)}MB），跳过未变 ${r.skippedClean} 个，待续传 ${r.queuedNextRun} 个。` };
      } catch (err) {
        state.banner = { kind: 'err', text: `raw 上传失败：${err.message}` };
      } finally {
        state.busyAction = '';
        draw();
      }
    });
    rawPushBtn.className = 'csm-btn csm-btn-ghost';
    rawPushBtn.disabled = Boolean(state.busyAction) || !state.cfg?.configured;
    rawActions.append(rawPushBtn);
    rawBox.append(rawActions);
    card.append(rawBox);

    const actions = make('div', '', 'csm-actions-right');
    if (state.cfg?.configured) {
      const pushOnly = btn('仅推送一次', () => doSync('push'));
      pushOnly.className = 'csm-btn csm-btn-ghost';
      pushOnly.disabled = Boolean(state.busyAction);
      const pullOnly = btn('仅拉取一次', () => doSync('pull'));
      pullOnly.className = 'csm-btn csm-btn-ghost';
      pullOnly.disabled = Boolean(state.busyAction);
      actions.append(pushOnly, pullOnly);
    }
    if (state.cfg?.configured && state.cfg.token) {
      // 不在界面暴露明文令牌字符串，提供“复制令牌”仅限显式点击
      const copyBtn = btn('复制本机已存令牌', async () => {
        try {
          const full = await call('cloudSyncGetConfig', { revealToken: true });
          if (full.token) await navigator.clipboard.writeText(full.token);
          state.banner = { kind: 'ok', text: '令牌已复制到剪贴板，请粘贴到新终端的令牌输入框（不要发给他人）' };
          draw();
        } catch (err) {
          state.banner = { kind: 'err', text: err.message };
          draw();
        }
      });
      copyBtn.className = 'csm-btn csm-btn-ghost';
      actions.append(copyBtn);
    }
    const saveBtn = btn(state.busyAction === 'settings' ? '正在验证并保存…' : '保存并验证连接', saveSettings);
    saveBtn.className = 'csm-btn csm-btn-primary';
    saveBtn.disabled = Boolean(state.busyAction);
    actions.append(saveBtn);
    card.append(actions);

    if (state.cfg?.lastPushAt || state.cfg?.lastPullAt) {
      card.append(make('p', `最近推送：${fmtFull(state.cfg.lastPushAt)} ｜ 最近拉取：${fmtFull(state.cfg.lastPullAt)}${state.cfg.lastError ? ' ｜ 上次错误：' + state.cfg.lastError : ''}`, 'csm-help'));
    }
    wrap.append(card);

    const loginCard = make('div', '', 'csm-card csm-login-card');
    loginCard.append(make('h3', '账号密码登录与多用户隔离'));
    loginCard.append(make('p', '使用管理员分配的「用户名 + 密码」登录（密码只用于服务端 scrypt 校验，本机仅保存返回的令牌）。网页控制台可用「账号管理」为不同成员创建独立账号；不同账号的会话、产物与发送任务严格隔离。', 'csm-help'));
    state.loginDraft = state.loginDraft || { username: '', password: '' };
    const lg = make('div', '', 'csm-form-grid');
    const uIn = make('input');
    uIn.placeholder = '用户名，例如 xubinbin';
    uIn.value = state.loginDraft.username;
    uIn.oninput = e => { state.loginDraft.username = e.target.value; };
    const pIn = make('input');
    pIn.type = 'password';
    pIn.placeholder = '至少 8 位密码';
    pIn.value = state.loginDraft.password;
    pIn.oninput = e => { state.loginDraft.password = e.target.value; };
    const ul = make('label', '', 'csm-field');
    ul.append(make('span', '登录用户名', 'csm-field-label'), uIn);
    const pl = make('label', '', 'csm-field');
    pl.append(make('span', '登录密码', 'csm-field-label'), pIn);
    lg.append(ul, pl);
    loginCard.append(lg);
    const lActions = make('div', '', 'csm-actions-right');
    const lBtn = btn(state.busyAction === 'loginPwd' ? '正在登录…' : '用账号密码登录并启用同步', async () => {
      if (!state.loginDraft.username.trim() || !state.loginDraft.password) {
        state.banner = { kind: 'warn', text: '请填写登录用户名和密码' };
        draw();
        return;
      }
      state.busyAction = 'loginPwd';
      state.banner = null;
      draw();
      try {
        const pwd = state.loginDraft.password;
        state.loginDraft.password = '';
        state.cfg = await call('cloudSyncLoginPassword', { username: state.loginDraft.username.trim(), password: pwd, serverUrl: state.cfg?.serverUrl });
        state.settingsDraft = null;
        state.banner = { kind: 'ok', text: `已登录数据账号 ${state.cfg.accountId || '当前账号'}，令牌已保存在本机（0600），网页发来的消息将由本机自动接收执行` };
        state.tab = 'library';
        await loadSessions({ resetPage: true });
      } catch (err) {
        state.banner = { kind: 'err', text: `登录失败：${err.message || err}` };
      } finally {
        state.busyAction = '';
        draw();
      }
    });
    lBtn.className = 'csm-btn csm-btn-primary';
    lBtn.disabled = Boolean(state.busyAction);
    lActions.append(lBtn);
    loginCard.append(lActions);
    wrap.append(loginCard);
    return wrap;
  }

  function drawLibrary() {
    const wrap = make('div', '', 'csm-library');

    // 左侧列表
    const left = make('div', '', 'csm-left');
    const searchRow = make('div', '', 'csm-search-row');
    const searchInput = make('input');
    searchInput.placeholder = '搜索会话标题、目录或消息正文…';
    searchInput.value = state.query;
    let searchTimer = null;
    searchInput.oninput = e => {
      state.query = e.target.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadSessions({ resetPage: true }), 280);
    };
    searchRow.append(searchInput);
    left.append(searchRow);

    const chips = make('div', '', 'csm-chips');
    for (const k of ['all', 'codex', 'doubao', 'ruyi', 'workbuddy']) {
      const c = btn(TYPE_LABEL[k], () => { state.agentType = k; loadSessions({ resetPage: true }); });
      c.className = `csm-chip${state.agentType === k ? ' is-active' : ''}`;
      chips.append(c);
    }
    left.append(chips);

    const metaRow = make('div', '', 'csm-list-meta');
    metaRow.append(make('span', `${state.loadingList ? '加载中…' : `共 ${state.total} 个`}${state.effectiveSource === 'local-cache' ? '（本地缓存）' : ''}`, 'csm-muted'));
    const srcBtn = btn(state.source === 'cloud' ? '云端实时 ▾' : '本地缓存 ▾', () => {
      state.source = state.source === 'cloud' ? 'local' : 'cloud';
      loadSessions({ resetPage: true });
    });
    srcBtn.className = 'csm-link-btn';
    srcBtn.title = '点击切换「云端实时查询」或「本地缓存（离线可看）」';
    metaRow.append(srcBtn);
    left.append(metaRow);

    if (state.sourceWarning) left.append(make('p', state.sourceWarning, 'csm-inline-warn'));

    const list = make('div', '', 'csm-session-list');
    if (!state.loadingList && !state.sessions.length) {
      const empty = make('div', '', 'csm-empty');
      empty.append(make('div', state.cfg?.configured ? '云端暂无匹配会话' : '尚未连接云端'), make('p', state.cfg?.configured ? '云端自动同步已开启，每 60 秒自动推送本机新会话，无需手动上传；也可调整搜索条件。' : '点击顶部「同步设置」填入云端服务器地址与令牌，或稍候片刻后重试。', 'csm-muted'));
      list.append(empty);
    }
    for (const s of state.sessions) {
      const item = make('button');
      item.type = 'button';
      item.className = `csm-session-item${s.key === state.selectedKey ? ' is-active' : ''}`;
      const top = make('div', '', 'csm-item-top');
      top.append(make('span', s.title || '未命名会话', 'csm-item-title'));
      top.append(make('span', fmtDateTime(s.updatedAt), 'csm-item-time'));
      const mid = make('div', '', 'csm-item-meta');
      mid.append(make('span', TYPE_LABEL[s.agentType] || s.agentType, `csm-pill is-${s.agentType}`));
      mid.append(make('span', s.deviceName || s.deviceId || '未知设备', 'csm-device-tag'));
      mid.append(make('span', `${s.messageCount} 条`, 'csm-muted'));
      const prev = make('div', s.preview || '（暂无摘要）', 'csm-item-preview');
      item.append(top, mid, prev);
      item.onclick = () => selectSession(s);
      list.append(item);
    }
    left.append(list);

    const pager = make('div', '', 'csm-pager');
    const prevB = btn('上一页', () => { state.offset = Math.max(0, state.offset - state.limit); loadSessions(); });
    prevB.className = 'csm-btn csm-btn-ghost';
    prevB.disabled = state.offset <= 0 || state.loadingList;
    const nextB = btn('下一页', () => { state.offset += state.limit; loadSessions(); });
    nextB.className = 'csm-btn csm-btn-ghost';
    nextB.disabled = state.offset + state.limit >= state.total || state.loadingList;
    pager.append(prevB, make('span', `${state.total ? state.offset + 1 : 0}-${Math.min(state.total, state.offset + state.sessions.length)}`, 'csm-muted'), nextB);
    left.append(pager);

    // 右侧详情
    const right = make('div', '', 'csm-right');
    const curSession = state.detail?.session || state.sessions.find(s => s.key === state.selectedKey);
    if (curSession) {
      const rHead = make('div', '', 'csm-detail-head');
      const info = make('div', '', 'csm-detail-info');
      info.append(make('h3', curSession.title || '未命名会话'));
      const meta = make('div', '', 'csm-detail-sub');
      meta.textContent = `${TYPE_LABEL[curSession.agentType] || curSession.agentType} · 来自「${curSession.deviceName}」 · ${fmtFull(curSession.updatedAt)} · ${curSession.messageCount} 条消息`;
      if (curSession.cwd) meta.append(make('div', `目录：${curSession.cwd}`, 'csm-cwd-line'));
      info.append(meta);
      rHead.append(info);
      const ops = make('div', '', 'csm-detail-ops');
      const copyMd = btn('复制 Markdown', async () => {
        const lines = (state.detail?.messages || []).map(m => `**${m.role === 'user' ? '用户' : '助手'}**（${fmtDateTime(m.at)}）：\n\n${m.body}`).join('\n\n---\n\n');
        const md = `# ${curSession.title}\n\n> 来源：${curSession.deviceName} · 同步自 Compere 云端\n\n${lines}`;
        try { await navigator.clipboard.writeText(md); state.banner = { kind: 'ok', text: '已复制该会话的 Markdown 副本到剪贴板' }; } catch { state.banner = { kind: 'warn', text: '剪贴板不可用，可全选下方文本复制' }; }
        draw();
      });
      copyMd.className = 'csm-btn csm-btn-soft';
      const resumeBtn = btn('在此设备恢复…', () => {
        // 只切换到引导向导并按来源设好默认值；目录/凭证等在向导里一键执行时由后端智能决策，避免进页即报错。
        state.tab = 'resume';
        state.resumeForm.targetAdapter = defaultTargetAdapter(curSession);
        state.resumeForm.workdir = '';
        state.resumeDirEditing = false;
        state.resumeForm.cwdMapText = '';
        state.resumeForm.localSessionId = '';
        state.resumePreview = null;
        state.resumePreviewError = '';
        state.resumeResult = null;
        state.banner = null;
        draw();
        scheduleAutoPreview();
      });
      resumeBtn.className = 'csm-btn csm-btn-primary';
      ops.append(copyMd, resumeBtn);
      rHead.append(ops);
      right.append(rHead);

      if (state.detail?.offline && state.detail?.warning) right.append(make('div', state.detail.warning, 'csm-banner is-warn'));

      const msgBox = make('div', '', 'csm-messages');
      if (state.loadingDetail && !state.detail) msgBox.append(make('p', '正在从云端读取会话消息…', 'csm-muted csm-center'));
      else if (state.detail?.messages?.length) {
        for (const m of state.detail.messages) {
          const bubbleRow = make('div', '', `csm-bubble-row is-${m.role}`);
          const bubble = make('div', '', 'csm-bubble');
          const bHead = make('div', '', 'csm-bubble-head');
          bHead.append(make('strong', m.role === 'user' ? '用户' : (TYPE_LABEL[curSession.agentType] || '智能体')), make('span', m.meta?.timeApprox ? `${fmtDateTime(m.at)}（时间近似）` : fmtFull(m.at), 'csm-muted'));
          bubble.append(bHead);
          bubble.append(make('div', m.body, 'csm-bubble-text'));
          if (Array.isArray(m.meta?.images)) {
            for (const img of m.meta.images) {
              if (/^https:\/\//i.test(img?.src || '')) {
                const im = make('img', '', 'csm-bubble-img');
                im.src = img.src;
                im.loading = 'lazy';
                bubble.append(im);
              }
            }
          }
          bubbleRow.append(bubble);
          msgBox.append(bubbleRow);
        }
      } else {
        msgBox.append(make('p', '暂无消息正文（后台每 60 秒自动拉取；也可点右上角「立即同步」或重新选择该会话）', 'csm-muted csm-center'));
      }
      right.append(msgBox);
    } else {
      const emptyR = make('div', '', 'csm-detail-empty');
      emptyR.append(iconSpan('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>', 'csm-empty-icon'), make('p', '在左侧选择一个会话查看云端历史消息'), make('small', '在这里看到的历史来自云端或本地缓存镜像，无需源电脑在线；点击「在此设备恢复…」可在本机继续工作。', 'csm-muted'));
      right.append(emptyR);
    }

    wrap.append(left, right);
    return wrap;
  }

  function drawResumeWizard() {
    const wrap = make('div', '', 'csm-resume csm-guided');
    const cur = currentSourceSession();
    const built = buildResumeArgs();
    const activeTarget = state.resumeForm.targetAdapter || defaultTargetAdapter(cur);
    const busy = Boolean(state.busyAction);

    const isBackgroundLike = s => {
      const id = String(s?.sourceExternalId || s?.originId || s?.key || '');
      const tail = id.split(':').pop() || '';
      const title = String(s?.title || '');
      return /^(digest|import)[-_]/i.test(tail)
        || /[-_](digest|import)-[0-9a-fA-F-]{8,}/.test(tail)
        || /(小通.*(摘要|记忆)|记忆摘要器|导入暂存)/.test(title);
    };

    const main = make('div', '', 'csm-g-main');

    // —— 步骤 1：来源 ——
    const srcCard = make('section', '', 'csm-card csm-g-card');
    const srcHead = make('div', '', 'csm-g-step-head');
    srcHead.append(make('span', '1', 'csm-g-step-no'), make('h3', '确认要恢复的云端会话'));
    srcCard.append(srcHead);
    if (cur) {
      const srcBox = make('div', '', 'csm-source-box csm-g-source');
      const titleRow = make('div', '', 'csm-g-source-title');
      titleRow.append(make('strong', cur.title || '未命名会话'));
      titleRow.append(make('span', TYPE_LABEL[cur.agentType] || cur.agentType || '未知', `csm-pill is-${cur.agentType || 'codex'}`));
      srcBox.append(titleRow);
      srcBox.append(make('div', `来自设备「${cur.deviceName || '未知'}」 · ${fmtFull(cur.updatedAt)} · ${cur.messageCount ?? '—'} 条消息`, 'csm-help'));
      if (cur.cwd) srcBox.append(make('div', `源目录：${cur.cwd}`, 'csm-cwd-line'));
      if (isBackgroundLike(cur)) {
        srcBox.append(make('div', '这可能是智能体的后台自动会话（例如如意「小通记忆摘要」digest-*）。恢复时会按云端消息新建一个普通会话，原始后台 ID 无法在如意中直接打开，这是正常现象。', 'csm-g-inline-warn'));
      }
      srcCard.append(srcBox);
      const changeBtn = btn('重新选择会话', () => { state.tab = 'library'; draw(); });
      changeBtn.className = 'csm-btn csm-btn-soft csm-g-change';
      srcCard.append(changeBtn);
    } else {
      const empty = make('div', '', 'csm-g-empty');
      empty.append(make('p', '还没有选择云端会话'));
      empty.append(make('div', '请先回到「云端会话库」点选一个会话，再点「在此设备恢复…」；也可以展开下方高级选项，直接填写本机会话 ID 做跨智能体交接。', 'csm-help'));
      const pick = btn('去云端会话库选择', () => { state.tab = 'library'; draw(); });
      pick.className = 'csm-btn csm-btn-primary';
      empty.append(pick);
      srcCard.append(empty);
    }
    main.append(srcCard);

    // —— 步骤 2：目标智能体 + 工作目录 ——
    const targetCard = make('section', '', 'csm-card csm-g-card');
    const tHead = make('div', '', 'csm-g-step-head');
    tHead.append(make('span', '2', 'csm-g-step-no'), make('h3', '恢复到哪台智能体（在本机新建独立会话）'));
    targetCard.append(tHead);
    const targetGrid = make('div', '', 'csm-target-grid csm-g-targets');
    for (const t of TARGETS) {
      const cardBtn = make('button');
      cardBtn.type = 'button';
      cardBtn.className = `csm-target-card${activeTarget === t.key ? ' is-active' : ''}`;
      cardBtn.append(make('strong', t.label), make('span', t.desc));
      cardBtn.onclick = () => {
        state.resumeForm.targetAdapter = t.key;
        state.resumePreview = null;
        state.resumePreviewError = '';
        lastPreviewSig = '';
        draw();
        scheduleAutoPreview();
      };
      targetGrid.append(cardBtn);
    }
    targetCard.append(targetGrid);

    const dirBox = make('div', '', 'csm-g-dir');
    const dirHead = make('div', '', 'csm-g-dir-head');
    dirHead.append(make('span', '工作目录', 'csm-field-label'));
    // 默认零选择：直接展示后端自动决策（沿用会话自带目录 / 自动创建隔离目录）；手动覆盖折叠在「更改目录」里。
    const wdModel = workdirSummaryModel({
      preview: state.resumePreview,
      sourceCwd: cur?.cwd || state.resumePreview?.source?.cwd || '',
      manualWorkdir: state.resumeForm.workdir,
      previewLoading,
    });
    const dirTag = make('span', wdModel.chip, `csm-g-dir-tag is-${wdModel.tone}`);
    dirHead.append(dirTag);
    const dirToggle = btn(state.resumeDirEditing ? '收起' : '更改目录', () => {
      state.resumeDirEditing = !state.resumeDirEditing;
      drawPreserveGuidedScroll();
      if (state.resumeDirEditing) {
        requestAnimationFrame(() => {
          const input = document.querySelector('.csm-g-dir-manual input');
          input?.focus({ preventScroll: true });
        });
      }
    });
    dirToggle.className = 'csm-btn csm-btn-ghost csm-g-dir-toggle';
    dirToggle.setAttribute('aria-expanded', String(Boolean(state.resumeDirEditing)));
    dirHead.append(dirToggle);
    dirBox.append(dirHead);

    const dirSummary = make('div', '', `csm-g-dir-summary is-${wdModel.tone}`);
    const pathRow = make('div', '', 'csm-g-dir-path-row');
    pathRow.append(make('span', '', 'csm-g-dir-dot'));
    if (wdModel.path) {
      const pathCode = make('code', wdModel.path, 'csm-g-dir-path');
      pathCode.title = wdModel.path;
      pathRow.append(pathCode);
    } else {
      pathRow.append(make('span', '自动选择：优先沿用会话自带目录，缺失或跨机时在 ~/Compere/恢复 下创建', 'csm-g-dir-path is-empty'));
    }
    dirSummary.append(pathRow);
    dirSummary.append(make('p', wdModel.detail, 'csm-g-dir-detail'));
    dirBox.append(dirSummary);

    if (state.resumeDirEditing) {
      const dirManual = make('div', '', 'csm-g-dir-manual');
      const dirRow = make('div', '', 'csm-inline csm-g-dir-row');
      const dirInput = make('input');
      dirInput.setAttribute('aria-label', '手动指定本机工作目录（留空自动选择）');
      dirInput.placeholder = '留空即自动：优先沿用源目录；缺失时自动创建 ~/Compere/恢复/<会话名>-时间';
      dirInput.value = state.resumeForm.workdir || '';
      dirInput.oninput = e => { state.resumeForm.workdir = e.target.value; };
      const pickBtn = btn('选择…', async () => {
        const p = await call('cloudSyncChooseWorkdir');
        if (p) {
          state.resumeForm.workdir = p;
          state.resumePreview = null;
          lastPreviewSig = '';
          drawPreserveGuidedScroll();
          scheduleAutoPreview();
        }
      });
      pickBtn.className = 'csm-btn csm-btn-soft';
      const autoBtn = btn('恢复自动', () => {
        state.resumeForm.workdir = '';
        state.resumeDirEditing = false;
        state.resumePreview = null;
        lastPreviewSig = '';
        drawPreserveGuidedScroll();
        scheduleAutoPreview();
      });
      autoBtn.className = 'csm-btn csm-btn-ghost';
      dirRow.append(dirInput, pickBtn, autoBtn);
      dirManual.append(dirRow);
      dirManual.append(make('p', '仅当你想把新会话放到指定文件夹时才需要填写，默认无需操作。源目录在本机存在时会直接沿用；跨机或已失效时会自动使用隔离恢复目录。', 'csm-help'));
      dirBox.append(dirManual);
    }

    const readySlot = make('div', '', 'csm-g-readiness-slot');
    readySlot.setAttribute('data-csm-readiness-slot', '');
    dirBox.append(readySlot);
    paintReadinessSlot(readySlot, activeTarget);
    targetCard.append(dirBox);
    main.append(targetCard);

    // —— 步骤 3：一键执行 + 进度 + 结果 ——
    const actionCard = make('section', '', 'csm-card csm-g-card csm-g-action-card');
    const cta = btn(state.busyAction === 'resume' ? '正在恢复，请稍候…' : `一键恢复到${TYPE_LABEL[activeTarget] || activeTarget}`, runResume);
    cta.className = 'csm-btn csm-btn-primary csm-btn-lg csm-g-cta';
    cta.disabled = busy;
    actionCard.append(cta);
    actionCard.append(make('p', '将在本机新建独立的智能体会话，注入云端历史摘要与最近对话并发送首条指令；不会复用源会话 ID，也不会修改云端历史。', 'csm-help csm-g-cta-help'));

    if (state.busyAction === 'resume' || state.resumeBusy) {
      const prog = make('div', '', 'csm-g-progress');
      prog.setAttribute('data-csm-progress', '');
      const ol = make('ol', '', 'csm-g-steps');
      ['新建本机会话', '生成上下文恢复包', '发送上下文并等待响应'].forEach((s, i) => {
        const li = make('li', s);
        li.setAttribute('data-csm-step', String(i));
        ol.append(li);
      });
      const elapsed = make('div', '正在准备…', 'csm-g-elapsed');
      elapsed.setAttribute('data-csm-elapsed', '');
      prog.append(ol, elapsed);
      actionCard.append(prog);
    }
    if (state.busyAction === 'retry') actionCard.append(make('div', '正在补发上下文，请稍候…', 'csm-banner is-ok'));

    if (state.resumeResult) {
      const r = state.resumeResult;
      const ok = Boolean(r.ok && r.sent);
      const box = make('div', '', `csm-result-box csm-g-result ${ok ? 'is-ok' : 'is-warn'}`);
      box.append(make('strong', ok ? (r.recovered ? '上下文已补发，恢复完成' : '恢复成功，已在本机新会话继续') : (r.errorTitle || '会话已创建，但上下文发送未完成')));
      if (!ok && r.error) box.append(make('div', String(r.error), 'csm-g-result-err'));
      if (!ok && r.hint) box.append(make('div', r.hint, 'csm-g-result-hint'));
      if (r.reply) {
        const replyWrap = make('div', '', 'csm-g-reply');
        replyWrap.append(make('div', '模型回复（摘要，完整内容请打开会话）', 'csm-g-reply-label'));
        const md = make('div', '', 'csm-g-reply-md markdown-preview');
        // renderMarkdownPreview 为 html:false 的安全渲染（链接/图片被收敛为占位），可直接注入。
        md.innerHTML = renderMarkdownPreview(String(r.reply));
        replyWrap.append(md);
        box.append(replyWrap);
      }
      if (r.sessionId) box.append(make('div', `本机会话 ID：${r.sessionId}`, 'csm-mono-sm csm-g-session-id'));
      const actions = make('div', '', 'csm-g-result-actions');
      if (r.sessionId) {
        const openBtn = btn('打开这个恢复的会话', () => {
          const sid = r.sessionId;
          closeModal();
          if (typeof onOpenLocalSession === 'function') onOpenLocalSession(sid);
        });
        openBtn.className = 'csm-btn csm-btn-primary';
        actions.append(openBtn);
      }
      if (!ok && r.recoveryPending !== false && r.sessionId) {
        const retryBtn = btn(state.busyAction === 'retry' ? '补发中…' : '重试发送上下文', retryResumeSend);
        retryBtn.className = 'csm-btn csm-btn-soft';
        retryBtn.disabled = Boolean(state.busyAction);
        actions.append(retryBtn);
      }
      if (r.errorCode === 'credential') {
        const recheckBtn = btn('我已登录如意，重新检测', recheckResumeReadiness);
        recheckBtn.className = 'csm-btn csm-btn-soft';
        recheckBtn.disabled = Boolean(state.busyAction);
        actions.append(recheckBtn);
      }
      if (Array.isArray(r.warnings) && r.warnings.length) {
        const det = document.createElement('details');
        det.className = 'csm-g-result-warns';
        det.append(make('summary', `注意事项（${r.warnings.length}）`));
        const ul = make('div', '', 'csm-warn-list');
        for (const w of r.warnings) ul.append(make('div', '• ' + w, 'csm-warn-item'));
        det.append(ul);
        actions.append(det);
      }
      box.append(actions);
      actionCard.append(box);
    }
    main.append(actionCard);

    // —— 高级选项（默认折叠，避免主流程被表单淹没）——
    const adv = make('details', '', 'csm-advanced csm-g-advanced');
    adv.open = Boolean(state.resumeAdvancedOpen);
    adv.addEventListener('toggle', () => { state.resumeAdvancedOpen = adv.open; });
    const summary = document.createElement('summary');
    summary.textContent = '高级选项：恢复方式 / 路径映射 / 保留轮数 / 首条指令 / 本机会话 ID / 恢复包预览';
    adv.append(summary);
    const advBody = make('div', '', 'csm-g-advanced-body');

    const isCodex = activeTarget === 'codex';
    const modeRow = make('div', '', 'csm-field');
    modeRow.append(make('span', '恢复方式（raw 原始事件回放仅支持同平台 Codex；如意 / 豆包固定使用上下文恢复包）', 'csm-field-label'));
    const modeSelect = make('select', '', 'csm-select');
    for (const [val, label, desc] of [
      ['auto', '自动（推荐）', '同平台 Codex 且云端有 raw 原始事件时优先完整回放，否则自动改用上下文恢复包'],
      ['raw', '仅原始事件回放（raw）', '强制重建本机 rollout 并走官方 resume；云端未上传 raw 或类型不支持时会报错'],
      ['canonical', '仅上下文恢复包', '跨平台通用：新建独立会话，注入早期摘要 + 最近原文 + 工具块摘要，不恢复原始会话 ID'],
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = `${label} — ${desc}`;
      if ((state.resumeForm.mode || 'auto') === val) opt.selected = true;
      modeSelect.append(opt);
    }
    modeSelect.value = isCodex ? (state.resumeForm.mode || 'auto') : 'canonical';
    modeSelect.disabled = !isCodex;
    modeSelect.onchange = e => { state.resumeForm.mode = e.target.value; };
    modeRow.append(modeSelect);
    advBody.append(modeRow);

    const mapRow = make('div', '', 'csm-field');
    mapRow.append(make('span', '路径映射（可选，每行一条：源路径 => 本机路径）', 'csm-field-label'));
    const mapInput = make('textarea');
    mapInput.rows = 2;
    mapInput.placeholder = '/Users/alice/project => /Users/binny/project';
    mapInput.value = state.resumeForm.cwdMapText;
    mapInput.oninput = e => { state.resumeForm.cwdMapText = e.target.value; };
    mapRow.append(mapInput);
    advBody.append(mapRow);

    const grid2 = make('div', '', 'csm-g-grid2');
    const rLabel = make('label', '', 'csm-field');
    rLabel.append(make('span', '最近保留完整原文的轮数', 'csm-field-label'));
    const rInput = make('input');
    rInput.type = 'number'; rInput.min = '2'; rInput.max = '30';
    rInput.value = state.resumeForm.recentRounds;
    rInput.oninput = e => { state.resumeForm.recentRounds = Number(e.target.value) || 8; };
    rLabel.append(rInput);
    const pRow = make('label', '', 'csm-field');
    pRow.append(make('span', '恢复后自动发送的第一句话（留空则自动总结交接要点）', 'csm-field-label'));
    const pInput = make('textarea');
    pInput.rows = 2;
    pInput.placeholder = '例如：请接着上次的进度，先告诉我下一步要改哪几个文件';
    pInput.value = state.resumeForm.initialPrompt;
    pInput.oninput = e => { state.resumeForm.initialPrompt = e.target.value; };
    pRow.append(pInput);
    grid2.append(rLabel, pRow);
    advBody.append(grid2);

    const localRow = make('div', '', 'csm-field');
    localRow.append(make('span', '本机会话 ID（可选：直接对本机已有会话做跨智能体交接，填写后优先于上方云端会话）', 'csm-field-label'));
    const localInput = make('input');
    localInput.placeholder = '例如 ruyi:session-xxxx 或 codex:xxxx';
    localInput.value = state.resumeForm.localSessionId || '';
    localInput.oninput = e => { state.resumeForm.localSessionId = e.target.value; };
    localRow.append(localInput);
    advBody.append(localRow);

    const previewBtn = btn(state.busyAction === 'preview' ? '生成中…' : '生成 / 刷新恢复包预览', refreshResumePreview);
    previewBtn.className = 'csm-btn csm-btn-soft';
    previewBtn.disabled = busy;
    advBody.append(previewBtn);

    if (state.resumePreviewError) {
      advBody.append(make('div', `预览失败：${state.resumePreviewError}`, 'csm-banner is-err'));
    }
    const pv = state.resumePreview;
    if (pv) {
      const statsBar = make('div', '', 'csm-stat-pills');
      for (const [label, val] of [
        ['有效历史', `${pv.stats.totalMessages} 条`], ['早期摘要', `${pv.stats.summaryChars} 字`],
        ['最近原文', `${pv.stats.recentMessages} 条`], ['工具块消息', `${pv.stats.blocksMessages || 0} 条`],
        ['恢复包总长', `${pv.stats.packageChars} 字`],
      ]) {
        const pill = make('span', '', 'csm-stat-pill');
        pill.append(make('small', label), make('strong', val));
        statsBar.append(pill);
      }
      advBody.append(statsBar);
      const metaLine = make('div', '', 'csm-help');
      metaLine.textContent = `实际工作目录：${pv.suggestedWorkdir || pv.target?.resolvedWorkdir || '—'}（${pv.workdirSource === 'auto' || pv.workdirAutoCreate ? '恢复时自动创建' : '已存在'}）· 生效方式：${pv.effectiveMode || 'canonical'}`;
      advBody.append(metaLine);
      if (pv.warnings?.length) {
        const wBox = make('div', '', 'csm-warn-list');
        for (const w of pv.warnings) wBox.append(make('div', '• ' + w, 'csm-warn-item'));
        advBody.append(wBox);
      }
      advBody.append(make('pre', pv.packageText, 'csm-package-pre'));
    }

    adv.append(advBody);
    main.append(adv);

    wrap.append(main);
    return wrap;
  }

  function draw() {
    modal.replaceChildren();
    modal.append(drawHeader(), drawStatusBar(), drawTabs());
    const b = drawBanner();
    const bodyWrap = make('div', '', 'csm-body');
    if (b) bodyWrap.append(b);
    if (state.tab === 'settings') bodyWrap.append(drawSettingsPanel());
    else if (state.tab === 'resume') bodyWrap.append(drawResumeWizard());
    else bodyWrap.append(drawLibrary());
    modal.append(bodyWrap);
  }

  draw();
  loadConfig()
    .then(() => {
      draw();
      return loadSessions({ resetPage: true });
    })
    .then(() => { if (initialKey) return loadDetail(initialKey); })
    .catch(err => {
      state.banner = { kind: 'err', text: err.message || String(err) };
      draw();
    });

  return overlay;
}
