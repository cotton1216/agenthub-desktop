import { $, make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app, session, managers, agentKey, sameTeam, pickManager } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { update, refreshButton } from '../space-actions.mjs';
import { render } from '../router.mjs';
import { openChat } from '../chat.mjs';

export function graph() {
  const box = make('section', '', 'mw-topology');
  const head = make('div', '', 'bar');

  const register = kind => {
    const isManager = kind === 'master';
    const name = isManager ? '项目管理' : '工作';
    fields('登记' + name + '会话', [
      ['name', name + '会话名'],
      ['agent', '所在 Agent（与同组会话使用同一名称）'],
    ], data => update(isManager ? 'mwManager' : 'mwWorker', data));
  };

  const controls = make('div', '', 'actions');
  controls.append(btn('邀请 Agent 自注册', () => fields('邀请 Agent 自注册', [
    ['agent', '所属 Agent'],
    ['kind', '限定角色', [['worker', '工作会话'], ['master', '项目管理会话']]],
  ], async data => {
    await call('mwInvite', { id: app.current.id, ...data });
    notify('一次性邀请码已复制，15 分钟有效。仅交给对应 Agent，通过本机 POST /mw/register 完成登记。');
  }, { submitLabel: '生成并复制邀请' })));

  controls.append(
    btn('＋ 登记项目管理会话', () => register('master')),
    btn('＋ 登记 Worker', () => register('worker')),
    refreshButton(),
  );
  head.append(make('h2', 'Agent 团队 · Master / Worker 拓扑'), controls);
  box.append(head);

  if (!app.current.sessions.length) {
    box.append(make('p', '暂未登记会话。可以先整理需求或 WBS，准备实施时再登记会话。', 'muted'));
  }

  const card = member => {
    const count = app.current.wp.filter(w => w.owner === member.id && w.state !== 'done').length;
    const pending = app.current.wp.filter(w => w.target === member.id && w.state === 'handoff').length;
    const button = btn((member.kind === 'master' ? '项目管理 · ' : 'Worker · ') + member.name, () => {
      app.filter = member.id;
      app.selected = null;
      app.page = 'board';
      render();
    });
    button.className = 'mw-session';
    button.setAttribute('aria-pressed', String(app.filter === member.id));
    button.append(make('small', member.agent + ' · ' + count + ' 项在手' + (pending ? ' · ' + pending + ' 项待接手' : '')));

    const node = make('div', '', 'mw-node');
    const actions = make('div', '', 'actions mw-node-actions');
    actions.append(
      btn('与我对话', () => openChat(null, member.id)),
      btn('编辑会话', () => fields('编辑会话', [
        ['name', '会话名'],
        ['agent', '所在 Agent（修改后会移动到对应组）'],
      ], data => update('mwEditSession', { session: member.id, ...data }), { values: member, submitLabel: '保存' })),
    );
    actions.append(btn('复制会话 ID', () => run(async () => {
      await call('mwCopyMessage', member.id);
      notify('已复制会话 ID（不是凭据）。');
    })));

    const teamManagers = managers().filter(manager => sameTeam(member, manager));
    if (member.kind === 'worker' && teamManagers.length) {
      actions.append(btn('与本 Agent 管理者对话', () => {
        if (teamManagers.length === 1) openChat(member.id, teamManagers[0].id);
        else fields('选择管理会话', [['manager', '管理会话', pickManager(teamManagers)]], async data => {
          $('mwDialog').close();
          openChat(member.id, data.manager);
        });
      }));
    }
    if (app.current.paired.includes(member.id)) {
      actions.append(btn('断开 Agent 接入', () => fields('撤销 ' + member.name + ' 的自注册凭据', [], () => update('mwRevokePair', { session: member.id }), { submitLabel: '撤销凭据' })));
    }
    node.append(button, actions);
    return node;
  };

  const teams = new Map();
  for (const member of app.current.sessions) {
    const key = agentKey(member.agent);
    if (!teams.has(key)) teams.set(key, []);
    teams.get(key).push(member);
  }
  for (const members of teams.values()) {
    const team = make('div', '', 'mw-team');
    const leads = members.filter(member => member.kind === 'master');
    const workers = members.filter(member => member.kind === 'worker');
    team.append(make('h3', members[0].agent), make('p', '项目管理会话', 'muted'));
    const primary = make('div', '', 'mw-master');
    primary.append(...leads.map(card));
    if (!leads.length) primary.append(make('p', '本 Agent 尚未登记项目管理会话。', 'muted'));
    team.append(primary, make('p', '↓  分工、协调与进度反馈', 'mw-flow'), make('p', '工作会话', 'muted'));
    const lane = make('div', '', 'mw-workers');
    lane.append(...workers.map(card));
    if (!workers.length) lane.append(make('p', '暂无 Worker，项目管理会话也可执行 WP。', 'muted'));
    team.append(lane);
    box.append(team);
  }

  const handoffs = app.current.wp.filter(w => w.state === 'handoff');
  if (handoffs.length) {
    const links = make('div', '', 'actions mw-handoffs');
    links.append(make('span', '待接手'));
    for (const workPackage of handoffs) {
      links.append(btn(
        session(workPackage.owner).name + ' → ' + session(workPackage.target).name + ' · ' + workPackage.title,
        () => {
          app.filter = null;
          app.selected = workPackage.id;
          app.page = 'plan';
          render();
        },
      ));
    }
    box.append(links);
  }
  return box;
}