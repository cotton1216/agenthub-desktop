import { make, btn, timestamp } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';

export function createThreadMessages(history) {
  function draw({ older, payload }) {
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

  return { draw };
}