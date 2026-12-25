import { $, make, btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { fields } from './dialog.mjs';
import { loadSpace } from './space-actions.mjs';
import { setRenderer, render } from './router.mjs';
import { leaveAgents } from './agents.mjs';
import { requirements } from './pages/requirements.mjs';
import { agentWorkspace } from './pages/agent-workspace.mjs';
import { board } from './pages/board.mjs';
import { plan } from './pages/plan.mjs';
import { showIndex } from './pages/index.mjs';
import { rulesPage } from './pages/rules.mjs';
import { noticesPage } from './pages/notices.mjs';
import { closeThreadDialog } from './thread-dialog.mjs';
import { DEFAULT_MENU_ORDER, AGENT_PAGE_KEYS, normalizeMenuOrder } from './menu-order.mjs';

const PAGES = [
  ['requests', '需求与交付', requirements],
  ['agent', 'Agent 协作', agentWorkspace],
  ['notices', '消息', noticesPage],
  ['board', '任务看板', board],
  ['plan', 'WBS / WP', plan],
  ['rules', '规则索引', rulesPage],
  ['index', 'Agents 列表', showIndex],
];
const MENU_ORDER_KEY = 'mw.menuOrder';

function loadMenuOrder() {
  try {
    return normalizeMenuOrder(JSON.parse(localStorage.getItem(MENU_ORDER_KEY) || '[]'));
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
    app.agentTab = 'team';
    await refresh();
  });
}

function renderView() {
  const body = $('mwBody');
  const menu = $('mwMenu');
  if (AGENT_PAGE_KEYS.includes(app.page)) {
    app.agentTab = app.page;
    app.page = 'agent';
  } else if (app.page === 'conversations') {
    app.agentTab = 'team';
    app.page = 'agent';
  }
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
    const item = make('div', '', 'mw-menu-item');
    item.dataset.menuKey = key;
    const button = btn(label, openPage);
    if (key === app.page) button.setAttribute('aria-current', 'true');
    item.append(dragHandle(key, label), button);
    if (key === 'notices') {
      const badge = make('span', '', 'mw-menu-unread');
      badge.dataset.menuBadge = 'notices';
      badge.hidden = true;
      item.append(badge);
    }
    menu.append(item);
  }
  body.replaceChildren(PAGES.find(page => page[0] === app.page)[2]());
  refreshNoticesBadge();
}

export async function refreshNoticesBadge() {
  const badge = document.querySelector('[data-menu-badge="notices"]');
  if (!badge) return;
  try {
    const summary = await call('mwNoticeSummary');
    if (!badge.isConnected) return;
    badge.hidden = !summary.unread;
    badge.textContent = summary.unread > 99 ? '99+' : String(summary.unread || '');
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('mw-notices-changed', refreshNoticesBadge);
  setInterval(refreshNoticesBadge, 10000);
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
      app.agentTab = 'team';
      app.chatThread = null;
      app.current = next;
      select.value = next.id;
      render();
    }));
  };
  $('mwNew').onclick = () => leaveAgents(createSpace);
  $('mwThreadDialogClose').onclick = () => closeThreadDialog();
  $('mwThreadDialog').addEventListener('cancel', event => { event.preventDefault(); closeThreadDialog(); });
}