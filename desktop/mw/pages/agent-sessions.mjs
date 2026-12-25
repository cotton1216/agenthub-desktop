import { make, btn } from '../dom.mjs';
import { call, run } from '../api.mjs';
import { app } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { indexHeader, indexStats } from '../components/index-list.mjs';
import { scrollToBottom } from '../scroll-position.mjs';
import { renderRichText } from '../components/rich-text.mjs';

const BASE_TYPES = [
  ['all', '全部'],
  ['codex', 'Codex'],
  ['doubao', '豆包'],
  ['workbuddy', 'WorkBuddy'],
];
const TYPE_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy' };
const CHATABLE_TYPES = new Set(['codex', 'doubao']);

const typeLabel = type => TYPE_LABELS[type] || type || '未知';
const typeClass = type => (['codex', 'doubao', 'workbuddy'].includes(type) ? type : 'other');
const typePill = type => {
  const pill = make('span', typeLabel(type), `mw-agent-type-pill is-${typeClass(type)}`);
  pill.dataset.agentType = type || '';
  return pill;
};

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
  const pin = make('span', session.pinned ? '📌 置顶' : '📌', ('mw-agent-session-pin ' + extraClass).trim());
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

function sessionRow(session, active, onSelect, onTogglePin) {
  const row = btn('', () => onSelect(session.id));
  row.classList.add('mw-agent-session-row');
  row.classList.toggle('is-pinned', Boolean(session.pinned));
  row.dataset.agentType = session.agent_type || 'codex';
  row.dataset.pinned = session.pinned ? '1' : '0';
  if (active) row.setAttribute('aria-current', 'true');
  const top = make('div', '', 'mw-agent-session-row-top');
  top.append(make('span', session.title, 'mw-agent-session-title'), typePill(session.agent_type), pinButton(session, onTogglePin));
  const cwd = make('span', '工作目录：' + baseName(session.cwd), 'mw-agent-session-cwd');
  cwd.title = session.cwd || '';
  const meta = make('span', `${session.message_count} 条 · ${fmtShort(session.updated_at)}`, 'mw-agent-session-time');
  row.append(top, cwd);
  if (session.snippet) row.append(make('span', '匹配内容：' + session.snippet, 'mw-agent-session-snippet'));
  row.append(meta);
  return row;
}

function onboarding(state, onEnable) {
  const panel = make('div', '', 'mw-agent-sessions-onboarding');
  const card = make('div', '', 'mw-agent-onboarding-card');
  card.append(make('span', 'Codex 本地会话 · 同步与通信', 'mw-agent-onboarding-kicker'));
  card.append(make('h3', '把本机 Agent 会话同步到 Hub'));
  card.append(make('p', 'Codex 同步默认关闭，显式开启后读取本机 Codex 会话文件并收录豆包会话列表；原文件不会被修改。'));
  const list = make('ul', '', 'mw-agent-onboarding-points');
  for (const text of [
    '每个会话带有 agent_type 字段，用彩色胶囊区分 Codex、豆包、WorkBuddy 等来源',
    '只同步用户与助手文本，跳过系统指令、推理内容和工具调用，并自动脱敏',
    '在会话详情底部输入消息，可通过本机 CLI 续接对应 Codex / 豆包会话',
    '同步摘要、桥接事件和失败提醒统一收进左侧「消息」列表',
    '置顶会话排在最前：Codex 自动同步 is_pinned，所有类型也可手动置顶（手动设置不被同步覆盖）',
    '启用同步后 Hub 维护一份本地会话表持续增量更新（默认每 1 分钟）；进入页面、刷新和搜索只查本地表，不重复拉取外部 CLI',
    `最多读取最近 ${state.maxFiles} 个会话文件（单文件不超过 ${Math.round(state.maxFileBytes / 1024 / 1024)} MB）`,
  ]) list.append(make('li', text));
  card.append(list);
  const dir = make('p', '', 'mw-agent-onboarding-dir');
  dir.append(document.createTextNode('会话目录：'), make('code', state.directory));
  card.append(dir);
  if (!state.directoryExists) {
    card.append(make('p', '未找到该目录。请确认本机已使用 Codex CLI；如目录在其他位置，可通过环境变量 AGENTHUB_CODEX_SESSIONS 指定后重启。', 'mw-agent-onboarding-warn'));
  }
  const enable = btn('启用 Codex 同步', onEnable);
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
  let detailWarning = '';
  let pinnedDetailId = null;
  let loadingDetail = false;
  let sendingFor = null;
  const drafts = new Map();
  const errors = new Map();
  const openingDetail = new Map();
  let query = '';
  let pinnedOnly = false;
  let searchTimer = null;
  let pollTimer = null;
  let refreshingHistory = null;
  let filtering = false;
  let filterSeq = 0;
  const page = make('section', '', 'mw-index-page mw-agent-sessions-page');
  const headerHost = make('div');
  const typeTabs = make('div', '', 'mw-agent-type-tabs');
  const toolbar = make('div', '', 'mw-agent-session-toolbar');
  const searchInput = make('input', '', 'mw-agent-session-search');
  searchInput.type = 'search';
  searchInput.placeholder = '搜索标题、目录、ID 或消息内容…';
  searchInput.setAttribute('aria-label', '搜索 Agent 会话');
  const pinFilterLabel = make('label', '', 'mw-agent-session-pinned-filter');
  const pinFilterCheck = make('input');
  pinFilterCheck.type = 'checkbox';
  pinFilterCheck.className = 'mw-agent-session-pinned-only';
  pinFilterLabel.append(pinFilterCheck, document.createTextNode(' 只看置顶'));
  const autoSyncSelect = make('select', '', 'mw-agent-session-autosync');
  autoSyncSelect.setAttribute('aria-label', '本地会话表自动更新频率');
  for (const [value, label] of [[60000, '自动更新：每 1 分钟'], [300000, '自动更新：每 5 分钟'], [0, '自动更新：已暂停']]) {
    const opt = make('option', label);
    opt.value = String(value);
    autoSyncSelect.append(opt);
  }
  toolbar.append(searchInput, pinFilterLabel, autoSyncSelect);
  typeTabs.setAttribute('role', 'tablist');
  typeTabs.setAttribute('aria-label', 'Agent 类型筛选');
  const noteHost = make('p', '', 'mw-agent-sessions-note');
  const body = make('div', '', 'mw-agent-sessions-body');
  page.append(headerHost, typeTabs, toolbar, noteHost, body);
  headerHost.append(indexHeader({
    title,
    stats: indexStats([['会话', 0], ['消息', 0], ['同步', '加载中']]),
    actions: [btn('刷新', () => refreshNow())],
  }));
  noteHost.textContent = '正在读取 Agent 会话同步状态…';
  body.append(make('p', '正在加载…', 'muted mw-agent-session-placeholder'));

  function visibleSessions() {
    return state?.sessions || [];
  }

  const filterArgs = () => ({ query, agentType: activeType, pinnedOnly });

  function stateSignature(s) {
    if (!s) return '';
    return [s.enabled, s.lastSyncAt, s.lastAutoSyncAt, s.totalSessions,
      ...s.sessions.map(x => `${x.id}:${x.message_count}:${x.pinned}:${x.title}:${x.updated_at}`)].join('|');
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
        try { detail = await call('mwAgentSession', { id: selectedId }); } catch {}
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
  autoSyncSelect.addEventListener('change', async () => {
    await run(async () => {
      const next = await call('mwAgentSessionAutoSync', { intervalMs: Number(autoSyncSelect.value) });
      if (page.isConnected && state) { state = { ...state, autoSyncMs: next.autoSyncMs }; drawBody(); }
    });
  });

  async function refreshHistory(id) {
    if (refreshingHistory) return;
    refreshingHistory = id;
    drawBody();
    try {
      const result = await call('mwAgentSessionOpen', { id, refresh: true });
      if (!page.isConnected || selectedId !== id) return;
      detail = { session: result.session, messages: result.messages };
      detailWarning = result.warning || '';
      state = await call('mwAgentSessions', filterArgs());
      draw();
      const pane = body.querySelector('.mw-agent-session-detail-pane');
      if (pane) scrollToBottom(pane);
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
    selectedId = visible[0]?.id ?? null;
    app.agentSession = selectedId;
  }

  function openSession(id) {
    if (openingDetail.has(id)) return openingDetail.get(id);
    const task = (async () => {
      loadingDetail = true;
      detailWarning = '';
      try {
        const result = await call('mwAgentSessionOpen', { id });
        if (!page.isConnected || selectedId !== id) return;
        detail = { session: result.session, messages: result.messages };
        detailWarning = result.warning || '';
      } catch (error) {
        if (!page.isConnected || selectedId !== id) return;
        detail = { error: error.message };
      } finally {
        if (selectedId === id) loadingDetail = false;
      }
      drawBody();
    })();
    openingDetail.set(id, task);
    return task.finally(() => { if (openingDetail.get(id) === task) openingDetail.delete(id); });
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

  async function disableSync() {
    await run(async () => {
      state = await call('mwAgentSessionsToggle', { enabled: false });
      window.dispatchEvent(new Event('mw-notices-changed'));
      draw();
    });
  }

  async function syncNow() {
    await run(async () => {
      await call('mwAgentSessionsSync');
      window.dispatchEvent(new Event('mw-notices-changed'));
      await loadLocalSessions({ reopenDetail: false });
    });
  }

  async function togglePin(session) {
    await run(async () => {
      await call('mwAgentSessionPin', { id: session.id, pinned: !session.pinned });
      await loadLocalSessions({ reopenDetail: false });
    });
  }

  async function refreshNow() {
    await run(async () => {
      await loadLocalSessions({ reopenDetail: false });
      if (!selectedId) return;
      const target = selectedId;
      detail = await call('mwAgentSession', { id: target });
      if (!page.isConnected || selectedId !== target) return;
      drawBody(true);
    });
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
    sendingFor = sessionId;
    errors.delete(sessionId);
    drawBody(true);
    try {
      const result = await call('mwAgentSessionSend', { id: sessionId, body: text, workdir: app.current?.root });
      drafts.set(sessionId, '');
      try {
        const fresh = await call('mwAgentSessions');
        if (state) state = { ...state, sessions: fresh.sessions };
      } catch {}
      if (page.isConnected && selectedId === sessionId) {
        detail = { session: result.session, messages: result.messages };
        detailWarning = '';
        draw();
        const pane = body.querySelector('.mw-agent-session-detail-pane');
        if (pane) scrollToBottom(pane);
      } else if (page.isConnected) {
        draw();
      }
    } catch (error) {
      errors.set(sessionId, error.message);
      window.dispatchEvent(new Event('mw-notices-changed'));
    } finally {
      sendingFor = null;
      if (page.isConnected) drawBody();
    }
  }

  function renderComposer(session) {
    const box = make('form', '', 'mw-agent-session-composer');
    box.dataset.sessionId = session.id;
    const head = make('div', '', 'mw-agent-session-composer-head');
    head.append(
      make('strong', '与该会话通信'),
      make('span', CHATABLE_TYPES.has(session.agent_type)
        ? `通过本机 ${typeLabel(session.agent_type)} CLI 续接（ID：${session.external_id.slice(0, 10)}…）`
        : `当前支持 Codex 与豆包会话直接通信，${typeLabel(session.agent_type)} 暂不支持 CLI 对话`, 'muted'),
    );
    box.append(head);
    if (!CHATABLE_TYPES.has(session.agent_type)) {
      box.classList.add('is-readonly-type');
      return box;
    }
    const input = make('textarea', '', 'mw-agent-session-input');
    input.rows = 2;
    input.maxLength = 20000;
    input.value = drafts.get(session.id) || '';
    input.placeholder = `直接给这个 ${typeLabel(session.agent_type)} 会话发消息…（Ctrl/⌘ + Enter 发送）`;
    input.setAttribute('aria-label', '与该会话 Agent 通信的消息内容');
    input.addEventListener('input', () => drafts.set(session.id, input.value));
    input.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        sendCurrentMessage();
      }
    });
    const footer = make('div', '', 'mw-agent-session-composer-foot');
    const status = make('span', sendingFor === session.id ? '正在调用本机 CLI 续接会话并等待回复…' : '回复来自真实 CLI 执行，不伪造送达。', 'muted mw-agent-session-send-status');
    const send = btn(sendingFor === session.id ? '发送中…' : '发送', () => {});
    send.type = 'submit';
    send.classList.add('mw-agent-primary', 'mw-agent-session-send');
    send.disabled = Boolean(sendingFor);
    footer.append(status, send);
    box.append(input, footer);
    if (errors.has(session.id)) box.append(make('p', errors.get(session.id), 'mw-agent-session-send-error'));
    box.onsubmit = event => {
      event.preventDefault();
      sendCurrentMessage();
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
    head.append(make('h3', session.title));
    const meta = make('div', '', 'mw-agent-session-chips');
    meta.append(typePill(session.agent_type));
    for (const text of [`${messages.length} 条消息`, '更新 ' + fmtTime(session.updated_at)]) meta.append(make('span', text, 'mw-agent-chip'));
    const detailPin = pinButton(session, togglePin, 'mw-agent-detail-pin');
    if (!session.pinned) detailPin.textContent = '📌 置顶';
    meta.append(detailPin);
    if (session.agent_type === 'doubao') {
      const refreshBtn = btn(refreshingHistory === session.id ? '刷新中…' : '刷新历史', () => refreshHistory(session.id));
      refreshBtn.classList.add('mw-agent-history-refresh');
      refreshBtn.disabled = Boolean(refreshingHistory);
      refreshBtn.title = '从豆包 CLI 重新导出最新对话记录（平时直接读本机缓存，不自动重复拉取）';
      meta.append(refreshBtn);
    }
    head.append(meta);
    if (session.cwd) head.append(make('p', '工作目录：' + session.cwd, 'mw-agent-session-cwd-full'));
    pane.append(head);

    const transcript = make('ol', '', 'mw-agent-transcript');
    for (const message of messages) {
      const item = make('li', '', 'mw-agent-message is-' + message.role);
      const metaLine = make('div', '', 'mw-agent-message-head');
      metaLine.append(make('strong', message.role === 'user' ? '用户' : typeLabel(session.agent_type)));
      if (message.at) metaLine.append(make('time', fmtTime(message.at)));
      item.append(metaLine, renderRichText(message.body, 'mw-agent-message-body'));
      transcript.append(item);
    }
    if (!messages.length) {
      transcript.append(make('li', '该会话暂无文本历史，可直接在下方发送第一条消息。', 'muted mw-agent-session-placeholder'));
    }
    if (sendingFor === session.id) {
      const pendingUser = make('li', '', 'mw-agent-message is-user is-pending');
      pendingUser.append(make('div', '用户 · 发送中', 'mw-agent-message-head'), renderRichText(drafts.get(session.id) || '', 'mw-agent-message-body'));
      const pendingReply = make('li', '对方正在通过本机 CLI 思考与回复，请稍候…', 'mw-agent-message is-assistant is-pending');
      transcript.append(pendingUser, pendingReply);
    }
    pane.append(transcript);
    if (detailWarning) pane.append(make('p', detailWarning, 'mw-agent-session-warn notice'));
    pane.append(renderComposer(session));
    return pane;
  }

  function drawBody(forceBottom = false) {
    const oldList = body.querySelector('.mw-agent-session-list-pane');
    const oldDetail = body.querySelector('.mw-agent-session-detail-pane');
    const oldDetailTop = oldDetail?.scrollTop ?? 0;
    const oldNearBottom = !oldDetail || (oldDetail.scrollHeight - oldDetail.clientHeight - oldDetailTop < 32);
    const scrollTop = oldList?.scrollTop ?? 0;
    body.replaceChildren();
    noteHost.hidden = !state;
    if (!state) return;
    noteHost.classList.toggle('is-warn', state.enabled && !state.directoryExists);
    autoSyncSelect.value = String(state.autoSyncMs ?? 60000);
    const noteParts = [state.enabled ? 'Codex 同步已开启' : 'Codex 同步已关闭', `本地会话表 ${state.totalSessions} 条`];
    if (state.lastAutoSyncAt) noteParts.push('最近更新：' + fmtShort(state.lastAutoSyncAt));
    if (state.enabled && !state.directoryExists) noteParts.push('目录不存在');
    noteParts.push('置顶优先展示', '同步结果见左侧「消息」列表');
    noteHost.textContent = noteParts.join(' · ');

    if (!state.enabled && !state.sessions.length) {
      body.append(onboarding(state, enableSync));
      return;
    }

    const visible = visibleSessions();
    const layout = make('div', '', 'mw-agent-sessions-layout');
    const listPane = make('div', '', 'mw-agent-session-list-pane');
    const listTitle = make('div', '', 'mw-agent-session-pane-head');
    listTitle.append(make('strong', activeType === 'all' ? '全部会话' : typeLabel(activeType) + ' 会话'), make('span', query || pinnedOnly ? `${visible.length} / ${state.totalSessions} 个` : `${visible.length} 个`, 'mw-agent-session-count'));
    listPane.append(listTitle);
    if (visible.length) {
      const list = make('div', '', 'mw-agent-session-list');
      for (const session of visible) list.append(sessionRow(session, session.id === selectedId, selectSession, togglePin));
      listPane.append(list);
    } else {
      const empty = query || pinnedOnly
        ? `没有匹配当前搜索/筛选条件的会话（本地会话表共 ${state.totalSessions} 条）。`
        : activeType !== 'all'
        ? `暂无 ${typeLabel(activeType)} 类型的会话记录。`
        : (state.enabled && !state.directoryExists ? '未找到 Codex 会话目录，请检查目录后重新同步。' : '还没有可展示的会话，点击“立即同步”读取最新记录。');
      listPane.append(make('p', empty, 'muted mw-agent-session-empty'));
    }

    const detailPane = make('div', '', 'mw-agent-session-detail-pane');
    if (selectedId) detailPane.append(sessionDetail(detail));
    else detailPane.append(make('p', '选择一个会话查看对话记录并直接通信。', 'muted mw-agent-session-placeholder'));

    layout.append(listPane, detailPane);
    body.append(layout);
    listPane.scrollTop = scrollTop;
    if (selectedId) {
      if (forceBottom || pinnedDetailId !== selectedId) {
        if (detail || forceBottom) {
          pinnedDetailId = selectedId;
          scrollToBottom(detailPane);
        }
      } else if (oldNearBottom) {
        scrollToBottom(detailPane);
      } else {
        detailPane.scrollTop = oldDetailTop;
      }
    }
  }

  function draw() {
    if (!state) return;
    const actions = [];
    if (state.enabled) {
      actions.push(btn('立即同步', syncNow), btn('关闭同步', disableSync));
    } else if (state.sessions.length) {
      actions.push(btn('启用 Codex 同步', enableSync));
    }
    if (state.sessions.length) actions.push(btn('清空数据', clearData));
    actions.push(btn('刷新', refreshNow));
    const visible = visibleSessions();
    const stats = indexStats([
      ['会话', visible.length],
      ['消息', totalMessages(visible)],
      ['类型', new Set(state.sessions.map(s => s.agent_type || 'codex')).size],
      ['同步', state.enabled ? '已开启' : '未开启', state.enabled ? 'is-ok' : 'is-empty'],
    ]);
    headerHost.replaceChildren(indexHeader({ title: 'Agent 会话', stats, actions }));
    typeTabs.replaceChildren(...typeOptions().map(([key, label]) => {
      const button = btn(label, () => selectType(key));
      button.className = 'mw-agent-type-tab';
      button.dataset.agentType = key;
      button.id = `mwAgentTypeTab-${key}`;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(activeType === key));
      return button;
    }));
    drawBody();
  }

  async function initialLoad() {
    try {
      state = await call('mwAgentSessions', filterArgs());
      if (!page.isConnected) return;
      ensureSelection();
      draw();
      if (selectedId) await openSession(selectedId);
      pollTimer = setInterval(async () => {
        if (!page.isConnected) { clearInterval(pollTimer); return; }
        if (filtering || loadingDetail || sendingFor) return;
        try {
          const fresh = await call('mwAgentSessions', filterArgs());
          if (!page.isConnected || stateSignature(fresh) === stateSignature(state)) return;
          const selectedBefore = state.sessions.find(x => x.id === selectedId);
          state = fresh;
          ensureSelection();
          if (selectedId) {
            const selectedAfter = fresh.sessions.find(x => x.id === selectedId);
            if (selectedId !== selectedBefore?.id || selectedAfter?.message_count !== detail?.session?.message_count || selectedAfter?.updated_at !== detail?.session?.updated_at) {
              try { detail = await call('mwAgentSession', { id: selectedId }); detailWarning = ''; } catch {}
            }
          }
          drawBody();
        } catch {}
      }, 4000);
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
