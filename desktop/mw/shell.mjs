import { $, make, btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { fields } from './dialog.mjs';
import { loadSpace } from './space-actions.mjs';
import { setRenderer, render } from './router.mjs';
import { leaveAgents } from './agents.mjs';
import { requirements } from './pages/requirements.mjs';
import { graph } from './pages/team.mjs';
import { agentSessionsPage } from './pages/agent-sessions.mjs';
import { board } from './pages/board.mjs';
import { plan } from './pages/plan.mjs';
import { showIndex, setIndexTab } from './pages/index.mjs';
import { worktreesPage } from './pages/worktrees.mjs';
import { noticesPage } from './pages/notices.mjs';
import { closeThreadDialog } from './thread-dialog.mjs';
import { DEFAULT_MENU_ORDER, normalizeMenuOrder } from './menu-order.mjs';

// 侧栏仅展示当前定型的核心菜单；其余页面保留路由能力供内部弹窗、旧链接与测试访问
const PAGES = [
  ['agentSessions', 'Agent 会话', () => agentSessionsPage({ title: 'Agent 会话' })],
  ['worktrees', '工作区看板', () => worktreesPage()],
  ['notices', '消息', noticesPage],
  ['index', 'Agents 列表', () => showIndex()],
];
const ROUTE_PAGES = [
  ...PAGES,
  ['requests', '需求与交付', requirements],
  ['team', 'Agent 团队', () => graph()],
  ['board', '任务看板', board],
  ['plan', 'WBS / WP', plan],
  ['rules', '规则索引', () => showIndex({ tab: 'rules' })],
];
const MENU_ORDER_KEY = 'mw.menuOrder';
if (/Mac/i.test(navigator.platform)) document.documentElement.classList.add('is-macos-titlebar');
const SIDEBAR_KEY = 'mw.sidebarCollapsed';
const HEADER_KEY = 'mw.headerCollapsed';

const MENU_ICONS = {
  requests: ['M9 4h6v3H9z', 'M9 5.5H7a2 2 0 0 0-2 2V19a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7.5a2 2 0 0 0-2-2h-2', 'm9 13 2 2 4-4'],
  team: ['M16 20v-1.5a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4V20', 'M9.5 10.2a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4z', 'M17 11a3 3 0 0 0 0-6', 'M22 20v-1.5a4 4 0 0 0-3-3.8'],
  agentSessions: ['M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4z', 'M8 8h8', 'M8 11.5h5'],
  notices: ['M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9', 'M10 21h4'],
  board: ['M4 5h16a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M9 5v15', 'M15 5v15'],
  plan: ['M3 4h7v4H3z', 'M14 4h7v4h-7z', 'M14 16h7v4h-7z', 'M10 6h4', 'M17.5 8v8'],
  rules: ['M5 4a2 2 0 0 1 2-2h9l3 3v15a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z', 'M14 3v4h4', 'M9 11h6', 'M9 15h6'],
  index: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 12h6', 'M9 16h4'],
  worktrees: ['M4 4h7v6H4z', 'M13 4h7v6h-7z', 'M4 14h7v6H4z', 'M13 14h7v6h-7z'],
};

function menuIcon(key) {
  const span = make('span', '', 'mw-menu-icon');
  span.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const d of MENU_ICONS[key] || MENU_ICONS.index) {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  span.append(svg);
  return span;
}

function loadSidebarCollapsed() {
  try { return localStorage.getItem(SIDEBAR_KEY) === '1'; }
  catch { return false; }
}

function loadHeaderCollapsed() {
  try { return localStorage.getItem(HEADER_KEY) === '1'; }
  catch { return false; }
}

let headerCollapsed = loadHeaderCollapsed();

function applyHeaderCollapsed() {
  document.documentElement.classList.toggle('is-header-collapsed', headerCollapsed);
  document.documentElement.dataset.headerCollapsed = String(headerCollapsed);
  const toggle = $('mwHeaderToggle');
  if (!toggle) return;
  const label = headerCollapsed ? '展开顶栏' : '收起顶栏';
  toggle.setAttribute('aria-expanded', String(!headerCollapsed));
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  const icon = toggle.querySelector('.app-header-toggle-icon');
  if (icon) icon.innerHTML = headerCollapsed ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 10 6 6 6-6"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 6-6 6 6"/></svg>';
}

function setHeaderCollapsed(collapsed) {
  headerCollapsed = Boolean(collapsed);
  try { localStorage.setItem(HEADER_KEY, headerCollapsed ? '1' : '0'); }
  catch {}
  applyHeaderCollapsed();
}

let sidebarCollapsed = loadSidebarCollapsed();

function applySidebarCollapsed() {
  const layout = $('mwLayout');
  if (!layout) return;
  layout.classList.toggle('is-sidebar-collapsed', sidebarCollapsed);
  layout.dataset.sidebarCollapsed = String(sidebarCollapsed);
  const toggle = $('mwSidebarToggle');
  if (!toggle) return;
  const label = sidebarCollapsed ? '展开菜单栏' : '收起菜单栏';
  toggle.setAttribute('aria-expanded', String(!sidebarCollapsed));
  toggle.setAttribute('aria-label', label);
  toggle.title = label;
  const icon = toggle.querySelector('.mw-sidebar-toggle-icon');
  if (icon) icon.innerHTML = sidebarCollapsed ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>' : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 6-6 6 6 6"/></svg>';
}

function setSidebarCollapsed(collapsed) {
  sidebarCollapsed = Boolean(collapsed);
  try { localStorage.setItem(SIDEBAR_KEY, sidebarCollapsed ? '1' : '0'); }
  catch {}
  applySidebarCollapsed();
}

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
    app.page = 'agentSessions';
    await refresh();
  });
}

export function navigateTo(key) {
  const target = key === 'rules' ? 'index' : (ROUTE_PAGES.some(page => page[0] === key) ? key : 'agentSessions');
  if (key === 'rules') setIndexTab('rules');
  else if (key === 'index') setIndexTab('agents');
  leaveAgents(() => {
    app.page = target;
    app.filter = null;
    app.selected = null;
    render();
  });
}

function renderView() {
  const body = $('mwBody');
  const menu = $('mwMenu');
  if (app.page === 'agent' || app.page === 'conversations') app.page = 'agentSessions';
  if (!ROUTE_PAGES.some(page => page[0] === app.page)) app.page = 'agentSessions';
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
      if (key === 'index') setIndexTab('agents');
      app.page = key;
      app.filter = null;
      app.selected = null;
      try { history.replaceState(null, '', '#' + key); } catch {}
      render();
    });
    const item = make('div', '', 'mw-menu-item');
    item.dataset.menuKey = key;
    const button = btn('', openPage);
    button.classList.add('mw-menu-button');
    button.append(menuIcon(key), make('span', label, 'mw-menu-label'));
    button.title = label;
    button.setAttribute('aria-label', label);
    if (key === app.page) button.setAttribute('aria-current', 'true');
    item.append(dragHandle(key, label), button);
    if (key === 'notices' || key === 'agentSessions') {
      const badge = make('span', '', 'mw-menu-unread');
      badge.dataset.menuBadge = key;
      badge.hidden = true;
      item.append(badge);
    }
    menu.append(item);
  }
  body.replaceChildren((ROUTE_PAGES.find(page => page[0] === app.page) || PAGES[0])[2]());
  refreshNoticesBadge();
  refreshAgentSessionsBadge();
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

export async function refreshAgentSessionsBadge() {
  const badge = document.querySelector('[data-menu-badge="agentSessions"]');
  if (!badge) return;
  try {
    const summary = await call('mwAgentSessionUnread');
    if (!badge.isConnected) return;
    const count = Number(summary?.unreadMessages || 0);
    badge.hidden = !(count > 0);
    badge.textContent = count > 99 ? '99+' : String(count || '');
    badge.title = `${Number(summary?.unreadSessions || 0)} 个会话有未读回复`;
  } catch {}
}

if (typeof window !== 'undefined') {
  window.addEventListener('mw-notices-changed', refreshNoticesBadge);
  window.addEventListener('mw-agent-unread-changed', refreshAgentSessionsBadge);
  setInterval(() => { refreshNoticesBadge(); refreshAgentSessionsBadge(); }, 10000);
  let agentBadgePushTimer = null;
  window.agentHub?.onAgentSessionsChanged?.(() => {
    if (agentBadgePushTimer) return;
    agentBadgePushTimer = setTimeout(() => {
      agentBadgePushTimer = null;
      refreshAgentSessionsBadge();
    }, 250);
  });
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
  applyHeaderCollapsed();
  $('mwHeaderToggle')?.addEventListener('click', () => {
    setHeaderCollapsed(!headerCollapsed);
  });
  applySidebarCollapsed();
  $('mwSidebarToggle')?.addEventListener('click', () => {
    setSidebarCollapsed(!sidebarCollapsed);
  });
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
      app.page = 'agentSessions';
      app.chatThread = null;
      app.current = next;
      select.value = next.id;
      render();
    }));
  };
  $('mwNew').onclick = () => leaveAgents(createSpace);
  $('mwThreadDialogClose').onclick = () => closeThreadDialog();
  $('mwThreadDialog').addEventListener('cancel', event => { event.preventDefault(); closeThreadDialog(); });
  window.addEventListener('hashchange', () => {
    const key = location.hash.replace(/^#/, '');
    if (!key || !ROUTE_PAGES.some(page => page[0] === key)) return;
    navigateTo(key);
  });
}