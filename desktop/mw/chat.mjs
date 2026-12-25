import { $, make, btn, timestamp } from './dom.mjs';
import { call } from './api.mjs';
import { app, session } from './app-state.mjs';
import { isNearBottom, preserveAfterPrepend, scrollToBottom } from './scroll-position.mjs';

const chat = $('mwChat');
const chatForm = $('mwChatForm');
let thread;

const sessionName = id => id ? session(id)?.name ?? '未知会话' : '我（本机操作者）';

const msgLabel = message => message.phase
  ? '【' + message.phase + '｜' + (app.current.wp.find(w => w.id === message.wp)?.title ?? 'WP') + '】'
  : '';

function chatStatus(text) {
  $('mwChatStatus').hidden = !text;
  $('mwChatStatus').textContent = text;
}

export function messageRow(message, copy = false) {
  const label = sessionName(message.sender) + ' → ' + sessionName(message.recipient) + ' · ' + timestamp(message.at);
  const row = make('li', '', 'mw-message');
  row.append(make('small', label), make('p', msgLabel(message) + message.body, 'content'));
  if (copy) {
    row.append(btn('复制转发', async () => {
      try {
        await call('mwCopyMessage', label + '\n' + msgLabel(message) + message.body);
        chatStatus('已复制。尚未发送给真实会话。');
      } catch (error) {
        chatStatus(error.message);
      }
    }));
  }
  return row;
}

async function loadThread(target, before) {
  const list = $('mwChatHistory');
  const content = list.parentElement;
  const rows = await call('mwMessages', { id: target.id, a: target.a, b: target.b, before });
  if (thread !== target || !chat.open) return;
  if (!before) {
    list.replaceChildren();
    target.latest = rows[0]?.seq ?? 0;
  }
  const anchor = before ? { height: content.scrollHeight, top: content.scrollTop } : null;
  list.prepend(...rows.slice().reverse().map(message => messageRow(message, true)));
  if (!rows.length && !before) list.append(make('li', '暂无消息，可从任一端记录第一条。', 'muted'));
  target.before = rows.at(-1)?.seq;
  $('mwChatOlder').hidden = rows.length < 50;
  if (before && anchor) preserveAfterPrepend(content, anchor.height, anchor.top);
  else if (!before) scrollToBottom(content);
}

export function openChat(a, b) {
  const target = thread = { id: app.current.id, a, b };
  $('mwChatTitle').textContent = sessionName(a) + ' ↔ ' + sessionName(b);
  const select = chatForm.elements.sender;
  select.replaceChildren();
  for (const id of [a, b]) {
    const option = make('option', sessionName(id));
    option.value = id ?? '';
    select.append(option);
  }
  chatForm.elements.body.value = '';
  $('mwChatHistory').replaceChildren();
  $('mwChatOlder').hidden = true;
  chatStatus('');
  chat.showModal();
  loadThread(target).catch(error => chatStatus(error.message));
}

let chatPolling = false;
setInterval(async () => {
  const target = thread;
  if (!chat.open || !target || chatPolling) return;
  chatPolling = true;
  try {
    const rows = await call('mwMessages', { id: target.id, a: target.a, b: target.b });
    if (target === thread && chat.open && rows[0]?.seq > (target.latest ?? 0)) {
      const list = $('mwChatHistory');
      const content = list.parentElement;
      const stick = !target.latest || isNearBottom(content);
      if (!target.latest) list.replaceChildren();
      list.append(...rows.filter(message => message.seq > (target.latest ?? 0)).reverse().map(message => messageRow(message, true)));
      if (stick) scrollToBottom(content);
      if (!target.before) {
        target.before = rows.at(-1)?.seq;
        $('mwChatOlder').hidden = rows.length < 50;
      }
      target.latest = rows[0].seq;
    }
  } catch {
    // 轮询失败时保持当前内容，下一轮再试。
  } finally {
    chatPolling = false;
  }
}, 2000);

$('mwChatClose').onclick = () => chat.close();

$('mwChatOlder').onclick = async () => {
  const button = $('mwChatOlder');
  const target = thread;
  const before = target.before;
  button.disabled = true;
  try {
    if (before) await loadThread(target, before);
  } catch (error) {
    chatStatus(error.message);
  } finally {
    button.disabled = false;
  }
};

chatForm.onsubmit = async event => {
  event.preventDefault();
  const button = chatForm.querySelector('button[type=submit]');
  if (button.disabled) return;
  const target = thread;
  const sender = chatForm.elements.sender.value || null;
  const body = chatForm.elements.body.value;
  button.disabled = true;
  try {
    await call('mwMessage', {
      id: target.id,
      sender,
      recipient: sender === target.a ? target.b : target.a,
      body,
    });
    if (target === thread && chat.open) {
      chatForm.elements.body.value = '';
      chatStatus('已保存；已接入的会话可主动读取。');
      await loadThread(target);
    }
  } catch (error) {
    if (target === thread && chat.open) chatStatus(error.message);
  } finally {
    button.disabled = false;
  }
};

export { chatStatus };