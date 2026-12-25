import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openMw } from '../../src/mw.mjs';

export async function runRequirementsScenario(ctx) {
  const { home, space, master, w1, w2, masterKey, workerKey, otherKey, run, mwButton, mwFill, mwText, request } = ctx;

  const db = openMw(join(home, 'agenthub.sqlite'));
  let invite;
  try {
    invite = db.invite({ id: space.id, agent: '独立模拟 Agent', kind: 'master' });
  } finally {
    db.close();
  }
  const registered = await request('/mw/register', invite.code, { name: '自注册拆解会话', kind: 'worker' }, 201);
  await request('/mw/register', invite.code, { name: '重复邀请' }, 401);
  assert.equal((await request('/mw/me', registered.token)).user.kind, 'master');
  await mwButton('刷新');
  await mwButton('需求与交付');
  await mwButton('委派拆解');
  await mwFill({ planner: registered.id });
  const { requirements: [req] } = await request('/mw/me', registered.token);
  assert.equal(req.title, '样例需求');
  assert.deepEqual((await request('/mw/me', workerKey)).requirements, []);
  const proposal = {
    requirement: req.id,
    revision: req.revision,
    text: JSON.stringify({ wbs: [{ title: '拆解节点', children: [{ title: '子模块', wp: [{ title: 'Agent 派发样例', scope: '虚构数据', criteria: '输出样例' }] }] }] }),
  };
  await request('/mw/plan', workerKey, proposal, 409);
  await request('/mw/plan', registered.token, proposal, 201);
  await mwButton('刷新');
  await mwButton('查看并确认方案');
  await mwFill({});
  assert.match(await mwText(), /已生成 WBS \/ WP/);
  const { availableWp: [packageToAssign] } = await request('/mw/me', registered.token);
  assert.equal(packageToAssign.title, 'Agent 派发样例');
  const assignment = { wp: packageToAssign.id, revision: packageToAssign.revision, target: w2.id };
  await request('/mw/assign', masterKey, assignment, 409);
  await request('/mw/assign', registered.token, assignment, 201);
  const { wp: workerWp } = await request('/mw/me', otherKey);
  const activeWp = workerWp.find(w => w.id === packageToAssign.id);
  const completion = { wp: activeWp.id, revision: activeWp.revision, action: 'submit', note: '虚构交付证据' };
  await request('/mw/work', workerKey, completion, 409);
  await request('/mw/work', otherKey, completion, 200);
  await mwButton('刷新');
  await mwButton('任务看板');
  assert.match(await mwText(), /Agent 派发样例/);
  await mwButton('Agent 协作');
  await mwButton('Agent 团队');
  await run("[...document.querySelectorAll('.mw-node')].find(e=>e.innerText.includes('自注册拆解会话')).querySelectorAll('button')[4].click()");
  await mwFill({});
  await request('/mw/me', registered.token, null, 401);
  console.log('需求闭环通过：发布、自注册、委派、受控提案、确认、跨 Agent 派发、看板与撤销接入');

  Object.assign(ctx, { registered, requirement: req });
}