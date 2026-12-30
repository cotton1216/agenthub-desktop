import { make, btn } from '../dom.mjs';
import { call, run } from '../api.mjs';
import { app } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { indexHeader, indexStats } from '../components/index-list.mjs';
import { scrollToBottom } from '../scroll-position.mjs';
import { renderRichText } from '../components/rich-text.mjs';
import { agentLogo } from '../agent-logos.mjs';
import { createHandoffController } from '../components/handoff-composer.mjs';
import { activeAtTrigger, hasHandoffTaskText } from '../handoff-mentions.mjs';
import { attachMentionHighlight, refreshMentionHighlight } from '../components/mention-highlight.mjs';
import { renderSessionMessage, renderToolBlock, hasRunningTurn } from '../components/session-message-item.mjs';
import { typeLabel, typePill } from '../components/agent-type-pill.mjs';
import { buildAgentGroups, flattenProjectGroups } from '../session-groups.mjs';
import { createDetailSnapshotLedger } from '../detail-snapshot-ledger.mjs';
import { openCloudSyncModal } from '../components/cloud-sync-modal.mjs';

const BASE_TYPES = [
  ['all', '全部'],
  ['codex', 'Codex'],
  ['doubao', '豆包'],
  ['workbuddy', 'WorkBuddy'],
  ['ruyi', '如意'],
];
const CHATABLE_TYPES = new Set(['codex', 'doubao', 'ruyi']);


const fmtTime = at => at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '—';
const fmtShort = at => at ? new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—';
const baseName = path => {
  if (!path) return '未记录工作目录';
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path;
};
const totalMessages = sessions => sessions.reduce((sum, session) => sum + Number(session.message_count || 0), 0);

function pinTooltip(session) {
  if (session.pinned && Number(session.pin_manual)) return '已在本机置顶（不被同步覆盖，点击取消）';
  if (session.pinned) return '置顶状态来自 Codex 同步（点击在本机取消置顶）';
  if (Number(session.pin_manual) && Number(session.source_pinned)) return '已在本机取消置顶（Codex 仍为置顶；点击恢复置顶）';
  return session.agent_type === 'codex' ? '在本机置顶（未手动修改前跟随 Codex 置顶）' : '在本机置顶此会话';
}

function pinButton(session, onTogglePin, extraClass = '') {
  const pin = make('span', '', ('mw-agent-session-pin ' + extraClass).trim());
  pin.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 17v5"/><path d="M9 3.5h6l-1.2 6.5 3.7 2.5H6.5l3.7-2.5L9 3.5z"/></svg>';
  if (session.pinned) pin.classList.add('is-pinned');
  pin.setAttribute('role', 'button');
  pin.setAttribute('tabindex', '0');
  pin.setAttribute('aria-pressed', String(Boolean(session.pinned)));
  pin.setAttribute('aria-label', session.pinned ? '取消置顶会话' : '置顶会话');
  pin.title = pinTooltip(session);
  const trigger = event => {
    event.preventDefault();
    event.stopPropagation();
    onTogglePin(session);
  };
  pin.addEventListener('click', trigger);
  pin.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') trigger(event);
  });
  return pin;
}

function unreadPill(count = 0, extraClass = '') {
  const n = Number(count || 0);
  const el = make('span', n > 0 ? (n > 99 ? '99+' : String(n)) : '', ('mw-agent-unread-pill ' + extraClass).trim());
  el.hidden = !(n > 0);
  return el;
}

function sessionRow(session, active, onSelect, onTogglePin) {
  const unread = Number(session.unread || 0);
  const row = btn('', () => onSelect(session.id));
  row.classList.add('mw-agent-session-row');
  row.classList.toggle('is-pinned', Boolean(session.pinned));
  row.classList.toggle('is-unread', unread > 0);
  row.dataset.agentType = session.agent_type || 'codex';
  row.dataset.sessionId = session.id;
  row.dataset.pinned = session.pinned ? '1' : '0';
  if (unread > 0) row.setAttribute('data-unread', String(unread));
  if (active) row.setAttribute('aria-current', 'true');
  const top = make('div', '', 'mw-agent-session-row-top');
  top.append(typePill(session.agent_type), make('span', session.title, 'mw-agent-session-title'), pinButton(session, onTogglePin));
  const cwdText = '工作目录：' + baseName(session.cwd);
  const showPreview = Boolean(session.preview);
  const cwd = make('span', showPreview ? session.preview : cwdText, ('mw-agent-session-cwd' + (showPreview ? ' mw-agent-session-preview' : '')).trim());
  cwd.title = showPreview ? (session.cwd ? session.cwd + '\n' + session.preview : session.preview) : (session.cwd || '');
  const meta = make('span', `${session.message_count} 条 · ${fmtShort(session.updated_at)}`, 'mw-agent-session-time');
  const metaLine = make('div', '', 'mw-agent-session-meta-line');
  metaLine.append(meta);
  if (unread > 0) {
    const pill = unreadPill(unread);
    pill.title = `${unread} 条未读回复`;
    metaLine.append(pill);
  }
  row.append(top, cwd);
  if (session.snippet) row.append(make('span', '匹配内容：' + session.snippet, 'mw-agent-session-snippet'));
  row.append(metaLine);
  return row;
}

function onboarding(state, onEnable) {
  const panel = make('div', '', 'mw-agent-sessions-onboarding');
  const card = make('div', '', 'mw-agent-onboarding-card');
  card.append(make('span', 'Codex 本地会话 · 同步与通信', 'mw-agent-onboarding-kicker'));
  card.append(make('h3', '把本机 Agent 会话同步到 Hub'));
  card.append(make('p', '自动同步当前已暂停。恢复后读取本机 Codex 会话文件并收录豆包会话列表，原文件不会被修改。'));
  const list = make('ul', '', 'mw-agent-onboarding-points');
  for (const text of [
    '每个会话带有 agent_type 字段，用彩色胶囊区分 Codex、豆包、WorkBuddy 等来源',
    '只同步用户与助手文本，跳过系统指令、推理内容和工具调用，并自动脱敏',
    '在会话详情底部输入消息，可通过本机 CLI 续接对应 Codex / 豆包会话',
    '同步摘要、桥接事件和失败提醒统一收进左侧「消息」列表',
    '置顶会话排在最前：Codex 自动同步 is_pinned，所有类型也可手动置顶（手动设置不被同步覆盖）',
    '默认自动维护一份本地会话表持续增量更新（默认每 5 秒轮询本地增量，外部 CLI 列表至少间隔 15 秒读取）；进入页面、刷新和搜索只查本地表，后台自动同步源数据',
    `最多读取最近 ${state.maxFiles} 个会话文件（单文件不超过 ${Math.round(state.maxFileBytes / 1024 / 1024)} MB）`,
  ]) list.append(make('li', text));
  card.append(list);
  const dir = make('p', '', 'mw-agent-onboarding-dir');
  dir.append(document.createTextNode('会话目录：'), make('code', state.directory));
  card.append(dir);
  if (!state.directoryExists) {
    card.append(make('p', '未找到该目录。请确认本机已使用 Codex CLI；如目录在其他位置，可通过环境变量 COMPERE_CODEX_SESSIONS 指定后重启。', 'mw-agent-onboarding-warn'));
  }
  const enable = btn('恢复自动同步', onEnable);
  enable.classList.add('mw-agent-primary');
  card.append(enable);
  panel.append(card);
  return panel;
}

export function agentSessionsPage({ title = 'Agent 会话' } = {}) {
  let selectedId = app.agentSession ?? null;
  let activeType = app.agentSessionType || 'all';
  let state = null;
  let detail = null;
  const detailLedger = createDetailSnapshotLedger();
  let detailWarning = '';
  let pinnedDetailId = null;
  let loadingDetail = false;
  let sendingFor = null;
  const drafts = new Map();
  const errors = new Map();
  const openingDetail = new Map();
  let query = '';
  let pinnedOnly = false;
  let unreadOnly = false;
  let hideEmpty = localStorage.getItem('mw-agent-sessions-hide-empty') !== '0';
  // 列表分组：全部 Tab 下「智能体 -> 工作目录」两级，指定类型 Tab 下仅按工作目录分组；默认开启
  const GROUPED_KEY = 'mw.agentSession.grouped';
  let grouped = (() => { try { return localStorage.getItem(GROUPED_KEY) !== '0'; } catch { return true; } })();
  const COLLAPSED_GROUPS_KEY = 'mw.agentSession.collapsedGroups.v1';
  const collapsedGroups = (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(COLLAPSED_GROUPS_KEY) || '[]');
      return new Set(Array.isArray(raw) ? raw.filter(key => typeof key === 'string') : []);
    } catch { return new Set(); }
  })();
  function persistCollapsedGroups() {
    try { localStorage.setItem(COLLAPSED_GROUPS_KEY, JSON.stringify([...collapsedGroups])); } catch {}
  }
  let showToolBlocks = false;
  let bodyIndexBusy = false;
  let searchTimer = null;
  let pollTimer = null;
  let liveTickTimer = null;
  let unsubscribePush = null;
  let pushTimer = null;
  let liveRefreshing = false;
  let lastLiveSignature = '';
  let handoffMap = new Map();
  let sessionQueue = [];
  let refreshingHistory = null;
  let filtering = false;
  let filterSeq = 0;
  let lastDetailSig = '';
  let lastListSig = '';
  let lastDrawnDetailKey = '';
  let detailSigStale = false;
  let lastDetailMsgCount = 0;
  let detailHasNew = false;
  let lastDetailScrollAt = 0;
  let detailScrollRaf = 0;
  let detailIdleTimer = null;
  let deferredDetailTimer = null;
  let statusNote = '';
  // 左侧会话列表收起/展开（聚焦消息区），偏好持久化；折叠态只保留详情栏
  const LIST_COLLAPSED_KEY = 'mw.agentListCollapsed';
  let listCollapsed = (() => { try { return localStorage.getItem(LIST_COLLAPSED_KEY) === '1'; } catch { return false; } })();
  function listToggleIconSvg(collapsed) {
    const chevron = collapsed
      ? '<path d="m14 9 3 3-3 3"/>'
      : '<path d="m10 9-3 3 3 3"/>';
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
      + '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>' + chevron + '</svg>';
  }
  function paintListToggleButton(b) {
    b.setAttribute('aria-expanded', String(!listCollapsed));
    b.setAttribute('aria-label', listCollapsed ? '展开会话列表' : '收起会话列表，聚焦消息区');
    b.title = listCollapsed ? '展开会话列表' : '收起会话列表，聚焦消息区（偏好自动保存）';
    const icon = b.querySelector('.mw-agent-list-toggle-icon');
    if (icon) icon.innerHTML = listToggleIconSvg(listCollapsed);
    const text = b.querySelector('.mw-agent-list-toggle-text');
    if (text) text.textContent = listCollapsed ? '展开列表' : '收起列表';
  }
  function syncListToggleButtons() {
    page.querySelectorAll('.mw-agent-list-toggle-btn').forEach(paintListToggleButton);
    body.querySelector('.mw-agent-sessions-layout')?.classList.toggle('is-list-collapsed', listCollapsed);
  }
  function toggleListCollapsed() {
    listCollapsed = !listCollapsed;
    try { localStorage.setItem(LIST_COLLAPSED_KEY, listCollapsed ? '1' : '0'); } catch {}
    syncListToggleButtons();
    requestAnimationFrame(() => updateBackBottom());
  }
  function createListToggleButton() {
    const b = btn('', toggleListCollapsed);
    b.type = 'button';
    b.className = 'mw-agent-list-toggle-btn';
    b.append(make('span', '', 'mw-agent-list-toggle-icon'));
    b.append(make('span', '', 'mw-agent-list-toggle-text'));
    // 列表头按钮可能在 drawBody 重绘时新建，创建即按当前状态绘制，避免等待下一次 sync
    paintListToggleButton(b);
    return b;
  }
  const topListToggle = createListToggleButton();
  const page = make('section', '', 'mw-index-page mw-agent-sessions-page');
  const headerHost = make('div', '', 'mw-agent-session-topbar');
  const headSlot = make('div', '', 'mw-agent-session-topbar-head');
  const typeTabs = make('div', '', 'mw-agent-type-tabs');
  const toolbar = make('div', '', 'mw-agent-session-toolbar');
  const searchInput = make('input', '', 'mw-agent-session-search');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索标题、目录、ID（正文搜索未开启）…';
  searchInput.setAttribute('aria-label', '搜索 Agent 会话');
  const pinFilterLabel = make('label', '', 'mw-agent-session-pinned-filter');
  const pinFilterCheck = make('input');
  pinFilterCheck.type = 'checkbox';
  pinFilterCheck.className = 'mw-agent-session-pinned-only';
  pinFilterLabel.append(pinFilterCheck, document.createTextNode(' 只看置顶'));

  const autoSyncSelect = make('select', '', 'mw-agent-session-autosync');
  autoSyncSelect.setAttribute('aria-label', '本地会话表自动更新频率');
  for (const [value, label] of [[5000, '自动更新：每 5 秒'], [15000, '自动更新：每 15 秒'], [60000, '自动更新：每 1 分钟'], [300000, '自动更新：每 5 分钟'], [0, '自动更新：已暂停']]) {
    const opt = make('option', label);
    opt.value = String(value);
    autoSyncSelect.append(opt);
  }
  typeTabs.setAttribute('role', 'tablist');
  typeTabs.setAttribute('aria-label', 'Agent 类型筛选');
  toolbar.append(autoSyncSelect);
  const unreadFilterLabel = make('label', '', 'mw-agent-session-unread-filter');
  const unreadFilterCheck = make('input');
  unreadFilterCheck.type = 'checkbox';
  unreadFilterCheck.className = 'mw-agent-session-unread-only';
  unreadFilterLabel.append(unreadFilterCheck, document.createTextNode(' 只看未读'));
  const hideEmptyFilterLabel = make('label', '', 'mw-agent-session-unread-filter');
  const hideEmptyFilterCheck = make('input');
  hideEmptyFilterCheck.type = 'checkbox';
  hideEmptyFilterCheck.className = 'mw-agent-session-hide-empty';
  hideEmptyFilterLabel.title = '过滤正文为 0 条的空会话（如豆包空任务壳），可在设置中随时切回查看全部';
  hideEmptyFilterLabel.append(hideEmptyFilterCheck, document.createTextNode(' 隐藏空会话'));
  const groupedFilterLabel = make('label', '', 'mw-agent-session-group-filter');
  const groupedFilterCheck = make('input');
  groupedFilterCheck.type = 'checkbox';
  groupedFilterCheck.className = 'mw-agent-session-group-toggle';
  groupedFilterLabel.append(groupedFilterCheck, document.createTextNode(' 按智能体/项目分组'));
  groupedFilterLabel.title = '在「全部」类型下按智能体分组、再按工作目录（项目）分组；进入某个智能体标签后仅按工作目录分组。分组与折叠状态自动保存。';
  headerHost.append(headSlot, toolbar);
  const noteHost = make('p', '', 'mw-agent-sessions-note');
  const body = make('div', '', 'mw-agent-sessions-body');
  page.append(headerHost, noteHost, body);
  // 回到顶部/底部：悬浮在详情区右下角的「回到底部」按钮；用户上翻时出现，滚到底自动消失
  const backBottom = btn('', () => scrollDetailToBottom());
  backBottom.className = 'mw-agent-back-bottom';
  backBottom.setAttribute('aria-label', '回到底部');
  backBottom.setAttribute('aria-hidden', 'true');
  backBottom.tabIndex = -1;
  const backBottomText = make('span', '回到底部', 'mw-agent-back-bottom-text');
  backBottom.append(make('span', '↓', 'mw-agent-back-bottom-icon'), backBottomText);

  let detailStickToken = 0;
  // 稳定贴底：content-visibility 下屏外消息是估算高度，滚到底后随着底部消息真实渲染 scrollHeight 还会变，需补几次修正
  function stickDetailBottom(pane) {
    if (!pane) return;
    const token = detailStickToken;
    scrollToBottom(pane);
    for (const ms of [80, 220, 480]) {
      setTimeout(() => {
        if (token === detailStickToken && pane.isConnected) pane.scrollTop = pane.scrollHeight;
      }, ms);
    }
  }

  function scrollDetailToBottom() {
    const pane = body.querySelector('.mw-agent-session-detail-pane');
    if (!pane) return;
    detailHasNew = false;
    stickDetailBottom(pane);
    updateBackBottom();
  }

  function updateBackBottom(pane = body.querySelector('.mw-agent-session-detail-pane')) {
    const connected = pane && pane.isConnected;
    const dist = connected ? pane.scrollHeight - pane.scrollTop - pane.clientHeight : 0;
    const show = connected && dist > 240;
    if (!show) detailHasNew = false;
    backBottom.classList.toggle('is-visible', show);
    backBottom.classList.toggle('is-new', show && detailHasNew);
    backBottom.setAttribute('aria-hidden', show ? 'false' : 'true');
    backBottom.tabIndex = show ? 0 : -1;
    backBottomText.textContent = detailHasNew ? '有新消息 · 回到底部' : '回到底部';
    if (connected) {
      const composer = pane.querySelector('.mw-agent-session-composer');
      const h = composer ? Math.round(composer.getBoundingClientRect().height) : 0;
      backBottom.style.bottom = `${h ? Math.min(260, h + 18) : 18}px`;
    }
  }

  const boundDetailPanes = new WeakSet();
  function bindDetailPane(pane) {
    if (!pane || boundDetailPanes.has(pane)) return;
    boundDetailPanes.add(pane);
    pane.addEventListener('wheel', () => { detailStickToken += 1; }, { passive: true });
    pane.addEventListener('scroll', () => {
      lastDetailScrollAt = performance.now();
      if (!detailScrollRaf) {
        detailScrollRaf = requestAnimationFrame(() => {
          detailScrollRaf = 0;
          updateBackBottom(pane);
        });
      }
      if (detailIdleTimer) clearTimeout(detailIdleTimer);
      detailIdleTimer = setTimeout(() => {
        detailIdleTimer = null;
        if (page.isConnected && detailSigStale) {
          detailSigStale = false;
          drawBody();
        }
      }, 340);
    }, { passive: true });
  }

  const handoffCtrl = createHandoffController({
    onDone: () => {
      window.dispatchEvent(new Event('mw-notices-changed'));
      void loadLocalSessions({ reopenDetail: false });
    },
    onError: message => {
      if (!selectedId) return;
      errors.set(selectedId, message);
      if (page.isConnected) drawBody();
    },
    onDraftChange: (sessionId, text) => { drafts.set(sessionId, text); },
  });
  function openCloudModal() {
    openCloudSyncModal({
      onOpenLocalSession: async sid => {
        activeType = 'all';
        app.agentSessionType = 'all';
        unreadOnly = false;
        query = '';
        selectedId = sid;
        app.agentSession = sid;
        detail = null;
        detailWarning = '';
        try { await loadLocalSessions({ reopenDetail: true }); } catch (err) { noteHost.textContent = err.message; }
      },
    });
  }
  headSlot.append(indexHeader({
    title,
    stats: indexStats([['同步', '加载中']]),
    actions: [btn('云端同步', openCloudModal), btn('刷新', () => refreshNow())],
  }));
  noteHost.textContent = '正在读取 Agent 会话同步状态…';
  body.append(make('p', '正在加载…', 'muted mw-agent-session-placeholder'));

  function visibleSessions() {
    return state?.sessions || [];
  }

  const filterArgs = () => ({ query, agentType: activeType, pinnedOnly, unreadOnly, hideEmpty });

  function stateSignature(s) {
    if (!s) return '';
    return [s.enabled, s.lastSyncAt, s.lastAutoSyncAt, s.totalSessions, hideEmpty,
      ...s.sessions.map(x => `${x.id}:${x.message_count}:${x.pinned}:${x.title}:${x.updated_at}:${x.unread || 0}:${x.preview || ''}`)].join('|');
  }

  async function fetchDetailWithTools(id) {
    const base = await call('mwAgentSession', { id });
    if (!showToolBlocks) return { session: base.session, messages: base.messages, toolBlocksCount: base.toolBlocksCount || 0, toolBlocks: base.toolBlocks || [] };
    const full = await call('mwAgentSession', { id, includeTools: true });
    return { session: full.session, messages: full.messages, toolBlocksCount: full.toolBlocksCount || 0, toolBlocks: full.toolBlocks || [] };
  }

  async function toggleToolBlocks() {
    if (!selectedId) return;
    showToolBlocks = !showToolBlocks;
    try {
      const token = detailLedger.beginRequest(selectedId);
      const nextDetail = await fetchDetailWithTools(selectedId);
      if (detailLedger.commit(token, selectedId)) {
        detail = nextDetail;
        drawBody();
      }
    } catch (error) {
      detailWarning = error?.message || String(error);
      drawBody();
    }
  }

  async function toggleBodyIndex() {
    if (bodyIndexBusy || !state) return;
    bodyIndexBusy = true;
    try {
      await call('mwAgentSessionsIndex', { enabled: !state.bodyIndex?.enabled });
      await loadLocalSessions({ reopenDetail: false });
    } finally {
      bodyIndexBusy = false;
      if (page.isConnected) drawBody();
    }
  }

  async function loadLocalSessions({ reopenDetail = false } = {}) {
    const seq = ++filterSeq;
    filtering = true;
    try {
      const next = await call('mwAgentSessions', filterArgs());
      if (!page.isConnected || seq !== filterSeq) return;
      const prevSelected = selectedId;
      state = next;
      ensureSelection();
      if (selectedId !== prevSelected) { detail = null; detailWarning = ''; }
      const changed = selectedId !== prevSelected || reopenDetail || (selectedId && !detail && !openingDetail.has(selectedId));
      draw();
      if (selectedId && changed) await openSession(selectedId);
      else if (selectedId && detail) {
        try { detail = await fetchDetailWithTools(selectedId); } catch {}
        await loadHandoffs(selectedId);
        if (page.isConnected) drawBody();
      }
    } finally {
      filtering = false;
    }
  }

  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(async () => {
      searchTimer = null;
      query = searchInput.value.trim();
      try { await loadLocalSessions(); } catch {}
    }, 250);
  }

  let composing = false;
  searchInput.addEventListener('compositionstart', () => { composing = true; });
  searchInput.addEventListener('compositionend', () => { composing = false; scheduleSearch(); });
  searchInput.addEventListener('input', () => { if (!composing) scheduleSearch(); });
  pinFilterCheck.addEventListener('change', async () => {
    pinnedOnly = pinFilterCheck.checked;
    await loadLocalSessions();
  });
  unreadFilterCheck.addEventListener('change', async () => {
    unreadOnly = unreadFilterCheck.checked;
    await loadLocalSessions();
  });
  hideEmptyFilterCheck.addEventListener('change', async () => {
    hideEmpty = hideEmptyFilterCheck.checked;
    try { localStorage.setItem('mw-agent-sessions-hide-empty', hideEmpty ? '1' : '0'); } catch {}
    await loadLocalSessions();
  });
  groupedFilterCheck.addEventListener('change', () => {
    grouped = groupedFilterCheck.checked;
    try { localStorage.setItem(GROUPED_KEY, grouped ? '1' : '0'); } catch {}
    // 分组只改变已加载列表的呈现，无需重新查询；listRenderSig 含 grouped 会触发重建
    if (page.isConnected && state) drawBody();
  });
  autoSyncSelect.addEventListener('change', async () => {
    await run(async () => {
      const ms = Number(autoSyncSelect.value);
      const next = await call('mwAgentSessionAutoSync', { intervalMs: ms });
      if (ms > 0 && state && !state.enabled) {
        await call('mwAgentSessionsToggle', { enabled: true });
        state = { ...state, enabled: true };
      }
      if (page.isConnected && state) { state = { ...state, autoSyncMs: next.autoSyncMs }; draw(); }
    });
  });

  async function refreshHistory(id) {
    if (refreshingHistory) return;
    refreshingHistory = id;
    drawBody();
    try {
      const openedResult = await call('mwAgentSessionOpen', { id, refresh: true, includeTools: showToolBlocks });
      if (!page.isConnected || selectedId !== id) return;
      detail = await fetchDetailWithTools(id);
      detailWarning = openedResult?.warning || '';
      state = await call('mwAgentSessions', filterArgs());
      draw();
      await markViewedRead(selectedId);
      const pane = body.querySelector('.mw-agent-session-detail-pane');
      if (pane) stickDetailBottom(pane);
    } catch (error) {
      if (page.isConnected) { detailWarning = error.message; drawBody(); }
    } finally {
      refreshingHistory = null;
      if (page.isConnected) drawBody();
    }
  }

  function typeOptions() {
    const present = new Set((state?.sessions || []).map(session => session.agent_type || 'codex'));
    const options = [...BASE_TYPES];
    for (const type of [...present].sort()) {
      if (type && !options.some(([key]) => key === type)) options.push([type, typeLabel(type)]);
    }
    return options;
  }

  function ensureSelection() {
    const visible = visibleSessions();
    if (selectedId && visible.some(session => session.id === selectedId)) {
      app.agentSession = selectedId;
      return;
    }
    if (unreadOnly) {
      // 「只看未读」只做列表过滤：当前详情若仍在查看（刚被标记已读被筛出列表）保持打开；
      // 否则置空显示空态提示，绝不自动打开其他未读会话导致连锁已读清零。
      if (selectedId && detail?.session?.id === selectedId) { app.agentSession = selectedId; return; }
      selectedId = null;
      app.agentSession = null;
      return;
    }
    selectedId = visible[0]?.id ?? null;
    app.agentSession = selectedId;
  }

  function openSession(id) {
    if (openingDetail.has(id)) return openingDetail.get(id);
    const token = detailLedger.beginRequest(id);
    const task = (async () => {
      loadingDetail = true;
      detailWarning = '';
      try {
        const openedResult = await call('mwAgentSessionOpen', { id, includeTools: showToolBlocks });
        if (!page.isConnected || selectedId !== id) return;
        const nextDetail = await fetchDetailWithTools(id);
        if (!page.isConnected || !detailLedger.commit(token, selectedId)) return;
        detail = nextDetail;
        detailWarning = openedResult?.warning || '';
        await loadHandoffs(id);
        await markViewedRead(id);
      } catch (error) {
        if (!page.isConnected || selectedId !== id || !detailLedger.canCommit(token, selectedId)) return;
        detail = { error: error.message };
      } finally {
        if (selectedId === id) loadingDetail = false;
      }
      drawBody();
    })();
    openingDetail.set(id, task);
    return task.finally(() => { if (openingDetail.get(id) === task) openingDetail.delete(id); });
  }

  function applyUnreadSummary(summary) {
    if (state && summary) state.unreadSummary = summary;
    window.dispatchEvent(new Event('mw-agent-unread-changed'));
  }

  async function markViewedRead(id) {
    if (!id || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
    try {
      const summary = await call('mwAgentSessionMarkRead', { id });
      if (!page.isConnected) return;
      const item = state?.sessions?.find(s => s.id === id);
      if (item) item.unread = 0;
      if (detail?.session?.id === id) detail.session.unread = 0;
      applyUnreadSummary(summary);
    } catch {}
  }

  async function markAllRead() {
    try {
      const summary = await call('mwAgentSessionMarkRead', { all: true });
      if (!page.isConnected) return;
      for (const s of state?.sessions || []) s.unread = 0;
      if (detail?.session) detail.session.unread = 0;
      applyUnreadSummary(summary);
      draw();
      drawBody();
    } catch {}
  }

  function selectSession(id) {
    if (selectedId === id && detail) return;
    selectedId = id;
    app.agentSession = id;
    detail = null;
    detailWarning = '';
    drawBody();
    openSession(id);
  }

  async function selectType(type) {
    if (activeType === type) return;
    activeType = type;
    app.agentSessionType = type;
    try { await loadLocalSessions(); } catch (error) { noteHost.textContent = error.message; }
  }

  async function enableSync() {
    await run(async () => {
      await call('mwAgentSessionsToggle', { enabled: true });
      window.dispatchEvent(new Event('mw-notices-changed'));
      await loadLocalSessions({ reopenDetail: true });
    });
  }

  async function renameSession(session, nextTitle) {
    const title = String(nextTitle ?? '').trim();
    if (!title || title === session.title) return;
    await run(async () => {
      await call('mwAgentSessionRename', { id: session.id, title });
      await loadLocalSessions({ reopenDetail: true });
    });
  }

  async function followSourceTitle(session) {
    await run(async () => {
      await call('mwAgentSessionFollowSourceTitle', { id: session.id });
      await loadLocalSessions({ reopenDetail: true });
    });
  }

  /** 详情头部会话名：点标题就地编辑（Enter 保存 / Esc 取消 / 失焦保存），手动改过的名字带「本机命名」小胶囊可一键恢复跟随上游 */
  function detailTitleEditor(session) {
    const wrap = make('div', '', 'mw-agent-session-detail-title');
    const commit = nextTitle => renameSession(session, nextTitle);
    const label = make('h3', session.title);
    label.classList.add('mw-agent-title-editable');
    label.title = '点击可以给对方会话改名（Enter 保存、Esc 取消）';
    label.setAttribute('role', 'button');
    label.setAttribute('tabindex', '0');
    const startEdit = () => {
      if (wrap.querySelector('.mw-agent-title-input')) return;
      const input = make('input', '', 'mw-agent-title-input');
      input.type = 'text';
      input.value = session.title;
      input.maxLength = 120;
      input.setAttribute('aria-label', '会话名称');
      label.replaceWith(input);
      let done = false;
      const finish = save => {
        if (done) return;
        done = true;
        const value = input.value;
        input.replaceWith(label);
        if (save) {
          label.textContent = value.trim() || session.title;
          commit(value);
        }
      };
      input.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        else if (event.key === 'Escape') { event.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
      input.focus();
      input.select();
    };
    label.addEventListener('click', startEdit);
    label.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); startEdit(); }
    });
    wrap.append(label);
    if (Number(session.title_manual)) {
      const tag = make('span', '本机命名', 'mw-agent-title-manual-tag');
      tag.title = '这个名字是你手动改过的；上游一旦改名会自动覆盖。点这里恢复跟随上游名';
      tag.setAttribute('role', 'button');
      tag.setAttribute('tabindex', '0');
      const follow = event => { event.preventDefault(); event.stopPropagation(); followSourceTitle(session); };
      tag.addEventListener('click', follow);
      tag.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') follow(event);
      });
      wrap.append(tag);
    }
    return wrap;
  }

  async function togglePin(session) {
    await run(async () => {
      await call('mwAgentSessionPin', { id: session.id, pinned: !session.pinned });
      await loadLocalSessions({ reopenDetail: false });
    });
  }

  async function loadHandoffs(sessionId) {
    try {
      const rows = await call('mwAgentHandoffs', { sessionId, limit: 100 });
      handoffMap = new Map((Array.isArray(rows) ? rows : []).map(h => [h.id, h]));
    } catch { handoffMap = new Map(); }
    try {
      const q = await call('mwAgentSendQueue', { sessionId });
      const list = Array.isArray(q?.queue) ? q.queue : [];
      sessionQueue = selectedId === sessionId ? list.filter(x => x.status === 'queued') : [];
    } catch { sessionQueue = []; }
  }

  // 详情区的渲染签名：覆盖所有影响右侧详情 DOM 的状态。签名不变时保留详情 DOM，避免 4 秒轮询/左侧未读变化打断滚动
  function detailRenderSignature() {
    const onboarding = state ? (!state.enabled && !state.sessions.length) : false;
    const msgs = (detail?.messages || []).map(m => `${m.seq}:${m.kind}:${(m.body || '').length}:${(m.body || '').slice(-48)}:${m.meta?.status || ''}`).join('|');
    const hos = [...handoffMap.values()].map(h => `${h.id}:${h.status}`).join('|') + '|q:' + sessionQueue.map(q => `${q.id}:${q.status}`).join(',');
    return [
      selectedId || '', onboarding ? '1' : '0', loadingDetail ? 'L' : '',
      detailWarning || '', detail?.error || '',
      detail?.session?.title || '', detail?.session?.pinned ? '1' : '0',
      detail?.session?.updated_at || '', detail?.session?.message_count ?? '',
      showToolBlocks ? 'T' : '', (detail?.toolBlocks || []).length, detail?.toolBlocksCount ?? '',
      refreshingHistory || '', sendingFor === selectedId ? 'S' : '',
      errors.get(selectedId || '') || '', msgs, hos,
    ].join('~');
  }

  // 左侧会话列表的渲染签名：没变化就跳过重建 1000+ 行列表，避免后台同步刷新时反复创建 DOM 造成卡顿
  function listRenderSig() {
    if (!state) return '';
    const visible = visibleSessions();
    const bi = state.bodyIndex || {};
    return [
      activeType, query, pinnedOnly ? 1 : 0, unreadOnly ? 1 : 0, hideEmpty ? 1 : 0, grouped ? 1 : 0,
      state.enabled ? 1 : 0, state.directoryExists ? 1 : 0, state.totalSessions || 0, state.lastAutoSyncAt || '',
      state.unreadSummary?.unreadMessages || 0,
      bodyIndexBusy ? 1 : 0, bi.enabled ? 1 : 0, bi.pending ? 1 : 0, bi.indexedSessions || 0,
      selectedId || '',
      visible.map(x => [x.id, x.title, x.message_count, x.pinned ? 1 : 0, x.updated_at, x.unread || 0, x.preview || '', x.snippet || '', x.cwd || '', x.pin_manual ? 1 : 0, x.source_pinned ? 1 : 0].join(':')).join('|'),
    ].join('~~');
  }

  function liveSignature() {
    const unreadSig = (state?.sessions || []).map(x => `${x.id}:${x.unread || 0}`).join(',');
    return `${selectedId}|${detailRenderSignature()}|${unreadSig}`;
  }

  async function refreshLive({ forceBottom = false } = {}) {
    if (!page.isConnected || liveRefreshing || filtering) return;
    liveRefreshing = true;
    try {
      const fresh = await call('mwAgentSessions', filterArgs());
      if (!page.isConnected) return;
      state = fresh;
      ensureSelection();
      if (selectedId) {
        const target = selectedId;
        const token = detailLedger.beginRequest(target);
        const nextDetail = await fetchDetailWithTools(target).catch(() => null);
        if (!page.isConnected || !nextDetail || !detailLedger.commit(token, selectedId)) return;
        detail = nextDetail;
        await loadHandoffs(target);
        if (Number(nextDetail.session?.unread || state.sessions.find(s => s.id === target)?.unread || 0) > 0) {
          await markViewedRead(target);
        }
      }
      const sig = liveSignature();
      if (sig !== lastLiveSignature || forceBottom) {
        lastLiveSignature = sig;
        drawBody(forceBottom);
      }
    } catch {} finally {
      liveRefreshing = false;
    }
  }

  async function refreshNow() {
    await run(async () => {
      await loadLocalSessions({ reopenDetail: false });
      if (!selectedId) return;
      const target = selectedId;
      detail = await fetchDetailWithTools(target);
      await loadHandoffs(target);
      if (!page.isConnected || selectedId !== target) return;
      drawBody(true);
    });
  }

  async function interruptSession(id) {
    try {
      await call('mwAgentSessionInterrupt', { id });
      await new Promise(resolve => setTimeout(resolve, 120));
      await refreshLive({ forceBottom: false });
    } catch (error) {
      errors.set(id, error.message || '打断失败');
      if (page.isConnected) drawBody();
    }
  }

  function clearData() {
    fields('清空已同步的 Agent 会话', [
      ['confirm', '将删除本机 Hub 中所有已同步的 Agent 会话和消息，并关闭同步。输入“清空”确认：'],
    ], async data => {
      if (String(data.confirm || '').trim() !== '清空') throw Error('请输入“清空”确认删除');
      return call('mwAgentSessionsClear');
    }, {
      submitLabel: '确认清空',
      afterSubmit: result => {
        state = result;
        selectedId = null;
        app.agentSession = null;
        detail = null;
        errors.clear();
        draw();
      },
    });
  }

  async function sendCurrentMessage() {
    if (!detail?.session || sendingFor) return;
    const sessionId = detail.session.id;
    const text = String(drafts.get(sessionId) || '').trim();
    if (!text) {
      errors.set(sessionId, '请输入消息内容');
      drawBody();
      return;
    }
    if (handoffCtrl.targetCount(sessionId) > 0) {
      await sendHandoffMessage(sessionId, text);
      return;
    }
    sendingFor = sessionId;
    drafts.set(sessionId, '');
    errors.delete(sessionId);
    drawBody(true);
    try {
      const sendPromise = call('mwAgentSessionSend', { id: sessionId, body: text, workdir: app.current?.root, queue: true });
      // 用户消息与「思考中」进度卡已在主进程同步落库：立即拉取一次，不必等整轮回复结束
      void refreshLive();
      const result = await sendPromise;
      try {
        const fresh = await call('mwAgentSessions', filterArgs());
        if (state) state = { ...state, sessions: fresh.sessions, totalSessions: fresh.totalSessions };
      } catch {}
      if (result?.queued) {
        errors.delete(sessionId);
        try { const freshDetail = await call('mwAgentSession', { id: sessionId }); detail = freshDetail; } catch {}
      } else if (page.isConnected && selectedId === sessionId) {
        detail = { session: result.session, messages: result.messages };
        detailWarning = '';
        await loadHandoffs(sessionId);
        draw();
        const pane = body.querySelector('.mw-agent-session-detail-pane');
        if (pane) stickDetailBottom(pane);
      } else if (page.isConnected) {
        draw();
      }
    } catch (error) {
      if (!drafts.get(sessionId)) drafts.set(sessionId, text);
      errors.set(sessionId, error.message);
      window.dispatchEvent(new Event('mw-notices-changed'));
      await refreshLive();
    } finally {
      sendingFor = null;
      if (page.isConnected) drawBody();
    }
  }

  async function cancelHandoff(handoffId) {
    if (!handoffId) return;
    try {
      await call('mwAgentHandoffCancel', { id: handoffId });
      await refreshLive({ forceBottom: true });
    } catch (error) {
      errors.set(selectedId, error.message || '取消交接失败');
      drawBody();
    }
  }

  async function retryHandoff(handoffId) {
    if (!handoffId || handoffCtrl.isBusy()) return;
    errors.delete(selectedId);
    try {
      await call('mwAgentHandoffRetry', { id: handoffId });
      if (selectedId) await loadHandoffs(selectedId);
      drawBody(true);
    } catch (error) {
      errors.set(selectedId, error.message || '重试交接失败');
      drawBody();
    }
  }

  async function sendHandoffMessage(sessionId, text) {
    if (handoffCtrl.isBusy()) return;
    if (!hasHandoffTaskText(text, handoffCtrl.selectedLabels(sessionId))) {
      errors.set(sessionId, '请输入要交接的任务说明（已选目标会自动作为派发对象，不能只填写 @ 名称）');
      if (page.isConnected) drawBody();
      return;
    }
    errors.delete(sessionId);
    try {
      const freshSession = detail.session;
      await handoffCtrl.startHandoff({ session: freshSession, body: text });
      drafts.set(sessionId, '');
      await loadLocalSessions({ reopenDetail: false });
      if (page.isConnected && selectedId === sessionId) {
        detail = await fetchDetailWithTools(sessionId);
        await loadHandoffs(sessionId);
        drawBody(true);
      }
    } catch (error) {
      errors.set(sessionId, error.message);
      if (page.isConnected) drawBody();
    }
  }

  function renderQueueBar(session) {
    const bar = make('div', '', 'mw-agent-send-queue-bar');
    bar.style.cssText = 'margin:6px 0;padding:8px 12px;border:1px solid rgba(59,130,246,.35);background:rgba(59,130,246,.08);border-radius:10px;font-size:12px;display:flex;flex-direction:column;gap:6px;';
    bar.append(make('div', `⏳ 排队中 ${sessionQueue.length} 条消息（当前回合完成后将按序自动执行，重启不丢失）`, 'muted'));
    for (const [idx, item] of sessionQueue.entries()) {
      const row = make('div', '', '');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
      row.append(make('span', `#${idx + 1} · ${String(item.body || '').slice(0, 60)}`, ''));
      const cancelBtn = btn('取消排队', async () => {
        try { await call('mwAgentSendQueueCancel', { queueId: item.id }); await loadHandoffs(session.id); drawBody(); }
        catch (err) { errors.set(session.id, err.message); drawBody(); }
      });
      cancelBtn.className = 'mw-btn-sm mw-agent-queue-cancel-btn';
      row.append(cancelBtn);
      bar.append(row);
    }
    return bar;
  }

  async function openWorktreeModal(handoffId) {
    if (!handoffId) return;
    let data;
    try { data = await call('mwAgentHandoffWorktree', { id: handoffId }); }
    catch (err) { window.alert('读取工作树信息失败：' + err.message); return; }
    if (!data?.info) { window.alert('该交接未启用独立工作树隔离'); return; }
    const { info, diff, safety } = data;
    const overlay = make('div', '', 'mw-wt-modal-overlay');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.42);display:flex;align-items:center;justify-content:center;padding:24px;';
    const card = make('div', '', 'mw-wt-modal-card');
    card.style.cssText = 'background:#fff;color:#111827;max-width:860px;width:100%;max-height:86vh;overflow:auto;border-radius:14px;padding:20px 22px;box-shadow:0 20px 60px rgba(0,0,0,.25);';
    const titleRow = make('div', '', '');
    titleRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;';
    titleRow.append(make('strong', '🌿 独立工作树与代码变更验收', ''));
    titleRow.append(btn('关闭', () => overlay.remove()));
    card.append(titleRow);
    const metaPre = make('pre', [
      `目录：${info.path}${info.removed ? '（已移除）' : ''}`,
      `分支：${info.branch}（保留不删） · 起点提交：${String(info.baseCommit || '').slice(0, 12)}`,
      `变更统计：${diff.fileCount || 0} 个文件（+${diff.additions || 0} / -${diff.deletions || 0}）`,
    ].join('\n'), '');
    metaPre.style.cssText = 'white-space:pre-wrap;font-size:12px;background:#f3f4f6;padding:10px 12px;border-radius:8px;';
    card.append(metaPre);
    if (!safety?.safe && safety?.reasons?.length) card.append(make('p', '安全提示：' + safety.reasons.join('；'), ''));
    if (Array.isArray(diff.files) && diff.files.length) {
      const list = make('ul', '', '');
      list.style.cssText = 'font-size:12px;padding-left:18px;';
      for (const f of diff.files.slice(0, 50)) list.append(make('li', `[${f.status}] ${f.path}`, ''));
      card.append(list);
    }
    if (diff.patch) {
      const patchPre = make('pre', diff.patch.slice(0, 40000), '');
      patchPre.style.cssText = 'font-size:11px;line-height:1.45;background:#0f172a;color:#e2e8f0;padding:12px;border-radius:8px;overflow:auto;max-height:320px;';
      card.append(patchPre);
    }
    const btnRow = make('div', '', '');
    btnRow.style.cssText = 'display:flex;justify-content:flex-end;gap:10px;margin-top:12px;';
    if (!info.removed) {
      btnRow.append(btn('安全清理工作树（保留分支）', async () => {
        try {
          const res = await call('mwAgentHandoffWorktreeCleanup', { id: handoffId });
          window.alert(res.removed ? '已安全移除工作树目录，分支保留。' : ('未移除：' + (res.reasons || []).join('；')));
          overlay.remove();
          void openWorktreeModal(handoffId);
        } catch (err) { window.alert('清理失败：' + err.message); }
      }));
    }
    card.append(btnRow);
    overlay.append(card);
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    document.body.append(overlay);
  }

  function renderComposer(session) {
    const box = make('form', '', 'mw-agent-session-composer');
    box.dataset.sessionId = session.id;
    const chatable = CHATABLE_TYPES.has(session.agent_type);
    const targetsCount = handoffCtrl.targetCount(session.id);
    if (targetsCount > 0) box.classList.add('is-handoff');
    const activeTurn = hasRunningTurn(detail?.session?.id === session.id ? detail.messages : [], sendingFor, session.id);

    const head = make('div', '', 'mw-agent-session-composer-head');
    const headMeta = make('span', chatable
      ? session.agent_type === 'ruyi'
        ? '本机如意 ACP 通道续接 · 执行过程实时同步'
        : `本机 ${typeLabel(session.agent_type)} CLI 续接 · 执行过程实时同步`
      : `当前支持 Codex、豆包与如意直接对话；${typeLabel(session.agent_type)} 可通过 @ 交接给其他智能体`, 'muted');
    if (chatable) {
      headMeta.title = session.agent_type === 'ruyi'
        ? `通过如意 ACP 通道续接（ID：${session.external_id}），执行过程实时同步`
        : `通过本机 ${typeLabel(session.agent_type)} CLI 续接（ID：${session.external_id}），执行过程实时同步`;
    }
    head.append(
      make('strong', targetsCount ? `交接给 ${targetsCount} 个智能体目标` : (chatable ? '与该会话通信' : '智能体交接')),
      headMeta,
    );
    box.append(head);

    box.append(handoffCtrl.renderBar(session, {
      rerender: () => { if (page.isConnected) drawBody(); },
    }));

    const input = make('textarea', '', 'mw-agent-session-input');
    input.rows = 4;
    input.maxLength = 20000;
    input.value = drafts.get(session.id) || '';
    input.placeholder = chatable
      ? `直接给这个 ${typeLabel(session.agent_type)} 会话发消息，输入 @ 或点上方「@ 智能体交接」派发任务…（Ctrl/⌘ + Enter 发送）`
      : '输入 @ 或点上方「@ 智能体交接」选择目标，再输入要交接的任务说明…';
    input.setAttribute('aria-label', '与该会话 Agent 通信的消息内容');
    input.addEventListener('input', event => {
      drafts.set(session.id, input.value);
      if (errors.has(session.id)) {
        errors.delete(session.id);
        box.querySelector('.mw-agent-session-send-error')?.remove();
      }
      if (event.isComposing) return;
      const draft = handoffCtrl.getDraft(session.id);
      const caret = input.selectionStart ?? input.value.length;
      const trigger = activeAtTrigger(input.value, caret);
      const canInsertOpen = !event.inputType || event.inputType.startsWith('insert');
      if (trigger && (draft.pickerOpen || canInsertOpen)) {
        const wasTextTrigger = draft.pickerOpen && draft._triggerFromTextarea;
        const changed = !draft.pickerOpen || draft.query !== trigger.query;
        draft.pickerOpen = true;
        draft._triggerFromTextarea = true;
        draft.query = trigger.query;
        if (!wasTextTrigger) {
          clearTimeout(draft._textareaSearchTimer);
          draft._activeIndex = 0;
          draft._targetsAt = 0;
          handoffCtrl.refreshPicker(session);
        } else if (changed) {
          draft._activeIndex = 0;
          clearTimeout(draft._textareaSearchTimer);
          draft._textareaSearchTimer = setTimeout(() => {
            if (page.isConnected && draft.pickerOpen && draft._triggerFromTextarea) handoffCtrl.refreshPicker(session);
          }, 120);
        }
      } else if (draft._triggerFromTextarea && draft.pickerOpen) {
        clearTimeout(draft._textareaSearchTimer);
        draft.pickerOpen = false;
        draft._triggerFromTextarea = false;
        draft.query = '';
        handoffCtrl.refreshPicker(session);
      }
    });
    input.addEventListener('keydown', event => {
      if (handoffCtrl.handleTextareaKeydown(event, session.id)) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        if (handoffCtrl.targetCount(session.id) > 0) void sendHandoffMessage(session.id, input.value.trim());
        else void sendCurrentMessage();
      }
    });
    const footer = make('div', '', 'mw-agent-session-composer-foot');
    const handoffDraft = handoffCtrl.getDraft(session.id);
    const statusText = activeTurn
      ? '对方正在通过本机 CLI 思考与回复（执行过程实时同步中），可随时打断…'
      : targetsCount
        ? `派发给 ${targetsCount} 个目标 · ${handoffDraft.needReceipt
          ? (handoffDraft.injectCli ? '回执写回并唤醒本会话' : '回执写回本会话')
          : '结果仅记录在本会话'}`
        : (chatable ? '回复来自真实 CLI 执行，不伪造送达。' : '请选择上方 @ 交接目标后派发任务');
    const status = make('span', statusText, 'muted mw-agent-session-send-status');
    const actions = make('span', '', 'mw-agent-session-actions');
    if (activeTurn) {
      const stop = btn('打断', () => { void interruptSession(session.id); });
      stop.type = 'button';
      stop.className = 'mw-agent-session-interrupt';
      stop.title = '立即中止正在执行的 CLI 进程（已产生的部分输出会保留在本会话）';
      actions.append(stop);
    }
    const send = btn(sendingFor === session.id ? '发送中…' : (targetsCount ? `派发交接（${targetsCount}）` : '发送'), () => {});
    send.type = 'submit';
    send.classList.add('mw-agent-primary', 'mw-agent-session-send');
    send.disabled = Boolean(sendingFor || handoffCtrl.isBusy() || (!chatable && !targetsCount) || activeTurn);
    actions.append(send);
    footer.append(status, actions);
    box.append(input, footer);
    attachMentionHighlight(input, {
      getLabels: () => handoffCtrl.selectedLabels(session.id),
      consumePopToken: () => {
        const draft = handoffCtrl.getDraft(session.id);
        const token = draft._popToken || null;
        draft._popToken = null;
        return token;
      },
    });

    // 输入框默认更高，内容增多时向上生长（上限 260px）；用户可拖拽右下角手柄纵向拉高（上限 420px），
    // 拖拽高度持久化，且作为后续自适应的下限，不会被内容重算缩回。
    const COMPOSER_H_KEY = 'mw.agentComposerHeight';
    const COMPOSER_MIN_H = 96;
    const COMPOSER_AUTO_MAX_H = 260;
    const COMPOSER_MAX_H = 420;
    let manualHeight = 0;
    try { manualHeight = Math.max(0, Number(localStorage.getItem(COMPOSER_H_KEY)) || 0); } catch {}
    let applyingHeight = false;
    let lastAppliedHeight = 0;
    const applyComposerHeight = () => {
      applyingHeight = true;
      input.style.height = 'auto';
      const contentH = Math.min(Math.max(input.scrollHeight, COMPOSER_MIN_H), COMPOSER_AUTO_MAX_H);
      const target = Math.min(COMPOSER_MAX_H, Math.max(manualHeight || COMPOSER_MIN_H, contentH));
      lastAppliedHeight = target;
      input.style.height = `${target}px`;
      refreshMentionHighlight(input);
      requestAnimationFrame(() => { applyingHeight = false; });
    };
    input.addEventListener('input', applyComposerHeight);
    if (typeof ResizeObserver !== 'undefined') {
      const composerResizeObserver = new ResizeObserver(() => {
        if (applyingHeight) return;
        const h = Math.round(input.getBoundingClientRect().height);
        // 忽略本组件程序化设置高度触发的回显（含重建后的首次回调），
        // 只有与最近应用高度不同的变化才视为用户拖拽，避免默认高度覆盖已持久化的拖拽值。
        if (lastAppliedHeight && Math.abs(h - lastAppliedHeight) <= 1) return;
        if (h >= COMPOSER_MIN_H - 2) {
          manualHeight = h;
          lastAppliedHeight = h;
          try { localStorage.setItem(COMPOSER_H_KEY, String(h)); } catch {}
          refreshMentionHighlight(input);
        }
      });
      composerResizeObserver.observe(input);
    }
    requestAnimationFrame(applyComposerHeight);
    if (errors.has(session.id)) box.append(make('p', errors.get(session.id), 'mw-agent-session-send-error'));
    box.onsubmit = event => {
      event.preventDefault();
      if (handoffCtrl.targetCount(session.id) > 0) void sendHandoffMessage(session.id, input.value.trim());
      else void sendCurrentMessage();
    };
    return box;
  }

  function sessionDetail(currentDetail) {
    const pane = make('div', '', 'mw-agent-session-detail');
    if (!currentDetail) {
      pane.append(make('p', loadingDetail ? '正在读取会话内容…' : '请选择一个会话查看对话。', 'muted mw-agent-session-placeholder'));
      return pane;
    }
    if (currentDetail.error) {
      pane.append(make('p', currentDetail.error, 'notice'));
      return pane;
    }
    const { session, messages } = currentDetail;
    const head = make('div', '', 'mw-agent-session-detail-head');
    const meta = make('div', '', 'mw-agent-session-chips');
    meta.append(
      typePill(session.agent_type),
      make('span', fmtShort(session.updated_at), 'mw-agent-chip'),
    );
    const titleRow = detailTitleEditor(session);
    const actions = make('div', '', 'mw-agent-session-detail-actions');
    const detailPin = pinButton(session, togglePin, 'mw-agent-detail-pin');
    detailPin.append(document.createTextNode(session.pinned ? '已置顶' : '置顶'));
    if (session.agent_type !== 'doubao') {
      const toolsBtn = btn(showToolBlocks ? `工具块 开(${detail.toolBlocksCount || 0})` : '工具块', toggleToolBlocks);
      toolsBtn.className = 'mw-agent-tools-toggle' + (showToolBlocks ? ' is-active' : '');
      toolsBtn.title = '借鉴 Orca Journal blocks：按时间线查看会话中的工具调用与输出块（默认收起详情，不参与正文索引）';
      actions.append(toolsBtn);
    }
    actions.append(detailPin);
    if (['doubao', 'workbuddy', 'ruyi'].includes(session.agent_type)) {
      const refreshBtn = btn(refreshingHistory === session.id ? '刷新中…' : '刷新历史', () => refreshHistory(session.id));
      refreshBtn.classList.add('mw-agent-history-refresh');
      refreshBtn.disabled = Boolean(refreshingHistory);
      refreshBtn.title = session.agent_type === 'doubao'
        ? '从豆包 CLI 重新导出最新对话记录（平时直接读本机缓存，不自动重复拉取）'
        : `从本机 ${typeLabel(session.agent_type)} 会话文件中重新读取最新对话记录`;
      actions.append(refreshBtn);
    }
    head.append(meta, titleRow, actions);
    head.title = [session.title, session.cwd ? '工作目录：' + session.cwd : '', '更新 ' + fmtTime(session.updated_at)].filter(Boolean).join('\n');
    pane.append(head);

    const transcript = make('ol', '', 'mw-agent-transcript');
    if (showToolBlocks) {
      const timeline = [
        ...messages.map((message, idx) => ({ t: Number(message.at) || 0, ord: idx * 2, message })),
        ...(Array.isArray(detail.toolBlocks) ? detail.toolBlocks : []).map((tb, idx) => ({ t: Number(tb.at) || 0, ord: idx * 2 + 1, tb })),
      ];
      // 工具块若有时间戳则按时间插入；无时间戳的统一附在末尾
      timeline.sort((a, b) => (a.t && b.t ? a.t - b.t : (a.t ? -1 : b.t ? 1 : a.ord - b.ord)) || a.ord - b.ord);
      for (const entry of timeline) {
        if (entry.message) {
          transcript.append(renderSessionMessage({
            message: entry.message, session, typeLabel, fmtTime, handoffMap,
            onOpenSession: targetId => selectSession(targetId),
            onCancelHandoff: cancelHandoff,
            onRetryHandoff: retryHandoff,
            onWorktreeDetail: openWorktreeModal,
          }));
        } else {
          transcript.append(renderToolBlock(entry.tb));
        }
      }
      if (!detail.toolBlocks?.length && session.agent_type !== 'doubao') {
        const hint = make('li', '', 'mw-agent-tool-empty-hint');
        hint.append(
          document.createTextNode('当前缓存暂未收录工具调用块（旧缓存或未同步）。'),
          btn('立即重读并加载工具块', () => refreshHistory(session.id)),
        );
        transcript.append(hint);
      }
    } else {
      for (const message of messages) {
        transcript.append(renderSessionMessage({
          message, session, typeLabel, fmtTime, handoffMap,
          onOpenSession: targetId => selectSession(targetId),
          onCancelHandoff: cancelHandoff,
          onRetryHandoff: retryHandoff,
          onWorktreeDetail: openWorktreeModal,
        }));
      }
    }
    if (!messages.length) {
      transcript.append(make('li', '该会话暂无文本历史，可直接在下方发送第一条消息。', 'muted mw-agent-session-placeholder'));
    }
    if (sendingFor === session.id && !messages.some(m => m.kind === 'progress' && m.meta?.status === 'running')) {
      const pendingReply = make('li', '对方正在通过本机 CLI 思考与回复，请稍候…', 'mw-agent-message is-assistant is-pending');
      transcript.append(pendingReply);
    }
    pane.append(transcript);
    if (detailWarning) pane.append(make('p', detailWarning, 'mw-agent-session-warn notice'));
    if (sessionQueue.length) pane.append(renderQueueBar(session));
    pane.append(renderComposer(session));
    return pane;
  }

  const GROUP_CHEVRON_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const GROUP_FOLDER_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

  function applyGroupCollapsed(wrap, key) {
    const collapsed = collapsedGroups.has(key);
    wrap.classList.toggle('is-collapsed', collapsed);
    const head = wrap.querySelector(':scope > .mw-agent-group-head');
    if (head) head.setAttribute('aria-expanded', String(!collapsed));
  }

  function toggleGroupCollapsed(key) {
    if (collapsedGroups.has(key)) collapsedGroups.delete(key);
    else collapsedGroups.add(key);
    persistCollapsedGroups();
    const wrap = [...body.querySelectorAll('.mw-agent-session-group')].find(el => el.dataset.groupKey === key);
    if (wrap) applyGroupCollapsed(wrap, key);
  }

  function buildGroupHead(group, level) {
    const head = btn('', () => toggleGroupCollapsed(group.key));
    head.type = 'button';
    head.className = `mw-agent-group-head mw-agent-group-head--${level}`;
    head.dataset.groupKey = group.key;
    head.setAttribute('aria-expanded', String(!collapsedGroups.has(group.key)));
    head.title = (level === 'agent' ? '折叠/展开该智能体分组' : '折叠/展开该项目（工作目录）分组')
      + (group.path ? `\n${group.path}` : '');
    const chevron = make('span', '', 'mw-agent-group-chevron');
    chevron.innerHTML = GROUP_CHEVRON_SVG;
    head.append(chevron);
    if (level === 'agent') {
      head.append(agentLogo(group.agentType === 'all' ? 'other' : group.agentType, { size: 14 }));
    } else {
      const folder = make('span', '', 'mw-agent-group-folder');
      folder.innerHTML = GROUP_FOLDER_SVG;
      head.append(folder);
    }
    head.append(make('span', group.label, 'mw-agent-group-title'));
    head.append(make('span', String(group.count || 0), 'mw-agent-group-count'));
    if (level === 'project' && group.path) {
      const pathEl = make('span', group.path, 'mw-agent-group-path');
      pathEl.title = group.path;
      head.append(pathEl);
    }
    return head;
  }

  function renderProjectGroup(project) {
    const wrap = make('div', '', 'mw-agent-session-group is-project');
    wrap.dataset.groupKey = project.key;
    wrap.append(buildGroupHead(project, 'project'));
    const rows = make('div', '', 'mw-agent-group-body mw-agent-project-body');
    for (const session of project.sessions) {
      rows.append(sessionRow(session, session.id === selectedId, selectSession, togglePin));
    }
    wrap.append(rows);
    applyGroupCollapsed(wrap, project.key);
    return wrap;
  }

  function appendGroupedList(list, sessions) {
    const tree = buildAgentGroups(sessions, { typeLabel });
    if (activeType === 'all') {
      for (const agent of tree) {
        const wrap = make('div', '', 'mw-agent-session-group is-agent');
        wrap.dataset.groupKey = agent.key;
        wrap.append(buildGroupHead(agent, 'agent'));
        const agentBody = make('div', '', 'mw-agent-group-body mw-agent-agent-body');
        for (const project of agent.projects) agentBody.append(renderProjectGroup(project));
        wrap.append(agentBody);
        applyGroupCollapsed(wrap, agent.key);
        list.append(wrap);
      }
    } else {
      // 已选中具体智能体标签：不再渲染冗余的智能体层，直接平铺该类型下的项目分组
      for (const project of flattenProjectGroups(tree)) list.append(renderProjectGroup(project));
    }
  }

  function drawBody(forceBottom = false) {
    const activeEl = document.activeElement;
    const focusRestore = activeEl && body.contains(activeEl) && (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT')
      ? { cls: activeEl.className, aria: activeEl.getAttribute('aria-label') || '', start: activeEl.selectionStart, end: activeEl.selectionEnd, placeholder: activeEl.getAttribute('placeholder') }
      : null;
    const oldLayout = body.querySelector('.mw-agent-sessions-layout');
    const oldListPane = oldLayout?.querySelector('.mw-agent-session-list-pane') || body.querySelector('.mw-agent-session-list-pane');
    const oldList = oldLayout?.querySelector('.mw-agent-session-list-scroll') || body.querySelector('.mw-agent-session-list-scroll');
    const oldDetailPane = oldLayout?.querySelector('.mw-agent-session-detail-pane') || body.querySelector('.mw-agent-session-detail-pane');
    const oldDetailTop = oldDetailPane?.scrollTop ?? 0;
    const oldNearBottom = !oldDetailPane || (oldDetailPane.scrollHeight - oldDetailPane.clientHeight - oldDetailTop < 32);
    const scrollTop = oldList?.scrollTop ?? 0;
    noteHost.hidden = true;
    if (!state) {
      lastDetailSig = '';
      lastListSig = '';
      lastDrawnDetailKey = '';
      detailSigStale = false;
      body.replaceChildren();
      return;
    }
    autoSyncSelect.value = String(state.autoSyncMs ?? 5000);
    const noteParts = [state.enabled ? 'Codex 同步已开启' : 'Codex 同步已关闭', `本地会话表 ${state.totalSessions} 条`];
    if (state.lastAutoSyncAt) noteParts.push('最近更新：' + fmtShort(state.lastAutoSyncAt));
    const dirMissing = state.enabled && !state.directoryExists;
    if (dirMissing) noteParts.push('目录不存在');
    noteParts.push('置顶优先展示', '同步结果见左侧「消息」列表');
    statusNote = noteParts.join(' · ');
    noteHost.textContent = statusNote;
    noteHost.classList.toggle('is-warn', dirMissing);
    noteHost.hidden = !dirMissing;
    const syncStat = headerHost.querySelector('.mw-index-stats > span:last-child');
    if (syncStat) syncStat.title = statusNote;

    const isOnboarding = !state.enabled && !state.sessions.length;
    const visible = visibleSessions();

    // 详情签名没变（或用户正在滚动详情）时保留旧详情 DOM，只重绘左侧列表，避免打断滑动
    const detailKey = `${selectedId || ''}|${isOnboarding ? '1' : '0'}`;
    const detailSigNow = detailRenderSignature();
    const detailScrolling = performance.now() - lastDetailScrollAt < 380;
    const canKeep = Boolean(oldLayout && oldDetailPane && oldLayout.isConnected) && !forceBottom && lastDrawnDetailKey === detailKey;
    const keepDetail = canKeep && (detailSigNow === lastDetailSig || detailScrolling);
    if (keepDetail && detailSigNow !== lastDetailSig) {
      // 滚动中先保留旧详情，停下来（或超时）后再刷新，避免重建打断惯性滚动
      detailSigStale = true;
      if (deferredDetailTimer) clearTimeout(deferredDetailTimer);
      deferredDetailTimer = setTimeout(() => {
        deferredDetailTimer = null;
        if (page.isConnected && detailSigStale) { detailSigStale = false; drawBody(); }
      }, 420);
    }

    const layout = oldLayout && oldLayout.isConnected ? oldLayout : make('div', '', 'mw-agent-sessions-layout');
    layout.classList.toggle('is-list-collapsed', listCollapsed);
    let listPane;
    let listScroll;
    const listSigNow = listRenderSig();
    const keepList = Boolean(oldLayout && oldListPane && oldList && oldList.isConnected) && listSigNow === lastListSig;
    if (keepList) {
      listPane = oldListPane;
      listScroll = oldList;
    } else {
      listPane = make('div', '', 'mw-agent-session-list-pane');
      const listTitle = make('div', '', 'mw-agent-session-pane-head');
      listTitle.append(make('strong', activeType === 'all' ? '全部会话' : typeLabel(activeType) + ' 会话'));
      unreadFilterCheck.checked = unreadOnly;
      hideEmptyFilterCheck.checked = hideEmpty;
      groupedFilterCheck.checked = grouped;
      const listTools = make('div', '', 'mw-agent-pane-tools');
      // 收起/展开列表的开关只保留顶部工具条一个，避免列表头重复且挤占「全部会话」标题
      if ((state.unreadSummary?.unreadMessages || 0) > 0) {
        const readAllBtn = btn('全部已读', markAllRead);
        readAllBtn.className = 'mw-agent-read-all-btn';
        listTools.append(readAllBtn);
      }
      listTools.append(make('span', query || pinnedOnly || unreadOnly || hideEmpty ? `${visible.length} / ${state.totalSessions} 个` : `${visible.length} 个`, 'mw-agent-session-count'));
      listTitle.append(listTools);
      const listFilters = make('div', '', 'mw-agent-session-list-filters');
      const listStats = make('div', '', 'mw-agent-list-stats');
      for (const [label, value] of [['会话', visible.length], ['消息', totalMessages(visible)]]) {
        const item = make('span');
        item.append(document.createTextNode(label + ' '), make('strong', String(value)));
        listStats.append(item);
      }
      listFilters.append(listStats, typeTabs);
      const listSearchRow = make('div', '', 'mw-agent-list-search-row');
      listSearchRow.append(searchInput, pinFilterLabel);
      listFilters.append(listSearchRow);
      const bi = state.bodyIndex || { enabled: false };
      searchInput.placeholder = bi.enabled ? '搜索标题、目录、ID 或正文…' : '搜索标题、目录、ID（正文搜索未开启）…';
      const checkRow = make('div', '', 'mw-agent-filter-check-row');
      checkRow.append(hideEmptyFilterLabel, unreadFilterLabel, groupedFilterLabel);
      const biBtn = btn(
        bodyIndexBusy ? '索引处理中…' : (bi.enabled ? '正文索引：开' : '正文索引：关'),
        toggleBodyIndex,
      );
      biBtn.type = 'button';
      biBtn.className = 'mw-agent-body-index-btn' + (bi.enabled ? ' is-on' : '');
      biBtn.title = bi.enabled
        ? '本机正文全文索引已开启（仅聊天正文入索引，工具输出不入；仅存本机独立文件）。点击关闭并删除本机索引文件。此授权仅本机桌面可操作。'
        : '默认关闭（借鉴 Orca 按电脑授权）：开启后仅在本机独立文件建立聊天正文索引，支持中文/英文全文搜索，不上传、不含工具输出。仅本机桌面可开启。';
      biBtn.disabled = bodyIndexBusy;
      checkRow.append(biBtn);
      listFilters.append(checkRow);
      if (query && !bi.enabled) {
        const tip = make('div', '', 'mw-agent-body-index-tip');
        tip.append(
          document.createTextNode('当前仅匹配标题、目录和会话 ID，未搜聊天正文。'),
          btn('开启正文索引', toggleBodyIndex),
        );
        listFilters.append(tip);
      } else if (bi.enabled && bi.pending && query) {
        listFilters.append(make('div', `正文索引后台构建中（已收录 ${bi.indexedSessions} 个会话），最新内容稍后自动可搜。`, 'mw-agent-body-index-tip'));
      }
      const listHeader = make('div', '', 'mw-agent-session-list-header');
      listHeader.append(listTitle, listFilters);
      // 固定头部 + 独立滚动列表：滚动条从列表内容区（统计/筛选栏下方）起算，不覆盖头部
      listScroll = make('div', '', 'mw-agent-session-list-scroll');
      listPane.append(listHeader, listScroll);
      if (isOnboarding) {
        listScroll.append(make('p', '启用同步后在此展示 Codex、豆包、WorkBuddy、如意的本地历史会话。', 'muted mw-agent-session-empty'));
      } else if (visible.length) {
        const list = make('div', '', 'mw-agent-session-list' + (grouped ? ' is-grouped' : ''));
        if (grouped) appendGroupedList(list, visible);
        else for (const session of visible) list.append(sessionRow(session, session.id === selectedId, selectSession, togglePin));
        listScroll.append(list);
      } else {
        const empty = query || pinnedOnly || unreadOnly
          ? `没有匹配当前搜索/筛选条件的会话（本地会话表共 ${state.totalSessions} 条；未读筛选${unreadOnly ? '已开启' : '未开启'}）。`
          : activeType !== 'all'
          ? `暂无 ${typeLabel(activeType)} 类型的会话记录。`
          : (!state.directoryExists && !list.length ? '未找到 Codex 目录；若已安装豆包 / WorkBuddy / 如意，同步仍会自动收录其本地历史。' : '还没有可展示的会话，后台自动同步持续增量读取本机记录，可稍候自动收录或点右上角「刷新」查看。');
        listScroll.append(make('p', empty, 'muted mw-agent-session-empty'));
      }
    }
    lastListSig = listSigNow;

    let detailPane;
    if (keepDetail) {
      detailPane = oldDetailPane;
    } else {
      detailPane = make('div', '', 'mw-agent-session-detail-pane');
      detailPane.dataset.sessionId = selectedId || '';
      if (isOnboarding) detailPane.append(onboarding(state, enableSync));
      else if (selectedId) detailPane.append(sessionDetail(detail));
      else detailPane.append(make('p', '选择一个会话查看对话记录并直接通信。', 'muted mw-agent-session-placeholder'));
      bindDetailPane(detailPane);
    }

    if (oldLayout && oldLayout.isConnected) {
      if (keepDetail && keepList) {
        // 左列表与右详情都没变：零 DOM 操作
      } else if (keepDetail) {
        if (oldListPane && oldListPane.parentNode === oldLayout) oldLayout.replaceChild(listPane, oldListPane);
        else oldLayout.insertBefore(listPane, detailPane);
      } else {
        oldLayout.replaceChildren(listPane, detailPane);
      }
    } else {
      layout.append(listPane, detailPane);
      body.replaceChildren(layout);
    }
    if (backBottom.parentNode !== layout) layout.append(backBottom);

    if (!keepDetail) {
      const nextCount = (detail?.messages || []).length;
      if (selectedId && oldDetailPane && !oldNearBottom && lastDrawnDetailKey === detailKey && nextCount > lastDetailMsgCount) detailHasNew = true;
      lastDetailMsgCount = nextCount;
      lastDetailSig = detailSigNow;
      detailSigStale = false;
    }
    lastDrawnDetailKey = detailKey;

    if (!keepList) listScroll.scrollTop = scrollTop;
    if (selectedId && !keepDetail) {
      if (forceBottom || pinnedDetailId !== selectedId) {
        if (detail || forceBottom) {
          pinnedDetailId = selectedId;
          stickDetailBottom(detailPane);
        }
      } else if (oldNearBottom) {
        stickDetailBottom(detailPane);
      } else {
        detailPane.scrollTop = oldDetailTop;
      }
    }
    requestAnimationFrame(() => updateBackBottom());
    if (focusRestore) {
      const candidates = [...body.querySelectorAll('textarea, input')];
      const target = candidates.find(el => (focusRestore.aria && el.getAttribute('aria-label') === focusRestore.aria) || (focusRestore.cls && el.className === focusRestore.cls && el.getAttribute('placeholder') === focusRestore.placeholder));
      if (target) {
        try {
          target.focus({ preventScroll: true });
          if (typeof target.setSelectionRange === 'function' && focusRestore.start != null) target.setSelectionRange(focusRestore.start, focusRestore.end);
        } catch {}
      }
    }
  }

  function draw() {
    if (!state) return;
    const actions = [topListToggle];
    if (state.sessions.length) actions.push(btn('清空数据', clearData));
    actions.push(btn('云端同步', openCloudModal));
    actions.at(-1).classList.add('mw-cloud-entry-btn');
    actions.at(-1).title = '云端已开启后台自动同步（每 60 秒自动双向同步）；点击查看云端会话、自动同步状态或打开网页控制台';
    actions.push(btn('刷新', refreshNow));
    const visible = visibleSessions();
    const autoRunning = state.enabled && Number(state.autoSyncMs ?? 5000) > 0;
    const stats = indexStats([
      ['同步', autoRunning ? '自动' : '暂停', autoRunning ? 'is-ok' : 'is-empty'],
    ]);
    stats.title = `本地会话后台自动同步：${autoRunning ? '已开启（可用下方「自动更新」下拉调整频率或暂停）' : '已暂停（用下方「自动更新」下拉恢复）'}`;
    headSlot.replaceChildren(indexHeader({ title: 'Agent 会话', stats, actions }));
    typeTabs.replaceChildren(...typeOptions().map(([key, label]) => {
      const button = btn('', () => selectType(key));
      button.append(agentLogo(key === 'all' ? 'other' : key, { size: 13 }), document.createTextNode(label));
      button.className = 'mw-agent-type-tab';
      button.dataset.agentType = key;
      button.id = `mwAgentTypeTab-${key}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeType === key));
      return button;
    }));
    drawBody();
    syncListToggleButtons();
  }

  async function initialLoad() {
    try {
      state = await call('mwAgentSessions', filterArgs());
      if (!page.isConnected) return;
      ensureSelection();
      draw();
      if (selectedId) await openSession(selectedId);
      pollTimer = setInterval(async () => {
        if (!page.isConnected) { clearInterval(pollTimer); unsubscribePush?.(); return; }
        if (filtering || loadingDetail || liveRefreshing) return;
        const hasLiveProgress = (detail?.messages || []).some(m => m.kind === 'progress' && m.meta?.status === 'running');
        if (hasLiveProgress) { await refreshLive(); return; }
        if (sendingFor) return;
        try {
          const fresh = await call('mwAgentSessions', filterArgs());
          if (!page.isConnected || stateSignature(fresh) === stateSignature(state)) return;
          const selectedBefore = state.sessions.find(x => x.id === selectedId);
          state = fresh;
          ensureSelection();
          if (selectedId) {
            const selectedAfter = fresh.sessions.find(x => x.id === selectedId);
            if (selectedId !== selectedBefore?.id || selectedAfter?.message_count !== detail?.session?.message_count || selectedAfter?.updated_at !== detail?.session?.updated_at) {
              const target = selectedId;
              const token = detailLedger.beginRequest(target);
              try {
                const nextDetail = await fetchDetailWithTools(target);
                if (page.isConnected && detailLedger.commit(token, selectedId)) {
                  detail = nextDetail; detailWarning = ''; await loadHandoffs(target);
                }
              } catch {}
            }
          }
          const selectedRow = state.sessions.find(s => s.id === selectedId);
          if (selectedRow && Number(selectedRow.unread || 0) > 0) await markViewedRead(selectedId);
          drawBody();
        } catch {}
      }, 4000);

      // 发送/执行中的高频兜底：主进程 chat-live 事件会节流推送，这里 1.2s 再兜底拉一次详情，
      // 防止推送事件丢失、页面从后台切回或旧版主进程导致整轮结束前界面静止。
      liveTickTimer = setInterval(() => {
        if (!page.isConnected) { clearInterval(liveTickTimer); return; }
        const running = Boolean(sendingFor)
          || (detail?.messages || []).some(m => m.kind === 'progress' && m.meta?.status === 'running');
        if (running) void refreshLive();
      }, 1200);

      if (window.agentHub?.onAgentSessionsChanged) {
        unsubscribePush = window.agentHub.onAgentSessionsChanged(() => {
          if (!page.isConnected) { unsubscribePush?.(); return; }
          if (pushTimer) return;
          pushTimer = setTimeout(() => {
            pushTimer = null;
            if (page.isConnected) void refreshLive();
          }, 180);
        });
      }
    } catch (error) {
      if (!page.isConnected) return;
      noteHost.hidden = false;
      noteHost.textContent = '';
      body.replaceChildren(make('p', error.message, 'notice'));
    }
  }

  queueMicrotask(initialLoad);
  return page;
}
