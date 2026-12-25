import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';

test('会话的稳定 ID、跨项目集隔离、每位收件人独立确认与成员撤销',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hub-thread-')));
  const filename=join(home,'test.sqlite');
  let db=openMw(filename);
  try {
    const root=mkdirSync(join(home,'project'),{recursive:true});
    const other=mkdirSync(join(home,'other'),{recursive:true});
    const {id}=db.create({name:'项目集',root});
    const cross=db.create({name:'其他项目集',root:other}).id;
    const one=db.manager({id,name:'一号管理',agent:'Codex'}).sessions[0];
    const two=db.worker({id,name:'二号执行',agent:'WorkBuddy'}).sessions.find(s=>s.kind==='worker');
    const outsider=db.worker({id:cross,name:'外部执行',agent:'Codex'}).sessions[0];
    const {id:thread}=db.openThread({id,kind:'project'});
    assert.equal(db.openThread({id,kind:'project'}).id,thread);
    assert.throws(()=>db.threadMembers({id,thread,revision:0,members:[one.id,outsider.id]}),/不在当前项目集/);
    db.threadMembers({id,thread,revision:0,members:[one.id,two.id]});
    const send={id,thread,request:'same-request',body:'范围确认',mentions:[one.id,two.id]};
    assert.throws(()=>db.threadSend({...send,mentions:[outsider.id]}),/线程成员/);
    const first=db.threadSend(send);
    assert.deepEqual(db.threadSend({...send,mentions:[two.id,one.id,one.id]}),first);
    assert.throws(()=>db.threadSend({...send,body:'不一致'}),/用于其他内容/);
    const [firstDelivery]=db.mailbox(one,0);
    const [secondDelivery]=db.mailbox(two,0);
    assert.notEqual(firstDelivery.seq,secondDelivery.seq);
    assert.throws(()=>db.acknowledgeThread(two,firstDelivery.seq),/不在当前项目集/);
    db.acknowledgeThread(one,firstDelivery.seq);
    db.editSession({id,session:one.id,name:'一号改名',agent:'Codex'});
    assert.match(db.threadRead({id,thread}).posts[0].mentions.find(m=>m.target===one.id).display_name,/一号管理/);
    db.threadMembers({id,thread,revision:1,members:[one.id]});
    assert.throws(()=>db.threadRead({id,thread},two),/不在当前项目集/);
    assert.deepEqual(db.mailbox(two,0),[]);
    assert.throws(()=>db.acknowledgeThread(two,secondDelivery.seq),/不在当前项目集/);
    db.close();db=openMw(filename);
    const after=db.threadRead({id,thread});
    assert.equal(after.posts.length,1);
    assert.equal(after.posts[0].mentions.filter(m=>m.delivered).length,1);
    assert.equal(after.members[0].id,one.id);
    assert.throws(()=>db.threadRead({id:cross,thread},outsider),/不在当前项目集/);
  }finally{
    db.close();rmSync(home,{recursive:true,force:true});
  }
});
