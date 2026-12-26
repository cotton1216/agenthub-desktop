import assert from 'node:assert/strict';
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
    await ctx.click('#openMw');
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

    // 从手机端发送消息，经桌面 agentChat 与假 CLI 真实往返
    await lanTarget.run(`(() => {
      const ta = document.querySelector('#mComposerInput');
      ta.value = 'Codex直接对话测试';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('.m-btn-send').click();
      return true;
    })()`);
    await lanTarget.wait(async () => lanTarget.run(`[...document.querySelectorAll('.m-msg-body')].some(e => e.textContent.includes('Codex会话内回复：已收到直接消息'))`), '手机端发消息后收到 Codex 回复');

    // 2) 公网中继通道：走 /ws/mobile -> Relay -> 桌面隧道完成配对与拉列表
    const pair2 = await bridgeCall('mwMobileAccessPairCode', {});
    assert.ok(pair2.relayUrl.startsWith(`http://127.0.0.1:${port}/`), '本地测试公网链接应指向测试中继');
    relayTarget = await ctx.openTarget(pair2.relayUrl, { width: 390, height: 844 });
    await relayTarget.wait(async () => relayTarget.run(`document.querySelectorAll('.m-session-row').length >= 1`), '中继通道手机端会话加载');
    const relayOk = await relayTarget.run(`document.body.innerText.includes('Codex 列表标题样例')`);
    assert.equal(relayOk, true, '中继通道应拉取到桌面会话');

    console.log('[smoke] 移动端局域网直连与中继通道端到端验证通过');
  } finally {
    await lanTarget?.close();
    await relayTarget?.close();
    await ctx.run(`document.querySelector('#mAccessDialog')?.close()`).catch(() => {});
    await relay.stop();
  }
}
