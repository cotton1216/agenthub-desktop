import { $, make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app, session, masters, agentKey, sameTeam, pickManager, roleLabel } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { update, refreshButton } from '../space-actions.mjs';
import { render } from '../router.mjs';
import { openChat } from '../chat.mjs';

export function graph() {
  const box = make('section', '', 'mw-topology');
  const head = make('div', '', 'bar');

  const register = kind => {
    const [short, fallback] = {
      dispatcher: ['总调度', '项目总调度'],
      master: ['项目管理', '项目管理'],
      worker: ['Worker', '工作'],
    }[kind];
    const operation = { dispatcher: 'mwDispatcher', master: 'mwManager', worker: 'mwWorker' }[kind];
    fields('登记' + short + '会话', [
      ['name', short + '会话名'],
      ['agent', '所在 Agent（与同组会话使用同一名称）'],
    ], data => update(operation, data), { values: { name: fallback } });
  };

  const resultLabel = (expires, usage) => {
    const expiry = expires
      ? new Date(expires).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
      : '';
    const valid = expiry ? expiry + ' 前有效，仅可使用一次' : '15 分钟内有效，仅可使用一次';
    return '邀请码（' + usage + '；' + valid + '）';
  };

  const showInvite = ({ title, usage, code, expires }, copiedMessage) => {
    fields(title, [
      ['code', resultLabel(expires, usage), 'readonly'],
    ], async () => {
      await call('mwCopyMessage', code);
      notify(copiedMessage);
    }, { values: { code }, submitLabel: '复制并关闭' });
  };

  const inviteDispatcher = () => fields('邀请总调度', [
    ['agent', '所属 Agent'],
    ['name', '总调度会话名称'],
  ], async data => {
    const result = await call('mwInviteDispatcher', { id: app.current.id, ...data });
    notify('总调度一次性邀请码已生成并复制到剪贴板，15 分钟有效。');
    return result;
  }, {
    values: { name: '项目总调度' },
    submitLabel: '生成并复制邀请',
    afterSubmit: result => showInvite({
      title: '总调度邀请已生成',
      usage: '交给总调度会话调用 POST /mw/register 登记',
      ...result,
    }, '总调度一次性邀请码已复制，15 分钟有效。请仅交给对应的本机总调度会话，通过 POST /mw/register 完成登记。'),
  });

  const inviteAgent = () => fields('邀请 Agent 自注册', [
    ['agent', '所属 Agent'],
    ['master', '管理会话名称'],
    ['workers', '工作会话名称（每行一个）', 'long'],
  ], async data => {
    const workers = data.workers.split(/\r?\n/).map(name => name.trim()).filter(Boolean);
    if (!workers.length) throw new Error('至少填写一个工作会话名称');
    const result = await call('mwInviteAgent', {
      id: app.current.id,
      agent: data.agent,
      sessions: [
        { kind: 'master', name: data.master },
        ...workers.map(name => ({ kind: 'worker', name })),
      ],
    });
    notify('Agent 接入包邀请码已生成并复制到剪贴板，15 分钟有效。');
    return result;
  }, {
    values: { master: '项目管理', workers: '工作' },
    submitLabel: '生成并复制邀请',
    afterSubmit: result => showInvite({
      title: 'Agent 接入包邀请已生成',
      usage: '交给 Agent 调用 POST /mw/register，一次创建管理会话与全部工作会话',
      ...result,
    }, 'Agent 接入包邀请码已复制，15 分钟有效。对方一次注册将获得管理会话与各工作会话的独立凭据。'),
  });

  const controls = make('div', '', 'actions');
  controls.append(
    btn('邀请总调度', inviteDispatcher),
    btn('邀请 Agent 自注册', inviteAgent),
    btn('＋ 登记总调度', () => register('dispatcher')),
    btn('＋ 登记项目管理会话', () => register('master')),
    btn('＋ 登记 Worker', () => register('worker')),
    refreshButton(),
  );
  head.append(make('h2', 'Agent 团队'), controls);
  box.append(head, make('p', '项目总调度 → Agent 管理会话 → 工作会话：拆解需求、派发 WP、跨会话交接，并由 WP 负责人验收。', 'muted'));

  if (!app.current.sessions.length) {
    box.append(make('p', '暂未登记会话。可以先邀请或登记项目总调度，再为各 Agent 配置管理会话和工作会话。', 'muted'));
  }

  const card = member => {
    const count = app.current.wp.filter(w => w.owner === member.id && w.state !== 'done').length;
    const pending = app.current.wp.filter(w => w.target === member.id && w.state === 'handoff').length;
    const button = btn(roleLabel(member.kind) + ' · ' + member.name, () => {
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

    const teamManagers = masters().filter(manager => sameTeam(member, manager));
    if (member.kind === 'worker' && teamManagers.length) {
      actions.append(btn('与本 Agent 管理者对话', () => {
        if (teamManagers.length === 1) openChat(member.id, teamManagers[0].id);
        else fields('选择负责会话', [['manager', '管理会话', pickManager(teamManagers)]], async data => {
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

  const dispatchers = app.current.sessions.filter(member => member.kind === 'dispatcher');
  const staff = app.current.sessions.filter(member => member.kind !== 'dispatcher');

  const command = make('section', '', 'mw-command');
  const commandHead = make('div', '', 'mw-team-head');
  commandHead.append(
    make('h3', '项目总调度'),
    make('span', dispatchers.length ? '1 个会话' : '待登记', 'mw-team-count'),
  );
  command.append(
    commandHead,
    make('p', '接收需求、拆解方案并协调各 Agent 管理会话；每个项目集仅保留一个总调度会话。', 'muted'),
  );
  const dispatcherLane = make('div', '', 'mw-dispatcher');
  if (dispatchers.length) dispatcherLane.append(...dispatchers.map(card));
  else dispatcherLane.append(make('p', '尚未登记总调度。可点击「邀请总调度」或将总调度接入本机。', 'muted'));
  command.append(dispatcherLane);
  if (dispatchers.length && staff.length) command.append(make('p', '↓  拆解、派发与验收协调', 'mw-flow'));
  box.append(command);

  const teams = new Map();
  for (const member of staff) {
    const key = agentKey(member.agent);
    if (!teams.has(key)) teams.set(key, []);
    teams.get(key).push(member);
  }
  for (const members of teams.values()) {
    const team = make('div', '', 'mw-team');
    const leads = members.filter(member => member.kind === 'master');
    const workers = members.filter(member => member.kind === 'worker');
    const teamHead = make('div', '', 'mw-team-head');
    teamHead.append(
      make('h3', members[0].agent),
      make('span', leads.length + ' 管理会话 · ' + workers.length + ' 工作会话', 'mw-team-count'),
    );
    team.append(teamHead, make('p', '管理会话', 'muted'));
    const primary = make('div', '', 'mw-master');
    primary.append(...leads.map(card));
    if (!leads.length) primary.append(make('p', '本 Agent 尚未登记项目管理会话。', 'muted'));
    team.append(primary, make('p', '↓  分工、协调与进度反馈', 'mw-flow'), make('p', '工作会话', 'muted'));
    const lane = make('div', '', 'mw-workers');
    lane.append(...workers.map(card));
    if (!workers.length) lane.append(make('p', '暂无工作会话，管理会话也可执行 WP。', 'muted'));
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
