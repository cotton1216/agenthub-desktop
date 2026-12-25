import { make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { update, refreshButton } from '../space-actions.mjs';
import { openAgents } from '../agents.mjs';
import { indexDocButton, indexPage, indexRow, indexStats } from '../components/index-list.mjs';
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
  const doc = indexDocButton('AGENTS.md', () => openAgents(isRoot ? undefined : path), {
    state,
    title: { missing: '尚未创建 AGENTS.md', empty: 'AGENTS.md 为空文件', invalid: 'AGENTS.md 不可读取' }[state] ?? '',
  });
  if (isRoot) doc.dataset.agentsRoot = 'true';
  if (state !== 'ok') doc.dataset.agentsState = state;
  return doc;
}

export function showIndex() {
  const entries = [
    ...(app.current.root ? [app.current.root] : []),
    ...app.current.directories.filter(path => path !== app.current.root),
  ];
  const nonEmpty = entries.filter(path => app.current.agentFiles?.[path] === 'ok').length;
  const empty = entries.length - nonEmpty;
  const stats = indexStats([['扫描项目', entries.length], ['非空', nonEmpty, 'is-ok'], ['空', empty, 'is-empty']]);
  const actions = [];
  if (app.current.root) actions.push(btn('扫描根目录', () => scanIndex(app.current.root)));
  actions.push(refreshButton());
  const { box, list } = indexPage({ title: 'Agents 列表', stats, actions });

  if (!app.current.root) {
    list.append(make('p', '尚未绑定项目集根目录。', 'content muted'));
    list.append(btn('绑定根目录', () => fields('绑定项目集根目录', [['root', '选择一个本机根目录', 'root']], async data => {
      app.current = await call('mwSetRoot', { id: app.current.id, ...data });
      app.current = await call('mwAutoIndex', { id: app.current.id });
      render();
    })));
  } else {
    list.append(indexRow({
      label: app.current.root,
      action: docButton(app.current.root, true),
      trailing: make('span', '根目录', 'mw-index-tag'),
      root: true,
    }));
  }

  for (const path of app.current.directories) {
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
    list.append(indexRow({ label: path, action: docButton(path), trailing: more }));
  }
  if (app.current.goal) {
    const legacy = make('details');
    legacy.append(make('summary', '查看创建时的历史需求'), make('p', app.current.goal, 'content'));
    list.append(legacy);
  }
  return box;
}
