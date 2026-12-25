import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import electron from 'electron';

const home = await mkdtemp(join(tmpdir(),'agenthub-desktop-test-'));
const app = spawn(electron,['--remote-debugging-port=0','.'],{
  env:{...process.env,AGENTHUB_HOME:home},stdio:['ignore','ignore','inherit']
});
let ws;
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
  if (app.exitCode === null && app.signalCode === null) {
    const ended=once(app,'exit');
    app.kill();
    await ended;
  }
  await rm(home,{recursive:true,force:true});
}
