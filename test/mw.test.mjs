import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';

test('项目集拆解、Master 自办、跨空间隔离与 Worker 接续持久化',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hub-mw-')));
  const filename=join(home,'test.sqlite');
  const root=mkdirSync(join(home,'root'),{recursive:true});
  const other=mkdirSync(join(home,'other'),{recursive:true});
  let db=openMw(filename);
  try {
    const initial=db.create({root,name:'项目集',goal:'交付示例',master:'主会话',agent:'Codex'});
    const {id}=initial;
    const [master]=initial.sessions;
    assert.equal(master.kind,'master');
    assert.equal(db.identity(master.id).project.root,root);
    assert.equal(db.identity(master.id).project.agentsPath,join(root,'AGENTS.md'));
    assert.throws(()=>db.create({root,name:'重复',goal:'目标',master:'主',agent:'Codex'}),/已绑定/);
    assert.throws(()=>db.create({name:'无根',goal:'目标',master:'主',agent:'Codex'}),/根目录/);
    const foreign=db.create({root:other,name:'其他项目集',goal:'独立目标',master:'另一个主会话',agent:'Codex'});
    assert.throws(()=>db.worker({id,name:master.name,agent:'Codex'}),/同名/);
    db.directory(id,'/demo/web');
    db.directory(id,'/demo/api');
    db.directory(id,'/demo/api');
    const w1=db.worker({id,name:'实现',agent:'豆包工作'}).sessions[1];
    const w2=db.worker({id,name:'接续',agent:'WorkBuddy'}).sessions[2];
    const second=db.manager({id,name:'另一位 Codex 管理者',agent:'codex'}).sessions.find(s=>s.name==='另一位 Codex 管理者');
    const doubao=db.manager({id,name:'豆包管理者',agent:'豆包工作'}).sessions.find(s=>s.name==='豆包管理者');
    assert.equal(second.agent,'Codex');
    assert.equal(db.get(id).sessions.filter(s=>s.kind==='master').length,3);
    const wp={title:'实现 WP',scope:'只处理样例',criteria:'结果可复查'};
    const importPlan=wbs=>db.importPlan({id,text:JSON.stringify({wbs})});
    assert.throws(()=>importPlan([{title:'有效节点',wp:[wp]},{title:'无效节点',wp:{}}]),/必须是数组/);
    assert.equal(db.get(id).wbs.length,0);
    assert.equal(db.get(id).wp.length,0);
    const plan=importPlan([{title:'阶段',children:[{title:'开发',wp:[wp,{...wp,title:'Master 自办'}]}]}]);
    assert.equal(plan.wbs[1].parent,plan.wbs[0].id);
    const [task,self]=plan.wp;
    function move(actor,action,extra={},row=task) {
      const {revision}=db.get(id).wp.find(w=>w.id===row.id);
      return db.move({id,wp:row.id,revision,actor:actor.id,action,...extra}).wp.find(w=>w.id===row.id);
    }
    assert.throws(()=>move(w1,'assign',{target:w1.id}),/不允许/);
    assert.throws(()=>move(master,'assign',{target:foreign.sessions[0].id}),/不在当前项目集/);
    assert.equal(move(master,'assign',{target:master.id},self).owner,master.id);
    const assigned=move(master,'assign',{target:w1.id});
    assert.equal(assigned.owner,w1.id);
    assert.equal(assigned.manager,master.id);
    assert.equal(db.identity(master.id).wp.some(w=>w.id===task.id),true);
    db.sessionMessage(db.identity(w1.id),{to:doubao.id,wp:task.id,phase:'进展',revision:1,body:'本组进度'});
    assert.throws(()=>db.sessionMessage(db.identity(w1.id),{to:second.id,wp:task.id,phase:'进展',revision:1,body:'误投'}),/不允许/);
    assert.deepEqual(db.inbox({id,recipient:doubao.id}).map(m=>m.body),['本组进度']);
    db.sessionMessage(db.identity(w1.id),{to:master.id,wp:task.id,phase:'进展',revision:1,body:'第一阶段证据'});
    db.sessionMessage(db.identity(master.id),{to:w1.id,body:'Master 确认'});
    assert.throws(()=>db.sessionMessage(db.identity(foreign.sessions[0].id),{to:w1.id,body:'跨空间'}),/不在当前项目集/);
    assert.throws(()=>move(w1,'offer',{target:w2.id,note:'旧副本',revision:0}),/刷新/);
    const offered=move(w1,'offer',{target:w2.id,note:'已提交样例，下一步补证据'});
    assert.deepEqual([offered.state,offered.owner,offered.target],['handoff',w1.id,w2.id]);
    assert.throws(()=>move(w1,'submit',{note:'抢提'}),/不允许/);
    assert.throws(()=>move(master,'accept'),/不允许/);
    assert.equal(move(w2,'return',{note:'请补环境信息'}).owner,w1.id);
    move(w1,'offer',{target:w2.id,note:'已补环境信息'});
    assert.equal(move(w2,'accept').owner,w2.id);
    assert.throws(()=>move(w1,'submit',{note:'旧人提交'}),/不允许/);
    assert.equal(move(w2,'submit',{note:'交付 B'}).state,'review');
    assert.throws(()=>move(w2,'approve',{note:'自验'}),/不允许/);
    assert.throws(()=>move(second,'approve',{note:'其他管理者代验'}),/不允许/);
    assert.equal(move(master,'approve',{note:'证据通过'}).state,'done');
    db.close();db=openMw(filename);
    const after=db.get(id);
    assert.deepEqual(after.directories,['/demo/web','/demo/api']);
    assert.equal(after.wp.find(w=>w.id===task.id).state,'done');
    assert.deepEqual(after.events.filter(e=>e.wp===task.id).map(e=>e.action),
      ['approve','submit','accept','offer','return','offer','assign']);
    assert.equal(db.get(foreign.id).wp.length,0);
    assert.equal(db.mailbox(db.identity(master.id).user,0)[0].body,'第一阶段证据');
    assert.equal(db.progress({id,wp:task.id})[0].body,'第一阶段证据');
    assert.equal(db.messages({id,a:master.id,b:w1.id})[0].body,'Master 确认');
  } finally {
    db.close();rmSync(home,{recursive:true,force:true});
  }
});
