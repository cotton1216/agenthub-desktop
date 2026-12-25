import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanProjects } from '../src/project-index.mjs';
import { openMw } from '../src/mw.mjs';

test('扫描只产出浅层仓库候选；索引可加入外部目录、换路径和移除',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hub-index-')));
  const root=join(home,'workspace'),external=join(home,'external');
  mkdirSync(root);mkdirSync(external);
  const projects=['web','services/api','services/deep/too-deep','node_modules/ignored','.hidden'];
  for(const project of projects)mkdirSync(join(root,project,'.git'),{recursive:true});
  mkdirSync(join(root,'worktree'));
  writeFileSync(join(root,'worktree','.git'),'gitdir: sample');
  mkdirSync(join(external,'.git'));
  symlinkSync(external,join(root,'outside'));
  const db=openMw(join(home,'db.sqlite'));
  try{
    const results=scanProjects(root);
    assert.deepEqual(new Set(results.paths),new Set(['web','services/api','worktree'].map(name=>join(root,name))));
    assert.equal(results.truncated,false);
    assert.throws(()=>scanProjects(join(root,'outside')),/链接/);
    const {id}=db.create({name:'项目索引',root});
    assert.deepEqual(db.get(id).directories,[]);
    db.index({id,paths:[join(root,'web')]});
    db.index({id,old:join(root,'web'),paths:[external]});
    assert.deepEqual(db.get(id).directories,[external]);
    db.index({id,old:external,paths:[]});
    assert.deepEqual(db.get(id).directories,[]);
    assert.equal(scanProjects(external).paths[0],external);
  }finally{db.close();rmSync(home,{recursive:true,force:true});}
});

test('自动扫描根目录并排除根目录重复项',()=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'hub-auto-index-')));
  const root=join(home,'workspace');
  mkdirSync(join(root,'.git'),{recursive:true});
  mkdirSync(join(root,'apps','api','.git'),{recursive:true});
  mkdirSync(join(root,'web','.git'),{recursive:true});
  const db=openMw(join(home,'db.sqlite'));
  try{
    const {id}=db.create({name:'自动扫描',root});
    const found=db.autoIndex(id);
    assert.deepEqual(new Set(found.directories), new Set([join(root,'apps','api'), join(root,'web')]));
    assert.equal(found.directories.includes(root), false);
    writeFileSync(join(root,'AGENTS.md'),'# 根规则\n');
    writeFileSync(join(root,'web','AGENTS.md'),'');
    const states=db.autoIndex(id).agentFiles;
    assert.equal(states[root],'ok');
    assert.equal(states[join(root,'web')],'empty');
    assert.equal(states[join(root,'apps','api')],'missing');
    assert.equal(db.index({id,paths:[root]}).directories.includes(root), false);
    assert.deepEqual(db.autoIndex(id).directories, found.directories);
    db.index({id,old:join(root,'web'),paths:[]});
    assert.deepEqual(db.autoIndex(id).directories, [join(root,'apps','api')]);
    assert.deepEqual(new Set(db.index({id,paths:[join(root,'web')]}).directories), new Set([join(root,'apps','api'), join(root,'web')]));
  }finally{db.close();rmSync(home,{recursive:true,force:true});}
});
