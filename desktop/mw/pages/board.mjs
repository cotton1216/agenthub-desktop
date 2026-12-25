import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';
import { app, session, managers, choices } from '../app-state.mjs';
import { render } from '../router.mjs';
import { messageRow, openChat } from '../chat.mjs';
import { openProjectThread, refreshButton } from '../space-actions.mjs';
import { workState } from '../constants.mjs';

function inbox() {
  const box = make('details', '', 'mw-inbox');
  box.append(make('summary', '项目管理 · 进度收件箱'));
  const select = make('select');
  select.setAttribute('aria-label', '筛选收件会话');
  for (const [id, name] of [['', '所有管理会话'], ...choices(managers())]) {
    const option = make('option', name);
    option.value = id;
    select.append(option);
  }
  const list = make('ol');
  box.append(select, list);

  const load = async () => {
    if (!box.open) return;
    list.replaceChildren(make('li', '正在读取……', 'muted'));
    try {
      const rows = await call('mwInbox', { id: app.current.id, recipient: select.value || null });
      list.replaceChildren(...rows.map(message => {
        const row = messageRow(message);
        row.append(
          btn('查看 WP', () => {
            app.filter = null;
            app.selected = message.wp;
            app.page = 'plan';
            render();
            document.querySelector('#mwBody').querySelector('.mw-detail')?.scrollIntoView({ block: 'nearest' });
          }),
          btn('打开对话', () => openChat(message.recipient, message.sender)),
        );
        return row;
      }));
      if (!rows.length) list.append(make('li', '暂无 Worker 上报。', 'muted'));
    } catch (error) {
      list.replaceChildren(make('li', error.message));
    }
  };
  box.ontoggle = select.onchange = load;
  return box;
}

export function board() {
  const container = make('section');
  const head = make('div', '', 'bar');
  const select = make('select');
  select.setAttribute('aria-label', '按会话筛选任务');
  for (const [id, name] of [['', '全部会话'], ...choices(app.current.sessions)]) {
    const option = make('option', name);
    option.value = id;
    select.append(option);
  }
  select.value = app.filter ?? '';
  select.onchange = () => {
    app.filter = select.value || null;
    render();
  };
  const actions = make('div', '', 'actions');
  actions.append(select, refreshButton());
  head.append(make('h2', '任务看板'), actions);
  container.append(head);

  const columns = make('div', '', 'mw-board');
  const visible = app.current.wp.filter(w => !app.filter || [w.owner, w.target, w.manager].includes(app.filter));
  for (const [key, label] of Object.entries(workState)) {
    const matches = visible.filter(w => w.state === key);
    const lane = make('div', '', 'mw-board-lane');
    lane.append(make('h3', label + ' · ' + matches.length));
    if (!matches.length) lane.append(make('p', '暂无 WP', 'muted'));
    for (const workPackage of matches) {
      const button = btn(workPackage.title, () => {
        app.selected = workPackage.id;
        app.filter = null;
        app.page = 'plan';
        render();
      });
      button.append(make('small', session(workPackage.owner)?.name ?? '未分配'));
      lane.append(button);
    }
    columns.append(lane);
  }
  container.append(columns, inbox());
  return container;
}
