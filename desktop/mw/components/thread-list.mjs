import { make, btn } from '../dom.mjs';
import { call, run } from '../api.mjs';

export function createThreadList({ threadId, activeThread, onOpenProject, onSelect }) {
  const container = make('div', '', 'mw-conversation-list');
  const threads = make('nav');
  threads.setAttribute('aria-label', '项目集会话列表');
  container.append(
    make('h2', '会话'),
    btn('打开项目集讨论', () => run(onOpenProject)),
    threads,
  );

  async function load() {
    try {
      const items = await call('mwThreads', threadId);
      if (!container.isConnected) return;
      threads.replaceChildren(...items.map(item => {
        const label = { project: '项目集', requirement: '需求', wp: 'WP' }[item.kind] + ' · ' + item.title;
        const row = btn(label, () => onSelect(item.id));
        if (item.id === activeThread) row.setAttribute('aria-current', 'true');
        return row;
      }));
      if (!items.length) threads.append(make('p', '暂无讨论。从需求、WP 或项目集打开。', 'muted'));
    } catch (error) {
      if (container.isConnected) threads.replaceChildren(make('p', error.message, 'notice'));
    }
  }

  queueMicrotask(load);
  return { element: container, load };
}
