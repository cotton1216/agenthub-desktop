import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMw } from '../src/mw.mjs';
import { agentsState, projectRoot, readAgents, saveAgents } from '../src/project-root.mjs';

test('根规则读写只作用于固定文件，拒绝陈旧草稿、符号链接和超限内容',()=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-root-')));
  try{
    assert.equal(projectRoot(root),root);
    assert.throws(()=>projectRoot('relative'),/有效/);
    assert.equal(agentsState(root),'missing');
    const missing=readAgents(root);
    assert.equal(missing.revision,null);
    const path=join(root,'AGENTS.md');
    const created=saveAgents(root,{revision:null,text:'# 初版\n'});
    assert.equal(agentsState(root),'ok');
    assert.equal(readFileSync(path,'utf8'),'# 初版\n');
    chmodSync(path,0o640);
    saveAgents(root,{revision:created.revision,text:'# 新版\n'});
    assert.equal(statSync(path).mode&0o777,0o640);
    assert.throws(()=>saveAgents(root,{revision:created.revision,text:'过期草稿'}),/外部修改/);
    unlinkSync(path);
    writeFileSync(path,'');
    assert.equal(agentsState(root),'empty');
    unlinkSync(path);
    const other=join(root,'other.md');
    writeFileSync(other,'不可覆盖');
    symlinkSync(other,path);
    assert.equal(agentsState(root),'invalid');
    assert.throws(()=>readAgents(root),/不能是链接/);
    assert.throws(()=>saveAgents(root,{revision:null,text:'不执行'}),/不能是链接/);
    assert.equal(readFileSync(other,'utf8'),'不可覆盖');
    unlinkSync(path);
    writeFileSync(path,Buffer.alloc(256*1024+1));
    assert.throws(()=>readAgents(root),/256 KiB/);
  }finally{rmSync(root,{recursive:true,force:true});}
});

test('旧项目集保留原 ID，无须迁移原目录；可后补绑定唯一根目录',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hub-legacy-root-')));
  const filename=join(home,'old.sqlite');
  try{
    const seed=new DatabaseSync(filename);
    seed.exec(`
      CREATE TABLE mw_space(id TEXT PRIMARY KEY,name TEXT NOT NULL,goal TEXT NOT NULL);
      INSERT INTO mw_space VALUES ('old','历史项目集','原目标');
      CREATE TABLE mw_session(id TEXT PRIMARY KEY, space TEXT NOT NULL,kind TEXT NOT NULL,name TEXT NOT NULL,agent TEXT NOT NULL);
      CREATE UNIQUE INDEX mw_one_master ON mw_session(space) WHERE kind='master';
      INSERT INTO mw_session VALUES ('m','old','master','旧管理者','Codex');
    `);
    seed.close();
    const db=openMw(filename);
    try{
      assert.equal(db.get('old').root,null);
      const added=db.manager({id:'old',name:'新管理者',agent:'codex'});
      assert.deepEqual(added.sessions.map(s=>[s.name,s.agent]),[['旧管理者','Codex'],['新管理者','Codex']]);
      assert.equal(added.sessions[0].id,'m');
      const root=mkdirSync(join(home,'workspace'),{recursive:true});
      const bound=db.root({id:'old',root});
      assert.equal(bound.id,'old');
      assert.equal(bound.root,root);
      assert.throws(()=>db.root({id:'old',root}),/已绑定/);
    }finally{db.close();}
  }finally{rmSync(home,{recursive:true,force:true});}
});
