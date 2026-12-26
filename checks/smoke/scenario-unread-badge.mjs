import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const line = (timestamp, payload, type = 'response_item') => JSON.stringify({ timestamp, type, payload });

function sessionBody(id, title, extra = [], base = '2026-12-25T07:00:00.000Z') {
  const baseMs = Date.parse(base);
  const ts = sec => new Date(baseMs + sec * 1000).toISOString();
  return [
    line(ts(0), { id, session_id: id, timestamp: ts(0), cwd: '/tmp/fake-unread-smoke', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    line(ts(1), { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${title}，请核对未读角标用例` }] }),
    line(ts(2), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `${title} 的首轮基线回复。` }] }),
    ...extra,
  ].join('\n') + '\n';
}

export async function runUnreadBadgeScenario(ctx) {
  const { run, wait, screenshot, codexSessions } = ctx;
  const folder = join(codexSessions, '2026', '12', '25');
  const pathOf = id => join(folder, `rollout-${id}.jsonl`);
  await writeFile(pathOf('smoke-unread-alpha'), sessionBody('smoke-unread-alpha', '未读甲（1条新回复）'));
  await writeFile(pathOf('smoke-unread-beta'), sessionBody('smoke-unread-beta', '未读乙（2条新回复）'));
  await writeFile(pathOf('smoke-unread-keeper'), sessionBody('smoke-unread-keeper', '常驻查看会话'));

  // 开启同步（harness 内 AGENTHUB_CODEX_SESSIONS 指向隔离 fixture 目录）并做首轮基线同步
  const prev = await run("window.agentHub.mwAgentSessions({}).then(r => r.data.enabled)");
  await run("window.agentHub.mwAgentSessionsToggle({ enabled: true }).then(r => r.data)");
  await wait(() => run("window.agentHub.mwAgentSessions({}).then(r => r.data.sessions.some(s => s.external_id === 'smoke-unread-beta'))"));

  await run("document.querySelector('#openMw').getAttribute('aria-pressed') !== 'true' && document.querySelector('#openMw').click()");
  await wait(() => run("document.querySelector('#mwLayout')?.hidden === false"));
  await run("document.querySelector('.mw-menu-item[data-menu-key=\"agentSessions\"] .mw-menu-button').click()");
  await wait(() => run("document.querySelector('.mw-agent-sessions-page') !== null"));

  // 选中常驻查看会话 keeper，避免被自动打开的会话立刻把未读清掉
  await run(`[...document.querySelectorAll('.mw-agent-session-row')].find(r => r.dataset.sessionId?.endsWith('smoke-unread-keeper'))?.click()`);
  await wait(() => run("document.querySelector('.mw-agent-session-row[aria-current=\"true\"]')?.dataset.sessionId?.endsWith('smoke-unread-keeper') && document.querySelector('.mw-agent-session-row[aria-current=\"true\"]') !== null"));

  // alpha 追加 1 条助手回复，beta 追加 2 条助手回复（keeper 不动）
  const nowMs = Date.now();
  const extraTs = [
    line(new Date(nowMs - 4000).toISOString(), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '未读甲新增回复：核对结果有 1 处需要关注。' }] }),
  ];
  const extraBeta = [
    line(new Date(nowMs - 2000).toISOString(), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '未读乙第一条新回复。' }] }),
    line(new Date(nowMs - 1000).toISOString(), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '未读乙第二条新回复。' }] }),
  ];
  await writeFile(pathOf('smoke-unread-alpha'), sessionBody('smoke-unread-alpha', '未读甲（1条新回复）', extraTs));
  await writeFile(pathOf('smoke-unread-beta'), sessionBody('smoke-unread-beta', '未读乙（2条新回复）', extraBeta));
  await run("window.agentHub.mwAgentSessionsSync()");

  const rowSelector = ext => `[...document.querySelectorAll('.mw-agent-session-row')].find(r => r.dataset.sessionId?.endsWith(${JSON.stringify(ext)}))`;
  await wait(() => run(`Boolean(${rowSelector('smoke-unread-alpha')}?.dataset.unread === '1' && ${rowSelector('smoke-unread-beta')}?.dataset.unread === '2')`));

  // 切到「全部」类型页签并选中 keeper，验证左侧一级菜单角标与未读状态下列表仍单行不挤压
  await wait(() => run(`window.agentHub.mwAgentSessionUnread().then(r => {
    const b = document.querySelector('[data-menu-badge="agentSessions"]');
    return b && !b.hidden && Number(b.textContent) >= 3 && r.data.unreadMessages >= 3;
  })`));
  assert.equal(await run("getComputedStyle(document.querySelector('.mw-menu-unread:not([hidden])')).backgroundColor"), 'rgb(217, 48, 54)', '菜单未读角标使用主题未读红色');
  await run("document.querySelector('#mwAgentTypeTab-all')?.getAttribute('aria-selected') !== 'true' && document.querySelector('#mwAgentTypeTab-all')?.click()");
  await wait(() => run("document.querySelector('#mwAgentTypeTab-all')?.getAttribute('aria-selected') === 'true'"));
  assert.equal(await run(`(() => {
    const top = document.querySelector('.mw-agent-session-topbar');
    const lp = document.querySelector('.mw-agent-session-list-pane');
    const search = lp.querySelector('.mw-agent-session-search');
    return top.scrollWidth <= top.clientWidth + 1 && lp.scrollWidth <= lp.clientWidth + 1 && search.getBoundingClientRect().width >= 80;
  })()`), true, '存在未读角标时顶部单行与左侧筛选区均无横向溢出且搜索框完整可用');

  // 截图前明确选中 keeper，保证 alpha(1)/beta(2) 两个未读会话角标同时入镜
  if (await run(`!${rowSelector('smoke-unread-keeper')}?.getAttribute('aria-current')`)) {
    await run(`${rowSelector('smoke-unread-keeper')}?.click()`);
    await wait(() => run(`document.querySelector('.mw-agent-session-row[aria-current="true"]')?.dataset.sessionId?.endsWith('smoke-unread-keeper')`));
  }
  await run("const lp = document.querySelector('.mw-agent-session-list-pane'); if (lp) lp.scrollTop = 0;");
  await new Promise(resolve => setTimeout(resolve, 300));
  assert(await run(`Boolean(${rowSelector('smoke-unread-alpha')}?.dataset.unread === '1' && ${rowSelector('smoke-unread-beta')}?.dataset.unread === '2')`), '截图前两个未读会话角标计数仍在');
  const pillDiag = await run(`(() => {
    return ['smoke-unread-alpha', 'smoke-unread-beta'].map(ext => {
      const row = [...document.querySelectorAll('.mw-agent-session-row')].find(r => r.dataset.sessionId?.endsWith(ext));
      const pill = row?.querySelector('.mw-agent-unread-pill');
      const pr = pill?.getBoundingClientRect();
      const rr = row?.getBoundingClientRect();
      return { unread: row?.dataset.unread, hasPill: Boolean(pill), pillHidden: pill?.hidden, pw: pr?.width, ph: pr?.height, insideRow: pr ? pr.right <= rr.right + 1 : false };
    });
  })()`);
  assert(pillDiag.every(d => d.unread && d.hasPill && !d.pillHidden && d.pw >= 18 && d.ph >= 16 && d.insideRow), '未读行必须渲染可见且位于行内的红色未读胶囊');
  if (screenshot) await screenshot('docs/修复记录/assets/20261225-agent-unread-badge.png');

  // 筛选测试放在截图后（筛选会自动选中首个未读会话并触发查看清零）
  // 「只看未读」筛选只保留未读会话，取消筛选恢复
  await run("document.querySelector('.mw-agent-session-unread-only').click()");
  await wait(() => run("(() => { const rows = [...document.querySelectorAll('.mw-agent-session-row')]; return rows.length > 0 && rows.length <= 2 && rows.every(r => Number(r.dataset.unread || 0) > 0); })()"));
  assert.equal(await run("[...document.querySelectorAll('.mw-agent-session-row')].every(r => Number(r.dataset.unread || 0) > 0)"), true, '只看未读时列表全部带未读数');
  await run("document.querySelector('.mw-agent-session-unread-only').click()");
  await wait(() => run(`Boolean(${rowSelector('smoke-unread-keeper')})`));

  // 点击未读会话 alpha 打开详情后自动清零该行角标
  const beforeClick = (await run("window.agentHub.mwAgentSessionUnread()")).data.unreadMessages;
  await run(`${rowSelector('smoke-unread-alpha')}?.click()`);
  await wait(() => run(`window.agentHub.mwAgentSessionUnread().then(r => {
    const row = ${rowSelector('smoke-unread-alpha')};
    return r.data.unreadMessages < ${beforeClick} && row && !row.dataset.unread;
  })`));

  // 一键全部已读后菜单角标隐藏
  await run("[...document.querySelectorAll('.mw-agent-sessions-page button')].find(b => b.textContent === '全部已读')?.click()");
  await wait(() => run("document.querySelector('[data-menu-badge=\"agentSessions\"]').hidden === true && window.agentHub.mwAgentSessionUnread().then(r => r.data.unreadMessages === 0)"));

  if (!prev) await run("window.agentHub.mwAgentSessionsToggle({ enabled: false })");
  // 恢复 drill 视图，保持后续 local-agent-auto 点击 #openMw 的前置假设
  await run("document.querySelector('#openDrill').click()");
  await wait(() => run("document.querySelector('#drillLayout').hidden === false && document.querySelector('#openMw').getAttribute('aria-pressed') === 'false'"));
}
