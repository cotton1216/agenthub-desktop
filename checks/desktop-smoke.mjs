import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import electron from 'electron';
import { randomBytes } from 'node:crypto';
import { createDaemon } from '../src/daemon.mjs';
import { openMw } from '../src/mw.mjs';

const home = await mkdtemp(join(tmpdir(),'agenthub-desktop-test-'));
const app = spawn(electron,['--remote-debugging-port=0','.'],{
  env:{...process.env,AGENTHUB_HOME:home},stdio:['ignore','ignore','inherit']
});
let ws, daemon;
async function wait(check) {
  for(let i=0;i<(process.argv.includes("--live-doubao") ? 1900 : 100);i++) {
    const value = await check();
    if(value) return value;
    await new Promise(r=>setTimeout(r,70));
  }
  throw Error('等待桌面应用超时');
}
try {
  const port=await wait(async()=> (await readFile(join(home,'desktop-profile','DevToolsActivePort'),'utf8').catch(()=> '')).split('\n')[0]);
  const [tab]=await wait(async()=>{
    const tabs=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    const page=tabs.find(tab=>tab.url.endsWith('/desktop/index.html'));
    return page && [page];
  });
  ws=new WebSocket(tab.webSocketDebuggerUrl);
  await once(ws,'open');
  const pending = new Map();
  let counter=0;
  ws.onmessage=event=>{
    const message=JSON.parse(event.data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const run=async expression=>{
    const id=++counter;
    const result=await new Promise(resolve=>{
      pending.set(id,resolve);
      ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true}}));
    });
    assert.equal(result.error ?? result.result.exceptionDetails,undefined);
    return result.result.result.value;
  };
  const text=()=>run("document.querySelector('#state').textContent");
  const stage=expected=>wait(async()=>await text()===expected).catch(async error=>{throw Error(error.message+'：'+expected+'，实际：'+await text()+'，提示：'+await run("document.querySelector('#notice').textContent"));});
  const input=(selector,text)=>run(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(text)}`);
  const click=selector=>run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const record=async (selector,summary)=>{
    await input('#current [name=summary]',summary);
    await input('#current [name=evidence]','隔离样例 A、B');
    await click(selector);
  };
  assert.equal(await run("typeof window.agentHub.create"),'function');
  assert.equal(await run("typeof window.require"),'undefined');
  const mwButton=label=>run(`[...document.querySelectorAll('#mwLayout button')].find(b=>b.textContent===${JSON.stringify(label)})?.click()`);
  const mwFill=async data=>{
    await wait(()=>run("document.querySelector('#mwDialog').open"));
    for(const [name,value] of Object.entries(data)) await input('#mwForm [name='+name+']',value);
    await click('#mwFooter button');
    await wait(()=>run("!document.querySelector('#mwDialog').open")).catch(async e=>{
      throw Error(e.message+'：'+await run("document.querySelector('#mwForm .notice').textContent"));
    });
  };
  const mwText=()=>run("document.querySelector('#mwBody').innerText");
  assert.equal(await run("document.querySelector('#mwLayout').hidden"),false);
  await wait(()=>run("typeof document.querySelector('#mwNew').onclick==='function'"));
  assert.equal(await run("document.querySelector('header.app-header #mwNew')?.getBoundingClientRect().width>0 && document.querySelector('#mwSpaces').hidden"),true);
  await click('#mwNew');
  const root=await realpath(await mkdir(join(home,'mw-workspace'),{recursive:true}));
  const agentsPath=join(root,'AGENTS.md');
  assert.deepEqual(await run("[...document.querySelectorAll('#mwForm [name]')].map(el=>el.name)"),['name','root']);
  await mwFill({root,name:'M/W 项目集样例'});
  assert.match(await mwText(),/先发布需求/);
  const spaceControl=()=>run("({inHeader:!!document.querySelector('header.app-header #mwSpaces'),visible:!document.querySelector('#mwSpaceSwitch').hidden,selected:document.querySelector('#mwSpaces').selectedOptions[0]?.textContent})");
  assert.deepEqual(await spaceControl(),{inHeader:true,visible:true,selected:'M/W 项目集样例'});
  await click('#openDrill');
  assert.equal((await spaceControl()).visible,false);
  assert.equal(await run("document.querySelector('#mwNew').getBoundingClientRect().width"),0);
  await click('#openMw');
  assert.equal((await spaceControl()).visible,true);
  await mwButton('＋ 发布需求');
  await mwFill({title:'样例需求',body:'整理并核对虚构记录。'});
  assert.match(await mwText(),/待委派拆解/);
  await mwButton('WBS / WP');
  await mwButton('准备本轮拆解');
  await wait(()=>run("document.querySelector('#mwForm [name=requirements]')!==null"));
  await click('#mwClose');
  await mwButton('项目索引');
  assert.match(await mwText(),/本机项目索引/);
  assert.doesNotMatch(await run("document.querySelector('#mwTree').innerText"),/编辑项目索引/);
  const repo=join(root,'web');
  await mkdir(join(repo,'.git'),{recursive:true});
  await mwButton('扫描根目录');
  await mwFill({});
  assert.match(await run("document.querySelector('#mwTree').innerText"),/web/);
  assert.match(await mwText(),/web/);
  const visibleIndexActions=()=>run("[...document.querySelectorAll('.mw-index-row button')].filter(b=>b.checkVisibility({contentVisibilityAuto:true}) && b.getBoundingClientRect().width>0).map(b=>b.textContent)");
  assert.deepEqual(await visibleIndexActions(),['AGENTS.md']);
  await click('.mw-index-more summary');
  assert.deepEqual(await visibleIndexActions(),['AGENTS.md','扫描此索引目录','更换路径','移出索引']);
  await click('.mw-index-more summary');

  await click('#mwTree .mw-tree-root > button');
  await wait(()=>run("!document.querySelector('#agentsPage').hidden"));
  assert.equal(await run("!!document.querySelector('#mwMain #agentsPage') && !document.querySelector('dialog[open]') && !document.querySelector('#mwTree').hidden"),true);
  assert.equal(await run("document.querySelector('#agentsText').mode"),'visual');
  assert.equal(await run(`(()=>{
    const file=document.querySelector('#agentsTitle');
    const mode=document.querySelector('#agentsText .markdown-modes').getBoundingClientRect();
    const title=file.getBoundingClientRect();
    return file.title===${JSON.stringify(agentsPath)} &&
      !document.querySelector('#agentsPage').innerText.includes(file.title) &&
      title.top<mode.bottom && mode.top<title.bottom;
  })()`),true,'路径只在悬停显示，编辑模式与文件标题同排');
  const assertEditorScroll=async selector=>{
    assert.equal(await run(`(()=>{
      const header=document.querySelector('#agentsTitle');
      const controls=document.querySelector('#agentsText .markdown-modes');
      const surface=document.querySelector(${JSON.stringify(selector)});
      const main=document.querySelector('#mwMain');
      const top=header.getBoundingClientRect().top;
      const toolsTop=controls.getBoundingClientRect().top;
      surface.scrollTop=200;
      return surface.scrollTop>0 && main.scrollHeight===main.clientHeight
        && header.getBoundingClientRect().top===top && controls.getBoundingClientRect().top===toolsTop;
    })()`),true,`仅正文应滚动：${selector}`);
  };
  await run("document.querySelector('#agentsText').value='规则段落\\n\\n'.repeat(80)");
  await assertEditorScroll('#agentsText .markdown-visual');
  await run("document.querySelector('#agentsText').value=''");
  await run(`{
    const editor=document.querySelector('#agentsText .ProseMirror');
    editor.focus();document.execCommand('insertText',false,'项目集规则');
  }`);
  await wait(()=>run("document.querySelector('#agentsText').value.includes('项目集规则')"));
  await run("[...document.querySelectorAll('#agentsText button')].find(el=>el.textContent==='一级标题').click()");
  await wait(()=>run("document.querySelector('#agentsText .ProseMirror h1')?.textContent==='项目集规则'"));
  assert.match(await run("document.querySelector('#agentsText').value"),/^# 项目集规则/);
  await click('#agentsText .markdown-modes button:nth-child(2)');
  await input('#agentsText [data-md-source]','# 项目集规则\n\n从对应工作树实施。');
  await run("document.querySelector('[data-md-source]').dispatchEvent(new Event('input'))");
  await click('#agentsText .markdown-modes button:first-child');
  await wait(()=>run("document.querySelector('#agentsText .ProseMirror p')?.textContent==='从对应工作树实施。'"));
  await click('#agentsSave');
  await wait(()=>run("document.querySelector('#agentsStatus').textContent.includes('已保存')"));
  assert.match(await readFile(agentsPath,'utf8'),/对应工作树/);
  await click('#agentsClose');
  await mwButton('查看 / 编辑 AGENTS.md');
  await wait(()=>run("!document.querySelector('#agentsPage').hidden"));
  await writeFile(agentsPath,'# 外部更新');
  await click('#agentsText .markdown-modes button:nth-child(2)');
  await input('#agentsText [data-md-source]','# 本机草稿');
  await run("document.querySelector('#agentsText [data-md-source]').dispatchEvent(new Event('input'))");
  await click('#agentsSave');
  await wait(()=>run("document.querySelector('#agentsStatus').textContent.includes('外部修改')"));
  assert.equal(await readFile(agentsPath,'utf8'),'# 外部更新');
  await mwButton('任务看板');
  assert.equal(await run("!document.querySelector('#agentsPage').hidden"),true);
  await click('#agentsDiscard');
  assert.match(await mwText(),/任务看板/);
  await mwButton('项目索引');
  const advanced='# 高级文档\n\n| 项目 | 说明 |\n| --- | --- |\n| 1 | 样例 |\n\n<!-- 保留 -->'+ '\n\n规则段落'.repeat(80);
  await writeFile(agentsPath,advanced);
  await mwButton('查看 / 编辑 AGENTS.md');
  await wait(()=>run("!document.querySelector('#agentsPage').hidden"));
  assert.equal(await run("document.querySelector('#agentsText').mode"),'source');
  assert.equal(await run("document.querySelector('#agentsText').value"),advanced);
  assert.equal(await run("document.querySelector('#agentsSave').disabled"),true);
  await assertEditorScroll('#agentsText textarea');
  await click('#agentsText .markdown-modes button:last-child');
  await assertEditorScroll('#agentsText .markdown-preview');
  assert.equal(await run("document.querySelector('#agentsText .markdown-preview table td').textContent"),'1');
  assert.equal(await run("document.querySelector('#agentsText').value"),advanced);
  await click('#agentsClose');
  assert.equal(await readFile(agentsPath,'utf8'),advanced);
  console.log('Markdown 编辑器烟测通过：所见即所得、标题格式、源码切换、落盘、兼容降级和外部冲突保护');
  await mwButton('Agent 团队');
  assert.match(await mwText(),/暂未登记会话/);
  for(const [name,agent] of [['实现会话','豆包工作'],['接续会话','WorkBuddy']]) {
    await mwButton('＋ 登记 Worker');
    await mwFill({name,agent});
  }
  for(const [name,agent] of [['计划主会话','Codex'],['Codex 协管','Codex'],['豆包主会话','豆包工作']]){
    await mwButton('＋ 登记项目管理会话');
    await mwFill({name,agent});
  }
  assert.equal(await run("document.querySelectorAll('.mw-session').length"),5);
  assert.equal(await run("document.querySelectorAll('.mw-team').length"),3);
  assert.equal(await run("Math.max(...[...document.querySelectorAll('.mw-team .mw-master')].map(el=>el.querySelectorAll('.mw-session').length))"),2);
  await run("[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('协管')).querySelectorAll('.mw-node-actions button')[1].click()");
  assert.equal(await run("document.querySelector('#mwForm [name=name]').value"),'Codex 协管');
  await mwFill({name:'Codex 研发协调',agent:'Codex'});
  assert.match(await mwText(),/Codex 研发协调/);
  await mwButton('WBS / WP');
  await mwButton('导入 WBS / WP');
  await mwFill({text:JSON.stringify({wbs:[{title:'阶段',wp:[{title:'样例 WP',scope:'整理虚构记录',criteria:'逐项核对'}]}]})});
  await mwButton('样例 WP · 待派发');
  const [space]= (await run('window.agentHub.mwList()')).data;
  const sessions=(await run(`window.agentHub.mwGet(${JSON.stringify(space.id)})`)).data.sessions;
  const [master,w1,w2]=['计划主会话','实现会话','接续会话'].map(name=>sessions.find(s=>s.name===name));
  await mwButton('派发 WP');
  await mwFill({manager:master.id,target:w1.id});
  assert.match(await mwText(),/执行归属：实现会话/);
  const key=()=>randomBytes(32).toString('base64url');
  const masterKey=key(),workerKey=key(),otherKey=key();
  daemon=createDaemon({filename:join(home,'agenthub.sqlite'),credentials:{
    operator:key(),workers:{},mwSessions:{[master.id]:masterKey,[w1.id]:workerKey,[w2.id]:otherKey}
  }});
  await new Promise(resolve=>daemon.listen(0,'127.0.0.1',resolve));
  const request=async (path,token,body,expected=200)=>{
    const res=await fetch('http://127.0.0.1:'+daemon.address().port+path,{
      headers:{Authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})
    });
    assert.equal(res.status,expected);
    return res.json();
  };
  const {wp:[assigned],project}=await request('/mw/me',workerKey);
  assert.equal(project.root,root);
  assert.equal(project.agentsPath,agentsPath);
  assert.equal(assigned.title,'样例 WP');
  await mwButton('向管理会话上报');
  await mwFill({recipient:master.id,phase:'进展',body:'第一轮：已核对样例 A'});
  assert.match((await request('/mw/inbox',masterKey))[0].body,/核对样例 A/);
  await request('/mw/messages',otherKey,{to:master.id,wp:assigned.id,phase:'阻塞',revision:assigned.revision,body:'非归属上报'},409);
  await request('/mw/messages',workerKey,{to:w2.id,body:'越过 M/W 通道'},404);
  await request('/mw/messages',workerKey,{to:master.id,wp:assigned.id,phase:'阻塞',revision:assigned.revision,body:'第二轮：等待 B'},201);
  await mwButton('任务看板');
  assert.match(await mwText(),/样例 WP/);
  await click('.mw-inbox summary');
  await wait(async()=>/第二轮：等待 B/.test(await mwText()));
  await click('.mw-inbox li:first-child button:last-child');
  await wait(()=>run("document.querySelector('#mwChatHistory').innerText.includes('等待 B')"));
  await input('#mwChatForm [name=body]','Master 反馈：使用样例 B');
  await click('#mwChatForm button[type=submit]');
  await wait(()=>run("document.querySelector('#mwChatHistory').innerText.includes('使用样例 B')"));
  const [instruction]=await request('/mw/inbox',workerKey);
  assert.match(instruction.body,/使用样例 B/);
  await request('/mw/messages',workerKey,{to:master.id,sender:master.id,body:'收到，继续执行'},201);
  await wait(()=>run("document.querySelector('#mwChatHistory').innerText.includes('收到，继续执行')"));
  const back=(await request('/mw/inbox',masterKey)).at(-1);
  assert.equal(back.sender,w1.id);
  assert.deepEqual(await request('/mw/inbox?after='+back.seq,masterKey),[]);
  assert.deepEqual(await request('/mw/inbox',otherKey),[]);
  await click('#mwChatClose');
  await mwButton('Agent 团队');
  await run("[...document.querySelectorAll('.mw-master button')].find(b=>b.textContent==='与我对话').click()");
  await input('#mwChatForm [name=body]','我补充一条需求');
  await click('#mwChatForm button[type=submit]');
  await wait(()=>run("document.querySelector('#mwChatHistory').innerText.includes('我补充一条需求')"));
  const operatorMessage=(await request('/mw/inbox?after='+back.seq,masterKey))[0];
  assert.equal(operatorMessage.sender,null);
  await request('/mw/messages',masterKey,{to:null,body:'Master 已确认需求'},201);
  await wait(()=>run("document.querySelector('#mwChatHistory').innerText.includes('Master 已确认需求')"));
  await click('#mwChatClose');
  console.log('M/W 通信烟测通过：UI 与会话 API 双向通信、两轮上报、进度收件箱、游标及会话隔离');
  await mwButton('WBS / WP');
  await mwButton('样例 WP · 已分配');
  await mwButton('交给其他会话');
  await mwFill({target:w2.id,note:'继续核对 B'});
  assert.match(await mwText(),/实现会话 → 接续会话（待确认）/);
  await mwButton('登记接手');
  await wait(async()=>/执行归属：接续会话/.test(await mwText()));
  assert.match(await mwText(),/继续核对 B/);
  await mwButton('登记提交验收');
  await mwFill({note:'样例 A、B'});
  await mwButton('登记验收通过');
  await mwFill({note:'核对通过'});
  assert.match(await mwText(),/样例 WP · 已验收/);
  console.log('项目集烟测通过：创建、拓扑、导入、派发、跨 Agent 交接、提交、验收和历史');
  const db=openMw(join(home,'agenthub.sqlite'));
  let invite;
  try{invite=db.invite({id:space.id,agent:'独立模拟 Agent',kind:'master'});}finally{db.close();}
  const registered=await request('/mw/register',invite.code,{name:'自注册拆解会话',kind:'worker'},201);
  await request('/mw/register',invite.code,{name:'重复邀请'},401);
  assert.equal((await request('/mw/me',registered.token)).user.kind,'master');
  await mwButton('刷新');
  await mwButton('需求与交付');
  await mwButton('委派拆解');
  await mwFill({planner:registered.id});
  const {requirements:[req]}=await request('/mw/me',registered.token);
  assert.equal(req.title,'样例需求');
  assert.deepEqual((await request('/mw/me',workerKey)).requirements,[]);
  const proposal={requirement:req.id,revision:req.revision,text:JSON.stringify({wbs:[{title:'拆解节点',children:[{title:'子模块',wp:[{title:'Agent 派发样例',scope:'虚构数据',criteria:'输出样例'}]}]}]})};
  await request('/mw/plan',workerKey,proposal,409);
  await request('/mw/plan',registered.token,proposal,201);
  await mwButton('刷新');
  await mwButton('查看并确认方案');
  await mwFill({});
  assert.match(await mwText(),/已生成 WBS \/ WP/);
  const {availableWp:[packageToAssign]}=await request('/mw/me',registered.token);
  assert.equal(packageToAssign.title,'Agent 派发样例');
  const assignment={wp:packageToAssign.id,revision:packageToAssign.revision,target:w2.id};
  await request('/mw/assign',masterKey,assignment,409);
  await request('/mw/assign',registered.token,assignment,201);
  const {wp:workerWp}=await request('/mw/me',otherKey);
  const activeWp=workerWp.find(w=>w.id===packageToAssign.id);
  const completion={wp:activeWp.id,revision:activeWp.revision,action:'submit',note:'虚构交付证据'};
  await request('/mw/work',workerKey,completion,409);
  await request('/mw/work',otherKey,completion,200);
  await mwButton('刷新');
  await mwButton('任务看板');
  assert.match(await mwText(),/Agent 派发样例/);
  await mwButton('Agent 团队');
  await run("[...document.querySelectorAll('.mw-node')].find(e=>e.innerText.includes('自注册拆解会话')).querySelectorAll('button')[4].click()");
  await mwFill({});
  await request('/mw/me',registered.token,null,401);
  console.log('需求闭环通过：发布、自注册、委派、受控提案、确认、跨 Agent 派发、看板与撤销接入');
  await mwButton('需求与交付');
  await mwButton('打开需求会话');
  await wait(()=>run("document.querySelector('.mw-conversation-detail h2')?.textContent==='样例需求'"));
  await mwButton('管理参与会话');
  await wait(()=>run("document.querySelector('#mwForm [name=members]')!==null"));
  for(const target of [master.id,w1.id])await run(`[...document.querySelectorAll('#mwForm [name=members]')].find(e=>e.value===${JSON.stringify(target)}).click()`);
  await mwFill({});
  await wait(()=>run("document.querySelector('.mw-conversation-detail p').textContent.includes('实现会话')"));
  await run(`{
    const editor=document.querySelector('.mw-conversation-form textarea');
    editor.value='请确认双方进展 @';
    editor.setSelectionRange(editor.value.length,editor.value.length);
    editor.dispatchEvent(new Event('input'));
  }`);
  await wait(()=>run("!document.querySelector('.mw-mention-picker').hidden"));
  await run("[...document.querySelectorAll('.mw-mention-options button')].find(e=>e.textContent.startsWith('实现会话')).click()");
  await mwButton('@ 提及会话');
  await run("[...document.querySelectorAll('.mw-mention-options button')].find(e=>e.textContent.startsWith('计划主会话')).click()");
  await mwButton('发送消息');
  await wait(()=>run("document.querySelector('.mw-conversation-history').innerText.includes('请确认双方进展')"));
  const [workerPing]= (await request('/mw/inbox',workerKey)).filter(m=>m.thread_id);
  const [masterPing]= (await request('/mw/inbox',masterKey)).filter(m=>m.thread_id);
  assert.equal(workerPing.post_id,masterPing.post_id);
  const threadPath='/mw/threads/'+workerPing.thread_id;
  assert.deepEqual(await request('/mw/threads',otherKey),[]);
  await request(threadPath,otherKey,null,404);
  await request('/mw/inbox/ack',otherKey,{seq:workerPing.seq},404);
  await request('/mw/inbox/ack',workerKey,{seq:workerPing.seq});
  const agentResponse={request:'thread-smoke-response',body:'Worker 已确认本轮范围',mentions:[]};
  await request(threadPath,workerKey,agentResponse,201);
  await request(threadPath,workerKey,agentResponse,201);
  await wait(()=>run("document.querySelector('.mw-conversation-history').innerText.includes('Worker 已确认本轮范围')"));
  const records=(await request(threadPath,workerKey)).posts;
  assert.equal(records.filter(m=>m.body===agentResponse.body).length,1);
  assert.match(await mwText(),/Agent 已确认收到/);
  assert.match(await mwText(),/待收件确认/);
  console.log('项目集会话烟测通过：需求讨论、@ 精确多选、收件回执、非成员拒绝、重复回写幂等');
  await click('#openDrill');
  assert.equal(await run("document.querySelector('#drillLayout').hidden"),false);
  await wait(()=>run("!document.querySelector('#create').hidden"));
  await input('#create [name=title]','两客户端演练');
  await input('#create [name=scope]','虚构样例');
  await input('#create [name=criteria]','列出证据 A 与 B');
  await click('#create button[type=submit]');
  await stage('待转发给豆包');
  await click('#current .actions button:last-child');
  await stage('待回填豆包结果');
  await record('#current button[value=doubao-result]','完成样例整理');
  await stage('待转发给 WorkBuddy');
  await click('#current .actions button:last-child');
  await stage('待回填 WorkBuddy 验收');
  await record('#current button[value=pass]','逐条核对通过');
  await stage('已验收');
  assert.equal(await run("document.querySelectorAll('#history li').length"),4);
  console.log('桌面烟测通过：真实 Electron IPC、创建、转发登记、豆包回填、WorkBuddy 回填及历史');
  const localWorkspace=await run(`window.agentHub.create({title:'关联目录演练',scope:'纯文本',criteria:'结果可核对',workspace:${JSON.stringify(home)}})`);
  assert(localWorkspace.data?.workspace);
  const locationPreview=await run(`window.agentHub.previewDoubao(${JSON.stringify(localWorkspace.data.id)})`);
  assert.equal(locationPreview.data.workspace,localWorkspace.data.workspace);
  assert(!locationPreview.data.prompt.includes(localWorkspace.data.workspace));
  assert.notEqual(locationPreview.data.runRoot,localWorkspace.data.workspace);
  const created=localWorkspace.data;
  const changed=await run(`window.agentHub.changeWorkspace(${JSON.stringify({id:created.id,revision:created.revision,workspace:null})})`);
  assert.equal(changed.data.workspace,null);
  const bad=await run("window.agentHub.create({title:'无效目录',scope:'文字',criteria:'文字',workspace:'relative'})");
  assert.match(bad.error,/有效的本机目录/);
  console.log('项目空间烟测通过：本地目录、移除关联、无效目录校验及提示词不含关联路径');

  if (process.argv.includes('--live-doubao')) {
    await click('#new');
    await wait(()=>run("!document.querySelector('#create').hidden"));
    await input('#create [name=title]','AgentHub 虚构文本：自动派发验证');
    await input('#create [name=scope]','仅处理虚构字符串 AGENTHUB_READY，不使用工具。');
    await input('#create [name=criteria]','只回复 AGENTHUB_READY。');
    await click('#create button[type=submit]');
    await stage('待转发给豆包');
    await click('#autoDispatch');
    await wait(()=>run("document.querySelector('#dispatch').open"));
    await click('#dispatchCancel');
    assert.equal(await text(),'待转发给豆包');
    await click('#autoDispatch');
    await wait(()=>run("document.querySelector('#dispatch').open"));
    await click('#dispatchConfirm');
    await stage('豆包自动执行中');
    await wait(async()=>['待转发给 WorkBuddy','豆包执行待核对'].includes(await text()));
    assert.equal(await text(),'待转发给 WorkBuddy',await run("document.querySelector('#history').innerText"));
    assert.match(await run("document.querySelector('#history').innerText"),/AGENTHUB_READY/);
    console.log('真实豆包 CLI 验收通过：确认派发、新会话、结果回填、待独立验收');
  }

} finally {
  ws?.close();
  if(daemon?.listening) await new Promise(resolve=>daemon.close(resolve));
  if (app.exitCode === null && app.signalCode === null) {
    const ended=once(app,'exit');
    app.kill();
    await ended;
  }
  await rm(home,{recursive:true,force:true});
}
