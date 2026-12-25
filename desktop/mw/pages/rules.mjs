import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { indexDocButton, indexPage, indexRow, indexStats } from '../components/index-list.mjs';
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

export function rulesPage() {
  const files = app.current.indexFiles ?? [];
  const nonEmpty = files.filter(file => file.state === 'ok').length;
  const empty = files.length - nonEmpty;
  const stats = indexStats([['索引文档', files.length], ['非空', nonEmpty, 'is-ok'], ['空', empty, 'is-empty']]);
  const { box, list } = indexPage({
    title: '规则索引',
    stats,
    actions: [refreshButton()],
    className: 'mw-rules-page',
  });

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
    const state = file.state === 'ok' ? 'ok' : file.state;
    const tag = make('span', file.state === 'ok' ? 'Markdown' : (stateLabel[file.state] ?? '不可读取'), 'mw-index-tag');
    if (state !== 'ok') tag.classList.add('is-empty');
    const open = indexDocButton('打开', () => openIndex(file.relative), {
      state,
      title: { empty: '文件为空，仍可打开编辑', invalid: '文件不可读取' }[state] ?? '',
    });
    if (state === 'invalid') open.disabled = true;
    list.append(indexRow({ label: file.relative, action: open, trailing: tag, className: 'mw-rule-row' }));
  }
  return box;
}
