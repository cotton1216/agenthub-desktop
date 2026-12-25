import assert from 'node:assert/strict';

export async function runLiveDoubaoScenario(ctx) {
  const { run, wait, text, stage, input, click } = ctx;

  await click('#new');
  await wait(() => run("!document.querySelector('#create').hidden"));
  await input('#create [name=title]', 'AgentHub 虚构文本：自动派发验证');
  await input('#create [name=scope]', '仅处理虚构字符串 AGENTHUB_READY，不使用工具。');
  await input('#create [name=criteria]', '只回复 AGENTHUB_READY。');
  await click('#create button[type=submit]');
  await stage('待转发给豆包');
  await click('#autoDispatch');
  await wait(() => run("document.querySelector('#dispatch').open"));
  await click('#dispatchCancel');
  assert.equal(await text(), '待转发给豆包');
  await click('#autoDispatch');
  await wait(() => run("document.querySelector('#dispatch').open"));
  await click('#dispatchConfirm');
  await stage('豆包自动执行中');
  await wait(async () => ['待转发给 WorkBuddy', '豆包执行待核对'].includes(await text()));
  assert.equal(await text(), '待转发给 WorkBuddy', await run("document.querySelector('#history').innerText"));
  assert.match(await run("document.querySelector('#history').innerText"), /AGENTHUB_READY/);
  console.log('真实豆包 CLI 验收通过：确认派发、新会话、结果回填、待独立验收');
}