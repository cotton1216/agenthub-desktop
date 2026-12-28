import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createDaemon } from '../../src/daemon.mjs';

export async function runProjectSetScenario(ctx) {
  const { home, run, wait, input, click, mwButton, mwFill, mwText } = ctx;

  assert.equal(await run("document.querySelector('header.app-header #mwNew')?.getBoundingClientRect().width>0 && document.querySelector('#mwSpaces').hidden"), true);
  await click('#mwNew');
  const root = await realpath(await mkdir(join(home, 'mw-workspace'), { recursive: true }));
  const agentsPath = join(root, 'AGENTS.md');
  Object.assign(ctx, { root, agentsPath });
  await mkdir(join(root, '.git'), { recursive: true });
  const repo = join(root, 'web');
  await mkdir(join(repo, '.git'), { recursive: true });
  await writeFile(join(repo, 'AGENTS.md'), '');
  await mkdir(join(root, 'index', 'sub'), { recursive: true });
  await writeFile(join(root, 'index.md'), '# 空间索引\n');
  await writeFile(join(root, 'index', 'repos.md'), '# 仓库索引\n\n| 仓库 | 说明 |\n| --- | --- |\n| web | 样例 |\n');
  await writeFile(join(root, 'index', 'tasks.md'), '');
  await writeFile(join(root, 'index', 'sub', 'guide.md'), '# 拆分规则\n');
  await writeFile(join(root, 'index', 'ignore.txt'), '不计入索引');
  assert.deepEqual(await run('[...document.querySelectorAll(\'#mwForm [name]\')].map(el=>el.name)'), ['name', 'root']);
  await mwFill({ root, name: 'M/W 项目集样例' });
  assert.match(await mwText(), /Agent 会话/);
  const spaceControl = () => run("({inHeader:!!document.querySelector('header.app-header #mwSpaces'),visible:!document.querySelector('#mwSpaceSwitch').hidden,selected:document.querySelector('#mwSpaces').selectedOptions[0]?.textContent})");
  assert.deepEqual(await spaceControl(), { inHeader: true, visible: true, selected: 'M/W 项目集样例' });
  assert.equal(await run("document.querySelector('#mwSpaceTitle').textContent"), 'M/W 项目集样例');
  assert.equal(await run("document.querySelector('#mwBody h1') === null"), true);
  assert.equal((await spaceControl()).visible, true);
  assert.equal(await run("document.querySelector('#mwNew').getBoundingClientRect().width>0"), true);
  assert.equal(await run("document.querySelector('#openDrill') === null"), true, '顶栏不再展示接入演练切换按钮');
  assert.equal(await run("document.querySelector('#openMw') === null"), true, '顶部不再展示冗余的项目集空间按钮');

  const menuOrder = () => run("[...document.querySelectorAll('#mwMenu > [data-menu-key]')].map(el=>el.dataset.menuKey)");
  const dragMenu = (from, to, after) => run(`(()=>{
    const menu=document.querySelector('#mwMenu');
    const handle=menu.querySelector('[data-menu-key="${from}"] .mw-menu-drag');
    const target=menu.querySelector('[data-menu-key="${to}"]');
    const dt=new DataTransfer();
    handle.dispatchEvent(new DragEvent('dragstart',{bubbles:true,cancelable:true,dataTransfer:dt}));
    const rect=target.getBoundingClientRect();
    const y=${after} ? rect.bottom-1 : rect.top+1;
    target.dispatchEvent(new DragEvent('dragover',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:y}));
    target.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt,clientY:y}));
    handle.dispatchEvent(new DragEvent('dragend',{bubbles:true,cancelable:true,dataTransfer:dt}));
    return [...menu.children].map(el=>el.dataset.menuKey);
  })()`);
  const defaultMenuOrder = ['agentSessions', 'worktrees', 'notices', 'index'];
  assert.deepEqual(await menuOrder(), defaultMenuOrder);
  assert.equal(await run("document.querySelectorAll('#mwMenu .mw-menu-drag').length"), 4);
  assert.equal(await run("[...document.querySelectorAll('#mwMenu .mw-menu-drag')].every(el=>el.draggable && el.getAttribute('role')==='button' && el.tabIndex===0)"), true);
  assert.equal(await run("document.querySelector('#mwMenu > [data-menu-key=agentSessions] > button')?.textContent"), 'Agent 会话');
  assert.equal(await run("[...document.querySelectorAll('#mwMenu > [data-menu-key] > button')].map(b=>b.textContent).join('|')"), 'Agent 会话|工作区看板|消息|Agents 列表', '侧栏仅保留定型的核心菜单');
  assert.deepEqual(await dragMenu('notices', 'agentSessions', false), ['notices', 'agentSessions', 'worktrees', 'index']);
  assert.deepEqual(await run("JSON.parse(localStorage.getItem('mw.menuOrder'))"), ['notices', 'agentSessions', 'worktrees', 'index']);
  await run(`document.querySelector('[data-menu-key="notices"] .mw-menu-drag').focus(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))`);
  assert.deepEqual(await menuOrder(), ['agentSessions', 'notices', 'worktrees', 'index']);
  assert.equal(await run("document.activeElement?.closest('[data-menu-key]')?.dataset.menuKey"), 'notices');
  await dragMenu('notices', 'agentSessions', false);
  assert.deepEqual(await menuOrder(), ['notices', 'agentSessions', 'worktrees', 'index']);
  await dragMenu('agentSessions', 'notices', false);
  assert.deepEqual(await menuOrder(), ['agentSessions', 'notices', 'worktrees', 'index']);
  // 旧 localStorage 里已下线的 team/board/rules 等键自动清理
  await run("localStorage.setItem('mw.menuOrder', JSON.stringify(['team','board','rules','index'])); true");
  await ctx.reloadPage();
  await wait(() => run("document.querySelectorAll('#mwMenu > .mw-menu-item').length === 4 && document.querySelector('#mwSpaceTitle')?.textContent === 'M/W 项目集样例'"));
  assert.deepEqual(await menuOrder(), ['index', 'agentSessions', 'worktrees', 'notices'], '旧菜单顺序中的下线键被剔除并补齐默认项');
  assert.deepEqual(await dragMenu('index', 'agentSessions', true), ['agentSessions', 'index', 'worktrees', 'notices']);
  await run("localStorage.setItem('mw.menuOrder', JSON.stringify(['agentSessions','notices','index','worktrees'])); true");
  await ctx.reloadPage();
  await wait(() => run("document.querySelectorAll('#mwMenu > .mw-menu-item').length === 4 && document.querySelector('#mwSpaceTitle')?.textContent === 'M/W 项目集样例'"));
  const sidebarState = () => run(`(() => {
    const layout=document.querySelector('#mwLayout');
    const aside=layout.querySelector('aside');
    const toggle=document.querySelector('#mwSidebarToggle');
    const label=document.querySelector('#mwMenu .mw-menu-label');
    const icon=document.querySelector('#mwMenu .mw-menu-icon');
    return {
      collapsed: layout.classList.contains('is-sidebar-collapsed'),
      asideWidth: Math.round(aside.getBoundingClientRect().width),
      toggleExpanded: toggle.getAttribute('aria-expanded'),
      toggleLabel: toggle.getAttribute('aria-label'),
      labelVisible: !!label && label.getBoundingClientRect().width>0,
      iconVisible: !!icon && icon.getBoundingClientRect().width>0,
      stored: localStorage.getItem('mw.sidebarCollapsed'),
    };
  })()`);
  assert.deepEqual(await sidebarState(), {
    collapsed: false, asideWidth: 230, toggleExpanded: 'true', toggleLabel: '收起菜单栏',
    labelVisible: true, iconVisible: true, stored: null,
  }, '侧栏默认展开并显示菜单图标与文字');
  await click('#mwSidebarToggle');
  const collapsedState = await sidebarState();
  assert.equal(collapsedState.collapsed, true, '点击收起按钮后侧栏收起');
  assert.equal(collapsedState.asideWidth, 62, '收起后侧栏收窄为图标栏');
  assert.equal(collapsedState.toggleExpanded, 'false');
  assert.equal(collapsedState.toggleLabel, '展开菜单栏');
  assert.equal(collapsedState.labelVisible, false, '收起后隐藏菜单文字');
  assert.equal(collapsedState.iconVisible, true, '收起后保留菜单图标');
  assert.equal(collapsedState.stored, '1');
  assert.equal(await run("document.querySelectorAll('#mwMenu > .mw-menu-item').length"), 4, '收起后保留 4 个核心菜单入口');
  assert.equal(await run("document.querySelector('#mwMenu > [data-menu-key=notices] > button')?.title"), '消息');
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-sidebar-collapsed.png');
  await run("document.querySelector('#mwMenu > [data-menu-key=notices] > button').click()");
  await wait(() => run("document.querySelector('.mw-notices-page') !== null"));
  assert.equal((await sidebarState()).collapsed, true, '收起状态点击图标切页后保持收起');
  await run('location.reload()');
  await new Promise(resolve => setTimeout(resolve, 900));
  await wait(() => run("document.querySelectorAll('#mwMenu > .mw-menu-item').length === 4 && document.querySelector('#mwSpaceTitle')?.textContent === 'M/W 项目集样例'"));
  assert.equal((await sidebarState()).collapsed, true, '重载后保持侧栏收起状态');
  assert.equal((await sidebarState()).iconVisible, true);
  await click('#mwSidebarToggle');
  assert.deepEqual(await sidebarState(), {
    collapsed: false, asideWidth: 230, toggleExpanded: 'true', toggleLabel: '收起菜单栏',
    labelVisible: true, iconVisible: true, stored: '0',
  }, '点击展开按钮恢复完整菜单栏');

  // 顶栏支持收起为细条并持久化，收起后保留展开按钮与品牌标识
  const headerState = () => run(`(() => {
    const header=document.querySelector('#appHeader');
    const layout=document.querySelector('#mwLayout');
    const toggle=document.querySelector('#mwHeaderToggle');
    const r=el=>el?el.getBoundingClientRect():{width:0,height:0};
    return {
      collapsed: document.documentElement.classList.contains('is-header-collapsed'),
      headerHeight: Math.round(r(header).height),
      layoutHeight: Math.round(r(layout).height),
      newVisible: r(document.querySelector('#mwNew')).width>0,
      prefsVisible: r(document.querySelector('.app-preferences')).width>0,
      toggleVisible: r(toggle).width>0,
      toggleExpanded: toggle.getAttribute('aria-expanded'),
      toggleLabel: toggle.getAttribute('aria-label'),
      stored: localStorage.getItem('mw.headerCollapsed'),
    };
  })()`);
  const hExpanded = await headerState();
  assert.deepEqual([hExpanded.collapsed, hExpanded.newVisible, hExpanded.prefsVisible, hExpanded.toggleVisible, hExpanded.stored], [false, true, true, true, null], '顶栏默认展开');
  assert.ok(hExpanded.headerHeight > 50, '展开顶栏保持原有高度');
  await click('#mwHeaderToggle');
  const hCollapsed = await headerState();
  assert.equal(hCollapsed.collapsed, true);
  assert.ok(hCollapsed.headerHeight <= 32, '收起后顶栏压缩为细条');
  assert.equal(hCollapsed.newVisible, false, '收起后隐藏新建项目集与偏好控件');
  assert.equal(hCollapsed.prefsVisible, false, '收起后隐藏主题与项目集偏好控件');
  assert.equal(hCollapsed.toggleVisible, true, '收起后仍显示展开顶栏按钮');
  assert.deepEqual([hCollapsed.toggleExpanded, hCollapsed.toggleLabel, hCollapsed.stored], ['false', '展开顶栏', '1']);
  assert.ok(hCollapsed.layoutHeight > hExpanded.layoutHeight + 30, '收起后下方工作区获得更多高度');
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-header-collapsed.png');
  await run('location.reload()');
  await new Promise(resolve => setTimeout(resolve, 900));
  await wait(() => run("document.querySelector('#mwHeaderToggle') && document.querySelector('#mwSpaceTitle')?.textContent === 'M/W 项目集样例'"));
  assert.equal((await headerState()).collapsed, true, '重载后首帧保持顶栏收起状态');
  await click('#mwHeaderToggle');
  const hRestored = await headerState();
  assert.deepEqual([hRestored.collapsed, hRestored.newVisible, hRestored.prefsVisible, hRestored.stored], [false, true, true, '0'], '点击展开按钮恢复完整顶栏');
  assert.ok(Math.abs(hRestored.headerHeight - hExpanded.headerHeight) <= 2, '展开后顶栏高度恢复');
  await ctx.openMwPage('requests');
  await wait(() => run("document.body.innerText.includes('发布需求')"));

  await mwButton('＋ 发布需求');
  await mwFill({ title: '样例需求', body: '整理并核对虚构记录。' });
  assert.match(await mwText(), /待委派拆解/);
  await ctx.openMwPage('plan');
  await mwButton('准备本轮拆解');
  await wait(() => run("document.querySelector('#mwForm [name=requirements]')!==null"));
  await click('#mwClose');
  await ctx.openMwPage('index');
  assert.match(await mwText(), /Agents 列表/);
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261228-菜单精简与规则整合.png');
  assert.equal(await run("[...document.querySelectorAll('.mw-agents-head button')].some(b=>b.textContent.includes('选择本机'))"), false);
  assert.equal(await run(`(()=>{
    const head=document.querySelector('.mw-agents-head');
    const center=el=>{const r=el.getBoundingClientRect();return r.top+r.height/2;};
    const refresh=[...head.querySelectorAll('button')].find(b=>b.textContent==='刷新');
    return Math.abs(center(head.querySelector('h2'))-center(refresh))<4
      && Math.abs(center(head.querySelector('.mw-index-stats'))-center(refresh))<4;
  })()`), true, 'Agents 列表标题、统计与刷新同一行');
  assert.equal(await run("[...document.querySelectorAll('#mwMenu button')].filter(b=>b.textContent==='Agents 列表').length"), 1);
  assert.equal(await run("document.querySelector('.mw-submenu-toggle') === null && document.querySelector('#mwAgentsSubmenu') === null"), true, 'Agents 列表不再有侧栏子菜单');
  assert.equal(await run("document.querySelector('#mwMenu > [data-menu-key=index].mw-menu-item > button')?.textContent"), 'Agents 列表');
  assert.equal(await run("document.querySelectorAll('#mwMenu > .mw-menu-item').length"), 4);
  assert.deepEqual(await run("[...document.querySelectorAll('.mw-index-row button[data-agents-root], .mw-index-row button[data-agents-state]')].map(b=>b.dataset.agentsState)"), ['missing', 'empty']);
  assert.equal(await run("document.querySelectorAll('.mw-index-row button.is-empty').length"), 2);
  assert.equal(await run("getComputedStyle(document.querySelector('.mw-index-row button[data-agents-state=empty]')).borderStyle"), 'dashed');
  assert.equal(await run("document.querySelector('.mw-index-row button[data-agents-state=empty]') !== null"), true);
  assert.equal(await run("document.querySelector('.mw-index-root button[data-agents-root]') !== null && document.querySelector('.mw-index-root').innerText.includes('根目录')"), true);
  const rowBackgrounds = () => run("[...document.querySelectorAll('.mw-index-row')].slice(0,2).map(row=>getComputedStyle(row).backgroundColor)");
  const [firstRowBg, secondRowBg] = await rowBackgrounds();
  assert.notEqual(firstRowBg, secondRowBg, 'Agents 列表行应有斑马线效果');
  await ctx.hover('.mw-index-row:nth-child(2)');
  assert.equal(await wait(async () => {
    if ((await rowBackgrounds())[1] !== secondRowBg) return true;
    await ctx.hover('.mw-index-row:nth-child(2)');
    return (await rowBackgrounds())[1] !== secondRowBg;
  }), true, '光标所在行高亮');
  await ctx.moveMouse(1, 1);
  const statsText = () => run("document.querySelector('.mw-index-stats').innerText");
  assert.match(await statsText(), /扫描项目\s*2/);
  assert.match(await statsText(), /非空\s*0/);
  assert.match(await statsText(), /空\s*2/);
  assert.doesNotMatch(await run("document.querySelector('#mwMenu').innerText"), /根目录项目|AGENTS\\.md/);
  assert.match(await mwText(), /web/);
  const visibleIndexActions = () => run("[...document.querySelectorAll('.mw-index-row button')].filter(b=>b.checkVisibility({contentVisibilityAuto:true}) && b.getBoundingClientRect().width>0).map(b=>b.textContent)");
  assert.deepEqual(await visibleIndexActions(), ['AGENTS.md', 'AGENTS.md']);
  await click('.mw-index-more summary');
  assert.deepEqual(await visibleIndexActions(), ['AGENTS.md', 'AGENTS.md', '扫描此索引目录', '更换路径', '移出索引']);
  await click('.mw-index-more summary');
  assert.equal(await run(`(()=>{
    const list=document.querySelector('.mw-index-list');
    const head=document.querySelector('.mw-agents-head');
    const main=document.querySelector('#mwMain');
    const before=head.getBoundingClientRect().top;
    const sample=list.querySelector('.mw-index-row');
    for(let i=0;i<30;i++) list.append(sample.cloneNode(true));
    list.scrollTop=list.scrollHeight;
    const after=head.getBoundingClientRect().top;
    return getComputedStyle(main).overflowY==='hidden'
      && getComputedStyle(list).overflowY==='auto'
      && !list.contains(head)
      && list.scrollTop>0 && Math.abs(after-before)<1;
  })()`), true, 'Agents 列表滚动时标题与刷新行保持固定');
  await ctx.openMwPage('index');

  await runProjectAgentsEditor(ctx);
  await runRulesIndexPage(ctx);
  await runAgentSessionsPage(ctx);
  await runProjectTeamFlow(ctx);
}

async function runAgentSessionsPage(ctx) {
  const { run, wait, mwButton, mwText } = ctx;
  await ctx.openMwPage('team');
  await wait(() => run("document.querySelector('.mw-topology') !== null"));
  assert.equal(await run("document.querySelector('.mw-agent-workspace')"), null, '不再保留 Agent 协作外壳');
  assert.equal(await run("document.querySelector('.mw-agent-tabs')"), null, '团队与会话不再作为页内横向 tab');
  assert.equal(await run("document.querySelector('#mwMenu > [data-menu-key=team]') === null"), true, '团队入口不在侧栏展示');
  assert.equal(await run("document.querySelector('.mw-topology h2')?.textContent"), 'Agent 团队');
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-agent-team-menu.png');
  await mwButton('Agent 会话');
  await wait(() => run("document.querySelector('.mw-agent-sessions-page') !== null"));
  assert.match(await mwText(), /Agent 会话/);
  assert.doesNotMatch(await mwText(), /把本机 Agent 会话同步到 Hub/, '默认自动同步开启后不再展示手动启用引导卡');
  assert.deepEqual(await run("[...document.querySelectorAll('.mw-agent-type-tab')].map(b=>b.textContent)"), ['全部', 'Codex', '豆包', 'WorkBuddy', '如意']);
  assert.equal(await run("document.querySelector('.mw-agent-type-tab[data-agent-type=all]')?.getAttribute('aria-selected')"), 'true');
  assert.equal(await run("document.querySelector('.mw-agent-sessions-onboarding') === null"), true, '自动同步开启时不显示手动启用引导卡');
  assert.match(await run("document.querySelector('.mw-agent-sessions-page .mw-index-stats').innerText"), /同步\s*自动/, '同步状态徽标显示自动');
  assert.equal(await run("document.querySelector('#mwMenu > [data-menu-key=agentSessions] > button')?.getAttribute('aria-current')"), 'true', '点击会话一级菜单后高亮');
  assert.equal(await run("document.querySelector('.mw-agent-tabs')"), null);
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-agent-sessions-menu.png');
  await ctx.openMwPage('team');
  await wait(() => run("document.querySelector('.mw-topology') !== null"));
  assert.equal(await run("document.querySelector('#mwMenu > [data-menu-key=team]') === null"), true);
  await mwButton('Agent 会话');
  await wait(() => run("document.querySelector('.mw-agent-sessions-page') !== null"));
  assert.equal(await run("[...document.querySelectorAll('.mw-agent-sessions-page button')].some(b=>['启用会话同步','立即同步','关闭同步'].includes(b.textContent))"), false, '页头移除手动立即同步按钮，由后台自动同步负责');
  // 云端同步弹窗：展示自动同步状态与网页查看入口，不再并列三个手动推送/拉取按钮
  await run("document.querySelector('.mw-cloud-entry-btn').click()");
  await wait(() => run("document.querySelector('.csm-overlay .csm-statusbar') !== null"));
  const cloudBar = await run(`(() => {
    const bar = document.querySelector('.csm-statusbar');
    const labels = [...bar.querySelectorAll('button')].map(b => b.textContent);
    return { leftText: bar.querySelector('.csm-status-left')?.textContent?.trim() || '', labels, hasWebBtn: !!bar.querySelector('.csm-web-btn'), hasNowBtn: !!bar.querySelector('.csm-sync-now-btn') };
  })()`);
  assert.ok(cloudBar.leftText.length > 4, '云端状态栏展示自动同步状态文本');
  assert.equal(cloudBar.labels[0], '同步设置', '云端状态栏首按钮为同步设置');
  assert.equal(cloudBar.labels.at(-1), '网页查看 ↗', '云端状态栏末按钮为网页查看');
  assert.ok(cloudBar.labels.length <= 3, '云端状态栏不再并列三个手动推送/拉取按钮');
  assert.equal(cloudBar.labels.some(l => /立即推送|仅拉取|双向同步/.test(l)), false);
  assert.equal(cloudBar.hasWebBtn, true);
  assert.equal(cloudBar.hasNowBtn, cloudBar.labels.includes('立即同步'), '已配置云端令牌时展示立即同步兜底按钮');
  await run("document.querySelector('.csm-close').click()");
  await wait(() => run("document.querySelector('.csm-overlay') === null"));

  await run("window.agentHub.mwAgentSessionsSync().then(()=>true)");
  await run("[...document.querySelectorAll('.mw-agent-sessions-page button')].find(b=>b.textContent==='刷新')?.click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 3"), true);
  assert.equal(await run("document.querySelectorAll('.mw-agent-session-row[data-agent-type=codex]').length"), 1);
  assert.equal(await run("document.querySelectorAll('.mw-agent-session-row[data-agent-type=doubao]').length"), 2);
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=codex]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 1 && document.querySelector('.mw-agent-transcript') !== null"));
  assert.equal(await run("document.querySelector('.mw-agent-session-row .mw-agent-type-pill.is-codex')?.textContent"), 'Codex');
  assert.match(await run("document.querySelector('.mw-agent-session-list-pane .mw-agent-list-stats').innerText"), /会话\s*1/);
  assert.match(await run("document.querySelector('.mw-agent-session-list-pane .mw-agent-list-stats').innerText"), /消息\s*3/);
  assert.match(await mwText(), /冒烟样例：核对虚构记录/);
  assert.equal(await run("document.querySelector('.mw-agent-session-row .mw-agent-session-title').textContent"), 'Codex 列表标题样例', '会话标题优先使用 Codex 列表名称');
  const pillPlacement = await run(`(() => {
    const top=document.querySelector('.mw-agent-session-row .mw-agent-session-row-top');
    const rowPill=top?.querySelector('.mw-agent-type-pill');
    const rowTitle=top?.querySelector('.mw-agent-session-title');
    const headMeta=document.querySelector('.mw-agent-session-detail-head > .mw-agent-session-chips');
    const detailPill=headMeta?.querySelector('.mw-agent-type-pill');
    const detailName=document.querySelector('.mw-agent-session-detail-title h3');
    const rowTime=document.querySelector('.mw-agent-session-row .mw-agent-session-time');
    const pr=rowPill?.getBoundingClientRect(), tr=rowTitle?.getBoundingClientRect();
    const dpr=detailPill?.getBoundingClientRect(), dnr=detailName?.getBoundingClientRect();
    return {
      rowFirstIsPill: top?.firstElementChild === rowPill,
      rowPillBeforeTitle: !!pr && !!tr && pr.right <= tr.left + 0.5,
      detailFirstIsPill: headMeta?.firstElementChild === detailPill,
      detailPillBeforeTitle: !!dpr && !!dnr && dpr.right <= dnr.left + 0.5,
      detailNoCountChip: ![...document.querySelectorAll('.mw-agent-session-detail-head .mw-agent-chip')].some(el => el.textContent.trim().endsWith('条')),
      rowShowsCount: (rowTime?.textContent || '').split('·')[0].trim().endsWith('条'),
      detailName: detailName?.textContent,
    };
  })()`);
  assert.deepEqual(pillPlacement, {
    rowFirstIsPill: true,
    rowPillBeforeTitle: true,
    detailFirstIsPill: true,
    detailPillBeforeTitle: true,
    detailNoCountChip: true,
    rowShowsCount: true,
    detailName: 'Codex 列表标题样例',
  }, '详情头部去掉消息数并把类型胶囊放最前；消息数保留在会话列表行展示');
  const compactHead = await run(`(() => {
    const head = document.querySelector('.mw-agent-session-detail-head');
    const pane = document.querySelector('.mw-agent-session-detail-pane');
    const h = head.getBoundingClientRect(), pr = pane.getBoundingClientRect();
    const kids = [...head.children].map(el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    return {
      position: getComputedStyle(head).position,
      height: h.height,
      fontSize: parseFloat(getComputedStyle(head.querySelector('h3')).fontSize),
      sameLine: kids.every(k => Math.abs(k.top - kids[0].top) < 2),
      noOverlap: head.children.length === 3 && head.children[0].getBoundingClientRect().right <= head.children[1].getBoundingClientRect().left + 0.5 && head.children[1].getBoundingClientRect().right <= head.children[2].getBoundingClientRect().left + 0.5,
      pinnedTopOffset: Math.abs(h.top - pr.top),
      noCwdRow: !document.querySelector('.mw-agent-session-cwd-full'),
    };
  })()`);
  assert.equal(compactHead.position, 'sticky', '会话详情头部吸顶固定');
  assert.ok(compactHead.height <= 48 && compactHead.fontSize <= 14 && compactHead.sameLine && compactHead.noOverlap && compactHead.pinnedTopOffset <= 2 && compactHead.noCwdRow, '会话详情头部为单行小字紧凑布局: ' + JSON.stringify(compactHead));
  if (ctx.screenshot) {
    await run("document.querySelector('.mw-agent-session-detail-pane').scrollTop = 0");
    await new Promise(resolve => setTimeout(resolve, 120));
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-session-pill.png');
    await run("document.querySelector('.mw-agent-session-detail-pane').scrollTop = document.querySelector('.mw-agent-session-detail-pane').scrollHeight");
  }
  assert.equal(await run("document.querySelector('.mw-agent-session-row').dataset.pinned"), '1', 'Codex is_pinned=1 同步为 Hub 会话置顶');
  assert.equal(await run("document.querySelector('.mw-agent-session-row .mw-agent-session-pin')?.getAttribute('aria-pressed')"), 'true');
  assert.equal(await run("document.querySelector('.mw-agent-detail-pin')?.classList.contains('is-pinned')"), true, '详情头部同步显示置顶按钮状态');
  const pinnedBgCheck = await run(`(() => {
    const rows = [...document.querySelectorAll('.mw-agent-session-row')];
    const p = rows.find(r => r.classList.contains('is-pinned'));
    if (!p) return { ok: false, reason: 'no-pinned-row', count: rows.length };
    p.style.transition = 'none';
    const pBg = getComputedStyle(p).backgroundColor;
    p.classList.remove('is-pinned');
    const normalBg = getComputedStyle(p).backgroundColor;
    p.classList.add('is-pinned');
    const restoredBg = getComputedStyle(p).backgroundColor;
    p.style.transition = '';
    // 校验偶数行置顶选择器同样能压过 orca-skin 的 nth-child(even) 透明底规则
    return { pBg, normalBg, restoredBg, ok: pBg !== 'rgba(0, 0, 0, 0)' && pBg !== normalBg && restoredBg === pBg };
  })()`);
  assert.equal(pinnedBgCheck.ok, true, '置顶会话行背景色与非置顶行明确区分 '+JSON.stringify(pinnedBgCheck));
  await run("document.querySelector('.mw-agent-session-row .mw-agent-session-pin').click()");
  await wait(() => run("document.querySelector('.mw-agent-session-row')?.dataset.pinned === '0'"));
  assert.equal(await run("window.agentHub.mwAgentSessionsSync().then(r=>r.data.sessions.find(s=>s.agent_type==='codex').pinned)"), 0, '手动取消置顶后再次同步 Codex 不被覆盖');
  assert.equal(await run("window.agentHub.mwAgentSessionsSync().then(r=>r.data.sessions.find(s=>s.agent_type==='codex').source_pinned)"), 1);
  assert.equal(await run("document.querySelectorAll('.mw-agent-message').length"), 3);
  const bubbleCheck = await run(`(() => {
    const u = document.querySelector('.mw-agent-message.is-user');
    const a = document.querySelector('.mw-agent-message.is-assistant');
    const csU = getComputedStyle(u), csA = getComputedStyle(a);
    return { uBg: csU.backgroundColor, aBg: csA.backgroundColor, aBorder: parseFloat(csA.borderTopWidth), uAlign: csU.alignSelf, aAlign: csA.alignSelf, aRadius: csA.borderTopLeftRadius };
  })()`);
  assert.equal(bubbleCheck.uAlign, 'flex-end', '用户消息气泡靠右');
  assert.equal(bubbleCheck.aAlign, 'flex-start', '助手消息气泡靠左');
  assert.ok(bubbleCheck.aBg !== 'rgba(0, 0, 0, 0)' && bubbleCheck.uBg !== bubbleCheck.aBg, '用户与助手气泡背景非透明且互相区分 '+JSON.stringify(bubbleCheck));
  assert.ok(bubbleCheck.aBorder >= 1 && bubbleCheck.aRadius !== '0px', '助手消息具备卡片气泡描边与圆角');
  const transcript = await run("document.querySelector('.mw-agent-transcript').innerText");
  assert.match(transcript, /用户/);
  assert.match(transcript, /Codex/);
  assert.match(transcript, /\[已隐藏\]/);
  assert.doesNotMatch(transcript, /smoke-secret-token-1234567890|开发系统指令不应同步|tool-secret/);
  assert.deepEqual(await run(`(()=>{
    const body=document.querySelector('.mw-agent-message.is-assistant .mw-agent-message-body');
    return {
      strong: [...body.querySelectorAll('strong')].map(el=>el.textContent),
      items: [...body.querySelectorAll('li')].map(el=>el.textContent),
      headers: [...body.querySelectorAll('th')].map(el=>el.textContent),
      links: [...body.querySelectorAll('.markdown-preview-link')].map(el=>el.textContent),
      code: body.querySelector('code')?.textContent,
      breaks: body.querySelectorAll('br').length,
      linksAsAnchors: body.querySelectorAll('a').length,
      images: body.querySelectorAll('img').length,
      scripts: body.querySelectorAll('script').length,
      escapedRawHtml: body.textContent.includes('<script>raw-html</script>'),
    };
  })()`), { strong: ['已完成'], items: ['只读展示', '脱敏处理'], headers: ['项', '状态'], links: ['详情'], code: 'code', breaks: 1, linksAsAnchors: 0, images: 0, scripts: 0, escapedRawHtml: true }, '会话正文按只读 Markdown 富文本渲染且不执行原始 HTML');
  assert.equal(await run("document.querySelectorAll('.mw-agent-message textarea, .mw-agent-message input, .mw-agent-message button, .mw-agent-message [contenteditable]').length"), 0, '会话详情只读');
  assert.equal(await run(`(()=>{
    const list=document.querySelector('.mw-agent-session-list-pane');
    const scroll=document.querySelector('.mw-agent-session-list-scroll');
    const header=document.querySelector('.mw-agent-session-list-header');
    const detail=document.querySelector('.mw-agent-session-detail-pane');
    const top=document.querySelector('.mw-agent-session-topbar');
    const head=top?.querySelector('.mw-agents-head');
    const tabs=document.querySelector('.mw-agent-type-tabs');
    return getComputedStyle(list).overflowY==='hidden' && getComputedStyle(scroll).overflowY==='auto' && getComputedStyle(detail).overflowY==='auto' && !list.contains(head) && header && !header.contains(scroll) && list.contains(tabs) && !scroll.contains(tabs) && !top.contains(tabs);
  })()`), true, '类型筛选移入左侧会话列表，同步操作留在顶部工具栏，列表与详情独立滚动');
  assert.equal(await run(`(() => {
    const list=document.querySelector('.mw-agent-session-list-pane');
    const tabs=list?.querySelector('.mw-agent-type-tabs');
    const search=list?.querySelector('.mw-agent-session-search');
    const pinned=list?.querySelector('.mw-agent-session-pinned-filter');
    const stats=list?.querySelector('.mw-agent-list-stats');
    if (!tabs || !search || !pinned || !stats) return false;
    const tr=tabs.getBoundingClientRect(), sr=search.getBoundingClientRect(), pr=pinned.getBoundingClientRect();
    const tabsBg=getComputedStyle(tabs).backgroundColor;
    return stats.textContent.includes('会话') && stats.textContent.includes('消息')
      && tr.bottom <= sr.top + 1
      && Math.abs((sr.top+sr.height/2)-(pr.top+pr.height/2)) < 4
      && tabs.firstElementChild?.classList.contains('mw-agent-type-tab')
      && tabsBg !== 'rgba(0, 0, 0, 0)'
      && list.scrollWidth <= list.clientWidth + 1;
  })()`), true, '会话/消息统计、类型标签、搜索框与只看置顶全部收敛在左侧会话列表且类型标签栏带背景色');
  assert.equal(await run("document.querySelector('.mw-agent-sessions-note').hidden"), true, '状态说明不再单独占一行');
  assert.match(await run("document.querySelector('.mw-agent-sessions-page .mw-index-stats > span:last-child').title"), /本地会话表 3 条/, '同步统计悬停提示保留本地会话表与最近更新信息');
  const oneLineTopbar = await run(`(() => {
    const top = document.querySelector('.mw-agent-session-topbar');
    const h = top?.querySelector('.mw-agents-head');
    const bar = top?.querySelector('.mw-agent-session-toolbar');
    const auto = bar?.querySelector('.mw-agent-session-autosync');
    const btns = [...(h?.querySelectorAll('.actions button') || [])];
    if (!top || !h || !bar || !auto) return { ok: false, why: 'missing' };
    const centerY = r => r.top + r.height / 2;
    const hc = centerY(h.getBoundingClientRect()), bc = centerY(bar.getBoundingClientRect());
    const btnDelta = Math.max(0, ...btns.map(b => Math.abs(centerY(b.getBoundingClientRect()) - hc)));
    return {
      ok: Math.abs(hc - bc) < 4 && btnDelta < 4,
      position: getComputedStyle(top).position,
      wrap: getComputedStyle(top).flexWrap,
      height: top.getBoundingClientRect().height,
      noTabsInTop: !top.querySelector('.mw-agent-type-tabs') && !top.querySelector('.mw-agent-session-search'),
      noHorizOverflow: top.scrollWidth <= top.clientWidth + 1, avail: top.clientWidth, need: top.scrollWidth,
      autoWidth: auto.getBoundingClientRect().width,
      allInside: (() => {
        const trTop = top.getBoundingClientRect();
        const els = [...h.querySelectorAll('.mw-index-stats > span, .actions button'), auto].filter(el => getComputedStyle(el).display !== 'none');
        const boxes = els.map(el => el.getBoundingClientRect()).sort((a, b) => a.left - b.left);
        return boxes.every((r, i) => r.left >= trTop.left - 0.5 && r.right <= trTop.right + 0.5 && (i === 0 || r.left >= boxes[i - 1].right - 1));
      })(),
    };
  })()`);
  assert.equal(oneLineTopbar.ok && oneLineTopbar.noTabsInTop && oneLineTopbar.position === 'sticky' && oneLineTopbar.wrap === 'nowrap' && oneLineTopbar.height <= 48 && oneLineTopbar.noHorizOverflow && oneLineTopbar.autoWidth >= 120 && oneLineTopbar.allInside, true, '顶部固定单行工具栏仅保留同步状态、同步/刷新按钮与自动更新，且不换行不重叠: ' + JSON.stringify(oneLineTopbar));
  if (ctx.screenshot) {
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-sessions-filter-row.png');
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-sessions-one-line-bar.png');
  }
  assert.equal(await run("document.querySelectorAll('.mw-agent-session-composer textarea.mw-agent-session-input').length"), 1, '会话详情底部提供直接通信输入框');
  assert.equal(await run("getComputedStyle(document.querySelector('.mw-agent-session-composer')).position"), 'sticky');

  // 在 Codex 会话详情直接发送消息并收到真实假 CLI 回复
  await run("(() => { const input=document.querySelector('.mw-agent-session-input'); input.value='Codex直接对话测试'; input.dispatchEvent(new Event('input')); })()");
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-transcript')?.innerText.includes('Codex会话内回复：已收到直接消息') && document.querySelector('.mw-agent-transcript')?.innerText.includes('Codex直接对话测试')"));
  assert.equal(await run("document.querySelectorAll('.mw-agent-message.is-pending').length"), 0);
  {
    const rawLog = await readFile(ctx.bridgeLog, 'utf8').catch(() => '');
    const entries = rawLog.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    assert(entries.some(e => e.appServer && e.method === 'turn/start' && e.params?.threadId === 'smoke-session-1'), 'Codex 直聊经 app-server turn/start 发送');
    const directStart = entries.findIndex(e => e.appServer && e.method === 'turn/start' && e.params?.threadId === 'smoke-session-1');
    assert(entries.some((e, i) => i > directStart && e.appServer && e.method === 'thread/unsubscribe' && e.params?.threadId === 'smoke-session-1'), 'Codex 直聊结束后调用 thread/unsubscribe 释放写锁');
    assert(!entries.some(e => !e.appServer && e.args?.[0] === 'exec' && e.args.includes('smoke-session-1')), 'Codex 直聊不再 spawn codex exec resume');
  }
  const codexChatMeta = await run("window.agentHub.mwAgentSessions({ agentType: 'codex' }).then(async r => { const s = r.data.sessions.find(x => x.external_id === 'smoke-session-1'); const d = await window.agentHub.mwAgentSession({ id: s.id }); return d.data.messages.at(-1).meta; })");
  assert.ok(codexChatMeta?.steps?.some(st => st.kind === 'tool'), 'app-server 直聊最终消息保留 commandExecution 工具步骤 meta');
  const codexIdleBusy = await run("window.agentHub.mwAgentSession({ id: 'codex:smoke-session-1' }).then(r => r.data.busy)");
  assert.equal(codexIdleBusy, false, '会话空闲时 mwAgentSession 返回权威 busy=false（供客户端识别僵尸 progress 卡片）');
  if (ctx.screenshot) {
    await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'); if(p) p.scrollTop=p.scrollHeight; })()");
    await new Promise(r => setTimeout(r, 120));
    await ctx.screenshot('docs/修复记录/assets/20261225-codex-appserver-chat.png');
  }

  // 豆包子 tab：胶囊颜色、--export 历史与直接对话
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=doubao]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 2 && document.querySelector('.mw-agent-transcript')?.innerText.includes('豆包历史提问：整理样例')"));
  assert.equal(await run("document.querySelector('.mw-agent-session-detail-head .mw-agent-type-pill')?.textContent"), '豆包');
  assert.equal(await run("document.querySelector('.mw-agent-type-tab[data-agent-type=doubao]').getAttribute('aria-selected')"), 'true');
  await run("(() => { const input=document.querySelector('.mw-agent-session-input'); input.value='豆包直接对话测试'; input.dispatchEvent(new Event('input')); })()");
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-transcript')?.innerText.includes('豆包会话内回复：已收到直接消息')"));

  // 豆包直聊走常驻 ACP 通道：session/load 续接 + 重放隔离 + 权限自动应答 + 单进程复用 + session/cancel 打断
  const doubaoRowInfo = await run("window.agentHub.mwAgentSessions({ agentType: 'doubao' }).then(r=>r.data.sessions.find(x=>x.title==='豆包历史会话一'))");
  assert.ok(doubaoRowInfo && doubaoRowInfo.external_id === 'doubao-smoke-old-1', '获取豆包目标会话本地记录');
  await run(`(() => { const r=[...document.querySelectorAll('.mw-agent-session-row')].find(el=>el.innerText.includes('豆包历史会话一')); r?.click(); })()`);
  await wait(() => run("document.querySelector('.mw-agent-session-detail-head .mw-agent-type-pill')?.textContent === '豆包' && document.querySelector('.mw-agent-transcript')?.innerText.includes('豆包会话内回复：已收到直接消息')"));

  // 发第二条消息验证权限自动应答与历史重放不混入
  await run("(() => { const input=document.querySelector('.mw-agent-session-input'); input.value='豆包ACP权限测试'; input.dispatchEvent(new Event('input')); })()");
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-transcript')?.innerText.includes('豆包ACP权限自动放行回复') && document.querySelector('.mw-agent-session-interrupt') === null"));
  assert.ok(!(await run("document.querySelector('.mw-agent-transcript')?.innerText || ''")).includes('烟测历史重放OLD_MARKER'), 'session/load 重放历史不会混入本轮对话气泡或进度');

  await run("(() => { const input=document.querySelector('.mw-agent-session-input'); input.value='豆包ACP第三轮消息'; input.dispatchEvent(new Event('input')); })()");
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-transcript')?.innerText.includes('豆包ACP续接回复：已收到多轮流式消息') && document.querySelector('.mw-agent-session-interrupt') === null"));

  if (ctx.screenshot) {
    await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'); if(p) p.scrollTop=p.scrollHeight; })()");
    await new Promise(r => setTimeout(r, 120));
    await ctx.screenshot('docs/修复记录/assets/20261225-doubao-acp-chat.png');
  }

  // 通过 UI 触发长任务并打断，验证 session/cancel 与部分输出保留
  await run("(() => { const input=document.querySelector('.mw-agent-session-input'); input.value='SMOKE_DOUBAO_ACP_LONG 长任务'; input.dispatchEvent(new Event('input')); })()");
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-session-interrupt') !== null && document.querySelector('.mw-agent-transcript')?.innerText.includes('SMOKE_ACP_PARTIAL')"), true);
  await run("document.querySelector('.mw-agent-session-interrupt').click()");
  await wait(() => run("document.querySelector('.mw-agent-status-badge.is-interrupted') !== null && document.querySelector('.mw-agent-session-interrupt') === null"), true);
  const doubaoMsgsAfterStop = await run(`window.agentHub.mwAgentSession({ id: ${JSON.stringify(doubaoRowInfo.id)} }).then(r=>r.data.messages)`);
  assert.ok(doubaoMsgsAfterStop.some(m => m.meta?.status === 'interrupted' && m.body.includes('SMOKE_ACP_PARTIAL')), '豆包 ACP 打断后保留部分输出');
  {
    const rawLog = await readFile(ctx.bridgeLog, 'utf8').catch(() => '');
    const entries = rawLog.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const acpEntries = entries.filter(e => e.acp);
    assert.equal(acpEntries.filter(e => e.method === '__acp_process_start').length, 1, '多轮豆包直聊只启动一个常驻 doubao acp serve 进程');
    assert.equal(acpEntries.filter(e => e.method === 'initialize').length, 1, '常驻 ACP 进程只握手一次');
    const loadCalls = acpEntries.filter(e => e.method === 'session/load');
    assert.equal(loadCalls.length, 1, '同一 ACP 会话只 session/load 一次，后续轮次直接 session/prompt');
    assert.equal(loadCalls[0].params.sessionId, 'conversation-doubao-smoke-old-1', '外部 conversationId 正确映射到 ACP sessionId 加载');
    const permResp = acpEntries.find(e => e.method === 'session/request_permission:response');
    assert.equal(permResp?.params?.result?.outcome?.optionId, 'allow_once', '权限请求自动应答 allow_once 不挂起');
    assert.ok(acpEntries.some(e => e.method === 'session/cancel'), '打断通过 ACP session/cancel 下发');
    assert.ok(!entries.some(e => !e.acp && !e.appServer && Array.isArray(e.args) && e.args.includes('-p')), '豆包直聊未回退到旧 -p 单次进程通道');
  }

  // 云端/跨设备豆包会话不在本机 ACP 索引（session/load -32002）时自动回退 --resume，且后续轮次负缓存不再重复探测
  const cloudRow = await run("window.agentHub.mwAgentSessions({ agentType: 'doubao' }).then(r=>r.data.sessions.find(x=>x.title==='豆包历史会话二'))");
  assert.ok(cloudRow, '找到模拟云端会话记录');
  await run(`(() => { const r=[...document.querySelectorAll('.mw-agent-session-row')].find(el=>el.innerText.includes('豆包历史会话二')); r?.click(); })()`);
  await wait(() => run("document.querySelector('.mw-agent-session-detail-title')?.textContent.includes('豆包历史会话二')"));
  for (let n = 0; n < 2; n++) {
    await run("(() => { const input=document.querySelector('.mw-agent-session-input'); input.value='豆包云端会话回退测试'; input.dispatchEvent(new Event('input')); })()");
    await run("document.querySelector('.mw-agent-session-send').click()");
    await wait(() => run(`window.agentHub.mwAgentSession({ id: ${JSON.stringify(cloudRow.id)} }).then(r=>r.data.messages.filter(m=>m.role==='assistant'&&m.body.includes('豆包CLI回退回复：云端会话已收到')).length >= ${n + 1})`));
    await wait(() => run("document.querySelector('.mw-agent-session-interrupt') === null"), true);
  }
  const cloudDetail = await run(`window.agentHub.mwAgentSession({ id: ${JSON.stringify(cloudRow.id)} }).then(r=>r.data)`);
  assert.ok(cloudDetail.messages.some(m => m.meta?.steps?.some(st => String(st.title || '').includes('自动改用 CLI'))), '回退消息步骤标注自动改用 CLI');
  {
    const rawLog = await readFile(ctx.bridgeLog, 'utf8').catch(() => '');
    const entries = rawLog.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const cloudLoads = entries.filter(e => e.acp && e.method === 'session/load' && String(e.params?.sessionId || '').includes('doubao-smoke-old-2'));
    assert.equal(cloudLoads.length, 1, '云端会话首轮 404 后写入负缓存，第二轮不再重复探测 ACP');
    const cliResumeCalls = entries.filter(e => !e.acp && !e.appServer && Array.isArray(e.args) && e.args.includes('-p') && e.args.includes('--resume') && e.args.includes('doubao-smoke-old-2'));
    assert.equal(cliResumeCalls.length, 2, '云端会话两轮都通过旧 --resume 通道完成发送');
  }
  if (ctx.screenshot) {
    await run("(() => { document.querySelectorAll('.mw-agent-session-pane details, .mw-agent-session-detail-pane details, details').forEach(d => { if (d.innerText.includes('执行过程记录')) d.open = true; }); })()");
    await run("(() => { const pane=document.querySelector('.mw-agent-session-messages') || document.querySelector('.mw-agent-session-detail-body'); if(pane) pane.scrollTop=pane.scrollHeight; })()");
    await new Promise(r => setTimeout(r, 150));
    await ctx.screenshot('docs/修复记录/assets/20261225-doubao-acp-cli-fallback.png');
  }

  // WorkBuddy 筛选 tab 显示空态而不伪造会话
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=workbuddy]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 0 && document.querySelector('.mw-agent-session-empty')?.textContent.includes('WorkBuddy')"));
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=doubao]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 2"));
  await run(`(()=>{ const row=[...document.querySelectorAll('.mw-agent-session-row')].find(r=>r.innerText.includes('豆包历史会话二')); row?.querySelector('.mw-agent-session-pin')?.click(); })()`);
  await wait(() => run(`[...document.querySelectorAll('.mw-agent-session-row')][0]?.innerText.includes('豆包历史会话二')`), true);
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=all]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 3"));
  assert.match(await run("document.querySelector('.mw-agent-session-row')?.innerText || ''"), /豆包历史会话二/, '豆包手动置顶后排在全部会话第一位');
  assert.equal(await run("document.querySelector('.mw-agent-session-row')?.classList.contains('is-pinned')"), true);
  assert.equal(await run("document.querySelector('.mw-agent-session-row[data-agent-type=codex]')?.dataset.pinned"), '0', 'Codex 会话保持本机取消置顶');
  if (ctx.screenshot) {
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-session-pin.png');
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-sessions-hub.png');
  }

  // 本地搜索：按消息正文与只看置顶筛选，输入框保持焦点
  assert.equal(await run("document.querySelectorAll('.mw-agent-session-search').length"), 1, '会话列表提供搜索框');
  const countExternalCalls = async kind => {
    let text = '';
    try { text = await readFile(ctx.bridgeLog, 'utf8'); } catch {}
    return text.split('\n').filter(line => line.includes('"externalCall":"' + kind + '"')).length;
  };
  const listCallsBeforeSearch = await countExternalCalls('list');
  // 正文索引默认关闭（opt-in 授权）：未开启时正文关键词不命中；桌面本地开启授权后才命中正文并出摘要
  await run(`(() => { const s=document.querySelector('.mw-agent-session-search'); s.focus(); s.value='核对虚构记录'; s.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 0"), true);
  await run("window.agentHub.mwAgentSessionsIndex({ enabled: true })");
  await run(`(() => { const s=document.querySelector('.mw-agent-session-search'); s.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 1"), true);
  assert.equal(await run("document.activeElement === document.querySelector('.mw-agent-session-search')"), true, '搜索结果重绘后输入框保持焦点');
  assert.match(await run("document.querySelector('.mw-agent-session-row .mw-agent-session-snippet')?.textContent || ''"), /核对虚构记录/, '正文命中显示匹配摘要');
  assert.match(await run("document.querySelector('.mw-agent-session-count')?.textContent || ''"), /1 \/ 3/);
  await run(`(() => { const s=document.querySelector('.mw-agent-session-search'); s.value=''; s.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 3"), true);
  await run("(() => { const c=document.querySelector('.mw-agent-session-pinned-only'); c.checked=true; c.dispatchEvent(new Event('change')); })()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 1"), true);
  assert.match(await run("document.querySelector('.mw-agent-session-row').innerText"), /豆包历史会话二/);
  await run("(() => { const c=document.querySelector('.mw-agent-session-pinned-only'); c.checked=false; c.dispatchEvent(new Event('change')); })()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 3"), true);

  // 进入页面与「刷新」只读本地会话表，不重复拉起外部 CLI
  await wait(() => run("document.querySelector('.mw-agent-session-detail') !== null && !document.querySelector('.mw-agent-session-detail .mw-agent-session-placeholder')"), true);
  await new Promise(r => setTimeout(r, 300));
  const listCallsBeforeReenter = await countExternalCalls('list');
  const exportCallsBeforeReenter = await countExternalCalls('export');
  await ctx.openMwPage('team');
  await wait(() => run("document.querySelector('.mw-topology') !== null"));
  await mwButton('Agent 会话');
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 3"));
  await run("[...document.querySelectorAll('.mw-agent-sessions-page button')].find(b=>b.textContent==='刷新').click()");
  await new Promise(r => setTimeout(r, 300));
  assert.equal(await countExternalCalls('list'), listCallsBeforeReenter, '切换一级菜单回来与刷新只读本地表，不触发 --list');
  assert.equal(await countExternalCalls('export'), exportCallsBeforeReenter, '切换一级菜单回来不重复 --export 已缓存豆包历史');

  // 自动更新频率设置持久化：默认每 5 秒轮询，支持 5 秒 / 15 秒 / 1 分钟 / 5 分钟 / 暂停
  await wait(() => run("window.agentHub.mwAgentSessions({}).then(r=>r.data.autoSyncMs === 5000)"), true);
  assert.equal(await run("document.querySelector('.mw-agent-session-autosync option[value=\"5000\"]')?.textContent || ''"), '自动更新：每 5 秒', '自动更新下拉提供 5 秒档位');
  await run("(() => { const s=document.querySelector('.mw-agent-session-autosync'); s.value='0'; s.dispatchEvent(new Event('change')); })()");
  await wait(() => run("window.agentHub.mwAgentSessions({}).then(r=>r.data.autoSyncMs === 0)"), true);
  await run("(() => { const s=document.querySelector('.mw-agent-session-autosync'); s.value='60000'; s.dispatchEvent(new Event('change')); })()");
  await wait(() => run("window.agentHub.mwAgentSessions({}).then(r=>r.data.autoSyncMs === 60000)"), true);

  if (ctx.screenshot) {
    await run(`(() => { const s=document.querySelector('.mw-agent-session-search'); s.focus(); s.value='核对虚构记录'; s.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 1"), true);
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-session-search.png');
    await run(`(() => { const s=document.querySelector('.mw-agent-session-search'); s.value=''; s.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 3"), true);
  }
  await run("window.agentHub.mwAgentSessionsIndex({ enabled: false })");

  // 智能体 Logo、@ 交接回执、A2A 自连接与实时进度打断
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=codex]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length === 1"));
  await run("document.querySelector('.mw-agent-session-row[data-agent-type=\"codex\"]').click()");
  await wait(() => run("document.querySelector('.mw-agent-session-detail-head .mw-agent-type-pill')?.textContent === 'Codex'"));
  assert.ok(await run("document.querySelectorAll('.mw-agent-type-tab .mw-agent-logo > svg, .mw-agent-type-tab .mw-agent-logo > img.mw-agent-logo-img').length >= 4"), '类型标签显示内置智能体 Logo');
  assert.ok(await run("document.querySelector('.mw-agent-type-pill .mw-agent-logo > svg, .mw-agent-type-pill .mw-agent-logo > img.mw-agent-logo-img') !== null"), '会话胶囊显示 Logo');

  // 本机 A2A 服务已在 Electron 主进程启动，添加自身为外部 A2A 智能体验证 Agent Card 拉取与列表缓存
  const selfA2a = await run("window.agentHub.mwA2aStatus().then(r=>r.data)");
  assert.ok(selfA2a.running && selfA2a.url && selfA2a.cardUrl, '桌面端 A2A 服务已启动并返回地址');
  const cardHttp = await fetch(selfA2a.cardUrl).then(r => r.json());
  assert.equal(cardHttp.url, selfA2a.url);
  await run(`window.agentHub.mwA2aAgents({ action: 'add', url: ${JSON.stringify(selfA2a.url)} }).then(r=>r.data)`);
  const a2aListAfterAdd = await run("window.agentHub.mwA2aAgents({ action: 'list' }).then(r=>r.data.agents)");
  assert.equal(a2aListAfterAdd.length, 1, '外部 A2A 联系人已持久化到本机表');

  const composerTopBeforeOpen = await run("document.querySelector('.mw-agent-session-composer').getBoundingClientRect().top");
  await run("document.querySelector('.mw-handoff-mention-btn').click()");
  await wait(() => run("document.querySelectorAll('.mw-handoff-target-option').length >= 4"));
  assert.ok(await run("[...document.querySelectorAll('.mw-handoff-target-option[data-kind=\"a2a\"] .mw-agent-logo')].length === 1"), 'A2A 候选目标带 Logo');

  // 选择器为独立浮层（挂在 body、fixed 定位在输入卡片上方），不顶动输入区、列表行有明确分隔边界
  const popoverGeo = await run(`(() => {
    const p = document.querySelector('.mw-handoff-picker');
    const pr = p.getBoundingClientRect();
    const br = document.querySelector('.mw-handoff-bar').getBoundingClientRect();
    const opts = [...p.querySelectorAll('.mw-handoff-target-option')];
    const opt = opts.find(el => el.nextElementSibling?.classList?.contains('mw-handoff-target-option')) || opts[0];
    const cs = getComputedStyle(opt);
    const groupBg = getComputedStyle(p.querySelector('.mw-handoff-group-title')).backgroundColor;
    return {
      portaled: p.parentElement === document.body,
      fixed: getComputedStyle(p).position === 'fixed',
      aboveBar: pr.bottom <= br.top - 4,
      composerUnmoved: Math.abs(document.querySelector('.mw-agent-session-composer').getBoundingClientRect().top - ${composerTopBeforeOpen}) < 1,
      divider: cs.borderBottomWidth === '1px',
      groupBgSolid: groupBg !== 'rgba(0, 0, 0, 0)',
      flatRow: cs.borderTopLeftRadius === '0px',
      checkboxes: p.querySelectorAll('.mw-handoff-check-box').length === p.querySelectorAll('.mw-handoff-target-option').length,
      a2aCollapsed: !p.querySelector('.mw-handoff-a2a-url-input'),
    };
  })()`);
  assert.deepEqual(popoverGeo, { portaled: true, fixed: true, aboveBar: true, composerUnmoved: true, divider: true, groupBgSolid: true, flatRow: true, checkboxes: true, a2aCollapsed: true }, '交接选择器独立浮层、边界清晰且不挤压输入区');
  const unifiedCardGeo = await run(`(() => {
    const p = document.querySelector('.mw-handoff-picker');
    const left = p.querySelector('.mw-handoff-picker-col-targets');
    const right = p.querySelector('.mw-handoff-picker-col-settings');
    if (!left || !right) return { exists: false };
    const lr = left.getBoundingClientRect(), rr = right.getBoundingClientRect();
    return {
      exists: true,
      sideBySide: lr.left < rr.left - 100 && Math.abs(lr.top - rr.top) < 2,
      settingsInsideCard: right.contains(p.querySelector('.mw-handoff-options')) && p.querySelector('.mw-handoff-options .mw-handoff-field') !== null,
      notInlineBelow: document.querySelector('.mw-handoff-bar .mw-handoff-options') === null,
      usesWideCard: p.getBoundingClientRect().width >= 640,
    };
  })()`);
  assert.deepEqual(unifiedCardGeo, { exists: true, sideBySide: true, settingsInsideCard: true, notInlineBelow: true, usesWideCard: true }, '选择智能体与交接设置在同一张左右双栏宽卡片内展示');
  const innerTwoCols = await run(`(() => {
    const p = document.querySelector('.mw-handoff-picker');
    const aCol = p.querySelector('.mw-handoff-agent-col');
    const sCol = p.querySelector('.mw-handoff-session-col');
    if (!aCol || !sCol) return { ok: false };
    const ar = aCol.getBoundingClientRect(), sr = sCol.getBoundingClientRect();
    const tabs = [...aCol.querySelectorAll('.mw-handoff-agent-tab')].map(el => el.getBoundingClientRect());
    const verticalStack = tabs.length >= 2 && Math.abs(tabs[0].left - tabs[1].left) < 1 && tabs[1].top >= tabs[0].bottom - 1;
    return {
      ok: ar.left < sr.left - 40 && Math.abs(ar.top - sr.top) < 2 && verticalStack,
      leftHasSessions: sCol.querySelectorAll('.mw-handoff-target-option').length >= 4,
    };
  })()`);
  assert.deepEqual(innerTwoCols, { ok: true, leftHasSessions: true }, '目标区左侧拆为纵向智能体列+右侧会话列，设置栏仍在最右');
  await run("document.querySelector('.mw-handoff-a2a-toggle').click()");
  assert.ok(await run("document.querySelector('.mw-handoff-picker .mw-handoff-a2a-url-input') !== null"), '点击添加外部 A2A 展开地址输入');
  await run("document.querySelector('.mw-handoff-a2a-toggle').click()");
  assert.ok(await run("document.querySelector('.mw-handoff-picker .mw-handoff-a2a-url-input') === null"), '再次点击收起外部 A2A 地址输入');
  await run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]').click()");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 1, '选择目标后生成 chip');
  assert.ok(await run("document.querySelector('.mw-handoff-picker .mw-handoff-options') !== null"), '选中交接目标后交接设置保留在统一卡片右栏');
  assert.ok(await run("document.querySelector('.mw-handoff-picker') !== null && getComputedStyle(document.querySelector('.mw-handoff-options')).display !== 'none'"), '浮层保持打开且卡片右栏交接设置可见');
  assert.ok(await run("document.querySelector('.mw-agent-session-input').value.includes('@新建 Codex 会话')"), '选中目标后 @名称 同步出现在输入框');
  assert.equal(await run("document.activeElement === document.querySelector('.mw-agent-session-input')"), true, '选中目标后焦点落在输入框');

  // 取消勾选同步移除输入框中由选择器插入的 @名称，再次选中恢复
  await run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]').click()");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 0, '再次点击已选目标取消勾选 chip');
  assert.equal(await run("document.querySelector('.mw-agent-session-input').value.includes('@新建 Codex 会话')"), false, '取消勾选同步移除输入框中的 @名称');
  await run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]').click()");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 1, '重新勾选恢复 chip');

  // @ 智能体交接弹层键盘方向键、取消按钮、Esc 与点击外部取消烟测
  assert.ok(await run("document.querySelectorAll('.mw-handoff-target-option.is-highlighted').length === 1"), '弹层始终只有一个键盘高亮项');
  const hiBefore = await run("[...document.querySelectorAll('.mw-handoff-target-option')].findIndex(el=>el.classList.contains('is-highlighted'))");
  await run("document.querySelector('.mw-handoff-picker-search').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))");
  const hiAfter = await run("[...document.querySelectorAll('.mw-handoff-target-option')].findIndex(el=>el.classList.contains('is-highlighted'))");
  assert.notEqual(hiAfter, hiBefore, 'ArrowDown 移动高亮位置');
  await run("document.querySelector('.mw-handoff-picker-search').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowUp',bubbles:true,cancelable:true}))");
  assert.equal(await run("[...document.querySelectorAll('.mw-handoff-target-option')].findIndex(el=>el.classList.contains('is-highlighted'))"), hiBefore, 'ArrowUp 移回上一高亮项');
  await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='保留草稿正文'; t.dispatchEvent(new Event('input')); t.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})); })()");
  assert.equal(await run("document.querySelector('.mw-handoff-picker') === null"), true, 'Esc 在输入框上也能关闭交接弹层');
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 1, 'Esc 取消弹层保留已选目标 chip');
  assert.equal(await run("document.querySelector('.mw-agent-session-input').value"), '保留草稿正文', 'Esc 取消不丢失已输入草稿');

  // 交接设置面板：在统一卡片右栏测字段标签化、选项卡片与折叠/展开交互（未选目标时也始终展示）
  await run("document.querySelector('.mw-handoff-mention-btn').click()");
  await wait(() => run("document.querySelector('.mw-handoff-picker .mw-handoff-options') !== null"));
  assert.equal(await run("document.querySelectorAll('.mw-handoff-options .mw-handoff-field').length"), 2, '交接设置包含工作目录与相关文档字段');
  assert.equal(await run("document.querySelectorAll('.mw-handoff-options .mw-handoff-check input[type=checkbox]').length"), 5, '交接设置包含 5 个选项卡片');
  assert.ok(await run("document.querySelector('.mw-handoff-options .mw-handoff-check input[aria-label=\"默认接受这个任务\"]')?.checked === true"), '默认勾选「默认接受这个任务」');
  await run("document.querySelector('.mw-handoff-options-toggle').click()");
  await wait(() => run("document.querySelector('.mw-handoff-options .mw-handoff-field') === null && document.querySelector('.mw-handoff-options-summary')?.textContent.includes('携带上下文')"));
  assert.ok(true, '收起后隐藏交接字段并显示选项摘要');
  await run("document.querySelector('.mw-handoff-options-toggle')?.click()");
  await wait(() => run("document.querySelectorAll('.mw-handoff-options .mw-handoff-field').length === 2"));
  // 在工作目录输入框内按 Enter 不应误勾选当前高亮候选
  const chipsBeforeEnter = await run("document.querySelectorAll('.mw-handoff-chip').length");
  await run("document.querySelector('.mw-handoff-options [aria-label=\"交接工作目录\"]').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), chipsBeforeEnter, '右栏设置输入框内按 Enter 不误改已选目标');
  await run("document.querySelector('.mw-handoff-picker-cancel').click()");
  await wait(() => run("document.querySelector('.mw-handoff-picker') === null"));
  if (ctx.screenshot) {
    await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='@新建 Codex 会话 核对登录方案'; t.setSelectionRange(t.value.length,t.value.length); t.dispatchEvent(new Event('input')); })()");
    await run("document.querySelector('.mw-agent-session-composer')?.scrollIntoView({ block: 'end' })");
    await ctx.screenshot('docs/修复记录/assets/20261228-会话交接交互改版.png');
    await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='保留草稿正文'; t.dispatchEvent(new Event('input')); })()");
  }
  if (ctx.screenshot) {
    await run("document.querySelector('.mw-handoff-mention-btn').click()");
    await wait(() => run("document.querySelectorAll('.mw-handoff-target-option').length >= 4"));
    await run("document.querySelector('.mw-handoff-picker-search').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))");
    await new Promise(r => setTimeout(r, 120));
    await ctx.screenshot('docs/修复记录/assets/20261225-handoff-picker-keyboard.png');
    await ctx.screenshot('docs/修复记录/assets/20261228-交接选择器浮层边界重构.png');
    await run("document.querySelector('.mw-handoff-picker-cancel').click()");
    assert.equal(await run("document.querySelector('.mw-handoff-picker') === null"), true, '取消按钮关闭弹层');
  } else {
    await run("document.querySelector('.mw-handoff-mention-btn').click()");
    await wait(() => run("document.querySelector('.mw-handoff-picker-cancel') !== null"));
    await run("document.querySelector('.mw-handoff-picker-cancel').click()");
  }
  await run("document.querySelector('.mw-handoff-mention-btn').click()");
  await wait(() => run("document.querySelector('.mw-handoff-picker') !== null"));
  await run("document.querySelector('.mw-agent-session-detail-head').click()");
  await wait(() => run("document.querySelector('.mw-handoff-picker') === null"), true);
  await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value=''; t.dispatchEvent(new Event('input')); })()");
  await run("document.querySelectorAll('.mw-handoff-chip .mw-handoff-chip-remove').forEach(el => el.click())");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 0, '测试前置清理原有已选交接目标');

  // 会话内直接敲 @ 触发选择器：输入框 DOM 节点原位保留；选中后替换裸 @ 为 @名称，光标留在其后
  await run("(() => { const t=document.querySelector('.mw-agent-session-input'); window.__pickerTaRef = t; t.focus(); t.value='@'; t.setSelectionRange(1,1); t.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'@',bubbles:true})); })()");
  await wait(() => run("!!document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:doubao\"]')"));
  assert.equal(await run("window.__pickerTaRef === document.querySelector('.mw-agent-session-input') && document.activeElement === document.querySelector('.mw-agent-session-input')"), true, '输入框敲 @ 原位打开浮层，不重建输入框或丢失光标');
  await run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:doubao\"]').click()");
  assert.equal(await run("document.querySelector('.mw-agent-session-input').value"), '@新建豆包会话 ', '输入框敲 @ 后选中目标替换裸 @ 为 @名称');
  assert.equal(await run("document.activeElement === document.querySelector('.mw-agent-session-input')"), true, '@ 选择后焦点保留在输入框');
  assert.equal(await run("document.querySelector('.mw-agent-session-input').selectionStart"), '@新建豆包会话 '.length, '@ 选择后光标落在 @名称 之后');
  assert.equal(await run("[...document.querySelectorAll('.mw-mention-editor .u451-hl .u451-m')].map(el=>el.textContent).join('|')"), '@新建豆包会话', '已选智能体 @名称 在输入框镜像层渲染为高亮胶囊');
  assert.equal(await run("document.querySelector('.mw-agent-session-input').style.color || getComputedStyle(document.querySelector('.mw-agent-session-input')).color"), 'rgba(0, 0, 0, 0)', '镜像层开启时原生文字透明以免重影');
  assert.equal(await run("getComputedStyle(document.querySelector('.mw-agent-session-input')).backgroundColor"), 'rgba(0, 0, 0, 0)', '聚焦态原生输入框背景透明，镜像层高亮不被遮挡');
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-session-send-error')?.textContent.includes('任务说明')"), true);
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 1, '仅含 @名称 的误派发不消耗目标');
  if (ctx.screenshot) {
    await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='@新建豆包会话 请核对手机端连接状态'; t.setSelectionRange(t.value.length,t.value.length); t.dispatchEvent(new Event('input')); })()");
    await run("document.querySelector('.mw-agent-session-composer')?.scrollIntoView({ block: 'end' })");
    await new Promise(r => setTimeout(r, 120));
    await ctx.screenshot('docs/修复记录/assets/20261228-交接@名称写入输入框.png');
  }
  await run("document.querySelector('.mw-handoff-chip .mw-handoff-chip-remove').click()");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 0, '胶囊 × 移除已选目标');
  assert.equal(await run("document.querySelector('.mw-agent-session-input').value.includes('@新建豆包会话')"), false, '胶囊 × 同步移除输入框中的 @名称');
  assert.equal(await run("document.querySelector('.mw-mention-editor .u451-hl .u451-m')"), null, '胶囊移除后输入框高亮同步消失');
  await run("document.querySelector('.mw-handoff-picker-cancel')?.click()");

  // 输入框内 @ 触发下键盘 ↓ + Enter 也能完成选择并写回输入框
  await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.focus(); t.value='@'; t.setSelectionRange(1,1); t.dispatchEvent(new InputEvent('input',{inputType:'insertText',data:'@',bubbles:true})); })()");
  await wait(() => run("document.querySelectorAll('.mw-handoff-target-option').length >= 1 && !!document.querySelector('.mw-handoff-target-option.is-highlighted')"));
  await run("document.querySelector('.mw-agent-session-input').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}))");
  await run("document.querySelector('.mw-agent-session-input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))");
  assert.match(await run("document.querySelector('.mw-agent-session-input').value"), /^@[^\s@].* /, '输入框键盘 Enter 勾选后输入框写入 @名称');
  await run("document.querySelector('.mw-handoff-picker-clear')?.click()");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 0, '清空已选清理全部交接目标');
  assert.equal(await run("document.querySelector('.mw-agent-session-input').value.trim()"), '', '清空已选同步移除选择器写入的 @名称');
  await run("document.querySelector('.mw-handoff-picker-cancel')?.click()");

  // 恢复原有烟测前置条件：保持 new:codex 一个已选目标
  await run("document.querySelector('.mw-handoff-mention-btn').click()");
  await wait(() => run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]') !== null"));
  await run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]').click()");
  await run("document.querySelector('.mw-handoff-picker-cancel')?.click()");
  assert.equal(await run("document.querySelectorAll('.mw-handoff-chip').length"), 1, '恢复 smoke 后续交接所需目标');

  // 智能体 Tab 分组 + 同一智能体单会话替换 + 跨智能体多选共存
  await run(`(() => { if (!document.querySelector('.mw-handoff-picker')) document.querySelector('.mw-handoff-mention-btn')?.click(); })()`);
  await wait(() => run(`document.querySelector('.mw-handoff-picker') !== null && document.querySelectorAll('.mw-handoff-agent-tab').length >= 2`));
  await run(`document.querySelector('.mw-handoff-picker-clear')?.click()`);
  await run(`document.querySelector('.mw-handoff-agent-tab[data-tab-key="all"]')?.click()`);
  await wait(() => run(`[...document.querySelectorAll('.mw-handoff-group')].some(g => g.querySelector('.mw-handoff-target-option[data-kind="session"]') && g.querySelector('.mw-handoff-target-option[data-kind="new"]'))`));
  const sameGroupRefs = await run(`(() => {
    const g = [...document.querySelectorAll('.mw-handoff-group')].find(g => g.querySelector('.mw-handoff-target-option[data-kind="session"]') && g.querySelector('.mw-handoff-target-option[data-kind="new"]'));
    return { sess: g.querySelector('.mw-handoff-target-option[data-kind="session"]').dataset.ref, fresh: g.querySelector('.mw-handoff-target-option[data-kind="new"]').dataset.ref };
  })()`);
  await run(`document.querySelector('.mw-handoff-target-option[data-ref=${JSON.stringify(sameGroupRefs.sess)}]')?.click()`);
  await run(`document.querySelector('.mw-handoff-target-option[data-ref=${JSON.stringify(sameGroupRefs.fresh)}]')?.click()`);
  assert.equal(await run(`document.querySelectorAll('.mw-handoff-chip').length`), 1, '同一智能体分组内切换会话/新建项只保留 1 个目标');
  assert.equal(await run(`document.querySelector('.mw-handoff-target-option[data-ref=${JSON.stringify(sameGroupRefs.sess)}]')?.getAttribute('aria-pressed')`), 'false', '同组旧目标已取消选中');
  assert.equal(await run(`document.querySelector('.mw-handoff-target-option[data-ref=${JSON.stringify(sameGroupRefs.fresh)}]')?.getAttribute('aria-pressed')`), 'true', '同组新目标已选中');

  await run(`document.querySelector('.mw-handoff-agent-tab[data-tab-key="codex"]')?.click()`);
  await wait(() => run(`document.querySelector('.mw-handoff-agent-tab[data-tab-key="codex"]')?.getAttribute('aria-selected') === 'true'`));
  await wait(() => run(`(() => {
    const p = document.querySelector('.mw-handoff-picker');
    const heads = [...p.querySelectorAll('.mw-handoff-session-col .mw-handoff-group-title')].map(el => el.textContent);
    return heads.length > 0 && heads.every(t => t.startsWith('Codex'));
  })()`));
  assert.ok(await run(`document.querySelector('.mw-handoff-session-col .mw-handoff-subcol-head')?.textContent?.includes('Codex 会话')`), '第二列会话列表标题与过滤内容随第一列所选智能体联动');
  await run(`(() => {
    const other = [...document.querySelectorAll('.mw-handoff-target-option[data-kind="new"]')].find(el => el.dataset.ref !== ${JSON.stringify(sameGroupRefs.fresh)});
    if (other) other.click();
  })()`);
  assert.equal(await run(`document.querySelectorAll('.mw-handoff-chip').length`), 2, '选择另一智能体 Tab 的新建项后跨组共存为 2 个目标');
  await run(`document.querySelector('.mw-handoff-agent-tab[data-tab-key="all"]')?.click()`);
  await wait(() => run(`document.querySelector('.mw-handoff-agent-tab[data-tab-key="all"]')?.getAttribute('aria-selected') === 'true' && document.querySelectorAll('.mw-handoff-chip').length === 2`));
  assert.equal(await run(`document.querySelector('.mw-handoff-options .mw-handoff-check input[aria-label="默认接受这个任务"]')?.checked`), true);
  if (ctx.screenshot) {
    await ctx.screenshot('docs/修复记录/assets/20261228-交接Tab分组与同智能体替换.png');
  }
  await run(`document.querySelector('.mw-handoff-picker-clear')?.click()`);
  await run(`document.querySelector('.mw-handoff-target-option[data-kind="new"][data-ref="new:codex"]')?.click()`);
  await run(`document.querySelector('.mw-handoff-picker-cancel')?.click()`);
  await wait(() => run(`document.querySelectorAll('.mw-handoff-chip').length === 1 && document.querySelector('.mw-handoff-picker') === null && document.querySelector('.mw-agent-session-input') !== null`));
  await run(`(() => { const t=document.querySelector('.mw-agent-session-input'); if (t) { t.value='保留草稿正文'; t.dispatchEvent(new Event('input')); } })()`);
  await wait(() => run(`document.querySelector('.mw-agent-session-input')?.value === '保留草稿正文'`));

  const sourceSessionId = await run("document.querySelector('.mw-handoff-bar')?.dataset.sessionId");
  assert.ok(sourceSessionId, '获取交接来源会话 ID');
  await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='HANDOFF_SMOKE 请协助核对登录方案'; t.dispatchEvent(new Event('input')); })()");
  assert.match(await run("document.querySelector('.mw-agent-session-send')?.textContent || ''"), /派发交接/);
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("[...document.querySelectorAll('[data-message-kind=\"receipt\"]')].some(el => el.innerText.includes('目标已完成登录方案核对'))"), true);
  await wait(() => run("document.querySelector('[data-message-kind=\"handoff\"] .mw-agent-status-badge.is-completed') !== null"), true);
  const handoffSourceMsgs = await run(`window.agentHub.mwAgentSession({ id: ${JSON.stringify(sourceSessionId)} }).then(r=>r.data.messages)`);
  assert.ok(handoffSourceMsgs.some(m => m.kind === 'handoff'), '来源会话持久化交接卡');
  assert.ok(handoffSourceMsgs.some(m => m.kind === 'receipt' && m.meta?.status === 'completed' && m.body.includes('目标已完成登录方案核对')), '回执准确写回原会话');
  {
    const smokeHandoffs = await run(`window.agentHub.mwAgentHandoffs({ sessionId: ${JSON.stringify(sourceSessionId)}, limit: 30 }).then(r => Array.isArray(r.data) ? r.data : (r.data?.handoffs || []))`);
    const smokeTarget = smokeHandoffs.find(h => h.status === 'completed' && h.target_session && h.body.includes('HANDOFF_SMOKE'));
    assert.ok(smokeTarget?.target_session, '找到本次交接创建的目标会话');
    const targetMsgs = await run(`window.agentHub.mwAgentSession({ id: ${JSON.stringify(smokeTarget.target_session)} }).then(r => r.data.messages)`);
    const incoming = targetMsgs.find(m => m.kind === 'handoff-in');
    assert.ok(incoming && incoming.meta?.fromSessionId === sourceSessionId && incoming.meta?.fromLabel && incoming.meta?.fromAgentType === 'codex', '目标会话消息带交接来源 meta（来源会话 ID/标题/类型）');

    // 目标会话 UI：交接指令顶部展示「Codex 交接自「来源会话标题」」来源行，可点击跳回来源会话
    await run(`([...document.querySelectorAll('[data-message-kind="handoff"]')].find(el => el.innerText.includes('HANDOFF_SMOKE'))?.querySelector('.mw-agent-jump-target-btn'))?.click()`);
    await wait(() => run("document.querySelector('.mw-agent-message.is-kind-handoff-in .mw-agent-source-title.is-link') !== null"), true);
    const incomingUi = await run(`(() => { const m=document.querySelector('.mw-agent-message.is-kind-handoff-in'); return { verb: m?.querySelector('.mw-agent-source-verb')?.textContent || '', title: m?.querySelector('.mw-agent-source-title')?.textContent || '', pill: m?.querySelector('.mw-agent-type-pill')?.textContent || '', hasToggle: !!m?.querySelector('.mw-agent-handoff-in-toggle') }; })()`);
    assert.equal(incomingUi.verb, '交接自', '目标会话消息头显示「交接自」');
    assert.equal(incomingUi.pill, 'Codex', '来源智能体类型胶囊标出发起来源');
    assert.ok(incomingUi.title.includes(incoming.meta.fromLabel), '来源行展示来源会话标题');
    assert.equal(incomingUi.hasToggle, true, '超长交接指令默认折叠并提供展开/收起');
    if (ctx.screenshot) {
      await run("document.querySelector('.mw-agent-message.is-kind-handoff-in')?.scrollIntoView({ block: 'center' })");
      await ctx.screenshot('docs/修复记录/assets/20261228-交接来源标识.png');
    }
    await run("document.querySelector('.mw-agent-message.is-kind-handoff-in .mw-agent-source-title.is-link').click()");
    await wait(() => run("document.querySelector('[data-message-kind=\"handoff\"]') !== null && document.querySelector('.mw-agent-message.is-kind-handoff-in') === null"), true);
  }

  // 交接写锁失败：回执文案场景化且带「重试交接」按钮，清除桌面写锁后一键重试成功；运行中交接支持「取消交接」
  {
    const allCodexRes = await run("window.agentHub.mwAgentSessions({ agentType: 'codex' }).then(r=>r.data)");
    const targetCodex = allCodexRes.sessions.find(s => s.id !== sourceSessionId && !s.external_id.startsWith('smoke-codex'));
    const secondCodex = allCodexRes.sessions.find(s => s.id !== sourceSessionId);
    const lockTarget = targetCodex || secondCodex;
    assert.ok(lockTarget, '存在可作为交接目标的第二个 Codex 会话');
    const handoffBusyFile = join(ctx.home, 'fake-codex-busy');
    await writeFile(handoffBusyFile, lockTarget.external_id);
    await run("document.querySelector('.mw-handoff-mention-btn').click()");
    await wait(() => run(`[...document.querySelectorAll('.mw-handoff-target-option[data-kind="session"]')].some(el => el.dataset.ref === ${JSON.stringify(lockTarget.id)})`));
    await run(`[...document.querySelectorAll('.mw-handoff-target-option[data-kind="session"]')].find(el => el.dataset.ref === ${JSON.stringify(lockTarget.id)})?.click()`);
    await run("document.querySelector('.mw-handoff-picker-cancel')?.click()");
    await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='HANDOFF_LOCK_UI 写锁交接测试'; t.dispatchEvent(new Event('input')); })()");
    await run("document.querySelector('.mw-agent-session-send').click()");
    await wait(() => run("[...document.querySelectorAll('[data-message-kind=\"receipt\"]')].some(el => el.innerText.includes('占用写锁'))"), true);
    assert.equal(await run("[...document.querySelectorAll('[data-message-kind=\"receipt\"]')].some(el => el.innerText.includes('解绑') || el.innerText.includes('改绑 auto 新线程重试'))"), false, '交接写锁回执不含桥接解绑/改绑误导文案');
    assert.ok(await run("[...document.querySelectorAll('[data-message-kind=\"receipt\"]')].some(el => el.innerText.includes('重试交接') && el.querySelector('.mw-agent-retry-handoff-btn'))"), '失败回执提供重试交接入口');
    if (ctx.screenshot) {
      await run("(() => { const el=[...document.querySelectorAll('[data-message-kind=\"receipt\"]')].filter(el => el.innerText.includes('重试交接')).pop(); el?.scrollIntoView({ block: 'start' }); el?.closest('.mw-agent-session-scroll, .mw-agent-session-stream, .mw-agent-session-detail, body'); window.scrollBy(0, -40); })()");
      await ctx.screenshot('docs/修复记录/assets/20261225-handoff-lock-retry.png');
    }
    await writeFile(handoffBusyFile, '');
    await run("[...document.querySelectorAll('.mw-agent-retry-handoff-btn')].pop()?.click()");
    await wait(() => run(`window.agentHub.mwAgentHandoffs({ sessionId: ${JSON.stringify(sourceSessionId)}, limit: 30 }).then(r => (Array.isArray(r.data)?r.data:r.data?.handoffs||[]).filter(h => h.target_session === ${JSON.stringify(lockTarget.id)} && h.status === 'completed').length >= 1)`), true);

    // 运行中的交接卡片提供「取消交接」并真正中止
    await run("document.querySelector('.mw-handoff-mention-btn').click()");
    await wait(() => run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]') !== null"));
    await run("document.querySelector('.mw-handoff-target-option[data-kind=\"new\"][data-ref=\"new:codex\"]').click()");
    await run("document.querySelector('.mw-handoff-picker-cancel')?.click()");
    await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='SMOKE_LONG_RUNNING 慢速交接取消测试'; t.dispatchEvent(new Event('input')); })()");
    await run("document.querySelector('.mw-agent-session-send').click()");
    await wait(() => run("[...document.querySelectorAll('[data-message-kind=\"handoff\"]')].some(el => el.innerText.includes('SMOKE_LONG_RUNNING') && el.querySelector('.mw-agent-cancel-handoff-btn'))"), true);
    const slowCanceled = () => run(`window.agentHub.mwAgentHandoffs({ sessionId: ${JSON.stringify(sourceSessionId)}, limit: 30 }).then(r => { const list=Array.isArray(r.data)?r.data:r.data?.handoffs||[]; return list.some(h => h.body.includes('SMOKE_LONG_RUNNING') && h.status === 'canceled'); })`);
    for (let attempt = 0; attempt < 4; attempt++) {
      await run("[...document.querySelectorAll('[data-message-kind=\"handoff\"]')].find(el => el.innerText.includes('SMOKE_LONG_RUNNING'))?.querySelector('.mw-agent-cancel-handoff-btn')?.click()");
      let ok = false;
      for (let tick = 0; tick < 20 && !ok; tick++) { ok = await slowCanceled(); if (!ok) await new Promise(r => setTimeout(r, 100)); }
      if (ok) break;
    }
    await wait(() => run(`window.agentHub.mwAgentHandoffs({ sessionId: ${JSON.stringify(sourceSessionId)}, limit: 30 }).then(r => { const list=Array.isArray(r.data)?r.data:r.data?.handoffs||[]; return list.some(h => h.body.includes('SMOKE_LONG_RUNNING') && h.status === 'canceled'); })`), true);
    await wait(() => run("[...document.querySelectorAll('[data-message-kind=\"receipt\"]')].some(el => el.innerText.includes('已取消交接'))"), true);
  }

  // 每个消息 item 头部统一使用胶囊且左对齐（时间靠右），不再出现名字居中错乱
  const msgHeadCheck = await run(`(() => {
    const items = [...document.querySelectorAll('.mw-agent-message')];
    if (!items.length) return { count: 0 };
    const heads = items.map(el => el.querySelector('.mw-agent-message-head'));
    const allowed = new Set(['Codex', '豆包', 'WorkBuddy', '用户', '交接', '回执']);
    const allHavePill = heads.every(h => { const p = h?.querySelector('.mw-agent-type-pill'); return p && allowed.has(p.textContent); });
    const justify = [...new Set(heads.map(h => getComputedStyle(h).justifyContent))];
    const maxLeftOffset = Math.max(...items.map(el => {
      const p = el.querySelector('.mw-agent-message-head .mw-agent-type-pill');
      return p.getBoundingClientRect().left - el.getBoundingClientRect().left;
    }));
    const timeOnRight = heads.every(h => {
      const p = h.querySelector('.mw-agent-type-pill').getBoundingClientRect();
      const t = h.querySelector('time')?.getBoundingClientRect();
      return !t || t.left > p.right;
    });
    return { count: items.length, allHavePill, justify, maxLeftOffset, timeOnRight, buttons: document.querySelectorAll('.mw-agent-message button, .mw-agent-message input, .mw-agent-message textarea').length };
  })()`);
  assert.ok(msgHeadCheck.count >= 4 && msgHeadCheck.allHavePill, '会话里每个消息 item 头部都显示胶囊');
  assert.deepEqual(msgHeadCheck.justify, ['flex-start'], '消息头部左对齐而非 space-between 居中');
  assert.ok(msgHeadCheck.maxLeftOffset < 26, '胶囊紧贴气泡左侧固定边距，不受气泡宽度影响');
  assert.equal(msgHeadCheck.timeOnRight, true, '消息时间统一排列在胶囊右侧之后');
  assert.equal(msgHeadCheck.buttons, 0, '消息 item 内无 button/input/textarea');
  if (ctx.screenshot) {
    await run(`(() => {
      const p = document.querySelector('.mw-agent-session-detail-pane');
      const target = [...document.querySelectorAll('.mw-agent-message')].find(el => el.innerText.includes('Codex直接对话测试')) || document.querySelector('[data-message-kind="handoff"]');
      if (p && target) p.scrollTop = Math.max(0, target.getBoundingClientRect().top - p.getBoundingClientRect().top + p.scrollTop - 8);
    })()`);
    await new Promise(r => setTimeout(r, 120));
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-session-message-pills.png');
  }

  if (ctx.screenshot) {
    await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'); if(p) p.scrollTop=p.scrollHeight-70; })()");
    await new Promise(r => setTimeout(r, 150));
    await ctx.screenshot('docs/修复记录/assets/20261225-agent-handoff-a2a.png');
  }

  // 执行过程实时同步到 Hub，且支持一键打断
  await run("(() => { const t=document.querySelector('.mw-agent-session-input'); t.value='SMOKE_LONG_RUNNING 执行长任务'; t.dispatchEvent(new Event('input')); })()");
  await run("document.querySelector('.mw-agent-session-send').click()");
  await wait(() => run("document.querySelector('.mw-agent-session-interrupt') !== null"), true);
  await wait(() => run("document.querySelector('.mw-agent-transcript')?.innerText.includes('SMOKE_LIVE_PARTIAL')"), true);
  assert.ok(await run("document.querySelector('.mw-agent-message.is-progress') !== null"), '运行中的会话显示实时进度卡片');
  if (ctx.screenshot) {
    await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'); if(p) p.scrollTop=p.scrollHeight-70; })()");
    await new Promise(r => setTimeout(r, 150));
    await ctx.screenshot('docs/修复记录/assets/20261225-cli-live-progress.png');
  }
  await run("document.querySelector('.mw-agent-session-interrupt').click()");
  await wait(() => run("document.querySelector('.mw-agent-status-badge.is-interrupted') !== null && document.querySelector('.mw-agent-session-interrupt') === null"), true);
  const afterInterruptMsgs = await run(`window.agentHub.mwAgentSession({ id: ${JSON.stringify(sourceSessionId)} }).then(r=>r.data.messages)`);
  const interruptedRow = afterInterruptMsgs.find(m => m.meta?.status === 'interrupted');
  assert.ok(interruptedRow && interruptedRow.body.includes('SMOKE_LIVE_PARTIAL'), '打断后保留已产生的部分输出与中断状态');
  {
    const rawLog = await readFile(ctx.bridgeLog, 'utf8').catch(() => '');
    const entries = rawLog.trim().split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const interruptAt = entries.findIndex(e => e.appServer && e.method === 'turn/interrupt' && e.params?.threadId === 'smoke-session-1');
    assert.ok(interruptAt >= 0, '打断通过 app-server turn/interrupt 发送');
    assert.ok(entries.some((e, i) => i > interruptAt && e.appServer && e.method === 'thread/unsubscribe' && e.params?.threadId === 'smoke-session-1'), '打断后释放 Codex 线程写锁');
    assert(!entries.some(e => !e.appServer && e.args?.[0] === 'exec' && e.args.includes('smoke-session-1')), '长任务直聊未使用 exec resume');
  }
  // 清理本测试新增的自动新建目标会话，避免影响后续其他场景对 3 条基线会话的预期
  await run("window.agentHub.mwAgentSessions({}).then(r=>r.data)");
  await run("document.querySelector('.mw-agent-type-tab[data-agent-type=all]').click()");
  await wait(() => run("document.querySelectorAll('.mw-agent-session-row').length >= 3"));

  async function syncAndOpenSessionWith(text) {
    // 先排空在途同步，再重查本地表；已激活的类型标签重复点击会被前端短路，先切豆包再切回 Codex 强制 loadLocalSessions
    await run("window.agentHub.mwAgentSessionsSync()");
    for (let i = 0; i < 6; i++) {
      const syncRes = await run("window.agentHub.mwAgentSessionsSync()");
      if (syncRes?.error) throw new Error('mwAgentSessionsSync 返回错误: ' + syncRes.error);
      await run("document.querySelector('.mw-agent-type-tab[data-agent-type=\"doubao\"]')?.click()");
      await wait(() => run("document.querySelector('.mw-agent-type-tab[data-agent-type=\"doubao\"]')?.getAttribute('aria-selected') === 'true'"), true);
      await run("document.querySelector('.mw-agent-type-tab[data-agent-type=\"codex\"]')?.click()");
      try {
        await wait(() => run(`[...document.querySelectorAll('.mw-agent-session-row')].some(r => r.textContent.includes(${JSON.stringify(text)}))`), true);
      } catch {
        await new Promise(r => setTimeout(r, 300));
        continue;
      }
      const clicked = await run(`(() => {
        const rows = [...document.querySelectorAll('.mw-agent-session-row')];
        const row = rows.find(r => r.textContent.includes(${JSON.stringify(text)}));
        if (row) { row.click(); return true; }
        return false;
      })()`);
      if (clicked) {
        await wait(() => run(`document.querySelector('.mw-agent-session-detail-pane')?.innerText.includes(${JSON.stringify(text)})`), true);
        return;
      }
    }
    throw new Error('同步并打开会话失败: ' + text);
  }

  // 会话图片显示：input_image 同步保留为 meta.images 画廊 + Markdown 本地路径图片经安全加载器转 data: 显示 + 点击放大
  {
    const sampleB64 = 'iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAACcUlEQVR42u3TQQ2AQAxFwdXCCRFYwApKkIAhnHAiOFhEkNB2Mz9PQdNp83pKKlpzAglgSQBLAlgCWFJBwNfTJSUMYAlgSQBLAlgCGGAJYEkASwJYAlgSwJIAlgAGWAJYEsCSAJYABlgCWBLAkgCWAJYEsCSAJYABlgCWBLAkgCWAJQEsCWBJAEsASwJYEsASwABLAEsCWBLAEsCSAJYEsAQwwBLAkgCWBLAEMMDSCIC7maUcwGYAmxnAZgawGcAAmwFsZgCbGcBmAJsZwGYGsBnAAJsBbGYAmxnAZgADbAawmQFsZn8AnvZNUX38iftYFBXAAhhggAEWwAJYAAtggAEGGGCAAQZYAAtgASyAAQYYYIABBhhgASyAAQYYYIABBhhgASyABbAABhhggAEGGGCABbAAFsACGGCAAQYYYIABFsACGGCAAQYYYIABFsACWAALYIABBhhggAEGWAALYAEsgAEGGGCQAAYJYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBhhggAWwAAYYYIABBhhggAWwABbAAhhggAEGGGCAARbAAlgAC2CAAQYYYIABBlgAC2CAAQYYYIABBlgAC2ABLIABBhhggAEGGGABLIAFsAAGGGCAAQYYYIAFsAAGGGCAAQYYYIAFsAAWwAIYYIABBhhggAEWwAJYAAtggAEGWAALYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBtjMAgawGcBmBrCZAWwGMMBmAJsZwGYGsBnAZgawmQFsBjDAZgCbGcBmBrAZwACbAWxmAJsZwGYAmxnAZgawGcAAm40HWFKVAJYAlgSwJIAlgCWl7wV5OBKydszZngAAAABJRU5ErkJggg==';
    const sampleDir = join(ctx.home, 'sample-shots');
    await mkdir(sampleDir, { recursive: true });
    const localPng = join(sampleDir, 'ui-check.png');
    await writeFile(localPng, Buffer.from(sampleB64, 'base64'));
    const l = (ts, payload, type = 'response_item') => JSON.stringify({ timestamp: ts, type, payload });
    const imgRollout = join(ctx.home, 'codex-home-fixture', 'sessions', '2026', '12', '25', 'rollout-smoke-img.jsonl');
    const dataUrl = 'data:image/png;base64,' + sampleB64;
    await writeFile(imgRollout, [
      l('2026-12-25T11:00:00.000Z', { id: 'smoke-img-session', session_id: 'smoke-img-session', timestamp: '2026-12-25T11:00:00.000Z', cwd: sampleDir, originator: 'codex_cli_rs' }, 'session_meta'),
      l('2026-12-25T11:00:01.000Z', { id: 'msg-img-u1', type: 'message', role: 'user', content: [{ type: 'input_text', text: '请核对这张界面截图附件' }, { type: 'input_image', image_url: dataUrl }] }),
      l('2026-12-25T11:00:02.000Z', { id: 'msg-img-a1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '收到，Markdown 引用本地图片：\n\n![界面验收截图](' + localPng + ')\n\n![不存在的临时图](' + join(sampleDir, 'deleted-tmp.png') + ')' }] }),
    ].join('\n') + '\n');
    await syncAndOpenSessionWith('请核对这张界面截图');
    await wait(() => run("document.querySelector('.mw-message-image-gallery .mw-md-image') !== null"), true);
    await wait(() => run("[...document.querySelectorAll('.mw-agent-message-body img.mw-md-image')].some(im => im.src.startsWith('data:image/png;base64,') && im.complete && im.naturalWidth > 0)"), true);
    await wait(() => run("document.querySelectorAll('.mw-md-image-error').length === 1"), true);
    assert.equal(await run("[...document.querySelectorAll('.mw-agent-message')].some(el => el.innerText.includes('<image'))"), false, '消息正文不残留原始 <image> 标签');
    assert.equal(await run("document.querySelectorAll('.mw-agent-message button, .mw-agent-message input, .mw-agent-message textarea').length"), 0, '带图消息卡内仍无原生按钮/输入框');
    assert.equal(await run("[...document.querySelectorAll('.mw-message-image-gallery .mw-md-image')][0]?.naturalWidth || 0"), 320, '画廊图片真实解码宽度 320');
    if (ctx.screenshot) {
      await run("document.querySelector('.mw-message-image-gallery')?.scrollIntoView({ block: 'center' })");
      await ctx.screenshot('docs/修复记录/assets/20261225-session-image-display.png');
      await run("document.querySelector('.mw-message-image-gallery .mw-md-image')?.click()");
      await wait(() => run("document.querySelector('dialog.mw-image-lightbox[open]') !== null"), true);
      await ctx.screenshot('docs/修复记录/assets/20261225-session-image-lightbox.png');
      await run("document.querySelector('dialog.mw-image-lightbox .mw-image-lightbox-close')?.click()");
      await wait(() => run("document.querySelector('dialog.mw-image-lightbox') === null"), true);
    }
  }
  {
    const svgPath = join(ctx.home, 'sample-shots', '山水图.svg');
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="360" height="180" viewBox="0 0 360 180"><style>@keyframes wave{0%{transform:translateX(0)}50%{transform:translateX(6px)}100%{transform:translateX(0)}}.wave{animation:wave 3s infinite}</style><rect width="360" height="180" fill="#eaf3ff"/><path class="wave" d="M0 120 Q90 80 180 120 T360 120 V180 H0Z" fill="#5b9bd5"/><polygon points="40,110 100,35 170,110" fill="#3f6e8c"/><script>window.__svgPwned=1;</script></svg>';
    await writeFile(svgPath, svgText, 'utf8');
    const l3 = (ts, payload) => JSON.stringify({ timestamp: ts, type: 'response_item', payload });
    const imgRollout2 = join(ctx.home, 'codex-home-fixture', 'sessions', '2026', '12', '25', 'rollout-smoke-svg-path.jsonl');
    const svgPathText = '我重画了一版山水图 SVG，构图和质感都比上一版更丰富：\n文件路径：`' + svgPath + '` 。\n\n山水图.svg\nPath: ' + svgPath;
    await writeFile(imgRollout2, [
      JSON.stringify({ timestamp: '2026-12-25T11:10:00.000Z', type: 'session_meta', payload: { id: 'smoke-svg-path-session', session_id: 'smoke-svg-path-session', cwd: join(ctx.home, 'sample-shots') } }),
      l3('2026-12-25T11:10:01.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '重画 山水图' }] }),
      l3('2026-12-25T11:10:02.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: svgPathText }] }),
    ].join('\n') + '\n');
    await syncAndOpenSessionWith('重画 山水图');
    const svgImgCount = await wait(() => run("(() => { const imgs=[...document.querySelectorAll('.mw-path-image-gallery img.mw-md-image')]; return (imgs.length === 1 && imgs[0].src.startsWith('data:image/svg+xml;base64,') && imgs[0].complete && imgs[0].naturalWidth > 0) ? imgs.length : 0; })()"), true);
    assert.equal(svgImgCount, 1, '同一 SVG 多处路径提及只显示一张预览');
    assert.equal(await run("document.querySelectorAll('.mw-path-image-gallery .mw-md-image-error').length"), 0, '独立裸文件名找不到时不产生报错占位');
    const svgImgSrc = await run("[...document.querySelectorAll('.mw-path-image-gallery img.mw-md-image')][0].src");
    const decodedSvg = Buffer.from(svgImgSrc.split(',')[1], 'base64').toString('utf8');
    assert.ok(!decodedSvg.includes('<script') && decodedSvg.includes('@keyframes wave'), '入库预览的 SVG 脚本已剥离且动画保留');
    if (ctx.screenshot) {
      await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'); if(p) p.scrollTop=p.scrollHeight; })()");
      await ctx.screenshot('docs/修复记录/assets/20261225-session-svg-path-preview.png');
    }
  }

  // Markdown 图片链接 [Image](https://...png~tplv-...) 自动渲染为图片（本机临时回环 HTTP 提供图片字节）
  {
    const { createServer } = await import('node:http');
    const pngBytes = await readFile(join(ctx.home, 'sample-shots', 'ui-check.png'));
    let hits = 0;
    const srv = createServer((req, res) => {
      hits += 1;
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': pngBytes.length });
      res.end(pngBytes);
    });
    await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve));
    try {
      const port = srv.address().port;
      const imgUrl = `http://127.0.0.1:${port}/tos-cn-i-a9rns2rl98/rc_gen_image/abc123.png~tplv-a9rns2rl98-cgen_dwm3.png?lk3s=smoke&x-expires=2113555780`;
      const l4 = (ts, payload) => JSON.stringify({ timestamp: ts, type: 'response_item', payload });
      const linkRollout = join(ctx.home, 'codex-home-fixture', 'sessions', '2026', '12', '25', 'rollout-smoke-img-link.jsonl');
      await writeFile(linkRollout, [
        JSON.stringify({ timestamp: '2026-12-25T11:20:00.000Z', type: 'session_meta', payload: { id: 'smoke-img-link-session', session_id: 'smoke-img-link-session', cwd: ctx.home } }),
        l4('2026-12-25T11:20:01.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '画一张图 有风有雨有山有水' }] }),
        l4('2026-12-25T11:20:02.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '为你画了一张水墨风雨山水：\n\n[Image](' + imgUrl + ')' }] }),
      ].join('\n') + '\n');
      await syncAndOpenSessionWith('画一张图 有风有雨');
      await wait(() => run("[...document.querySelectorAll('.mw-agent-message-body img.mw-md-image')].some(im => im.src.startsWith('data:image/png;base64,') && im.complete && im.naturalWidth === 320)"), true);
      assert.equal(await run("[...document.querySelectorAll('.mw-agent-message-body .markdown-preview-link')].some(el => el.textContent.trim() === 'Image')"), false, 'Image 链接文字已替换为真实图片预览');
      assert.ok(hits >= 1, '主进程通过回环 HTTP 拉取了链接目标图片');
      if (ctx.screenshot) {
        await run("(() => { const p=document.querySelector('.mw-agent-session-detail-pane'); if(p) p.scrollTop=p.scrollHeight; })()");
        await ctx.screenshot('docs/修复记录/assets/20261225-image-link-preview.png');
      }
    } finally {
      await new Promise(resolve => srv.close(resolve));
    }
  }

  // 同步摘要与状态进入消息列表而不是顶部瞬时横幅
  assert.doesNotMatch(await run("document.querySelector('#mwStatus').textContent || ''"), /已同步 \d+ 个会话/);
  await mwButton('消息');
  await wait(() => run("document.querySelectorAll('.mw-notice-card').length >= 1"));
  const noticeListText = await run("document.querySelector('.mw-notice-list').innerText");
  assert.match(noticeListText, /已同步 \d+ 个会话/);
  assert.match(noticeListText, /收录 2 个豆包会话/);
  await mwButton('全部标为已读');
  await wait(() => run("/未读\\s*0/.test(document.querySelector('.mw-notices-page .mw-index-stats')?.innerText || '')"));
  assert.equal(await run("document.querySelector('[data-menu-badge=notices]').hidden"), true);
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-notice-list.png');
}

async function runRulesIndexPage(ctx) {
  const { root, run, wait, input, click, mwButton, mwText, hover, moveMouse } = ctx;
  await ctx.openMwPage('index');
  await wait(() => run("!document.querySelector('#agentsPage').hidden === false && document.querySelector('.u039-tab[data-tab-key=rules]') !== null"));
  const agentsRowShape = await run("[...document.querySelector('.mw-index-page .mw-index-row').children].map(el=>el.tagName).join(',')");
  await run("document.querySelector('.u039-tab[data-tab-key=rules]').click()");
  await wait(() => run("document.querySelector('.mw-rules-page') !== null"));
  assert.match(await mwText(), /规则索引/);
  assert.equal(await run("[...document.querySelectorAll('#mwMenu button')].filter(b=>b.textContent==='规则索引').length"), 0, '规则索引不再单独占用侧栏菜单');
  assert.equal(await run("document.querySelector('.u039-tab[data-tab-key=rules]')?.getAttribute('aria-selected')"), 'true', '整合页内规则索引分段标签处于选中态');
  assert.equal(await run("document.querySelectorAll('.mw-rule-row').length"), 4);
  assert.deepEqual(await run("[...document.querySelectorAll('.mw-rule-row')].map(row=>row.children[0].textContent)"),
    ['index.md', 'index/repos.md', 'index/sub/guide.md', 'index/tasks.md']);
  assert.deepEqual(await run("[...document.querySelectorAll('.mw-rule-row')].map(row=>[...row.children].map(el=>el.tagName).join(','))"),
    Array(4).fill(agentsRowShape), '规则索引行与 Agents 列表行结构一致');
  assert.equal(agentsRowShape, 'P,BUTTON,SPAN');
  assert.equal(await run("document.querySelectorAll('.mw-rule-row')[0].children[1].textContent"), '打开');
  assert.equal(await run("document.querySelectorAll('.mw-rule-row')[0].children[2].classList.contains('mw-index-tag')"), true);
  const statsText = await run("document.querySelector('.mw-index-stats').innerText");
  assert.match(statsText, /索引文档\s*4/);
  assert.match(statsText, /非空\s*3/);
  assert.match(statsText, /空\s*1/);
  assert.equal(await run("document.querySelectorAll('.mw-rule-row')[3].children[1].classList.contains('is-empty')"), true);
  assert.equal(await run("getComputedStyle(document.querySelectorAll('.mw-rule-row')[3].children[1]).borderStyle"), 'dashed', '空文件打开按钮与 Agents 空文件按钮同样使用暖色虚线');
  assert.equal(await run("document.querySelectorAll('.mw-rule-row')[3].querySelector('.mw-index-tag').textContent"), '空文件');
  assert.equal(await run("document.querySelectorAll('.mw-rule-row')[3].querySelector('.mw-index-tag').classList.contains('is-empty')"), true);
  assert.notEqual(
    await run("getComputedStyle(document.querySelector('.mw-rule-row:nth-child(1)')).backgroundColor"),
    await run("getComputedStyle(document.querySelector('.mw-rule-row:nth-child(2)')).backgroundColor"),
    '规则索引行应有斑马线',
  );
  // 悬停高亮用「与普通行底色不同」判定，不硬编码具体色值（皮肤层会替换 --surface-hover 令牌）
  await moveMouse(1, 1);
  const idleRowBg = await run("getComputedStyle(document.querySelector('.mw-rule-row:nth-child(2)')).backgroundColor");
  await hover('.mw-rule-row:nth-child(2)');
  assert.equal(await wait(async () => {
    const bg = await run("getComputedStyle(document.querySelector('.mw-rule-row:nth-child(2)')).backgroundColor");
    return Boolean(bg) && bg !== idleRowBg;
  }), true, '规则索引行悬停高亮');
  await moveMouse(1, 1);
  await run("[...document.querySelectorAll('.mw-rule-row')].find(row=>row.children[0].textContent==='index/repos.md').querySelector('button').click()");
  await wait(() => run("!document.querySelector('#agentsPage').hidden"));
  assert.equal(await run("document.querySelector('#agentsTitle').textContent"), 'index/repos.md');
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'preview');
  assert.equal(await run("document.querySelector('#agentsText .markdown-preview table th').textContent"), '仓库');
  assert.equal(await run("document.querySelector('#agentsText [data-md-mode=preview]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await run("document.querySelector('#agentsText [data-md-mode=visual]').getAttribute('aria-pressed')"), 'false');
  await click('#agentsText .markdown-modes button[data-md-mode=visual]');
  await wait(() => run("document.querySelector('#agentsText .ProseMirror table th')?.textContent === '仓库'"));
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'visual');
  assert.match(await run("document.querySelector('#agentsText').value"), /\| web \| 样例 \|/);
  await click('#agentsText .markdown-modes button[data-md-mode=source]');
  await input('#agentsText [data-md-source]', '# 仓库索引\n\n更新后的规则说明\n');
  await run("document.querySelector('#agentsText [data-md-source]').dispatchEvent(new Event('input'))");
  await click('#agentsSave');
  await wait(() => run("document.querySelector('#agentsStatus').textContent.includes('已保存')"));
  assert.match(await readFile(join(root, 'index', 'repos.md'), 'utf8'), /更新后的规则说明/);
  await click('#agentsClose');
  await wait(() => run("document.querySelector('.mw-rules-page') !== null && document.querySelector('#agentsPage').hidden"));
  assert.match(await mwText(), /规则索引/);
  await ctx.openMwPage('board');
  assert.match(await mwText(), /任务看板/);
  await ctx.openMwPage('rules');
  await wait(() => run("document.querySelector('.mw-rules-page') !== null"));
  assert.equal(await run("document.querySelectorAll('.mw-index-row').length >= 4"), true);
  assert.match(await mwText(), /index\/repos\.md/);
}

async function runProjectAgentsEditor(ctx) {
  const { run, wait, input, click, mwButton, mwFill, mwText, agentsPath } = ctx;
  await run("document.querySelector('.mw-index-root button[data-agents-root]').click()");
  await wait(() => run("!document.querySelector('#agentsPage').hidden"));
  assert.equal(await run("!!document.querySelector('#mwMain #agentsPage') && !document.querySelector('dialog[open]') && document.querySelector('.mw-submenu-toggle') === null"), true);
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'preview');
  assert.equal(await run("[...document.querySelectorAll('#agentsText .markdown-modes button')].map(b=>b.textContent).join('|')"), '只读预览|可视化|Markdown 源码');
  assert.equal(await run("document.querySelector('#agentsText [data-md-mode=preview]').getAttribute('aria-pressed')"), 'true');
  assert.equal(await run(`(()=>{
    const file=document.querySelector('#agentsTitle');
    const mode=document.querySelector('#agentsText .markdown-modes').getBoundingClientRect();
    const title=file.getBoundingClientRect();
    return file.title===${JSON.stringify(agentsPath)} &&
      !document.querySelector('#agentsPage').innerText.includes(file.title) &&
      title.top<mode.bottom && mode.top<title.bottom;
  })()`), true, '路径只在悬停显示，编辑模式与文件标题同排');
  const assertEditorScroll = async selector => {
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
    })()`), true, `仅正文应滚动：${selector}`);
  };
  await run("document.querySelector('#agentsText').value='规则段落\\n\\n'.repeat(80)");
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'preview');
  await assertEditorScroll('#agentsText .markdown-preview');
  await click('#agentsText .markdown-modes button[data-md-mode=visual]');
  await wait(() => run("document.querySelector('#agentsText .ProseMirror p') !== null"));
  await assertEditorScroll('#agentsText .markdown-visual');
  await run("document.querySelector('#agentsText').value=''");
  await click('#agentsText .markdown-modes button[data-md-mode=visual]');
  await wait(() => run("document.querySelector('#agentsText .ProseMirror') !== null"));
  await run(`{
    const editor=document.querySelector('#agentsText .ProseMirror');
    editor.focus();document.execCommand('insertText',false,'项目集规则');
  }`);
  await wait(() => run("document.querySelector('#agentsText').value.includes('项目集规则')"));
  await run("[...document.querySelectorAll('#agentsText button')].find(el=>el.textContent==='一级标题').click()");
  await wait(() => run("document.querySelector('#agentsText .ProseMirror h1')?.textContent==='项目集规则'"));
  assert.match(await run("document.querySelector('#agentsText').value"), /^# 项目集规则/);
  await run("document.querySelector('#agentsText').value='# 表格样例\\n\\n| 左 | 右 |\\n| :--- | ---: |\\n| a<br>b | **粗** |'");
  await wait(() => run("document.querySelector('#agentsText .markdown-preview table th')?.textContent==='左'"));
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'preview');
  await click('#agentsText .markdown-modes button[data-md-mode=visual]');
  await wait(() => run("document.querySelector('#agentsText .ProseMirror table th')?.textContent==='左'"));
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'visual');
  assert.equal(await run("document.querySelectorAll('#agentsText .ProseMirror table th').length"), 2);
  assert.equal(await run("document.querySelector('#agentsText .ProseMirror td br') !== null"), true);
  assert.equal(await run("document.querySelector('#agentsText .ProseMirror td strong')?.textContent"), '粗');
  assert.match(await run("document.querySelector('#agentsText').value"), /\| :--- \| ---: \|/);
  await click('#agentsText .markdown-modes button[data-md-mode=source]');
  await input('#agentsText [data-md-source]', '# 项目集规则\n\n从对应工作树实施。');
  await run("document.querySelector('[data-md-source]').dispatchEvent(new Event('input'))");
  await click('#agentsText .markdown-modes button[data-md-mode=visual]');
  await wait(() => run("document.querySelector('#agentsText .ProseMirror p')?.textContent==='从对应工作树实施。'"));
  await click('#agentsSave');
  await wait(() => run("document.querySelector('#agentsStatus').textContent.includes('已保存')"));
  assert.match(await readFile(agentsPath, 'utf8'), /对应工作树/);
  await click('#agentsClose');
  assert.equal(await run("document.querySelector('.mw-index-root button[data-agents-root]').classList.contains('is-empty')"), false);
  assert.doesNotMatch(await run("document.querySelector('.mw-index-root button[data-agents-root]').title"), /未创建|空文件/);
  assert.match(await run("document.querySelector('.mw-index-stats').innerText"), /非空\s*1/);
  assert.match(await run("document.querySelector('.mw-index-stats').innerText"), /空\s*1/);
  await run("document.querySelector('.mw-index-root button[data-agents-root]').click()");
  await wait(() => run("!document.querySelector('#agentsPage').hidden"));
  await writeFile(agentsPath, '# 外部更新');
  await click('#agentsText .markdown-modes button[data-md-mode=source]');
  await input('#agentsText [data-md-source]', '# 本机草稿');
  await run("document.querySelector('#agentsText [data-md-source]').dispatchEvent(new Event('input'))");
  await click('#agentsSave');
  await wait(() => run("document.querySelector('#agentsStatus').textContent.includes('外部修改')"));
  assert.equal(await readFile(agentsPath, 'utf8'), '# 外部更新');
  await ctx.openMwPage('board');
  assert.equal(await run("!document.querySelector('#agentsPage').hidden"), true);
  await click('#agentsDiscard');
  assert.match(await mwText(), /任务看板/);
  await ctx.openMwPage('index');
  const advanced = '# 高级文档\n\n| 项目 | 说明 |\n| --- | --- |\n| 1 | 样例 |\n\n<!-- 保留 -->' + '\n\n规则段落'.repeat(80);
  await writeFile(agentsPath, advanced);
  await run("document.querySelector('.mw-index-root button[data-agents-root]').click()");
  await wait(() => run("!document.querySelector('#agentsPage').hidden"));
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'preview');
  assert.equal(await run("document.querySelector('#agentsText').value"), advanced);
  assert.equal(await run("document.querySelector('#agentsSave').disabled"), true);
  assert.equal(await run("document.querySelector('#agentsText .markdown-preview table td').textContent"), '1');
  await assertEditorScroll('#agentsText .markdown-preview');
  await click('#agentsText .markdown-modes button[data-md-mode=source]');
  assert.equal(await run("document.querySelector('#agentsText').mode"), 'source');
  assert.equal(await run("document.querySelector('#agentsText').value"), advanced);
  await assertEditorScroll('#agentsText textarea');
  await click('#agentsText .markdown-modes button[data-md-mode=preview]');
  await assertEditorScroll('#agentsText .markdown-preview');
  assert.equal(await run("document.querySelector('#agentsText').value"), advanced);
  await click('#agentsClose');
  assert.equal(await readFile(agentsPath, 'utf8'), advanced);
  console.log('Markdown 编辑器烟测通过：所见即所得、标题格式、源码切换、落盘、兼容降级和外部冲突保护');
}

async function runProjectTeamFlow(ctx) {
  const { home, root, agentsPath, run, wait, input, click, mwButton, mwFill, mwText } = ctx;
  await ctx.openMwPage('team');
  assert.match(await mwText(), /暂未登记会话/);
  for (const [name, agent] of [['实现会话', '豆包工作'], ['接续会话', 'WorkBuddy']]) {
    await mwButton('＋ 登记 Worker');
    await mwFill({ name, agent });
  }
  for (const [name, agent] of [['计划主会话', 'Codex'], ['Codex 协管', 'Codex'], ['豆包主会话', '豆包工作']]) {
    await mwButton('＋ 登记项目管理会话');
    await mwFill({ name, agent });
  }
  assert.equal(await run("document.querySelectorAll('.mw-session').length"), 5);
  assert.equal(await run("document.querySelectorAll('.mw-team').length"), 3);
  assert.equal(await run("Math.max(...[...document.querySelectorAll('.mw-team .mw-master')].map(el=>el.querySelectorAll('.mw-session').length))"), 2);
  await mwButton('＋ 登记总调度');
  await mwFill({ name: '项目总调度', agent: 'Codex' });
  assert.equal(await run("document.querySelectorAll('.mw-session').length"), 6);
  assert.equal(await run("document.querySelectorAll('.mw-command .mw-session').length"), 1);
  assert.match(await run("document.querySelector('.mw-dispatcher').innerText"), /总调度 · 项目总调度/);
  await mwButton('邀请总调度');
  assert.deepEqual(await run("[...document.querySelectorAll('#mwForm [name]')].map(el=>el.name)"), ['agent', 'name']);
  assert.equal(await run("document.querySelector('#mwForm [name=name]').value"), '项目总调度');
  await click('#mwClose');
  await mwButton('邀请 Agent 自注册');
  assert.deepEqual(await run("[...document.querySelectorAll('#mwForm [name]')].map(el=>el.name)"), ['agent', 'master', 'workers']);
  assert.equal(await run("document.querySelector('#mwForm [name=master]').value"), '项目管理');
  assert.equal(await run("document.querySelector('#mwForm [name=workers]').value"), '工作');
  await click('#mwClose');
  await run("[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('协管')).querySelectorAll('.mw-node-actions button')[1].click()");
  assert.equal(await run("document.querySelector('#mwForm [name=name]').value"), 'Codex 协管');
  await mwFill({ name: 'Codex 研发协调', agent: 'Codex' });
  assert.match(await mwText(), /Codex 研发协调/);
  await ctx.openMwPage('plan');
  await mwButton('导入 WBS / WP');
  await mwFill({ text: JSON.stringify({ wbs: [{ title: '阶段', wp: [{ title: '样例 WP', scope: '整理虚构记录', criteria: '逐项核对' }] }] }) });
  await mwButton('样例 WP · 待派发');
  const [space] = (await run('window.agentHub.mwList()')).data;
  const sessions = (await run(`window.agentHub.mwGet(${JSON.stringify(space.id)})`)).data.sessions;
  const [master, w1, w2] = ['计划主会话', '实现会话', '接续会话'].map(name => sessions.find(s => s.name === name));
  await mwButton('派发 WP');
  await mwFill({ manager: master.id, target: w1.id });
  assert.match(await mwText(), /执行归属：实现会话/);
  const key = () => randomBytes(32).toString('base64url');
  const masterKey = key();
  const workerKey = key();
  const otherKey = key();
  const daemon = createDaemon({
    filename: join(home, 'agenthub.sqlite'),
    credentials: { operator: key(), workers: {}, mwSessions: { [master.id]: masterKey, [w1.id]: workerKey, [w2.id]: otherKey } },
  });
  await new Promise(resolve => daemon.listen(0, '127.0.0.1', resolve));
  const request = async (path, token, body, expected = 200) => {
    const res = await fetch('http://127.0.0.1:' + daemon.address().port + path, {
      headers: { Authorization: 'Bearer ' + token, ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    assert.equal(res.status, expected);
    return res.json();
  };
  Object.assign(ctx, { space, sessions, master, w1, w2, masterKey, workerKey, otherKey, daemon, request });
  const { wp: [assigned], project } = await request('/mw/me', workerKey);
  assert.equal(project.root, root);
  assert.equal(project.agentsPath, agentsPath);
  assert.equal(assigned.title, '样例 WP');
  await mwButton('向管理会话上报');
  await mwFill({ recipient: master.id, phase: '进展', body: '第一轮：已核对样例 A' });
  assert.match((await request('/mw/inbox', masterKey))[0].body, /核对样例 A/);
  await request('/mw/messages', otherKey, { to: master.id, wp: assigned.id, phase: '阻塞', revision: assigned.revision, body: '非归属上报' }, 409);
  await request('/mw/messages', workerKey, { to: w2.id, body: '越过 M/W 通道' }, 404);
  await request('/mw/messages', workerKey, { to: master.id, wp: assigned.id, phase: '阻塞', revision: assigned.revision, body: '第二轮：等待 B' }, 201);
  await ctx.openMwPage('board');
  assert.match(await mwText(), /样例 WP/);
  await click('.mw-inbox summary');
  await wait(async () => /第二轮：等待 B/.test(await mwText()));
  await click('.mw-inbox li:first-child button:last-child');
  await wait(() => run("document.querySelector('#mwChatHistory').innerText.includes('等待 B')"));
  await input('#mwChatForm [name=body]', 'Master 反馈：使用样例 B');
  await click('#mwChatForm button[type=submit]');
  await wait(() => run("document.querySelector('#mwChatHistory').innerText.includes('使用样例 B')"));
  const [instruction] = await request('/mw/inbox', workerKey);
  assert.match(instruction.body, /使用样例 B/);
  await request('/mw/messages', workerKey, { to: master.id, sender: master.id, body: '收到，继续执行' }, 201);
  await wait(() => run("document.querySelector('#mwChatHistory').innerText.includes('收到，继续执行')"));
  const back = (await request('/mw/inbox', masterKey)).at(-1);
  assert.equal(back.sender, w1.id);
  assert.deepEqual(await request('/mw/inbox?after=' + back.seq, masterKey), []);
  assert.deepEqual(await request('/mw/inbox', otherKey), []);
  await click('#mwChatClose');
  await ctx.openMwPage('team');
  await run("[...document.querySelectorAll('.mw-master button')].find(b=>b.textContent==='与我对话').click()");
  await input('#mwChatForm [name=body]', '我补充一条需求');
  await click('#mwChatForm button[type=submit]');
  await wait(() => run("document.querySelector('#mwChatHistory').innerText.includes('我补充一条需求')"));
  const operatorMessage = (await request('/mw/inbox?after=' + back.seq, masterKey))[0];
  assert.equal(operatorMessage.sender, null);
  await request('/mw/messages', masterKey, { to: null, body: 'Master 已确认需求' }, 201);
  await wait(() => run("document.querySelector('#mwChatHistory').innerText.includes('Master 已确认需求')"));
  await click('#mwChatClose');
  console.log('M/W 通信烟测通过：UI 与会话 API 双向通信、两轮上报、进度收件箱、游标及会话隔离');

  await runProjectCliBridgeFlow(ctx, { space, sessions, dispatcher: sessions.find(s => s.kind === 'dispatcher') });

  await ctx.openMwPage('plan');
  await mwButton('样例 WP · 已分配');
  await mwButton('交给其他会话');
  await mwFill({ target: w2.id, note: '继续核对 B' });
  assert.match(await mwText(), /实现会话 → 接续会话（待确认）/);
  await mwButton('登记接手');
  await wait(async () => /执行归属：接续会话/.test(await mwText()));
  assert.match(await mwText(), /继续核对 B/);
  await mwButton('登记提交验收');
  await mwFill({ note: '样例 A、B' });
  await mwButton('登记验收通过');
  await mwFill({ note: '核对通过' });
  assert.match(await mwText(), /样例 WP · 已验收/);
  console.log('项目集烟测通过：创建、拓扑、导入、派发、跨 Agent 交接、提交、验收和历史');
}


async function runProjectCliBridgeFlow(ctx, { space, sessions, dispatcher }) {
  const { run, wait, click, mwButton, mwFill } = ctx;
  const bean = sessions.find(s => s.name === '豆包主会话');
  await ctx.openMwPage('team');
  await wait(() => run("document.querySelector('.mw-bridge-bar') !== null"));
  assert.equal(await run("document.querySelector('.mw-bridge-badge')?.textContent"), '未启动');
  assert.equal(await run("document.querySelector('.mw-bridge-actions button')?.disabled"), false);
  assert.equal(await run("[...document.querySelectorAll('.mw-bridge-actions button')].find(b=>b.textContent==='停止桥接')?.disabled"), true);
  assert.equal(await run("[...document.querySelectorAll('.mw-cli-binding-text')].every(el=>el.textContent==='未绑定 CLI 会话')"), true);
  assert.equal(await run("document.querySelectorAll('.mw-cli-binding').length"), 6);
  assert.equal(await run("document.querySelector('.mw-bridge-auto-toggle-input').checked"), true, '启动时默认绑定全部默认勾选');

  const bind = async (name, data) => {
    await run(`(() => {
      const node=[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes(${JSON.stringify(name)}));
      node.querySelector('.mw-cli-binding button').click();
    })()`);
    await wait(() => run("document.querySelector('#mwDialog').open"));
    assert.deepEqual(await run("[...document.querySelectorAll('#mwForm [name]')].map(el=>el.name)"), ['adapter', 'cliSession', 'workdir']);
    assert.equal(await run("document.querySelector('#mwForm [name=adapter]').value"), data.expectedAdapter ?? 'codex');
    await wait(() => run("document.querySelectorAll('#mwCliSessionOptions option').length >= 2"));
    if (data.expectOldSession) {
      assert.equal(await run(`[...document.querySelectorAll('#mwCliSessionOptions option')].some(o=>o.value===${JSON.stringify(data.expectOldSession)})`), true, '绑定下拉可看到本机旧会话 ID');
    }
    await mwFill(data.values);
  };
  await bind('项目总调度', { expectOldSession: 'smoke-session-1', values: { cliSession: 'codex-smoke-1' } });
  await bind('豆包主会话', { expectedAdapter: 'doubao', expectOldSession: 'doubao-smoke-old-1', values: { adapter: 'doubao', cliSession: 'doubao-smoke-1' } });
  await wait(() => run("[...document.querySelectorAll('.mw-cli-binding-text')].filter(el=>el.textContent.includes('codex-smoke-1')||el.textContent.includes('doubao-smoke-1')).length === 2"));
  assert.match(await run("[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('项目总调度')).querySelector('.mw-cli-binding-text').textContent"), /Codex.*codex-smoke-1/);
  assert.match(await run("[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('豆包主会话')).querySelector('.mw-cli-binding-text').textContent"), /豆包.*doubao-smoke-1/);

  // 手动绑定阶段先关闭自动补齐，验证未勾选时不改其它会话绑定
  await run("document.querySelector('.mw-bridge-auto-toggle-input').click()");
  await mwButton('启动桥接');
  await wait(() => run("document.querySelector('.mw-bridge-badge')?.textContent.startsWith('运行中')"));
  assert.equal(await run("document.querySelector('.mw-bridge-badge')?.classList.contains('is-on')"), true);
  assert.equal(await run("[...document.querySelectorAll('.mw-bridge-actions button')].find(b=>b.textContent==='启动桥接')?.disabled"), true);

  const projectThread = (await run(`window.agentHub.mwThreadOpen({id:${JSON.stringify(space.id)},kind:'project'})`)).data;
  const send = (body, mentions) => run(`window.agentHub.mwThreadSend(${JSON.stringify({ id: space.id, thread: projectThread.id, request: 'bridge-' + Date.now(), body, mentions })})`);
  const sent = await send('冒烟桥接消息', [dispatcher.id, bean.id]);
  assert.equal(sent.error, undefined);
  await wait(() => run(`window.agentHub.mwThreadRead({id:${JSON.stringify(space.id)},thread:${JSON.stringify(projectThread.id)}}).then(r=>r.data.posts.some(p=>p.sender===${JSON.stringify(dispatcher.id)}) && r.data.posts.some(p=>p.sender===${JSON.stringify(bean.id)}))`));
  const read1 = (await run(`window.agentHub.mwThreadRead({id:${JSON.stringify(space.id)},thread:${JSON.stringify(projectThread.id)}})`)).data;
  assert.match(read1.posts.find(p => p.sender === dispatcher.id).body, /Codex 桥接回复：已收到消息/);
  assert.match(read1.posts.find(p => p.sender === bean.id).body, /豆包桥接回复：已收到消息/);
  assert.equal(read1.posts.find(p => p.body === '冒烟桥接消息').mentions.every(m => m.delivered), true, '桥接回写后确认收件');

  const failed = await send('触发桥接失败', [dispatcher.id]);
  assert.equal(failed.error, undefined);
  await wait(() => run("document.querySelector('.mw-bridge-receipt.is-failed') !== null"));
  assert.match(await run("document.querySelector('.mw-bridge-receipt.is-failed').innerText"), /桥接失败（1）.*退出码 7/);
  await click('.mw-bridge-receipt.is-failed button');
  await wait(() => run(`window.agentHub.mwThreadRead({id:${JSON.stringify(space.id)},thread:${JSON.stringify(projectThread.id)}}).then(r=>r.data.posts.some(p=>p.body.includes('已收到重试消息')))`));
  await wait(() => run("document.querySelector('.mw-bridge-receipt.is-failed') === null"));
  const read2 = (await run(`window.agentHub.mwThreadRead({id:${JSON.stringify(space.id)},thread:${JSON.stringify(projectThread.id)}})`)).data;
  assert.equal(read2.posts.filter(p => p.body.includes('已收到重试消息')).length, 1, '重试成功只回写一次');
  assert.equal(read2.posts.find(p => p.body === '触发桥接失败').mentions.every(m => m.delivered), true, '重试成功后确认收件');

  await mwButton('停止桥接');
  await wait(() => run("document.querySelector('.mw-bridge-badge')?.textContent === '未启动'"));
  assert.equal(await run("[...document.querySelectorAll('.mw-bridge-actions button')].find(b=>b.textContent==='启动桥接')?.disabled"), false);

  await run(`(() => {
    const node=[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('豆包主会话'));
    [...node.querySelectorAll('.mw-cli-binding button')].find(b=>b.textContent==='解除绑定').click();
  })()`);
  await wait(() => run("document.querySelector('#mwDialog').open"));
  await click('#mwFooter button');
  await wait(() => run("[...document.querySelectorAll('.mw-node')].find(el=>el.innerText.includes('豆包主会话'))?.querySelector('.mw-cli-binding-text').textContent === '未绑定 CLI 会话'"));

  // 默认绑定全部会话：一键补齐未绑定会话，随后验证 auto 会话首条消息自动新建并回写
  await mwButton('默认绑定全部会话');
  await wait(() => run("document.querySelector('#mwDialog').open && document.querySelector('#mwForm [name=mode]') !== null"));
  await run("document.querySelector('#mwForm').requestSubmit(document.querySelector('#mwFooter button'))");
  await wait(() => run("!document.querySelector('#mwDialog').open"));
  await wait(() => run("[...document.querySelectorAll('.mw-cli-binding-text')].every(el=>el.textContent!=='未绑定 CLI 会话')"));
  assert.equal(await run("[...document.querySelectorAll('.mw-cli-binding-text')].every(el=>el.textContent!=='未绑定 CLI 会话')"), true);

  const autoTarget = (await run(`window.agentHub.mwGet(${JSON.stringify(space.id)})`)).data;
  const autoRow = autoTarget.cliBindings.find(b => b.cliSession === 'auto');
  assert(autoRow, '旧会话不足时有会话使用 auto 自动新建');
  await mwButton('启动桥接');
  await wait(() => run("document.querySelector('.mw-bridge-badge')?.textContent.startsWith('运行中')"));
  const sentAuto = await run(`window.agentHub.mwMessage({ id: ${JSON.stringify(space.id)}, sender: null, recipient: ${JSON.stringify(autoRow.session)}, body: '自动新建独立会话验证' })`);
  assert.equal(sentAuto.error, undefined);
  await wait(() => run(`window.agentHub.mwMessages({ id: ${JSON.stringify(space.id)}, a: null, b: ${JSON.stringify(autoRow.session)} }).then(r=>r.data.some(m=>m.sender===${JSON.stringify(autoRow.session)} && m.body.includes('自动新建会话消息')))`));
  await wait(() => run(`window.agentHub.mwGet(${JSON.stringify(space.id)}).then(r=>{ const b=r.data.cliBindings.find(x=>x.session===${JSON.stringify(autoRow.session)}); return b && b.cliSession !== 'auto'; })`));
  const afterAutoSnapshot = (await run(`window.agentHub.mwGet(${JSON.stringify(space.id)})`)).data;
  const resolvedAuto = afterAutoSnapshot.cliBindings.find(x => x.session === autoRow.session);
  assert(resolvedAuto.cliSession.startsWith('smoke-codex-created-') || resolvedAuto.cliSession.startsWith('doubao-smoke-created-'), '自动新建后界面/快照已显示真实会话 ID');
  await wait(() => run(`document.querySelector('.mw-cli-binding[data-session="${autoRow.session}"] .mw-cli-binding-text')?.textContent.includes(${JSON.stringify(resolvedAuto.cliSession)})`));
  const bridgeLogText = await readFile(ctx.bridgeLog, 'utf8');
  assert(bridgeLogText.includes('"method":"thread/resume"'), '烟测确认 Codex 经 app-server thread/resume 调用');
  assert(bridgeLogText.includes('"method":"thread/unsubscribe"'), '烟测确认每轮结束调用 thread/unsubscribe 释放写锁');

  // 写锁冲突：保留回执一键改绑 auto 新线程并重发原失败消息
  const busyFile = join(ctx.home, 'fake-codex-busy');
  await writeFile(busyFile, 'codex-busy-smoke-lock');
  const dispBound = (await run(`window.agentHub.mwGet(${JSON.stringify(space.id)})`)).data.cliBindings.find(b => b.session === dispatcher.id);
  await run(`window.agentHub.mwBindCli({ id: ${JSON.stringify(space.id)}, session: ${JSON.stringify(dispatcher.id)}, adapter: 'codex', cliSession: 'codex-busy-smoke-lock', workdir: ${JSON.stringify(dispBound.workdir)} }).then(r=>r.data)`);
  const sentBusy = await run(`window.agentHub.mwMessage({ id: ${JSON.stringify(space.id)}, sender: null, recipient: ${JSON.stringify(dispatcher.id)}, body: '写锁冲突测试消息' })`);
  assert.equal(sentBusy.error, undefined);
  await wait(() => run("[...document.querySelectorAll('.mw-bridge-receipt.is-failed')].some(el => el.innerText.includes('占用写锁'))"), true);
  assert.equal(await run("[...document.querySelectorAll('.mw-bridge-receipt.is-failed')].some(el => el.querySelector('.mw-bridge-rebind-auto'))"), true, '写锁失败提示旁显示一键改绑按钮');
  if (ctx.screenshot) {
    await run("[...document.querySelectorAll('.mw-bridge-receipt.is-failed')].find(el => el.innerText.includes('占用写锁'))?.scrollIntoView({ block: 'center' })");
    await new Promise(r => setTimeout(r, 120));
    await ctx.screenshot('docs/修复记录/assets/20261225-codex-lock-rebind-auto.png');
  }
  await writeFile(busyFile, '');
  await run("[...document.querySelectorAll('.mw-bridge-rebind-auto')].find(b => b.closest('.mw-bridge-receipt')?.innerText.includes('占用写锁'))?.click()");
  await wait(() => run(`window.agentHub.mwGet(${JSON.stringify(space.id)}).then(r => { const b=r.data.cliBindings.find(x=>x.session===${JSON.stringify(dispatcher.id)}); return b && b.cliSession.startsWith('smoke-codex-created-'); })`), true);
  await wait(() => run(`window.agentHub.mwMessages({ id: ${JSON.stringify(space.id)}, a: null, b: ${JSON.stringify(dispatcher.id)} }).then(r => r.data.some(m => m.sender === ${JSON.stringify(dispatcher.id)} && m.body.includes('写锁冲突回复自新线程')))`), true);
  await wait(() => run("![...document.querySelectorAll('.mw-bridge-receipt.is-failed')].some(el => el.innerText.includes('占用写锁'))"), true);
  const busyLog = await readFile(ctx.bridgeLog, 'utf8');
  assert(busyLog.split('\n').some(line => line.includes('"method":"turn/start"') && line.includes('写锁冲突测试消息')), '改绑 auto 后原失败消息被重发到新线程');
  if (ctx.screenshot) await ctx.screenshot('docs/修复记录/assets/20261225-codex-appserver-bridge.png');
  await mwButton('停止桥接');
  await wait(() => run("document.querySelector('.mw-bridge-badge')?.textContent === '未启动'"));
  console.log('CLI 桥接烟测通过：绑定校验、旧会话下拉、默认绑定全部、自动新建续接、启动/停止、回写、重试与解绑');
}
