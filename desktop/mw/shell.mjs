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
import { rulesPage } from './pages/rules.mjs';

const PAGES = [
  ['requests', '需求与交付', requirements],
  ['conversations', '会话', conversations],
  ['board', '任务看板', board],
  ['plan', 'WBS / WP', plan],
  ['team', 'Agent 团队', graph],
  ['rules', '规则索引', rulesPage],
  ['index', 'Agents 列表', showIndex],
];
const DEFAULT_MENU_ORDER = PAGES.map(page => page[0]);
const MENU_ORDER_KEY = 'mw.menuOrder';

function loadMenuOrder() {
  try {
    const saved = JSON.parse(localStorage.getItem(MENU_ORDER_KEY) || '[]');
    if (!Array.isArray(saved)) return [...DEFAULT_MENU_ORDER];
    const known = saved.filter((key, index) => DEFAULT_MENU_ORDER.includes(key) && saved.indexOf(key) === index);
    return [...known, ...DEFAULT_MENU_ORDER.filter(key => !known.includes(key))];
  } catch {
    return [...DEFAULT_MENU_ORDER];
  }
}

let menuOrder = loadMenuOrder();

function saveMenuOrder() {
  try { localStorage.setItem(MENU_ORDER_KEY, JSON.stringify(menuOrder)); }
  catch {}
}

function orderedPages() {
  return menuOrder.map(key => PAGES.find(page => page[0] === key)).filter(Boolean);
}

function dragHandle(key, label) {
  const handle = make('span', '⋮⋮', 'mw-menu-drag');
  handle.draggable = true;
  handle.tabIndex = 0;
  handle.setAttribute('role', 'button');
  handle.setAttribute('aria-label', `调整一级菜单顺序：${label}`);
  handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
  handle.title = '拖动或用 ↑/↓ 调整一级菜单顺序';
  handle.dataset.menuDrag = key;
  return handle;
}

let agentsSubmenuOpen = (() => {
  try { return localStorage.getItem('mw.agentsSubmenuOpen') !== '0'; }
  catch { return true; }
})();

function syncAgentsSubmenu() {
  const submenu = $('mwAgentsSubmenu');
  const toggle = document.querySelector('.mw-submenu-toggle');
  if (!submenu || !toggle) return;
  submenu.hidden = !agentsSubmenuOpen;
  const label = agentsSubmenuOpen ? '收起 AGENTS 子菜单' : '展开 AGENTS 子菜单';
  toggle.setAttribute('aria-expanded', String(agentsSubmenuOpen));
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  toggle.textContent = agentsSubmenuOpen ? '▾' : '▸';
}

function toggleAgentsSubmenu() {
  agentsSubmenuOpen = !agentsSubmenuOpen;
  try { localStorage.setItem('mw.agentsSubmenuOpen', agentsSubmenuOpen ? '1' : '0'); }
  catch {}
  syncAgentsSubmenu();
}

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
  const spaceTitle = $('mwSpaceTitle');
  spaceTitle.textContent = app.current?.name ?? '项目集空间';
  spaceTitle.title = app.current?.name ?? '';
  menu.replaceChildren();
  if (!app.current) {
    body.replaceChildren(
      make('h1', '项目集空间'),
      make('p', '选择本机目录创建项目集，然后发布需求。'),
      btn('新建项目集空间', createSpace),
    );
    return;
  }
  for (const [key, label] of orderedPages()) {
    const openPage = () => leaveAgents(() => {
      app.page = key;
      app.filter = null;
      app.selected = null;
      render();
    });
    if (key !== 'index') {
      const item = make('div', '', 'mw-menu-item');
      item.dataset.menuKey = key;
      const button = btn(label, openPage);
      if (key === app.page) button.setAttribute('aria-current', 'true');
      item.append(dragHandle(key, label), button);
      menu.append(item);
      continue;
    }
    const group = make('div', '', 'mw-nav-group');
    group.dataset.menuKey = key;
    const row = make('div', '', 'mw-nav-row');
    const button = btn(label, openPage);
    if (key === app.page) button.setAttribute('aria-current', 'true');
    const toggle = btn('', toggleAgentsSubmenu);
    toggle.className = 'mw-submenu-toggle';
    toggle.setAttribute('aria-controls', 'mwAgentsSubmenu');
    row.append(dragHandle(key, label), button, toggle);
    const submenu = make('div', '', 'mw-agents-submenu');
    submenu.id = 'mwAgentsSubmenu';
    group.append(row, submenu);
    menu.append(group);
  }
  indexTree();
  syncAgentsSubmenu();
  body.replaceChildren(PAGES.find(page => page[0] === app.page)[2]());
}

setRenderer(renderView);

function commitMenuOrder() {
  const menu = $('mwMenu');
  const keys = [...menu.children].map(el => el.dataset.menuKey).filter(Boolean);
  if (!keys.length) return;
  menuOrder = [...keys, ...DEFAULT_MENU_ORDER.filter(key => !keys.includes(key))];
  saveMenuOrder();
}

export function bindShell() {
  const menu = $('mwMenu');
  let dragKey = null;
  menu.addEventListener('dragstart', event => {
    const handle = event.target.closest?.('.mw-menu-drag');
    const item = handle?.closest('[data-menu-key]');
    if (!item) {
      event.preventDefault();
      return;
    }
    dragKey = item.dataset.menuKey;
    item.classList.add('is-dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', dragKey);
    }
  });
  menu.addEventListener('dragover', event => {
    if (!dragKey) return;
    const item = event.target.closest?.('[data-menu-key]');
    if (!item) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    if (item.dataset.menuKey === dragKey) return;
    const dragging = menu.querySelector(`[data-menu-key="${dragKey}"]`);
    if (!dragging) return;
    const rect = item.getBoundingClientRect();
    if (event.clientY > rect.top + rect.height / 2) item.after(dragging);
    else item.before(dragging);
  });
  const finishDrag = () => {
    if (!dragKey) return;
    menu.querySelector('.is-dragging')?.classList.remove('is-dragging');
    commitMenuOrder();
    dragKey = null;
  };
  menu.addEventListener('drop', event => {
    if (!dragKey) return;
    event.preventDefault();
    finishDrag();
  });
  menu.addEventListener('dragend', finishDrag);
  menu.addEventListener('keydown', event => {
    if (!event.target.closest?.('.mw-menu-drag')) return;
    if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const key = event.target.closest('[data-menu-key]')?.dataset.menuKey;
    const index = menuOrder.indexOf(key);
    const next = event.key === 'ArrowUp' ? index - 1 : index + 1;
    if (index < 0 || next < 0 || next >= menuOrder.length) return;
    const order = [...menuOrder];
    [order[index], order[next]] = [order[next], order[index]];
    menuOrder = order;
    saveMenuOrder();
    render();
    $('mwMenu').querySelector(`[data-menu-key="${key}"] .mw-menu-drag`)?.focus();
  });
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