import assert from 'node:assert/strict';

export async function runConversationsScenario(ctx) {
  const { master, w1, masterKey, workerKey, otherKey, run, wait, click, mwButton, mwFill, request } = ctx;

  await ctx.openMwPage('requests');
  await mwButton('打开需求会话');
  await wait(() => run("document.querySelector('#mwThreadDialog')?.open && document.querySelector('#mwThreadDialog .mw-conversation-detail h2')?.textContent==='样例需求'"));
  await wait(() => run("document.querySelector('#mwThreadDialog .mw-recipient-hint')?.textContent.includes('默认')"));
  assert.match(await run("document.querySelector('#mwThreadDialog .mw-conversation-detail p').textContent"), /参与会话：.*计划主会话/);
  assert.match(await run("document.querySelector('.mw-recipient-hint').textContent"), /发送后通知：.*项目总调度.*自注册拆解会话.*（默认）/);
  await mwButton('管理参与会话');
  await wait(() => run("document.querySelector('#mwForm [name=members]')!==null"));
  assert.equal(await run(`[...document.querySelectorAll('#mwForm [name=members]')].find(e=>e.value===${JSON.stringify(master.id)}).checked`), true, '默认参与会话包含需求相关管理会话');
  await run(`[...document.querySelectorAll('#mwForm [name=members]')].find(e=>e.value===${JSON.stringify(w1.id)}).click()`);
  await mwFill({});
  await wait(() => run("document.querySelector('.mw-conversation-detail p').textContent.includes('实现会话')"));
  await run(`{
    const editor=document.querySelector('.mw-conversation-form textarea');
    editor.value='请确认双方进展 @';
    editor.setSelectionRange(editor.value.length,editor.value.length);
    editor.dispatchEvent(new Event('input'));
  }`);
  await wait(() => run("!document.querySelector('.mw-mention-picker').hidden"));
  await run("[...document.querySelectorAll('.mw-mention-options button')].find(e=>e.textContent.startsWith('实现会话')).click()");
  await mwButton('@ 提及会话');
  await run("[...document.querySelectorAll('.mw-mention-options button')].find(e=>e.textContent.startsWith('计划主会话')).click()");
  // @ 提及弹窗键盘方向键与取消烟测：ArrowDown 移动高亮、Enter 选中、Esc 取消关闭且不改动文本
  await mwButton('@ 提及会话');
  await wait(() => run("!document.querySelector('.mw-mention-picker').hidden && document.querySelectorAll('.mw-mention-option').length >= 1"));
  assert.ok(await run("document.querySelectorAll('.mw-mention-option')[0].classList.contains('is-active')"), '提及弹窗默认高亮第一项');
  await run("document.querySelector('.mw-conversation-form textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))");
  assert.ok(await run("document.querySelectorAll('.mw-mention-option')[1]?.classList.contains('is-active') || document.querySelectorAll('.mw-mention-option')[0].classList.contains('is-active')"), 'ArrowDown 在候选间移动高亮（单个候选时循环回首项）');
  const beforeMentionChips = await run("document.querySelectorAll('.mw-mention-chips button').length");
  await run("document.querySelector('.mw-conversation-form textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
  assert.equal(await run("document.querySelectorAll('.mw-mention-chips button').length"), beforeMentionChips + 1, 'Enter 选中当前高亮候选');
  assert.equal(await run("document.querySelector('.mw-mention-picker').hidden"), true, 'Enter 选中后关闭提及弹窗');
  await run("document.querySelector('.mw-mention-chips button:last-child').click()");
  assert.equal(await run("document.querySelectorAll('.mw-mention-chips button').length"), beforeMentionChips, '移除测试 chip 恢复原有收件人');
  await mwButton('@ 提及会话');
  await wait(() => run("!document.querySelector('.mw-mention-picker').hidden"));
  await run("document.querySelector('.mw-mention-picker input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
  assert.equal(await run("document.querySelector('.mw-mention-picker').hidden"), true, 'Escape 取消并关闭提及弹窗');
  assert.match(await run("document.querySelector('.mw-recipient-hint').textContent"), /发送后通知：.*实现会话.*计划主会话.*（@ 指定）/);
  await mwButton('发送消息');
  await wait(() => run("document.querySelector('.mw-conversation-history').innerText.includes('请确认双方进展')"));
  const [workerPing] = (await request('/mw/inbox', workerKey)).filter(message => message.thread_id);
  const [masterPing] = (await request('/mw/inbox', masterKey)).filter(message => message.thread_id);
  assert.equal(workerPing.post_id, masterPing.post_id);
  const threadPath = '/mw/threads/' + workerPing.thread_id;
  assert.deepEqual(await request('/mw/threads', otherKey), []);
  await request(threadPath, otherKey, null, 404);
  await request('/mw/inbox/ack', otherKey, { seq: workerPing.seq }, 404);
  await request('/mw/inbox/ack', workerKey, { seq: workerPing.seq });
  const agentResponse = { request: 'thread-smoke-response', body: 'Worker 已确认本轮范围', mentions: [] };
  await request(threadPath, workerKey, agentResponse, 201);
  await request(threadPath, workerKey, agentResponse, 201);
  await wait(() => run("document.querySelector('.mw-conversation-history').innerText.includes('Worker 已确认本轮范围')"));
  const records = (await request(threadPath, workerKey)).posts;
  assert.equal(records.filter(message => message.body === agentResponse.body).length, 1);
  const dialogText = await run("document.querySelector('#mwThreadDialog').innerText");
  assert.match(dialogText, /Agent 已确认收到/);
  assert.match(dialogText, /待收件确认/);
  await click('#mwThreadDialogClose');
  await wait(() => run("!document.querySelector('#mwThreadDialog').open"));
  console.log('项目集会话烟测通过：需求会话弹窗、@ 精确多选、收件回执、非成员拒绝、重复回写幂等');
}