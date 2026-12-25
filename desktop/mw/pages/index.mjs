import { make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { update, refreshButton } from '../space-actions.mjs';
import { openAgents } from '../agents.mjs';
import { render } from '../router.mjs';

function scanIndex(path) {
  return run(async () => {
    const result = await call('mwScan', { id: app.current.id, path });
    const paths = result.paths.filter(dir => dir !== app.current.root && !app.current.directories.includes(dir)).slice(0, 100);
    const note = result.truncated || result.paths.length > 100
      ? '扫描达到范围上限，可以再指定一级目录。'
      : '仅检查浅层 Git 项目，不写入文件。';
    if (!paths.length) {
      notify('没有发现新的 Git 项目。' + note);
      return;
    }
    fields('确认加入项目索引', [['paths', note, { paths }]], async data => {
      if (!data.paths.length) throw Error('请至少勾选一项。');
      await update('mwIndex', data);
    }, { submitLabel: '加入索引' });
  });
}

function docButton(path, isRoot = false) {
  const state = app.current.agentFiles?.[path] ?? 'missing';
  const doc = btn('AGENTS.md', () => openAgents(isRoot ? undefined : path));
  if (isRoot) doc.dataset.agentsRoot = 'true';
  if (state !== 'ok') {
    doc.classList.add('is-empty');
    doc.dataset.agentsState = state;
    doc.title = { missing: '尚未创建 AGENTS.md', empty: 'AGENTS.md 为空文件', invalid: 'AGENTS.md 不可读取' }[state] ?? '';
  }
  return doc;
}

export function showIndex() {
  const box = make('section');
  const entries = [
    ...(app.current.root ? [app.current.root] : []),
    ...app.current.directories.filter(path => path !== app.current.root),
  ];
  const nonEmpty = entries.filter(path => app.current.agentFiles?.[path] === 'ok').length;
  const empty = entries.length - nonEmpty;
  const stats = make('div', '', 'mw-index-stats');
  const stat = (label, value, cls = '') => {
    const item = make('span', '', cls);
    item.append(document.createTextNode(label + ' '), make('strong', String(value)));
    return item;
  };
  stats.append(stat('扫描项目', entries.length), stat('非空', nonEmpty, 'is-ok'), stat('空', empty, 'is-empty'));

  const title = make('div', '', 'bar mw-agents-head');
  const heading = make('div', '', 'mw-agents-heading');
  heading.append(make('h2', 'Agents 列表'), stats);
  const actions = make('div', '', 'actions');
  if (app.current.root) actions.append(btn('扫描根目录', () => scanIndex(app.current.root)));
  actions.append(btn('＋ 选择本机项目', () => run(async () => {
    const path = await call('chooseWorkspace');
    if (path) await update('mwIndex', { paths: [path] });
  })), refreshButton());
  title.append(heading, actions);
  box.append(title);

  if (!app.current.root) {
    box.append(make('p', '尚未绑定项目集根目录。', 'content muted'));
    box.append(btn('绑定根目录', () => fields('绑定项目集根目录', [['root', '选择一个本机根目录', 'root']], async data => {
      app.current = await call('mwSetRoot', { id: app.current.id, ...data });
      app.current = await call('mwAutoIndex', { id: app.current.id });
      render();
    })));
  } else {
    const row = make('article', '', 'mw-index-row mw-index-root');
    row.append(make('p', app.current.root, 'content'), docButton(app.current.root, true), make('span', '根目录', 'mw-index-tag'));
    box.append(row);
  }

  for (const path of app.current.directories) {
    const row = make('article', '', 'mw-index-row');
    const label = make('p', path, 'content');
    const more = make('details', '', 'mw-index-more');
    const summary = make('summary', '更多');
    summary.setAttribute('aria-label', '更多操作：' + path);
    const buttons = make('div', '', 'mw-index-commands');
    buttons.append(
      btn('扫描此索引目录', () => scanIndex(path)),
      btn('更换路径', () => run(async () => {
        const next = await call('chooseWorkspace');
        if (next) await update('mwIndex', { old: path, paths: [next] });
      })),
      btn('移出索引', () => fields('从索引移除：' + path, [], () => update('mwIndex', { old: path, paths: [] }), { submitLabel: '仅移除索引' })),
    );
    buttons.addEventListener('click', event => {
      if (event.target.closest('button')) more.open = false;
    });
    more.append(summary, buttons);
    row.append(label, docButton(path), more);
    box.append(row);
  }
  if (app.current.goal) {
    const legacy = make('details');
    legacy.append(make('summary', '查看创建时的历史需求'), make('p', app.current.goal, 'content'));
    box.append(legacy);
  }
  return box;
}
