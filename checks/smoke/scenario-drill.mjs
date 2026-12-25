import assert from 'node:assert/strict';

export async function runDrillScenario(ctx) {
  const { home, run, wait, stage, input, click, record } = ctx;

  await click('#openDrill');
  assert.equal(await run("document.querySelector('#drillLayout').hidden"), false);
  await wait(() => run("!document.querySelector('#create').hidden"));
  await input('#create [name=title]', '两客户端演练');
  await input('#create [name=scope]', '虚构样例');
  await input('#create [name=criteria]', '列出证据 A 与 B');
  await click('#create button[type=submit]');
  await stage('待转发给豆包');
  await click('#current .actions button:last-child');
  await stage('待回填豆包结果');
  await record('#current button[value=doubao-result]', '完成样例整理');
  await stage('待转发给 WorkBuddy');
  await click('#current .actions button:last-child');
  await stage('待回填 WorkBuddy 验收');
  await record('#current button[value=pass]', '逐条核对通过');
  await stage('已验收');
  assert.equal(await run("document.querySelectorAll('#history li').length"), 4);
  console.log('桌面烟测通过：真实 Electron IPC、创建、转发登记、豆包回填、WorkBuddy 回填及历史');

  const localWorkspace = await run(`window.agentHub.create({title:'关联目录演练',scope:'纯文本',criteria:'结果可核对',workspace:${JSON.stringify(home)}})`);
  assert(localWorkspace.data?.workspace);
  const locationPreview = await run(`window.agentHub.previewDoubao(${JSON.stringify(localWorkspace.data.id)})`);
  assert.equal(locationPreview.data.workspace, localWorkspace.data.workspace);
  assert(!locationPreview.data.prompt.includes(localWorkspace.data.workspace));
  assert.notEqual(locationPreview.data.runRoot, localWorkspace.data.workspace);
  const created = localWorkspace.data;
  const changed = await run(`window.agentHub.changeWorkspace(${JSON.stringify({ id: created.id, revision: created.revision, workspace: null })})`);
  assert.equal(changed.data.workspace, null);
  const bad = await run("window.agentHub.create({title:'无效目录',scope:'文字',criteria:'文字',workspace:'relative'})");
  assert.match(bad.error, /有效的本机目录/);
  console.log('项目空间烟测通过：本地目录、移除关联、无效目录校验及提示词不含关联路径');
}