import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { app, choices } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { render } from '../router.mjs';
import { openProjectThread, refreshButton } from '../space-actions.mjs';
import { createThreadComposer } from '../components/thread-composer.mjs';
import { createThreadList } from '../components/thread-list.mjs';
import { createThreadMessages } from '../components/thread-messages.mjs';

export function conversations() {
  const id = app.current.id;
  const container = make('section', '', 'mw-conversations');
  const detail = make('div', '', 'mw-conversation-detail');
  const threadList = createThreadList({
    threadId: id,
    activeThread: app.chatThread,
    onOpenProject: () => openProjectThread('project'),
    onSelect: thread => {
      app.chatThread = thread;
      render();
    },
  });
  container.append(threadList.element, detail);
  const loadThreads = threadList.load;

  if (!app.chatThread) {
    detail.append(make('p', '选择一个线程，或打开项目集讨论。', 'muted'));
    return container;
  }

  const key = app.chatThread;
  const draft = app.chatDrafts.get(key) ?? { text: '', mentions: [], request: null };
  app.chatDrafts.set(key, draft);
  const title = make('h2', '会话');
  const titleBar = make('div', '', 'bar');
  titleBar.append(title, refreshButton());
  const members = make('p', '', 'muted');
  const contextLink = make('div', '', 'actions');
  const status = make('p', '', 'muted');
  status.setAttribute('role', 'status');
  const recipientHint = make('p', '', 'muted mw-recipient-hint');
  recipientHint.setAttribute('aria-live', 'polite');

  let payload;
  let loading = false;
  const memberLabel = member => member.agent + ' / ' + member.name;
  function refreshRecipientHint() {
    if (!payload) {
      recipientHint.textContent = '发送后通知：正在读取参与会话…';
      return;
    }
    if (draft.mentions.length) {
      const chosen = draft.mentions.map(id => payload.members.find(member => member.id === id)).filter(Boolean);
      recipientHint.textContent = '发送后通知：' + (chosen.length ? chosen.map(memberLabel).join('、') : '已移除的会话') + '（@ 指定）';
      return;
    }
    const defaults = payload.defaultRecipients ?? [];
    recipientHint.textContent = defaults.length
      ? '发送后通知：' + defaults.map(memberLabel).join('、') + '（默认）'
      : '发送后通知：无（仅保存线程记录；请添加参与会话或用 @ 指定收件人）';
  }

  const messages = createThreadMessages({
    getId: () => id,
    getThread: () => key,
    onError: message => { status.textContent = message; },
  });
  const composer = createThreadComposer({
    draft,
    getMembers: () => payload?.members,
    onSubmit: async () => {
      if (!payload) throw Error('会话尚未加载完成，请稍后再试。');
      draft.request ??= crypto.randomUUID();
      await call('mwThreadSend', { id, thread: key, request: draft.request, body: draft.text, mentions: draft.mentions });
      status.textContent = '已保存并写入通知对象的收件箱；对方客户端主动轮询并确认后才会显示已收到。';
      await refreshThread();
      loadThreads();
    },
    onError: error => { status.textContent = error.message; },
    onDraftChange: refreshRecipientHint,
  });
  const { picker } = composer;

  detail.append(titleBar, contextLink, members, messages.olderButton, messages.history, status, recipientHint, composer.form);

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
        picker.drawChips();
        picker.drawPicker();
      }
      messages.draw(payload, { initial });
      refreshRecipientHint();
    } catch (error) {
      if (container.isConnected) status.textContent = error.message;
    } finally {
      loading = false;
    }
  }

  queueMicrotask(() => {
    if (!container.isConnected) return;
    refreshThread(true);
    const timer = setInterval(() => {
      if (!container.isConnected) {
        clearInterval(timer);
        return;
      }
      refreshThread();
    }, 2000);
  });
  return container;
}
