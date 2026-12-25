import { make, btn, timestamp } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app, session, choices } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { render } from '../router.mjs';
import { openProjectThread } from '../space-actions.mjs';

export function conversations() {
  const id = app.current.id;
  const container = make('section', '', 'mw-conversations');
  const index = make('div', '', 'mw-conversation-list');
  const detail = make('div', '', 'mw-conversation-detail');
  const threads = make('nav');
  threads.setAttribute('aria-label', '项目集会话列表');
  index.append(make('h2', '会话'), btn('打开项目集讨论', () => run(() => openProjectThread('project'))), threads);
  container.append(index, detail);

  const list = async () => {
    try {
      const items = await call('mwThreads', id);
      if (!container.isConnected) return;
      threads.replaceChildren(...items.map(item => {
        const label = { project: '项目集', requirement: '需求', wp: 'WP' }[item.kind] + ' · ' + item.title;
        const row = btn(label, () => {
          app.chatThread = item.id;
          render();
        });
        if (item.id === app.chatThread) row.setAttribute('aria-current', 'true');
        return row;
      }));
      if (!items.length) threads.append(make('p', '暂无讨论。从需求、WP 或项目集打开。', 'muted'));
    } catch (error) {
      if (container.isConnected) threads.replaceChildren(make('p', error.message, 'notice'));
    }
  };
  queueMicrotask(list);

  if (!app.chatThread) {
    detail.append(make('p', '选择一个线程，或打开项目集讨论。', 'muted'));
    return container;
  }

  const key = app.chatThread;
  const draft = app.chatDrafts.get(key) ?? { text: '', mentions: [], request: null };
  app.chatDrafts.set(key, draft);
  const title = make('h2', '会话');
  const members = make('p', '', 'muted');
  const contextLink = make('div', '', 'actions');
  const history = make('ol', '', 'mw-conversation-history');
  history.setAttribute('aria-label', '消息历史');
  const status = make('p', '', 'muted');
  status.setAttribute('role', 'status');
  const composer = make('form', '', 'mw-conversation-form');
  const area = make('textarea');
  area.rows = 3;
  area.maxLength = 3000;
  area.required = true;
  area.value = draft.text;
  area.setAttribute('aria-label', '会话消息');
  area.placeholder = '输入消息；输入 @ 选择具体会话';
  const chips = make('div', '', 'mw-mention-chips');
  const picker = make('div', '', 'mw-mention-picker');
  picker.hidden = true;
  const search = make('input');
  search.placeholder = '搜索 Agent 或会话';
  search.setAttribute('aria-label', '搜索可提及会话');
  const choicesList = make('div', '', 'mw-mention-options');
  picker.append(search, choicesList);
  const send = make('button', '发送消息');
  send.type = 'submit';

  let payload;
  let older = [];
  let sending = false;
  let timer;
  let loading = false;

  const mentionButton = btn('@ 提及会话', () => {
    if (!sending) togglePicker(picker.hidden, true);
  });
  const olderButton = btn('加载更早消息', async () => {
    const before = older.at(-1)?.seq ?? payload?.posts.at(-1)?.seq;
    if (!before) return;
    olderButton.disabled = true;
    try {
      const previous = await call('mwThreadRead', { id, thread: key, before });
      older.push(...previous.posts);
      drawMessages();
      olderButton.hidden = previous.posts.length < 50;
    } catch (error) {
      status.textContent = error.message;
    } finally {
      olderButton.disabled = false;
    }
  });
  olderButton.hidden = true;
  composer.append(chips, area, picker, mentionButton, send);
  detail.append(title, contextLink, members, olderButton, history, status, composer);

  function drawChips() {
    chips.replaceChildren(...draft.mentions.map(id => {
      const person = payload?.members.find(member => member.id === id);
      const label = person ? person.agent + ' / ' + person.name : '已移除的会话';
      const chip = btn('@' + label + ' ×', () => {
        if (sending) return;
        draft.mentions = draft.mentions.filter(mention => mention !== id);
        draft.request = null;
        drawChips();
        drawPicker();
      });
      chip.title = '移除提及';
      return chip;
    }));
  }

  const atTrigger = () => /@[^@\s]{0,80}$/.exec(area.value.slice(0, area.selectionStart));

  function togglePicker(open, focus) {
    picker.hidden = !open;
    if (open) {
      if (focus) search.value = '';
      drawPicker();
      if (focus) search.focus();
    }
  }

  function drawPicker() {
    if (picker.hidden) return;
    const query = search.value.trim().toLowerCase();
    const available = (payload?.members ?? []).filter(member => !draft.mentions.includes(member.id) &&
      (member.agent + ' ' + member.name).toLowerCase().includes(query));
    const groups = new Map();
    for (const member of available) {
      if (!groups.has(member.agent)) groups.set(member.agent, []);
      groups.get(member.agent).push(member);
    }
    choicesList.replaceChildren();
    for (const [agent, sessions] of groups) {
      choicesList.append(make('strong', agent));
      for (const member of sessions) {
        choicesList.append(btn(
          member.name + ' · ' + (member.kind === 'master' ? '管理会话' : '工作会话') +
          ' · ' + (member.paired ? '已自注册' : '未确认接入'),
          () => {
            if (sending) return;
            draft.mentions.push(member.id);
            draft.request = null;
            const match = atTrigger();
            if (match) area.setRangeText('', match.index, area.selectionStart, 'end');
            draft.text = area.value;
            togglePicker(false);
            drawChips();
            area.focus();
          },
        ));
      }
    }
    if (!available.length) choicesList.append(make('p', '没有匹配的线程成员。先用「管理参与会话」添加。', 'muted'));
  }

  area.oninput = () => {
    draft.text = area.value;
    draft.request = null;
    const match = atTrigger();
    if (match) {
      search.value = match[0].slice(1);
      togglePicker(true);
    } else {
      togglePicker(false);
    }
  };
  search.oninput = drawPicker;
  picker.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      togglePicker(false);
      area.focus();
    }
  };
  area.onkeydown = event => {
    if (event.key === 'Escape' && !picker.hidden) {
      event.preventDefault();
      togglePicker(false);
    }
  };

  function drawMessages() {
    const scrolledToEnd = history.scrollHeight - history.scrollTop - history.clientHeight < 32;
    const bySeq = new Map([...older, ...(payload?.posts ?? [])].map(post => [post.seq, post]));
    const allPosts = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    history.replaceChildren(...allPosts.map(post => {
      const item = make('li', '', 'mw-message');
      item.append(make('small', post.sender_label + ' · ' + timestamp(post.at)), make('p', post.body, 'content'));
      for (const mention of post.mentions) {
        const target = make('span', '@' + mention.display_name + ' · ' + (mention.delivered ? 'Agent 已确认收到' : '待收件确认'), 'badge');
        item.append(target);
      }
      if (!post.sender && post.mentions.some(mention => !mention.delivered)) {
        item.append(btn('复制手动转发', () => run(async () => {
          await call('mwCopyMessage', payload.thread.title + '\n' + post.body);
          notify('已复制，尚未获得接收回执。');
        })));
      }
      return item;
    }));
    if (!allPosts.length) history.append(make('li', '还没有消息。可先添加参与会话，再用 @ 指定收件人。', 'muted'));
    if (scrolledToEnd) history.scrollTop = history.scrollHeight;
  }

  async function refreshThread(initial = false) {
    if (loading) return;
    loading = true;
    try {
      const result = await call('mwThreadRead', { id, thread: key });
      if (!container.isConnected) return;
      const previous = payload;
      payload = result;
      if (!previous || previous.thread.revision !== payload.thread.revision || JSON.stringify(previous.members) !== JSON.stringify(payload.members)) {
        title.textContent = payload.thread.title;
        members.textContent = '参与会话：' + (payload.members.map(member => member.name).join('、') || '暂无（仅本机操作者可见）');
        contextLink.replaceChildren(btn('管理参与会话', () => {
          fields('管理线程参与会话', [['members', '选择该线程可访问的会话', {
            items: choices(app.current.sessions),
            selected: payload.members.map(member => member.id),
          }]], async data => {
            await call('mwThreadMembers', { id, thread: key, revision: payload.thread.revision, ...data });
            await refreshThread();
          }, { submitLabel: '保存参与会话' });
        }));
        if (payload.thread.kind !== 'project') {
          contextLink.append(btn('返回关联' + (payload.thread.kind === 'wp' ? ' WP' : '需求'), () => {
            if (payload.thread.kind === 'wp') {
              app.filter = null;
              app.selected = payload.thread.context;
              app.page = 'plan';
            } else {
              app.page = 'requests';
            }
            render();
          }));
        }
        drawChips();
        drawPicker();
      }
      if (initial) olderButton.hidden = payload.posts.length < 50;
      if (!previous || JSON.stringify(previous.posts) !== JSON.stringify(payload.posts)) drawMessages();
    } catch (error) {
      if (container.isConnected) status.textContent = error.message;
    } finally {
      loading = false;
    }
  }

  composer.onsubmit = async event => {
    event.preventDefault();
    if (sending || !payload) return;
    sending = true;
    send.disabled = true;
    area.readOnly = true;
    try {
      draft.request ??= crypto.randomUUID();
      await call('mwThreadSend', { id, thread: key, request: draft.request, body: draft.text, mentions: draft.mentions });
      draft.text = '';
      draft.mentions = [];
      draft.request = null;
      area.value = '';
      drawChips();
      togglePicker(false);
      status.textContent = '已保存到本机；@ 提及由接入会话主动收取，未确认时不会显示送达。';
      await refreshThread();
      list();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      sending = false;
      send.disabled = false;
      area.readOnly = false;
    }
  };

  queueMicrotask(() => {
    if (!container.isConnected) return;
    refreshThread(true);
    timer = setInterval(() => {
      if (!container.isConnected) {
        clearInterval(timer);
        return;
      }
      refreshThread();
    }, 2000);
  });
  return container;
}