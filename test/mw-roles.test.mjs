import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMw } from '../src/mw.mjs';
import { createDaemon } from '../src/daemon.mjs';

test('总调度、Agent 接入包与三层角色交接', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-roles-')));
  const filename = join(home, 'roles.sqlite');
  const root = mkdirSync(join(home, 'root'), { recursive: true });
  const root2 = mkdirSync(join(home, 'root2'), { recursive: true });
  let db = openMw(filename);
  try {
    const { id } = db.create({ root, name: '三层角色项目' });
    const dispatcher = db.dispatcher({ id, name: '项目总调度', agent: 'Codex' }).sessions.find(s => s.kind === 'dispatcher');
    assert.equal(dispatcher.kind, 'dispatcher');
    assert.throws(() => db.dispatcher({ id, name: '第二总调度', agent: 'Codex' }), /已有总调度/);

    assert.throws(() => db.inviteAgent({ id, agent: '豆包', sessions: [{ kind: 'master', name: '仅管理' }] }), /管理会话和至少 1 个工作会话/);
    assert.throws(() => db.inviteAgent({ id, agent: '豆包', sessions: [
      { kind: 'master', name: '管理一' }, { kind: 'master', name: '管理二' }, { kind: 'worker', name: '工作' },
    ] }), /只能包含 1 个管理会话/);
    assert.throws(() => db.inviteAgent({ id, agent: '豆包', sessions: [
      { kind: 'master', name: '重复名称' }, { kind: 'worker', name: '重复名称' },
    ] }), /不能重复/);

    const bundle = db.inviteAgent({ id, agent: '豆包', sessions: [
      { kind: 'master', name: '豆包管理' },
      { kind: 'worker', name: '豆包实施' },
      { kind: 'worker', name: '豆包复核' },
    ] });
    const joined = db.registerAgent(bundle.code, {});
    assert.equal(joined.agent, '豆包');
    assert.deepEqual(joined.sessions.map(s => [s.kind, s.name]), [
      ['master', '豆包管理'], ['worker', '豆包实施'], ['worker', '豆包复核'],
    ]);
    assert.equal(new Set(joined.sessions.map(s => s.token)).size, 3);
    assert.deepEqual(joined.sessions.map(s => db.pairedSession(s.token)), joined.sessions.map(s => s.id));
    const [doubaoMaster, worker1, worker2] = joined.sessions;
    assert.throws(() => db.registerAgent(bundle.code, {}), /邀请无效/);

    const dispatcherIdentity = db.identity(dispatcher.id);
    assert.deepEqual(dispatcherIdentity.peers.map(s => s.kind).sort(), ['master', 'worker', 'worker']);
    assert.deepEqual(db.identity(worker1.id).peers.map(s => s.kind).sort(), ['dispatcher', 'master']);
    assert.deepEqual(db.identity(doubaoMaster.id).peers.map(s => s.kind).sort(), ['dispatcher', 'worker', 'worker']);

    const space2 = db.create({ root: root2, name: '总调度邀请项目' });
    const dispatcherInvite = db.inviteDispatcher({ id: space2.id, name: '二号总调度', agent: 'WorkBuddy' });
    const second = db.registerAgent(dispatcherInvite.code, {});
    assert.equal(second.agent, 'WorkBuddy');
    assert.equal(second.sessions.length, 1);
    assert.equal(second.sessions[0].kind, 'dispatcher');
    assert.equal(db.identity(second.sessions[0].id).user.kind, 'dispatcher');
    assert.throws(() => db.inviteDispatcher({ id: space2.id, name: '第三总调度', agent: 'Codex' }), /已有总调度/);

    const legacyInvite = db.invite({ id, agent: '旧代理', kind: 'master' });
    const legacy = db.registerAgent(legacyInvite.code, { name: '旧管理会话', kind: 'worker' });
    assert.equal(typeof legacy.token, 'string');
    assert.equal(db.identity(legacy.id).user.kind, 'master');

    let snapshot = db.publish({ id, title: '三层交付', body: '请总调度拆解并协调验收' });
    const requirement = snapshot.requirements[0];
    snapshot = db.delegatePlan({ id, requirement: requirement.id, revision: requirement.revision, planner: dispatcher.id });
    assert.equal(snapshot.requirements.find(row => row.id === requirement.id).planner, dispatcher.id);
    const plan = JSON.stringify({ wbs: [{ title: '交付阶段', wp: [
      { title: '跨层交接 WP', scope: '范围 A', criteria: '标准 A' },
      { title: '总调度验收 WP', scope: '范围 B', criteria: '标准 B' },
    ] }] });
    db.submitPlan(db.identity(dispatcher.id).user, { requirement: requirement.id, revision: snapshot.requirements[0].revision, text: plan });
    snapshot = db.reviewPlan({ id, requirement: requirement.id, revision: db.get(id).requirements.find(row => row.id === requirement.id).revision, accept: true });
    const [handoffWp, approveWp] = snapshot.wp;

    const run = (actor, action, row, extra = {}) => {
      const { revision } = db.get(id).wp.find(item => item.id === row.id);
      return db.move({ id, wp: row.id, revision, actor: actor.id, action, ...extra }).wp.find(item => item.id === row.id);
    };
    const read = row => db.get(id).wp.find(item => item.id === row.id);

    const user = actor => db.identity(actor.id).user;
    assert.throws(() => db.assignFromPlan(user(worker1), { wp: handoffWp.id, revision: handoffWp.revision, target: worker1.id }), /不允许/);
    assert.throws(() => db.assignFromPlan(user(dispatcher), { wp: handoffWp.id, revision: handoffWp.revision, target: worker1.id, manager: worker1.id }), /不允许/);
    assert.equal(db.assignFromPlan(user(dispatcher), { wp: handoffWp.id, revision: handoffWp.revision, target: worker1.id, manager: doubaoMaster.id }), true);
    assert.deepEqual([read(handoffWp).owner, read(handoffWp).manager], [worker1.id, doubaoMaster.id]);

    db.sessionMessage(db.identity(worker1.id), { to: doubaoMaster.id, wp: handoffWp.id, phase: '进展', revision: read(handoffWp).revision, body: '本 Agent 进度' });
    db.sessionMessage(db.identity(doubaoMaster.id), { to: worker1.id, body: '管理会话确认' });
    assert.equal(db.inbox({ id, recipient: doubaoMaster.id })[0].body, '本 Agent 进度');

    assert.equal(run(worker1, 'offer', handoffWp, { target: doubaoMaster.id, note: '交给本 Agent 管理会话' }).target, doubaoMaster.id);
    assert.equal(run(doubaoMaster, 'accept', handoffWp).owner, doubaoMaster.id);
    assert.equal(run(doubaoMaster, 'offer', handoffWp, { target: dispatcher.id, note: '跨 Agent 交接给总调度' }).target, dispatcher.id);
    assert.equal(run(dispatcher, 'accept', handoffWp).owner, dispatcher.id);
    assert.equal(run(dispatcher, 'offer', handoffWp, { target: worker2.id, note: '总调度交给复核会话' }).target, worker2.id);
    assert.equal(run(worker2, 'accept', handoffWp).owner, worker2.id);
    assert.equal(run(worker2, 'submit', handoffWp, { note: '复核交付证据' }).state, 'review');
    assert.throws(() => run(dispatcher, 'approve', handoffWp, { note: '非 WP 负责人' }), /不允许/);
    assert.equal(run(doubaoMaster, 'approve', handoffWp, { note: '本 Agent 管理会话验收通过' }).state, 'done');

    assert.equal(db.assignFromPlan(user(dispatcher), { wp: approveWp.id, revision: approveWp.revision, target: worker1.id }), true);
    assert.equal(read(approveWp).manager, dispatcher.id);
    db.sessionMessage(db.identity(worker1.id), { to: dispatcher.id, wp: approveWp.id, phase: '进展', revision: read(approveWp).revision, body: '向总调度上报' });
    assert.equal(db.inbox({ id, recipient: dispatcher.id })[0].body, '向总调度上报');
    assert.equal(run(worker1, 'submit', approveWp, { note: '提交总调度验收' }).state, 'review');
    assert.throws(() => run(doubaoMaster, 'approve', approveWp, { note: '非负责人' }), /不允许/);
    assert.equal(run(dispatcher, 'approve', approveWp, { note: '总调度验收通过' }).state, 'done');

    db.close();
    db = openMw(filename);
    assert.equal(db.get(id).wp.find(item => item.id === handoffWp.id).state, 'done');
    assert.equal(db.get(id).wp.find(item => item.id === handoffWp.id).manager, doubaoMaster.id);
    assert.equal(db.get(id).sessions.length, 5);
  } finally {
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('本机接口用 Agent 接入包一次注册返回多个独立会话凭据', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-roles-api-')));
  const filename = join(home, 'roles.sqlite');
  const root = mkdirSync(join(home, 'root'), { recursive: true });
  const gateway = openMw(filename);
  const { id } = gateway.create({ root, name: '接口角色项目' });
  const invite = gateway.inviteAgent({ id, agent: '豆包', sessions: [
    { kind: 'master', name: '接口管理' }, { kind: 'worker', name: '接口实施' },
  ] });
  gateway.close();
  const daemon = createDaemon({ filename, credentials: { operator: 'o'.repeat(40), workers: {}, mwSessions: {} } });
  daemon.listen(0, '127.0.0.1');
  await once(daemon, 'listening');
  t.after(async () => {
    const closed = once(daemon, 'close');
    daemon.close();
    await closed;
    rmSync(home, { recursive: true, force: true });
  });
  const base = 'http://127.0.0.1:' + daemon.address().port;
  const register = async body => {
    const response = await fetch(base + '/mw/register', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + invite.code, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const registered = await register({});
  assert.equal(registered.status, 201);
  assert.equal(registered.data.agent, '豆包');
  assert.deepEqual(registered.data.sessions.map(s => [s.kind, s.name]), [['master', '接口管理'], ['worker', '接口实施']]);
  assert.notEqual(registered.data.sessions[0].token, registered.data.sessions[1].token);
  for (const session of registered.data.sessions) {
    const me = await fetch(base + '/mw/me', { headers: { authorization: 'Bearer ' + session.token } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.kind, session.kind);
  }
  assert.equal((await register({})).status, 401);
});

test('旧库会话检查约束、WP 管理列与邀请表可兼容迁移', () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-roles-legacy-')));
  const filename = join(home, 'old.sqlite');
  try {
    const seed = new DatabaseSync(filename);
    seed.exec(`
      CREATE TABLE mw_space(id TEXT PRIMARY KEY,name TEXT NOT NULL,goal TEXT NOT NULL);
      INSERT INTO mw_space VALUES ('old','旧角色项目','原目标');
      CREATE TABLE mw_session(id TEXT PRIMARY KEY,space TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,agent TEXT NOT NULL);
      INSERT INTO mw_session VALUES ('m','old','master','旧管理','Codex');
      INSERT INTO mw_session VALUES ('w','old','worker','旧工作','豆包');
      CREATE TABLE mw_wbs(id TEXT PRIMARY KEY,space TEXT NOT NULL,parent TEXT,title TEXT NOT NULL);
      INSERT INTO mw_wbs VALUES ('b','old',NULL,'旧阶段');
      CREATE TABLE mw_wp(id TEXT PRIMARY KEY,space TEXT NOT NULL,wbs TEXT NOT NULL,title TEXT NOT NULL,scope TEXT NOT NULL,criteria TEXT NOT NULL,state TEXT NOT NULL DEFAULT 'planned',owner TEXT,target TEXT,revision INTEGER NOT NULL DEFAULT 0);
      INSERT INTO mw_wp(id,space,wbs,title,scope,criteria,state,owner,revision) VALUES ('p','old','b','旧 WP','范围','标准','active','w',1);
      CREATE TABLE mw_event(seq INTEGER PRIMARY KEY,wp TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,target TEXT,note TEXT NOT NULL,at INTEGER NOT NULL);
      INSERT INTO mw_event(wp,action,actor,target,note,at) VALUES ('p','assign','m','w','',1);
      CREATE TABLE mw_invite(digest TEXT PRIMARY KEY,space TEXT NOT NULL,kind TEXT NOT NULL,agent TEXT NOT NULL,expires INTEGER NOT NULL);
    `);
    seed.close();
    let db = openMw(filename);
    try {
      assert.equal(db.get('old').wp[0].manager, 'm');
      const snapshot = db.dispatcher({ id: 'old', name: '新总调度', agent: 'WorkBuddy' });
      assert.equal(snapshot.sessions.filter(session => session.kind === 'dispatcher').length, 1);
      assert.equal(snapshot.sessions.length, 3);
      const invite = db.invite({ id: 'old', agent: '旧代理', kind: 'worker' });
      const joined = db.registerAgent(invite.code, { name: '旧邀请工作' });
      assert.equal(db.identity(joined.id).user.kind, 'worker');
      db.close();
      db = openMw(filename);
      assert.equal(db.get('old').sessions.length, 4);
    } finally {
      db.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
