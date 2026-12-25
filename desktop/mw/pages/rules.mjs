import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { app } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { loadSpace, refreshButton } from '../space-actions.mjs';
import { openIndex } from '../agents.mjs';
import { render } from '../router.mjs';

const stateLabel = { empty: '空文件', invalid: '不可读取' };

function bindRoot() {
  fields('绑定项目集根目录', [['root', '选择一个本机根目录', 'root']], async data => {
    app.current = await call('mwSetRoot', { id: app.current.id, ...data });
    app.current = await loadSpace(app.current.id);
    render();
  });
}

function stat(label, value, cls = '') {
  const item = make('span', '', cls);
  item.append(document.createTextNode(label + ' '), make('strong', String(value)));
  return item;
}

export function rulesPage() {
  const box = make('section', '', 'mw-index-page mw-rules-page');
  const files = app.current.indexFiles ?? [];
  const nonEmpty = files.filter(file => file.state === 'ok').length;
  const empty = files.length - nonEmpty;

  const stats = make('div', '', 'mw-index-stats');
  stats.append(stat('索引文档', files.length), stat('非空', nonEmpty, 'is-ok'), stat('空', empty, 'is-empty'));

  const title = make('div', '', 'bar mw-agents-head');
  const heading = make('div', '', 'mw-agents-heading');
  heading.append(make('h2', '规则索引'), stats);
  const actions = make('div', '', 'actions');
  actions.append(refreshButton());
  title.append(heading, actions);

  const list = make('div', '', 'mw-index-list');
  box.append(title, list);

  if (!app.current.root) {
    list.append(make('p', '尚未绑定项目集根目录。', 'content muted'));
    list.append(btn('绑定根目录', bindRoot));
    return box;
  }
  if (!files.length) {
    const hint = app.current.indexDirectory
      ? '根目录 index/ 下没有 Markdown 文件。'
      : '根目录没有 index.md 或 index/ 目录。';
    list.append(make('p', hint, 'content muted'));
    return box;
  }

  for (const file of files) {
    const row = make('article', '', 'mw-index-row mw-rule-row');
    const pathLabel = make('p', file.relative, 'content');
    const tag = make('span', file.state === 'ok' ? 'Markdown' : (stateLabel[file.state] ?? '不可读取'), 'mw-index-tag');
    if (file.state !== 'ok') tag.classList.add('is-empty');
    const open = btn('打开', () => openIndex(file.relative));
    if (file.state === 'invalid') open.disabled = true;
    row.append(pathLabel, tag, open);
    list.append(row);
  }
  return box;
}
