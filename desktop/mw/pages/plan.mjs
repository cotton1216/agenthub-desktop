import { make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app, session, managers, sameTeam, pickManager } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { wpUiActionPlan } from '../../../src/task-state.mjs';
import { update, move, openProjectThread, refreshButton } from '../space-actions.mjs';
import { render } from '../router.mjs';
import { messageRow } from '../chat.mjs';
import { workState, eventNames } from '../constants.mjs';

function taskDetail(workPackage) {
  const box = make('section', '', 'mw-detail');
  box.append(make('h2', workPackage.title + ' · ' + workState[workPackage.state]));
  const from = session(workPackage.owner);
  const to = session(workPackage.target);
  const lead = session(workPackage.manager);
  box.append(
    make('p', '执行归属：' + (from?.name || '未分配') + (to ? ' → ' + to.name + '（待确认）' : '') + ' · WP 负责人：' + (lead?.name ?? '未派发'), 'muted'),
    make('p', '工作范围：' + workPackage.scope, 'content'),
    make('p', '验收标准：' + workPackage.criteria, 'content'),
  );

  const receivers = options.filter(([id]) => id !== workPackage.owner);
  const managerSession = app.current.sessions.find(x => x.kind === 'master' || x.kind === 'dispatcher');
  const uiActions = wpUiActionPlan(workPackage, {
    managerId: lead?.id || workPackage.manager,
    managerCanManage: Boolean(lead && (lead.kind === 'master' || lead.kind === 'dispatcher')),
    ownerId: from?.id,
    targetId: to?.id || workPackage.target,
    firstOfferTargetId: receivers[0]?.[0],
    hasManager: managers().length > 0,
    hasOtherSession: receivers.length > 0,
  });
  const actions = make('div', '', 'actions');
  actions.append(btn('打开 WP 会话', () => run(() => openProjectThread('wp', workPackage.id))));
  const options = app.current.sessions.map(member => [member.id, member.name + ' · ' + member.agent]);
  if (workPackage.state === 'planned' && !managers().length) {
    box.append(make('p', '已可整理 WP；派发前请在拓扑中登记总调度或管理会话。', 'muted'));
  }
  if (uiActions.includes('assign')) {
    actions.append(btn('派发 WP', () => fields('由总调度 / 管理会话派发 WP', [
      ['manager', '派发 / 验收负责人', pickManager(managers())],
      ['target', '执行会话（可选管理会话自己）', options],
    ], data => move(workPackage, data.manager, 'assign', data.target))));
  }
  if (workPackage.state === 'active') {
    const recipients = managers().filter(manager => manager.id === workPackage.manager || sameTeam(manager, from));
    if (from.kind === 'worker' && recipients.length) {
      actions.append(btn('向管理会话上报', () => fields('上报阶段进度 · ' + from.name, [
        ['recipient', '收件管理会话', pickManager(recipients)],
        ['phase', '上报类型', [['进展', '进展'], ['阻塞', '阻塞'], ['里程碑', '里程碑']]],
        ['body', '本轮已完成、下一步、风险或证据', 'long'],
      ], async data => {
        await call('mwMessage', { id: app.current.id, wp: workPackage.id, revision: workPackage.revision, sender: from.id, ...data });
        render();
        notify('上报已保存：对应管理会话可读取。');
      })));
    }
    if (uiActions.includes('offer')) {
      actions.append(btn('交给其他会话', () => fields(from.name + ' 发起交接', [
        ['target', '接手会话', receivers],
        ['note', '已完成 / 待完成 / 风险 / 分支和 SHA 或证据', 'long'],
      ], data => move(workPackage, workPackage.owner, 'offer', data.target, data.note))));
    }
    if (uiActions.includes('submit')) actions.append(btn('登记提交验收', () => fields(from.name + ' 提交验收', [
      ['note', '交付说明及可核对的证据', 'long'],
    ], data => move(workPackage, workPackage.owner, 'submit', null, data.note))));
  }
  if (uiActions.includes('accept')) {
    actions.append(btn('登记接手', () => run(() => move(workPackage, workPackage.target, 'accept'))));
  }
  if (uiActions.includes('return')) {
    actions.append(btn('登记退回', () => fields((to?.name || '目标会话') + ' 退回交接', [['note', '退回原因', 'long']], data => move(workPackage, workPackage.target, 'return', null, data.note))));
  }
  if (uiActions.includes('approve') || uiActions.includes('rework')) {
    for (const [action, label] of [['approve', '登记验收通过'], ['rework', '登记退回整改']]) {
      if (uiActions.includes(action)) actions.append(btn(label, () => fields('记录验收结论 · ' + (lead?.name || '负责人'), [['note', '核对结论与依据', 'long']], data => move(workPackage, workPackage.manager || lead?.id, action, null, data.note))));
    }
  }
  if (['active', 'handoff'].includes(workPackage.state)) {
    actions.append(btn(workPackage.target ? '复制交接卡' : '复制任务卡', () => run(async () => {
      await call('mwCopyTask', { id: app.current.id, wp: workPackage.id, revision: workPackage.revision });
      notify('已复制，请核对内容后发给对应会话。Hub 未自动发送。');
    })));
  }
  if (workPackage.state === 'review' && workPackage.owner === workPackage.manager) {
    box.append(make('p', '这是负责会话自办的 WP；此处仅登记自验，不代表独立验收。', 'muted'));
  }
  box.append(actions);

  const progress = make('ol');
  box.append(make('h2', '阶段进度'), progress);
  call('mwProgress', { id: app.current.id, wp: workPackage.id }).then(rows => {
    progress.replaceChildren(...rows.map(message => messageRow(message)));
    if (!rows.length) progress.append(make('li', '尚无进度上报。', 'muted'));
  }).catch(error => progress.replaceChildren(make('li', error.message)));

  const history = make('ol');
  for (const event of app.current.events.filter(item => item.wp === workPackage.id)) {
    history.append(make('li', session(event.actor)?.name + ' · ' + eventNames[event.action] +
      (event.target ? ' → ' + session(event.target)?.name : '') + ' · ' + new Date(event.at).toLocaleString() + (event.note ? '\n' + event.note : ''), 'content'));
  }
  box.append(make('h2', '流转记录'), history);
  return box;
}

export function plan() {
  const area = make('div', '', 'mw-plan');
  const box = make('section');
  const header = make('div', '', 'bar');
  const scope = make('h2', 'WBS / WP ' + (app.filter ? ' · ' + session(app.filter).name : ''));
  const headerActions = make('div', '', 'actions');
  headerActions.append(btn('全部 WP', () => {
    app.filter = null;
    render();
  }), refreshButton());
  header.append(scope, headerActions);
  box.append(header);

  const controls = make('div', '', 'actions');
  controls.append(
    btn('＋ WBS', () => fields('新建 WBS', [
      ['title', 'WBS 名称'],
      ['parent', '上级 WBS', [['', '顶层'], ...app.current.wbs.map(w => [w.id, w.title])]],
    ], data => update('mwWbs', data))),
    btn('导入 WBS / WP', () => fields('粘贴 Master 提供的 JSON 方案', [['text', 'JSON 方案', 'long']], data => update('mwImport', data))),
    btn('准备本轮拆解', () => fields('准备本轮拆解', [
      ['requirements', '本轮需求、目标与限制', 'long'],
    ], async data => {
      await call('mwCopyBrief', { id: app.current.id, ...data });
      notify('已复制本轮拆解指令，可交给管理会话。不会自动启动会话。');
    }, { submitLabel: '复制拆解指令' })),
  );
  if (app.current.wbs.length) {
    controls.append(btn('＋ WP', () => fields('新建工作包', [
      ['wbs', '所属 WBS', app.current.wbs.map(w => [w.id, w.title])],
      ['title', 'WP 标题'],
      ['scope', '工作范围', 'long'],
      ['criteria', '验收标准', 'long'],
    ], data => update('mwWp', data))));
  }
  box.append(controls);

  const wpNodes = app.current.wp.filter(w => !app.filter || w.owner === app.filter || w.target === app.filter || w.manager === app.filter);
  const seen = new Set();
  function branch(parent) {
    const list = make('ul', '', 'mw-tree');
    for (const wbs of app.current.wbs.filter(w => w.parent === parent)) {
      if (seen.has(wbs.id)) continue;
      seen.add(wbs.id);
      const item = make('li');
      item.append(make('strong', wbs.title));
      for (const workPackage of wpNodes.filter(w => w.wbs === wbs.id)) {
        const button = btn(workPackage.title + ' · ' + workState[workPackage.state], () => {
          app.selected = workPackage.id;
          render();
        });
        button.className = 'mw-wp';
        button.setAttribute('aria-pressed', String(app.selected === workPackage.id));
        item.append(button);
      }
      const sub = branch(wbs.id);
      if (sub.children.length) item.append(sub);
      list.append(item);
    }
    return list;
  }
  if (!app.current.wbs.length) {
    box.append(make('p', '尚无 WBS。可把需求交给 Master 分析，再导入拆解结果。', 'muted'));
  }
  box.append(branch(null));
  area.append(box);

  const active = app.current.wp.find(w => w.id === app.selected);
  if (active) area.append(taskDetail(active));
  else area.append(make('section', '选择一个 WP，查看范围、验收标准、交接和历史。', 'muted'));
  return area;
}