import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';

test('线程默认参与会话与未 @ 默认投递：项目集总调度、需求负责人与 WP 相关会话', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-thread-defaults-')));
  const db = openMw(join(home, 'test.sqlite'));
  try {
    const root = mkdirSync(join(home, 'project'), { recursive: true });
    const { id } = db.create({ name: '默认通知项目集', root });
    const dispatcher = db.dispatcher({ id, name: '项目总调度', agent: 'Codex' }).sessions.find(s => s.kind === 'dispatcher');
    const master = db.manager({ id, name: '豆包管理', agent: '豆包' }).sessions.find(s => s.kind === 'master');
    const worker = db.worker({ id, name: '豆包执行', agent: '豆包' }).sessions.find(s => s.kind === 'worker');

    const project = db.openThread({ id, kind: 'project' });
    let read = db.threadRead({ id, thread: project.id });
    assert.deepEqual(read.members.map(m => m.id).sort(), [dispatcher.id, master.id].sort(), '项目集讨论默认纳入总调度和管理会话');
    assert.deepEqual(read.defaultRecipients.map(m => m.id), [dispatcher.id], '项目集讨论未 @ 时默认通知总调度');

    const first = db.threadSend({ id, thread: project.id, request: 'project-default', body: '现在有需求吗', mentions: [] });
    assert.deepEqual(db.threadSend({ id, thread: project.id, request: 'project-default', body: '现在有需求吗', mentions: [] }), first);
    const [projectMessage] = db.mailbox(dispatcher, 0);
    assert.equal(projectMessage.body, '现在有需求吗');
    assert.equal(projectMessage.thread_id, project.id);
    assert.deepEqual(db.mailbox(master, 0), [], '未被 @ 的其他管理会话不收到项目集默认消息');

    const published = db.publish({ id, title: '需求默认通知', body: '请确认' });
    const requirement = published.requirements[0];
    db.delegatePlan({ id, requirement: requirement.id, revision: requirement.revision, planner: master.id });
    const requirementThread = db.openThread({ id, kind: 'requirement', context: requirement.id });
    const requirementRead = db.threadRead({ id, thread: requirementThread.id });
    assert.deepEqual(requirementRead.defaultRecipients.map(m => m.id).sort(), [dispatcher.id, master.id].sort(), '需求讨论默认通知总调度与拆解负责人');
    db.threadSend({ id, thread: requirementThread.id, request: 'requirement-default', body: '需求讨论', mentions: [] });
    assert.deepEqual(db.mailbox(dispatcher, 1).map(m => m.body), ['需求讨论']);
    assert.deepEqual(db.mailbox(master, 0).map(m => m.body), ['需求讨论']);

    const plan = JSON.stringify({ wbs: [{ title: '阶段', wp: [{ title: '默认通知 WP', scope: '范围', criteria: '标准' }] }] });
    const beforePlan = db.get(id).requirements.find(row => row.id === requirement.id);
    db.submitPlan(db.identity(master.id).user, { requirement: requirement.id, revision: beforePlan.revision, text: plan });
    const beforeReview = db.get(id).requirements.find(row => row.id === requirement.id);
    const planned = db.reviewPlan({ id, requirement: requirement.id, revision: beforeReview.revision, accept: true });
    const wp = planned.wp[0];
    db.move({ id, wp: wp.id, revision: wp.revision, actor: master.id, action: 'assign', target: worker.id });
    const wpThread = db.openThread({ id, kind: 'wp', context: wp.id });
    const wpRead = db.threadRead({ id, thread: wpThread.id });
    assert.deepEqual(wpRead.members.map(m => m.id).sort(), [dispatcher.id, master.id, worker.id].sort(), 'WP 线程默认纳入总调度、负责人和执行会话');
    assert.deepEqual(wpRead.defaultRecipients.map(m => m.id).sort(), [dispatcher.id, master.id, worker.id].sort(), 'WP 讨论默认通知验收负责人、总调度与当前执行会话');

    // 手动管理成员后不再自动补默认成员；未 @ 且没有默认收件人时拒绝静默发送。
    db.threadMembers({ id, thread: project.id, revision: 0, members: [master.id] });
    read = db.threadRead({ id, thread: project.id });
    assert.deepEqual(read.members.map(m => m.id), [master.id]);
    assert.deepEqual(read.defaultRecipients, []);
    assert.throws(() => db.threadSend({ id, thread: project.id, request: 'no-target', body: '只保存', mentions: [] }), /没有默认通知对象/);
    db.threadSend({ id, thread: project.id, request: 'explicit', body: '指定收件人', mentions: [master.id] });
    assert.ok(db.mailbox(master, 0).some(message => message.body === '指定收件人'));
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});
