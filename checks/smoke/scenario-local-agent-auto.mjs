import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';

export async function runLocalAgentAutoScenario(ctx) {
  const { run, wait, mwButton, mwFill, screenshot } = ctx;
  const rootPath = realpathSync(ctx.home);
  await run("document.querySelector('#openMw').click()");
  await wait(() => run("document.querySelector('#mwLayout').hidden === false && document.querySelector('#drillLayout').hidden === true"));
  await run("document.querySelector('#mwNew').click()");
  await mwFill({ name: '自动接入验收集', root: rootPath });
  await wait(() => run("document.querySelector('#mwSpaces')?.selectedOptions?.[0]?.textContent === '自动接入验收集'"));
  const spaceId = await run("document.querySelector('#mwSpaces').value");
  const fresh = (await run(`window.agentHub.mwGet(${JSON.stringify(spaceId)})`)).data;
  assert.equal(fresh.sessions.length, 0, 'AGENTHUB_LOCAL_AGENT_AUTO=0 时新建项目集不自动写入会话，保证其它烟测隔离');
  await mwButton('Agent 团队');
  await wait(() => run("document.querySelector('.mw-local-agent-bar') !== null"));

  // 1. 默认开关读取数据库设置（默认开启），checkbox 切换真实持久化
  await wait(() => run("document.querySelector('.mw-local-agent-badge')?.textContent === '自动接入：开启'"));
  assert.equal(await run("document.querySelector('.mw-local-agent-auto-input').checked"), true);
  await run("document.querySelector('.mw-local-agent-auto-input').click()");
  await wait(() => run("document.querySelector('.mw-local-agent-badge')?.textContent === '自动接入：关闭'"));
  assert.equal((await run('window.agentHub.mwLocalAgentScan()')).data.enabled, false, '关闭开关写入 SQLite 设置');
  await run("document.querySelector('.mw-local-agent-auto-input').click()");
  await wait(() => run("document.querySelector('.mw-local-agent-badge')?.textContent === '自动接入：开启'"));

  // 2. 手动点击「立即扫描并接入」走同一自动接入逻辑（手动模式忽略自动开关）
  await run("document.querySelector('.mw-local-agent-scan-btn').click()");
  await wait(() => run("document.querySelector('.mw-local-agent-report')?.textContent.includes('已接入 Codex') && document.querySelector('.mw-local-agent-report')?.textContent.includes('豆包')"));

  const snap = (await run(`window.agentHub.mwGet(${JSON.stringify(spaceId)})`)).data;
  const codexMembers = snap.sessions.filter(s => s.agent === 'Codex');
  const doubaoMembers = snap.sessions.filter(s => s.agent === '豆包');
  assert.equal(codexMembers.length, 2, 'Codex 自动接入 1 管理会话 + 1 工作会话');
  assert.equal(doubaoMembers.length, 2, '豆包自动接入 1 管理会话 + 1 工作会话');
  assert.equal(codexMembers.filter(s => s.kind === 'master').length, 1);
  assert.equal(doubaoMembers.filter(s => s.kind === 'worker').length, 1);
  assert.equal(snap.sessions.some(s => /Claude/i.test(s.agent)), false, '无桥接适配器的 Claude 只展示探测结果不自动建会话');
  assert.equal(snap.cliBindings.length, 4, '自动接入的 4 个会话全部绑定 CLI');
  const expectedWorkdir = realpathSync(ctx.home);
  for (const member of [...codexMembers, ...doubaoMembers]) {
    const binding = snap.cliBindings.find(b => b.session === member.id);
    assert(binding, '成员存在绑定');
    assert.equal(binding.adapter, member.agent === '豆包' ? 'doubao' : 'codex');
    assert.equal(binding.cliSession, 'auto', '绑定 auto 独立新会话避免写锁');
    assert.equal(binding.workdir, expectedWorkdir);
  }

  const scanData = (await run('window.agentHub.mwLocalAgentScan()')).data;
  const claudeScan = scanData.localAgents.find(item => item.key === 'claude');
  assert(claudeScan && claudeScan.available && !claudeScan.autoSupported, '探测展示 Claude 但标记为不支持自动接入');

  const uiCheck = await run(`(() => {
    const teams = [...document.querySelectorAll('.mw-team')].map(t => ({ name: t.querySelector('h3')?.textContent, masters: t.querySelectorAll('.mw-master .mw-session').length, workers: t.querySelectorAll('.mw-workers .mw-session').length }));
    return { teams, bindingTexts: [...document.querySelectorAll('.mw-cli-binding-text')].map(el => el.textContent) };
  })()`);
  assert(uiCheck.teams.some(t => t.name === 'Codex' && t.masters === 1 && t.workers === 1), '拓扑渲染 Codex 分组');
  assert(uiCheck.teams.some(t => t.name === '豆包' && t.masters === 1 && t.workers === 1), '拓扑渲染豆包分组');
  assert(uiCheck.bindingTexts.filter(t => t.includes('自动新建独立会话')).length >= 4, '卡片显示 auto 绑定');

  if (screenshot) await screenshot('docs/修复记录/assets/20261225-local-agent-auto-onboard.png');
  if (screenshot) {
    await run(`[...document.querySelectorAll('.mw-team')].find(el => el.querySelector('h3')?.textContent.trim() === 'Codex')?.scrollIntoView({ block: 'start' })`);
    await new Promise(resolve => setTimeout(resolve, 150));
    await screenshot('docs/修复记录/assets/20261225-local-agent-auto-onboard-teams.png');
  }

  // 3. 自动绑定的 auto 会话经真实桥接（假 CLI）跑通收发并回填真实线程 ID
  await run(`[...document.querySelectorAll('.mw-bridge-actions button')].find(b => b.textContent === '启动桥接')?.click()`);
  await wait(() => run("document.querySelector('.mw-bridge-badge')?.textContent.startsWith('运行中')"));
  const codexMaster = codexMembers.find(s => s.kind === 'master');
  await run(`window.agentHub.mwMessage({ id: ${JSON.stringify(spaceId)}, sender: null, recipient: ${JSON.stringify(codexMaster.id)}, body: '自动新建独立会话验证' })`);
  await wait(() => run(`window.agentHub.mwGet(${JSON.stringify(spaceId)}).then(r => {
    const b = r.data.cliBindings.find(x => x.session === ${JSON.stringify(codexMaster.id)});
    return b && b.cliSession !== 'auto' && b.cliSession.length > 5;
  })`));
  await run(`[...document.querySelectorAll('.mw-bridge-actions button')].find(b => b.textContent === '停止桥接')?.click()`);
  await wait(() => run("document.querySelector('.mw-bridge-badge')?.textContent === '未启动'"));

  // 4. 恢复原项目集和菜单，避免影响后续场景
  await run(`(() => {
    const sel = document.querySelector('#mwSpaces');
    sel.value = ${JSON.stringify(ctx.space.id)};
    sel.dispatchEvent(new Event('change'));
  })()`);
  await wait(() => run(`document.querySelector('#mwSpaces').value === ${JSON.stringify(ctx.space.id)}`));
  // 恢复 runDrillScenario 结束时的演练视图，保持后续主题场景对 #openMw 背景色的原有前置假设
  await new Promise(r => setTimeout(r, 600));
  await run("document.querySelector('#openDrill').click()");
  await wait(async () => {
    const done = await run("document.querySelector('#drillLayout').hidden === false && document.querySelector('#openMw').getAttribute('aria-pressed') === 'false'");
    if (!done) await run("document.querySelector('#openDrill').click()");
    return done;
  });
}
