import { make, btn, timestamp } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { isNearBottom, preserveAfterPrepend, scrollToBottom } from '../scroll-position.mjs';

export function createThreadMessages({ getId, getThread, onError }) {
  const history = make('ol', '', 'mw-conversation-history');
  history.setAttribute('aria-label', '消息历史');
  const olderButton = btn('加载更早消息', loadOlder);
  olderButton.hidden = true;

  let payload;
  let older = [];
  let rendered = '';
  let loadingOlder = false;
  let pinnedInitial = false;

  function drawPosts(allPosts) {
    history.replaceChildren(...allPosts.map(post => {
      const item = make('li', '', 'mw-message');
      item.append(make('small', post.sender_label + ' · ' + timestamp(post.at)), make('p', post.body, 'content'));
      for (const mention of post.mentions) {
        const target = make('span', '通知 ' + mention.display_name + ' · ' + (mention.delivered ? 'Agent 已确认收到' : '待收件确认'), 'badge');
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
    if (!allPosts.length) history.append(make('li', '还没有消息。发送后默认通知本线程负责会话；也可用 @ 指定收件人。', 'muted'));
  }

  function render({ pinBottom = false, olderDeltaFrom = null } = {}) {
    const prevTop = history.scrollTop;
    const nearBottom = isNearBottom(history);
    const bySeq = new Map([...older, ...(payload?.posts ?? [])].map(post => [post.seq, post]));
    const allPosts = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
    drawPosts(allPosts);
    if (pinBottom) {
      pinnedInitial = true;
      scrollToBottom(history);
    } else if (olderDeltaFrom !== null) {
      preserveAfterPrepend(history, olderDeltaFrom.height, olderDeltaFrom.top);
    } else if (nearBottom || !pinnedInitial) {
      scrollToBottom(history);
      pinnedInitial = true;
    } else {
      history.scrollTop = prevTop;
    }
  }

  function draw(nextPayload, { initial = false } = {}) {
    payload = nextPayload;
    if (initial) olderButton.hidden = (nextPayload.posts ?? []).length < 50;
    const key = JSON.stringify([older, nextPayload.posts]);
    if (key === rendered) {
      if (initial && !pinnedInitial) render({ pinBottom: true });
      return;
    }
    rendered = key;
    render({ pinBottom: initial });
  }

  async function loadOlder() {
    const before = older.at(-1)?.seq ?? payload?.posts.at(-1)?.seq;
    if (!before || loadingOlder) return;
    loadingOlder = true;
    olderButton.disabled = true;
    try {
      const previous = await call('mwThreadRead', { id: getId(), thread: getThread(), before });
      const anchor = { height: history.scrollHeight, top: history.scrollTop };
      older.push(...previous.posts);
      olderButton.hidden = previous.posts.length < 50;
      rendered = '';
      render({ olderDeltaFrom: anchor });
    } catch (error) {
      onError?.(error.message);
    } finally {
      loadingOlder = false;
      olderButton.disabled = false;
    }
  }

  return { history, olderButton, draw };
}
