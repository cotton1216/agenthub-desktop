import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function runScrollBottomScenario(ctx) {
  const { space, codexSessions, run, wait, click, mwButton, screenshot } = ctx;
  const item = (await run(`window.agentHub.mwGet(${JSON.stringify(space.id)})`)).data;
  const dispatcher = item.sessions.find(s => s.kind === 'dispatcher');
  const threadId = (await run(`window.agentHub.mwThreads(${JSON.stringify(space.id)})`)).data.find(t => t.kind === 'project').id;

  // 1. 线程消息（消息页打开项目集讨论弹窗）：打开默认底部、重开仍在底部、加载更早消息保持锚点
  await mwButton('消息');
  await mwButton('项目集讨论');
  await wait(() => run("document.querySelector('#mwThreadDialog')?.open && document.querySelector('#mwThreadDialog .mw-conversation-history') !== null"));
  await run(`(async () => {
    for (let i = 1; i <= 70; i++) {
      await window.agentHub.mwThreadSend({ id: ${JSON.stringify(space.id)}, thread: ${JSON.stringify(threadId)}, request: 'scroll-msg-' + i, body: '线程滚动第 ' + i + ' 条 ' + '内容 '.repeat(40), mentions: i === 70 ? [${JSON.stringify(dispatcher.id)}] : [] });
    }
    return true;
  })()`);

  await click('#mwThreadDialogClose');
  await wait(() => run("!document.querySelector('#mwThreadDialog').open"));
  await mwButton('项目集讨论');
  await wait(() => run("document.querySelector('#mwThreadDialog')?.open && document.querySelector('.mw-conversation-history')?.children.length === 50"));
  await wait(() => run("(() => { const h=document.querySelector('.mw-conversation-history'); return h && h.scrollHeight-h.scrollTop-h.clientHeight < 2; })()"));
  assert.match(await run("(() => { const list=document.querySelectorAll('.mw-conversation-history .mw-message'); return list[list.length-1].textContent; })()"), /线程滚动第 70 条/, '线程会话默认停在最新一条消息');

  await run("document.querySelector('.mw-conversation-history').scrollTop = 0");
  await run("[...document.querySelectorAll('.mw-conversation-detail button')].find(b=>b.textContent==='加载更早消息').click()");
  await wait(() => run("document.querySelector('.mw-conversation-history').children.length > 50"));
  const afterOlder = await run("(() => { const h=document.querySelector('.mw-conversation-history'); return {top:h.scrollTop, dist:h.scrollHeight-h.scrollTop-h.clientHeight}; })()");
  assert(afterOlder.top > 800 && afterOlder.dist > 800, '加载更早消息后保持原阅读位置，不跳顶部也不跳底部');

  await click('#mwThreadDialogClose');
  await wait(() => run("!document.querySelector('#mwThreadDialog').open"));
  await mwButton('项目集讨论');
  await wait(() => run("(() => { const h=document.querySelector('.mw-conversation-history'); return document.querySelector('#mwThreadDialog')?.open && h && h.children.length>=50 && h.scrollHeight-h.scrollTop-h.clientHeight < 2; })()"));
  await click('#mwThreadDialogClose');
  await wait(() => run("!document.querySelector('#mwThreadDialog').open"));
  await ctx.openMwPage('team');
  await wait(() => run("document.querySelector('.mw-topology') !== null"));

  // 2. 点对点弹窗：打开默认底部、加载更早消息保持锚点
  await run(`(async () => {
    for (let i = 1; i <= 60; i++) {
      await window.agentHub.mwMessage({ id: ${JSON.stringify(space.id)}, sender: null, recipient: ${JSON.stringify(dispatcher.id)}, body: '私信滚动第 ' + i + ' 条 ' + '内容 '.repeat(30) });
    }
    return true;
  })()`);
  await ctx.openMwPage('team');
  await run("[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('项目总调度')).querySelector('.mw-node-actions button').click()");
  await wait(() => run("document.querySelector('#mwChat')?.open && document.querySelector('#mwChatHistory')?.children.length === 50"));
  await wait(() => run("(() => { const c=document.querySelector('#mwChatHistory').parentElement; return c.scrollHeight-c.scrollTop-c.clientHeight < 2; })()"));
  assert.match(await run("(() => { const list=document.querySelectorAll('#mwChatHistory .mw-message'); return list[list.length-1].textContent; })()"), /私信滚动第 60 条/);

  await run("document.querySelector('#mwChatHistory').parentElement.scrollTop = 120");
  await click('#mwChatOlder');
  await wait(() => run("document.querySelector('#mwChatHistory').children.length > 50"));
  assert(await run("document.querySelector('#mwChatHistory').parentElement.scrollTop") > 500, '点对点弹窗加载更早消息后保持原阅读位置');
  await click('#mwChatClose');

  // 3. Agent 会话详情：首次进入、切换会话、刷新默认到底部；向上翻历史时立即同步不打断
  const dir = join(codexSessions, '2026', '12', '25');
  await mkdir(dir, { recursive: true });
  for (const tag of ['甲', '乙']) {
    const file = join(dir, `rollout-scroll-${tag}.jsonl`);
    const lines = [JSON.stringify({ timestamp: '2026-12-25T12:00:00Z', type: 'session_meta', payload: { id: 'scroll-long-' + tag, session_id: 'scroll-long-' + tag, timestamp: '2026-12-25T12:00:00Z', cwd: '/tmp/scroll-fixture' } })];
    for (let i = 1; i <= 30; i++) {
      lines.push(JSON.stringify({ timestamp: `2026-12-25T12:${String(i).padStart(2, '0')}:00Z`, type: 'response_item', payload: { type: 'message', role: i % 2 ? 'user' : 'assistant', content: [{ type: i % 2 ? 'input_text' : 'output_text', text: `会话${tag}第 ${i} 条 ` + '说明 '.repeat(30) }] } }));
    }
    await writeFile(file, lines.join('\n') + '\n');
  }
  await mwButton('Agent 会话');
  await wait(() => run("document.querySelector('.mw-agent-sessions-page') !== null"));
  await run("window.agentHub.mwAgentSessionsSync().then(()=>{document.querySelector('.mw-agent-sessions-page button.mw-agent-type-tab')?.dispatchEvent(new Event('click')); return true;})");
  await run("[...document.querySelectorAll('.mw-agent-sessions-page button')].find(b=>b.textContent==='刷新')?.click()");
  await wait(() => run("(() => { const rows = [...document.querySelectorAll('.mw-agent-session-row')]; return rows.some(b => b.textContent.includes('会话甲')) && rows.some(b => b.textContent.includes('会话乙')); })()"));

  const selectTag = async tag => {
    await run(`[...document.querySelectorAll('.mw-agent-session-row')].find(b=>b.textContent.includes(${JSON.stringify('会话' + tag)})).click()`);
    await wait(() => run("document.querySelectorAll('.mw-agent-transcript .mw-agent-message').length === 30"));
    await wait(() => run("(() => { const c=document.querySelector('.mw-agent-session-detail-pane'); return c && c.scrollHeight-c.scrollTop-c.clientHeight < 2; })()"));
    assert.match(await run("document.querySelector('.mw-agent-transcript').lastElementChild.textContent"), new RegExp('会话' + tag + '第 30 条'));
    assert.ok(await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'), h=document.querySelector('.mw-agent-session-detail-head'); return p.scrollTop > 100 && Math.abs(h.getBoundingClientRect().top - p.getBoundingClientRect().top) <= 2; })()"), '长消息滚动到底部后详情头部仍吸顶固定');
    assert.ok(await run("(() => { const c = document.querySelector('.mw-agent-session-detail-head').children; return c[0].getBoundingClientRect().right <= c[1].getBoundingClientRect().left + 0.5 && c[1].getBoundingClientRect().right <= c[2].getBoundingClientRect().left + 0.5; })()"), '长标题下左右胶囊与置顶按钮互不重叠');
    if (tag === '甲' && ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-session-header-sticky.png');
  };
  await selectTag('甲');
  await selectTag('乙');
  await selectTag('甲');

  await run("document.querySelector('.mw-agent-session-detail-pane').scrollTop = 0");
  await run("[...document.querySelectorAll('.mw-agent-sessions-page button')].find(b=>b.textContent==='刷新').click()");
  await wait(() => run("(() => { const c=document.querySelector('.mw-agent-session-detail-pane'); return c && document.querySelectorAll('.mw-agent-transcript .mw-agent-message').length === 30 && c.scrollHeight-c.scrollTop-c.clientHeight < 2; })()"));

  await run("document.querySelector('.mw-agent-session-detail-pane').scrollTop = 0");
  await run("window.agentHub.mwAgentSessionsSync().then(()=>new Promise(r=>setTimeout(r,200))).then(()=>window.agentHub.mwAgentSessions({ query: '' })).then(()=>true)");
  await new Promise(resolve => setTimeout(resolve, 900));
  assert(await run("document.querySelector('.mw-agent-session-detail-pane').scrollTop") < 20, '向上翻看历史时后台自动同步保持当前阅读位置');
  console.log('会话默认回到底部烟测通过：线程消息、点对点弹窗、Agent 会话详情');
}
