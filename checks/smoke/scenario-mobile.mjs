import assert from 'node:assert/strict';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRelayServer } from '../../relay/server.mjs';

const ASSETS = 'docs/修复记录/assets';

export async function runMobileScenario(ctx) {
  const relayKey = 'smoke-relay-key-0123456789abcdef';
  const relay = createRelayServer({ hostKey: relayKey, publicDir: join(process.cwd(), 'desktop/generated/mobile-app'), log: () => {} });
  const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
  const relayWsUrl = `ws://127.0.0.1:${port}/ws/host`;
  let lanTarget = null;
  let relayTarget = null;

  const bridgeCall = (method, arg) => ctx.run(`(async () => {
    const r = await window.agentHub.${method}(${JSON.stringify(arg ?? null)});
    if (r?.error) throw new Error(r.error);
    return r?.data ?? r;
  })()`);

  try {
    // 确保测试会话同步已开启
    await bridgeCall('mwAgentSessionsToggle', { enabled: true });
    await bridgeCall('mwAgentSessionsSync', {});

    // 桌面端开启公网中继出站连接（指向本地测试 Relay）
    await bridgeCall('mwMobileAccessConfig', { relayEnabled: true, relayUrl: relayWsUrl, relayKey });
    await ctx.wait(async () => {
      const st = await bridgeCall('mwMobileAccessStatus', {});
      return st.relay?.connected && st.lan?.running;
    });

    // 桌面「手机接入」弹窗：二维码与链接可见
    await ctx.openMwWorkspace();
    await ctx.click('#mwMobileAccessBtn');
    await ctx.wait(async () => ctx.run(`document.querySelector('#mAccessDialog')?.open && document.querySelectorAll('#mAccessLanQr svg').length === 1 && document.querySelectorAll('#mAccessRelayQr svg').length === 1`));
    await ctx.screenshot(join(ASSETS, '20261226-mobile-access-dialog.png'));
    await ctx.run(`document.querySelector('#mAccessDialog')?.close()`);

    // 1) 局域网直连通道：扫码链接自动配对、列表、详情、发消息收回复
    const pair1 = await bridgeCall('mwMobileAccessPairCode', {});
    const lanLocal = new URL(pair1.lanUrl);
    lanLocal.hostname = '127.0.0.1';
    lanTarget = await ctx.openTarget(lanLocal.toString(), { width: 390, height: 844 });

    await lanTarget.wait(async () => lanTarget.run(`document.querySelectorAll('.m-session-row').length >= 1`), '移动端会话列表加载');
    const listInfo = await lanTarget.run(`(() => ({
      titles: [...document.querySelectorAll('.m-session-title')].map(e => e.textContent),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      hasUnreadSummary: document.body.innerText.includes('未读'),
    }))()`);
    assert.equal(listInfo.overflow, false, '移动端会话列表不得横向溢出');
    assert.ok(listInfo.titles.includes('Codex 列表标题样例'), '移动端列表应展示 Codex 样例会话');

    await lanTarget.screenshot(join(ASSETS, '20261226-mobile-sessions.png'));

    await lanTarget.run(`[...document.querySelectorAll('.m-session-row')].find(r => r.textContent.includes('Codex 列表标题样例')).click()`);
    await lanTarget.wait(async () => lanTarget.run(`[...document.querySelectorAll('.m-msg-body')].some(e => e.textContent.includes('已完成'))`), '移动端详情 Markdown 渲染');
    await lanTarget.screenshot(join(ASSETS, '20261226-mobile-detail.png'));

    // 规划 / 心跳 automation XML 消息卡片化断言（覆盖纯指令、纯心跳与「正文+末尾心跳块」三种真实形态）
    const sampleSessionFile = join(ctx.codexSessions, '2026', '12', '25', 'rollout-smoke-session.jsonl');
    const fxLine = (ts, role, text) => JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] } });
    const autoId = 'ca45b6cd-1c29-4058-bc19-fdb7c5d8151c';
    await appendFile(sampleSessionFile, [
      fxLine(new Date(Date.now() - 90_000).toISOString(), 'user', `<external_automation_run><heartbeat>\n<automation_id>${autoId}</automation_id>\n<current_time_iso>${new Date(Date.now() - 90_000).toISOString()}</current_time_iso>\n<instructions>每5分钟统筹 ADP 至用户叫停或核实真实100%，核对看板与实际状态。</instructions>\n</heartbeat></external_automation_run>`),
      fxLine(new Date(Date.now() - 60_000).toISOString(), 'assistant', `<heartbeat>\n<automation_id>${autoId}</automation_id>\n<decision>DONT_NOTIFY</decision>\n<message>整体进度仍为 30/37，暂无新增回执或可立即接续的授权任务。</message>\n</heartbeat>`),
      fxLine(new Date(Date.now() - 30_000).toISOString(), 'assistant', `**治理预检已通过。**\n\n<heartbeat>\n<automation_id>${autoId}</automation_id>\n<decision>NOTIFY</decision>\n<message>双仓只读预检工具已交付，请确认启用。</message>\n</heartbeat>`),
    ].join('\n') + '\n');
    await bridgeCall('mwAgentSessionsSync', {});
    await lanTarget.run(`document.querySelector('.m-back-btn').click()`);
    await lanTarget.wait(async () => lanTarget.run(`document.querySelectorAll('.m-session-row').length >= 1`), '返回移动端列表');
    await lanTarget.run(`[...document.querySelectorAll('.m-session-row')].find(r => r.textContent.includes('Codex 列表标题样例')).click()`);
    await lanTarget.wait(async () => lanTarget.run(`document.querySelectorAll('#mMsgList .ah-auto').length >= 3`), '规划消息卡片渲染');
    const autoInfo = await lanTarget.run(`(() => {
      const list = document.querySelector('#mMsgList');
      const t = list?.innerText || '';
      const sc = document.querySelector('#mMsgScroll');
      const firstCard = document.querySelector('#mMsgList .ah-auto-instruction');
      if (sc && firstCard) sc.scrollTop = firstCard.closest('.m-msg').getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop - 8;
      return {
        text: t,
        bodyTagged: document.querySelectorAll('#mMsgList .m-msg-body.is-automation').length,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    })()`);
    assert.ok(autoInfo.text.includes('自动规划指令'), '用户规划指令应有标题标签');
    assert.ok(autoInfo.text.includes('静默') && autoInfo.text.includes('需通知'), 'DONT_NOTIFY 与 NOTIFY 应转成状态胶囊');
    assert.ok(autoInfo.text.includes('整体进度仍为 30/37') && autoInfo.text.includes('治理预检已通过'), '消息正文完整保留');
    assert.ok(!autoInfo.text.includes('<heartbeat>') && !autoInfo.text.includes('<external_automation_run>') && !autoInfo.text.includes(autoId), '气泡内不得裸露原始 XML 标签与 automation_id');
    assert.ok(autoInfo.bodyTagged >= 2, '规划消息 body 应带 is-automation 标记');
    assert.equal(autoInfo.overflow, false, '规划卡片不得横向溢出');
    await new Promise(r => setTimeout(r, 150));
    await lanTarget.screenshot(join(ASSETS, '20261226-mobile-automation-format.png'));

    // 从手机端发送消息，经桌面 agentChat 与假 CLI 真实往返
    await lanTarget.run(`(() => {
      const ta = document.querySelector('#mComposerInput');
      ta.value = 'Codex直接对话测试';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.m-btn-send').click();
      return true;
    })()`);
    await lanTarget.wait(async () => lanTarget.run(`[...document.querySelectorAll('.m-msg-body')].some(e => e.textContent.includes('Codex会话内回复：已收到直接消息'))`), '手机端发消息后收到 Codex 回复');

    // H5 移动端 @ 智能体交接：输入区入口 -> 底部选择面板 -> 已选目标胶囊与「派发交接」按钮
    await lanTarget.run(`document.querySelector('.m-handoff-entry').click()`);
    await lanTarget.wait(async () => lanTarget.run(`document.querySelectorAll('.m-handoff-option').length >= 2`), '移动端交接目标面板加载');
    const handoffSheetInfo = await lanTarget.run(`(() => ({
      options: [...document.querySelectorAll('.m-handoff-option')].map(e => e.textContent),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }))()`);
    assert.ok(handoffSheetInfo.options.some(t => t.includes('新建 Codex 会话')), '移动端交接面板应包含新建 Codex 会话');
    assert.equal(handoffSheetInfo.overflow, false, '交接面板不得横向溢出');
    await lanTarget.run(`[...document.querySelectorAll('.m-handoff-option')].find(e => e.textContent.includes('新建 Codex 会话')).click()`);
    await lanTarget.wait(async () => lanTarget.run(`document.querySelectorAll('.m-handoff-chip').length >= 1 && document.querySelector('.m-btn-send')?.textContent === '派发交接'`), '移动端选择交接目标后按钮变为派发交接');
    await lanTarget.screenshot(join(ASSETS, '20261228-手机端交接入口.png'));
    await lanTarget.run(`document.querySelector('.m-handoff-sheet .m-sheet-head .m-btn-small')?.click()`);
    await lanTarget.wait(async () => lanTarget.run(`!document.querySelector('.m-sheet-mask')`), '关闭移动端交接面板');

    // 2) 公网中继通道：走 /ws/mobile -> Relay -> 桌面隧道完成配对与拉列表
    const pair2 = await bridgeCall('mwMobileAccessPairCode', {});
    assert.ok(pair2.relayUrl.startsWith(`http://127.0.0.1:${port}/`), '本地测试公网链接应指向测试中继');
    relayTarget = await ctx.openTarget(pair2.relayUrl, { width: 390, height: 844 });
    await relayTarget.wait(async () => relayTarget.run(`document.querySelectorAll('.m-session-row').length >= 1`), '中继通道手机端会话加载');
    const relayOk = await relayTarget.run(`document.body.innerText.includes('Codex 列表标题样例')`);
    assert.equal(relayOk, true, '中继通道应拉取到桌面会话');

    // 3) Relay 4009 防互顶：桌面被关闭 4009 后停止自动重连，弹窗出现「改用这台桌面接入」，点击后恢复在线
    await ctx.run(`document.querySelector('#mwMobileAccessBtn')?.click()`);
    await ctx.wait(async () => ctx.run(`document.querySelector('#mAccessDialog')?.open`));
    const hostRecBefore = [...relay.onlineHosts.values()][0];
    assert.ok(hostRecBefore, '测试中继上应有桌面宿主在线');
    hostRecBefore.peer.close(4009, 'replaced by newer connection');
    await ctx.wait(async () => {
      const st = await bridgeCall('mwMobileAccessStatus', {});
      return st.relay?.replaced === true && st.relay?.connected === false;
    });
    await ctx.wait(async () => ctx.run(`(() => { const b = document.querySelector('#mAccessTakeoverBar'); return b && !b.hidden && document.querySelector('#mAccessStatusRow')?.textContent.includes('已被另一实例接管'); })()`));
    // 等待超过基础退避时间，确认桌面没有自动重连互顶
    await new Promise(r => setTimeout(r, 1200));
    assert.equal(relay.onlineHosts.size, 0, '4009 后桌面不得自动重连互顶（中继上不应有任何新宿主上线）');
    await ctx.screenshot(join(ASSETS, '20261227-relay-replaced-takeover.png'));
    await ctx.click('#mAccessTakeoverBtn');
    await ctx.wait(async () => {
      const st = await bridgeCall('mwMobileAccessStatus', {});
      return st.relay?.connected === true && st.relay?.replaced === false;
    });
    await ctx.wait(async () => ctx.run(`document.querySelector('#mAccessTakeoverBar')?.hidden === true`));
    await ctx.run(`document.querySelector('#mAccessDialog')?.close()`);

    console.log('[smoke] 移动端局域网直连与中继通道端到端验证通过（含 4009 防互顶与手动接管）');
  } finally {
    await lanTarget?.close();
    await relayTarget?.close();
    await ctx.run(`document.querySelector('#mAccessDialog')?.close()`).catch(() => {});
    await relay.stop();
  }
}
