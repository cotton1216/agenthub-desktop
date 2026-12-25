import { make, btn } from '../dom.mjs';
import { call, run, notify } from '../api.mjs';
import { app, session, managers, pickManager } from '../app-state.mjs';
import { fields } from '../dialog.mjs';
import { update, openProjectThread, refreshButton } from '../space-actions.mjs';
import { render } from '../router.mjs';

export function requirements() {
  const box = make('section');
  const head = make('div', '', 'bar');
  const actions = make('div', '', 'actions');
  actions.append(btn('＋ 发布需求', () => fields('发布项目集需求', [
    ['title', '需求标题'],
    ['body', '需求、范围及验收目标', 'markdown'],
  ], data => update('mwPublish', data), { submitLabel: '发布' })), refreshButton());
  head.append(make('h2', '需求与交付'), actions);
  box.append(head);
  if (!app.current.requirements.length) {
    box.append(make('p', '先发布需求，再委派管理会话拆解；审核方案后才生成 WBS 与 WP。', 'muted'));
  }

  const states = { published: '待委派拆解', delegated: '待提交拆解', review: '待确认方案', planned: '已生成 WBS / WP' };
  for (const requirement of app.current.requirements) {
    const row = make('article', '', 'mw-demand');
    const title = make('div', '', 'bar');
    title.append(make('h3', requirement.title), make('span', states[requirement.state], 'badge'));
    row.append(title);

    const details = make('details');
    details.append(make('summary', '查看需求正文'), make('p', requirement.body, 'content'));
    row.append(details);
    if (requirement.planner) row.append(make('p', '拆解会话：' + session(requirement.planner)?.name, 'muted'));

    const actions = make('div', '', 'actions');
    const data = { requirement: requirement.id, revision: requirement.revision };
    actions.append(btn('打开需求会话', () => run(() => openProjectThread('requirement', requirement.id))));
    if (['published', 'delegated'].includes(requirement.state)) {
      if (managers().length) {
        actions.append(btn(requirement.planner ? '更换拆解会话' : '委派拆解', () => fields('委派需求拆解', [
          ['planner', '拆解负责会话（总调度 / 管理会话）', pickManager(managers())],
        ], form => update('mwDelegatePlan', { ...form, ...data }))));
      } else {
        actions.append(btn('登记或邀请总调度 / 管理会话', () => {
          app.page = 'agent';
          app.agentTab = 'team';
          render();
        }));
      }
    }
    if (requirement.state === 'delegated') {
      actions.append(
        btn('复制需求拆解指令', () => run(async () => {
          await call('mwCopyBrief', { id: app.current.id, requirements: requirement.title + '\n' + requirement.body });
          notify('已复制拆解指令，未启动外部会话。');
        })),
        btn('人工回填拆解', () => fields('回填拆解方案', [['text', 'WBS / WP JSON', 'long']], form => update('mwManualPlan', { ...data, ...form }))),
      );
    }
    if (requirement.state === 'review') {
      actions.append(
        btn('查看并确认方案', () => run(async () => {
          const result = await call('mwRequirement', { id: app.current.id, requirement: requirement.id });
          fields('确认拆解方案', [['text', 'WBS / WP JSON（只读）', 'readonly']],
            () => update('mwReviewPlan', { ...data, accept: true }), { values: { text: result.plan }, submitLabel: '确认并生成 WBS / WP' });
        })),
        btn('退回重做', () => fields('退回拆解方案', [], () => update('mwReviewPlan', { ...data, accept: false }), { submitLabel: '确认退回' })),
      );
    }
    if (requirement.state === 'planned') {
      actions.append(btn('打开 WBS / WP', () => {
        app.filter = null;
        app.page = 'plan';
        render();
      }));
    }
    row.append(actions);
    box.append(row);
  }
  return box;
}