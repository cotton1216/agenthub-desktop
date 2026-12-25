import { $, make, btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { fields } from './dialog.mjs';
import { loadSpace } from './space-actions.mjs';
import { setRenderer, render } from './router.mjs';
import { leaveAgents, indexTree } from './agents.mjs';
import { requirements } from './pages/requirements.mjs';
import { conversations } from './pages/conversations.mjs';
import { board } from './pages/board.mjs';
import { plan } from './pages/plan.mjs';
import { graph } from './pages/team.mjs';
import { showIndex } from './pages/index.mjs';

const PAGES = [
  ['requests', '需求与交付', requirements],
  ['conversations', '会话', conversations],
  ['board', '任务看板', board],
  ['plan', 'WBS / WP', plan],
  ['team', 'Agent 团队', graph],
  ['index', 'Agents 列表', showIndex],
];

export async function refresh() {
  const spaces = await call('mwList');
  const select = $('mwSpaces');
  select.replaceChildren(...spaces.map(space => {
    const option = make('option', space.name);
    option.value = space.id;
    return option;
  }));
  select.hidden = !spaces.length;
  select.labels[0].hidden = !spaces.length;
  if (app.current) select.value = app.current.id;
  render();
}

function createSpace() {
  fields('新建项目集空间', [
    ['name', '项目集名称'],
    ['root', '项目集根目录（本机必选）', 'root'],
  ], async data => {
    app.current = await call('mwCreate', data);
    app.current = await loadSpace(app.current.id);
    app.filter = null;
    app.selected = null;
    app.chatThread = null;
    app.page = 'requests';
    await refresh();
  });
}

function renderView() {
  const body = $('mwBody');
  const menu = $('mwMenu');
  menu.replaceChildren();
  if (!app.current) {
    body.replaceChildren(
      make('h1', '项目集空间'),
      make('p', '选择本机目录创建项目集，然后发布需求。'),
      btn('新建项目集空间', createSpace),
    );
    return;
  }
  for (const [key, label] of PAGES) {
    const button = btn(label, () => leaveAgents(() => {
      app.page = key;
      app.filter = null;
      app.selected = null;
      render();
    }));
    if (key === app.page) button.setAttribute('aria-current', 'true');
    menu.append(button);
    if (key === 'index') {
      const submenu = make('div', '', 'mw-agents-submenu');
      submenu.id = 'mwAgentsSubmenu';
      menu.append(submenu);
    }
  }
  indexTree();
  const head = make('div', '', 'bar');
  head.append(
    make('h1', app.current.name),
    btn('刷新', () => run(async () => {
      app.current = await loadSpace(app.current.id);
      render();
    })),
  );
  body.replaceChildren(head, PAGES.find(page => page[0] === app.page)[2]());
}

setRenderer(renderView);

export function bindShell() {
  $('mwSpaces').onchange = () => {
    const select = $('mwSpaces');
    const target = select.value;
    select.value = app.current.id;
    leaveAgents(() => run(async () => {
      const next = await loadSpace(target);
      app.filter = null;
      app.selected = null;
      app.page = 'requests';
      app.chatThread = null;
      app.current = next;
      select.value = next.id;
      render();
    }));
  };
  $('mwNew').onclick = () => leaveAgents(createSpace);
}