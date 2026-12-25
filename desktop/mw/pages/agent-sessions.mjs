import { make, btn } from '../dom.mjs';
import { call, notify, run } from '../api.mjs';
import { app } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { indexHeader, indexStats } from '../components/index-list.mjs';
import { isNearBottom, scrollToBottom } from '../scroll-position.mjs';
import { renderRichText } from '../components/rich-text.mjs';

const providerLabel = 'Codex';

const fmtTime = at => at ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '—';
const fmtShort = at => at ? new Date(at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }) : '—';
const baseName = path => {
  if (!path) return '未记录工作目录';
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || path;
};
const totalMessages = state => state.sessions.reduce((sum, session) => sum + Number(session.message_count || 0), 0);

function syncNotice(sync) {
  if (!sync) return '';
  const parts = [`已同步 ${sync.synced} 个会话`];
  if (sync.skipped) parts.push(`跳过 ${sync.skipped} 个未变化文件`);
  if (sync.renamed) parts.push(`更新 ${sync.renamed} 个标题`);
  if (sync.tooLarge) parts.push(`${sync.tooLarge} 个文件超过大小上限`);
  if (sync.truncated) parts.push(`仅处理最近 ${sync.handledFiles} / ${sync.totalFiles} 个文件`);
  if (sync.errors?.length) parts.push(`${sync.errors.length} 个文件读取失败`);
  return parts.join('，');
}

function sessionRow(session, active, onSelect) {
  const row = btn('', () => onSelect(session.id));
  row.classList.add('mw-agent-session-row');
  if (active) row.setAttribute('aria-current', 'true');
  const title = make('span', session.title, 'mw-agent-session-title');
  const cwd = make('span', '工作目录：' + baseName(session.cwd), 'mw-agent-session-cwd');
  cwd.title = session.cwd || '';
  const meta = make('span', `${providerLabel} · ${session.message_count} 条 · ${fmtShort(session.updated_at)}`, 'mw-agent-session-time');
  row.append(title, cwd, meta);
  return row;
}

function sessionDetail(detail) {
  const pane = make('div', '', 'mw-agent-session-detail');
  if (!detail) {
    pane.append(make('p', '正在读取会话内容…', 'muted mw-agent-session-placeholder'));
    return pane;
  }
  if (detail.error) {
    pane.append(make('p', detail.error, 'notice'));
    return pane;
  }
  const { session, messages } = detail;
  const head = make('div', '', 'mw-agent-session-detail-head');
  head.append(make('h3', session.title));
  const meta = make('div', '', 'mw-agent-session-chips');
  const chips = [providerLabel, `${messages.length} 条消息`, '更新 ' + fmtTime(session.updated_at)];
  for (const text of chips) meta.append(make('span', text, 'mw-agent-chip'));
  head.append(meta);
  if (session.cwd) head.append(make('p', '工作目录：' + session.cwd, 'mw-agent-session-cwd-full'));
  pane.append(head);

  if (!messages.length) {
    pane.append(make('p', '该会话没有可展示的用户或助手文本消息。', 'muted mw-agent-session-placeholder'));
    return pane;
  }
  const transcript = make('ol', '', 'mw-agent-transcript');
  for (const message of messages) {
    const item = make('li', '', 'mw-agent-message is-' + message.role);
    const metaLine = make('div', '', 'mw-agent-message-head');
    metaLine.append(make('strong', message.role === 'user' ? '用户' : providerLabel));
    if (message.at) metaLine.append(make('time', fmtTime(message.at)));
    const body = renderRichText(message.body, 'mw-agent-message-body');
    item.append(metaLine, body);
    transcript.append(item);
  }
  pane.append(transcript);
  return pane;
}

function onboarding(state, onEnable) {
  const panel = make('div', '', 'mw-agent-sessions-onboarding');
  const card = make('div', '', 'mw-agent-onboarding-card');
  card.append(make('span', 'Codex 本地会话 · 只读', 'mw-agent-onboarding-kicker'));
  card.append(make('h3', '把 Codex 对话同步到本机 Hub'));
  card.append(make('p', '默认关闭，显式开启后才会读取本机 Codex 会话文件；原文件不会被修改。'));
  const list = make('ul', '', 'mw-agent-onboarding-points');
  for (const text of [
    '只同步用户与 Codex 助手文本，跳过系统指令、推理内容和工具调用',
    '常见令牌、密码等敏感片段自动脱敏',
    '数据只保存在本机 Hub 数据库，可随时关闭同步或清空',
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
  let state = null;
  let detail = null;
  let pinnedDetailId = null;
  const page = make('section', '', 'mw-index-page mw-agent-sessions-page');
  const headerHost = make('div');
  const noteHost = make('p', '', 'mw-agent-sessions-note');
  const body = make('div', '', 'mw-agent-sessions-body');
  page.append(headerHost, noteHost, body);
  headerHost.append(indexHeader({
    title,
    stats: indexStats([['会话', 0], ['消息', 0], ['同步', '加载中']]),
    actions: [btn('刷新', () => refreshNow())],
  }));
  noteHost.textContent = '正在读取本机 Codex 会话同步状态…';
  body.append(make('p', '正在加载…', 'muted mw-agent-session-placeholder'));

  function ensureSelection() {
    if (!state) return;
    if (selectedId && state.sessions.some(session => session.id === selectedId)) {
      app.agentSession = selectedId;
      return;
    }
    selectedId = state.sessions[0]?.id ?? null;
    app.agentSession = selectedId;
  }

  async function openSession(id) {
    const target = id;
    try {
      const result = await call('mwAgentSession', { id: target });
      if (!page.isConnected || selectedId !== target) return;
      detail = result;
    } catch (error) {
      if (!page.isConnected || selectedId !== target) return;
      detail = { error: error.message };
    }
    drawBody();
  }

  function selectSession(id) {
    if (selectedId === id && detail) return;
    selectedId = id;
    app.agentSession = id;
    detail = null;
    drawBody();
    openSession(id);
  }

  async function enableSync() {
    await run(async () => {
      const next = await call('mwAgentSessionsToggle', { enabled: true });
      state = next;
      notify(next.sync ? syncNotice(next.sync) : '已开启 Codex 本地会话同步');
      ensureSelection();
      draw();
      if (selectedId) await openSession(selectedId);
    });
  }

  async function disableSync() {
    await run(async () => {
      state = await call('mwAgentSessionsToggle', { enabled: false });
      notify('已关闭 Codex 本地会话同步，已同步记录仍保留');
      draw();
    });
  }

  async function syncNow() {
    await run(async () => {
      const next = await call('mwAgentSessionsSync');
      state = next;
      notify(syncNotice(next.sync));
      ensureSelection();
      draw();
      if (selectedId) await openSession(selectedId);
    });
  }

  async function refreshNow() {
    await run(async () => {
      state = await call('mwAgentSessions');
      ensureSelection();
      detail = null;
      draw();
      if (selectedId) await openSession(selectedId);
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
        notify('已清空已同步的 Agent 会话，并关闭同步');
        draw();
      },
    });
  }

  function drawBody() {
    const oldList = body.querySelector('.mw-agent-session-list-pane');
    const oldDetail = body.querySelector('.mw-agent-session-detail-pane');
    const oldDetailTop = oldDetail?.scrollTop ?? 0;
    const oldDetailNearBottom = isNearBottom(oldDetail);
    const scrollTop = oldList?.scrollTop ?? 0;
    body.replaceChildren();
    noteHost.hidden = !state;
    if (!state) return;
    noteHost.classList.toggle('is-warn', state.enabled && !state.directoryExists);
    const noteParts = [state.enabled ? '同步已开启' : '同步已关闭', '目录：' + state.directory];
    if (state.lastSyncAt) noteParts.push('最近同步：' + fmtTime(state.lastSyncAt));
    if (state.enabled && !state.directoryExists) noteParts.push('目录不存在');
    noteHost.textContent = noteParts.join(' · ');

    if (!state.enabled && !state.sessions.length) {
      body.append(onboarding(state, enableSync));
      return;
    }

    const layout = make('div', '', 'mw-agent-sessions-layout');
    const listPane = make('div', '', 'mw-agent-session-list-pane');
    const listTitle = make('div', '', 'mw-agent-session-pane-head');
    listTitle.append(make('strong', '会话列表'), make('span', `${state.sessions.length} 个`, 'mw-agent-session-count'));
    listPane.append(listTitle);
    if (state.sessions.length) {
      const list = make('div', '', 'mw-agent-session-list');
      for (const session of state.sessions) {
        list.append(sessionRow(session, session.id === selectedId, selectSession));
      }
      listPane.append(list);
    } else {
      const empty = make('p', state.enabled && !state.directoryExists
        ? '未找到 Codex 会话目录，请检查目录后重新同步。'
        : '还没有可展示的 Codex 会话，点击“立即同步”读取最新记录。', 'muted mw-agent-session-empty');
      listPane.append(empty);
    }

    const detailPane = make('div', '', 'mw-agent-session-detail-pane');
    if (selectedId) detailPane.append(sessionDetail(detail));
    else detailPane.append(make('p', '选择一个会话查看只读对话。', 'muted mw-agent-session-placeholder'));

    layout.append(listPane, detailPane);
    body.append(layout);
    listPane.scrollTop = scrollTop;
    if (selectedId) {
      if (pinnedDetailId !== selectedId) {
        if (detail) {
          pinnedDetailId = selectedId;
          scrollToBottom(detailPane);
        }
      } else if (oldDetailNearBottom) {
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
    const stats = indexStats([
      ['会话', state.sessions.length],
      ['消息', totalMessages(state)],
      ['同步', state.enabled ? '已开启' : '未开启', state.enabled ? 'is-ok' : 'is-empty'],
    ]);
    headerHost.replaceChildren(indexHeader({ title: 'Agent 会话', stats, actions }));
    drawBody();
  }

  async function initialLoad() {
    try {
      state = await call('mwAgentSessions');
      if (!page.isConnected) return;
      if (state.enabled) {
        try {
          state = await call('mwAgentSessionsSync');
          if (!page.isConnected) return;
          notify(syncNotice(state.sync));
        } catch (error) {
          notify(error.message);
          state = await call('mwAgentSessions');
          if (!page.isConnected) return;
        }
      }
      ensureSelection();
      draw();
      if (selectedId) await openSession(selectedId);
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