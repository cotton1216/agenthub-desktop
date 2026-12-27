/**
 * 本机隔离端到端可视化演练（不触碰真实 ~/.agenthub、不启动真实 Codex/豆包/如意、不删除任何用户数据）：
 * 1. 临时启动本地中继（含 /cloud 云库），独立临时目录存服务端数据；
 * 2. 模拟「源 Mac」用独立 SQLite 库推入 3 个会话到本地云库；
 * 3. 用独立 AGENTHUB_HOME / CODEX_HOME + 假 codex CLI 启动真实 Electron 桌面进程模拟「目标 Windows」；
 * 4. 通过真实桌面 UI（云端同步弹窗 → 设置令牌 → 云端浏览 → 跨机恢复向导 → 执行恢复 → 打开恢复的会话）完成演练并截图；
 * 5. 打开本地云库网页控制台 /cloud/ 用令牌登录截图；
 * 6. 校验源库消息与摘要哈希零改动、目标新建会话 external_id 为全新而非源 ID。
 *
 * 运行：node checks/cloud-drill-e2e.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, chmodSync, readFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createRelayServer } from '../relay/server.mjs';
import { openMw } from '../src/mw.mjs';
import { createCloudSyncService } from '../src/cloud/service.mjs';

const root = mkdtempSync(join(tmpdir(), 'ah-cloud-e2e-'));
const homeWorkBase = mkdtempSync(join(homedir(), '.ah-cloud-e2e-work-'));
const shotDir = resolve(process.argv.find(a => a.startsWith('--shots='))?.slice('--shots='.length) || '/tmp/ah-cloud-e2e-shots');
mkdirSync(shotDir, { recursive: true });

const cleanups = [];
const sha256 = s => createHash('sha256').update(s).digest('hex');

async function main() {
  // 1. 本地中继
  const cloudDir = join(root, 'relay-cloud-data');
  const relay = createRelayServer({ hostKey: 'e2e-host', publicDir: null, cloudSync: { dir: cloudDir }, log: () => {} });
  const { port: relayPort } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
  const baseUrl = `http://127.0.0.1:${relayPort}`;
  const tokenA = 'ahcs_e2e_token_A_' + 'a'.repeat(40);
  relay.cloudStore.issueToken({ accountId: 'e2e-user', token: tokenA, label: '演练账号' });
  cleanups.push(async () => { await relay.stop(); });

  // 2. 源 Mac 独立库与推送
  const srcHome = join(root, 'source-mac-home');
  mkdirSync(srcHome, { recursive: true });
  const srcMw = openMw(join(srcHome, 'agenthub.sqlite'), { agentSessions: { indexFile: ':memory:' } });
  cleanups.push(() => { try { srcMw.close(); } catch {} });

  const macProj = join(homeWorkBase, 'mac-adp');
  const winProj = join(homeWorkBase, 'win-adp');
  mkdirSync(macProj, { recursive: true });
  mkdirSync(winProj, { recursive: true });

  const baseTime = Date.now() - 3 * 3600_000;
  const mkHistory = (tag, count) => {
    const out = [];
    for (let i = 1; i <= count; i += 1) {
      out.push({ role: 'user', body: `第 ${i} 步：推进「${tag}」需求核对与联调，工作树 ~/worktrees/wt-agenthub-adp（文件 src/modules/step-${i}.mjs），请检查边界情况。`, at: baseTime + i * 90_000, externalId: `${tag}-u${i}` });
      out.push({ role: 'assistant', body: `结论：第 ${i} 步已完成并通过回归测试（${i * 3}/${i * 3}）。当前分支 feat/adp-integration，最新 commit ${sha256(tag + i).slice(0, 8)}。注意：合并前先确认未推送提交已推到功能分支。`, at: baseTime + i * 90_000 + 20_000, externalId: `${tag}-a${i}` });
    }
    return out;
  };
  const seedSpecs = [
    { agentType: 'codex', externalId: 'src-mac-adp-001', title: 'ADP 项目统筹与合测跟进', cwd: macProj, msgs: mkHistory('ADP 双基点合测', 14) },
    { agentType: 'ruyi', externalId: 'src-mac-ach-002', title: 'ach电脑端图片卡片渲染', cwd: macProj, msgs: mkHistory('如意图片卡片测量', 6) },
    { agentType: 'workbuddy', externalId: 'src-mac-antumi-003', title: 'antumi 项目参考价值分析', cwd: '', msgs: [...mkHistory('antumi 架构评估', 4), { role: 'user', body: '顺手记录：测试 key sk-THISISASECRETKEY1234567890 上云前必须脱敏。', at: Date.now() - 600_000, externalId: 'src-wb-sec' }] },
  ];
  for (const s of seedSpecs) {
    const r = srcMw.upsertExternalSession({ agentType: s.agentType, externalId: s.externalId, title: s.title, cwd: s.cwd || undefined, updatedAt: Date.now() - 1800_000 });
    srcMw.replaceSessionMessages(r.id, s.msgs, { touchUpdated: true, updatedAt: Date.now() - 1800_000 });
  }
  const sourceDigest = () => {
    const rows = srcMw.agentSessions({ limit: 100 }).sessions;
    const h = createHash('sha256');
    for (const r of rows) h.update(JSON.stringify(srcMw.agentSession({ id: r.id }).messages));
    return { count: rows.length, digest: h.digest('hex') };
  };
  const beforeDigest = sourceDigest();

  const macSvc = createCloudSyncService({ mw: srcMw, agentChat: {}, homeDir: srcHome, log: () => {} });
  cleanups.push(() => macSvc.stopTimer());
  await macSvc.saveConfig({ serverUrl: baseUrl, token: tokenA, deviceName: '小徐的MacBook', enabled: false, redactSecrets: true });
  const pushRes = await macSvc.syncNow({ direction: 'push', maxSessions: 50 });
  assert.equal(pushRes.push.changedOnServer, 3);

  // 3. 目标「Windows」：假 codex CLI + 独立 AGENTHUB_HOME / CODEX_HOME 启动真实 Electron
  const winHome = join(root, 'target-win-home');
  const codexHome = join(winHome, 'isolated-codex-home');
  const codexSessions = join(codexHome, 'sessions');
  for (const d of [winHome, codexHome, codexSessions, join(winHome, 'empty-wb'), join(winHome, 'empty-ruyi')]) mkdirSync(d, { recursive: true });
  const fakeCli = join(winHome, 'fake-codex.sh');
  writeFileSync(fakeCli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
if (args[0] === 'exec') {
  const outIdx = args.indexOf('-o');
  const out = outIdx >= 0 ? args[outIdx + 1] : '';
  const reply = input.includes('【跨机历史会话恢复包')
    ? '已完成跨机交接上下文读取：\\n1. 当前主线是「ADP 双基点合测」，早期 28 条消息已压缩为摘要，最近对话已逐条接收；\\n2. 原 Mac 目录已按路径映射识别到本机目录，后续命令均在隔离目录内执行；\\n3. 我已准备好继续下一步，请下达当前要核对的具体任务。'
    : '已收到指令并执行：' + input.slice(0, 60);
  if (out) fs.writeFileSync(out, reply);
  process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'e2e-new-thread-' + Date.now() }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: reply } }) + '\\n');
} else {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 0, result: {} }) + '\\n');
}
`, { mode: 0o755 });
  chmodSync(fakeCli, 0o755);

  const electron = resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const app = spawn(electron, ['--remote-debugging-port=0', '.'], {
    cwd: resolve('.'),
    env: {
      ...process.env,
      AGENTHUB_HOME: winHome, CODEX_HOME: codexHome, AGENTHUB_CODEX_SESSIONS: codexSessions,
      AGENTHUB_CODEX_TRANSPORT: 'exec', AGENTHUB_CODEX_CLI: fakeCli, AGENTHUB_DOUBAO_CLI: fakeCli,
      AGENTHUB_CODEX_LOCK_STRATEGY: 'error', AGENTHUB_LOCAL_AGENT_AUTO: '0',
      AGENTHUB_MOBILE_LAN_PORT: '0', AGENTHUB_MOBILE_RELAY: '0', AGENTHUB_A2A_PORT: '0',
      AGENTHUB_WORKBUDDY_HOME: join(winHome, 'empty-wb'), AGENTHUB_RUYI_SESSIONS_DIR: join(winHome, 'empty-ruyi'),
      AGENTHUB_CLOUD_SERVER_URL: baseUrl, AGENTHUB_CLOUD_TOKEN: tokenA,
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let appStderr = '';
  app.stderr.on('data', d => { appStderr += d.toString().slice(-2000); });
  cleanups.push(async () => { try { app.kill('SIGKILL'); } catch {} });

  // CDP 连接
  const portFile = join(winHome, 'desktop-profile', 'DevToolsActivePort');
  let debugPort = '';
  for (let i = 0; i < 120 && !debugPort; i += 1) {
    try { debugPort = readFileSync(portFile, 'utf8').split('\n')[0].trim(); } catch {}
    if (!debugPort) await new Promise(r => setTimeout(r, 150));
  }
  assert.ok(debugPort, 'DevToolsActivePort 未生成: ' + appStderr);
  let pageTarget = null;
  for (let i = 0; i < 100 && !pageTarget; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      pageTarget = list.find(t => t.url.endsWith('/desktop/index.html'));
    } catch {}
    if (!pageTarget) await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(pageTarget, '未找到 desktop/index.html 页面');

  const connectPage = async (wsUrl) => {
    const ws = new WebSocket(wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let seq = 0;
    const pending = new Map();
    const exceptions = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.method === 'Runtime.exceptionThrown') exceptions.push(m.params?.exceptionDetails?.exception?.description || m.params?.exceptionDetails?.text || JSON.stringify(m.params));
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    };
    const send = (method, params = {}) => new Promise(res => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const evaluate = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.result?.exceptionDetails) throw new Error('页面脚本异常: ' + JSON.stringify(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
      return r.result?.result?.value;
    };
    const shot = async filename => {
      await new Promise(r => setTimeout(r, 350));
      const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      const file = join(shotDir, filename);
      writeFileSync(file, Buffer.from(r.result.data, 'base64'));
      return file;
    };
    const wait = async (fn, ms = 20000) => {
      const start = Date.now();
      while (Date.now() - start < ms) {
        const v = await fn();
        if (v) return v;
        await new Promise(r => setTimeout(r, 200));
      }
      const snap = { exceptions: cdp.exceptions, overlayHtml: await evaluate(`document.querySelector('.csm-modal')?.innerHTML.slice(0, 300) || 'NO_OVERLAY'`).catch(e => String(e)) };
      throw new Error('等待条件超时: ' + JSON.stringify(snap));
    };
    return { ws, send, evaluate, shot, wait, exceptions, close: () => ws.close() };
  };

  const cdp = await connectPage(pageTarget.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.evaluate(`window.__csmErrors = []; window.addEventListener('error', e => window.__csmErrors.push(String(e.error?.stack || e.message))); 'ok'`)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 1, mobile: false });

  // 先在隔离目标库里创建一个最小项目集空间，使侧栏菜单完整渲染，再设为暗色主题刷新
  await cdp.evaluate(`window.agentHub.mwCreate({ name: '云端演练空间', root: ${JSON.stringify(winProj)} }).then(r => r && !r.error ? 'ok' : JSON.stringify(r))`);
  await cdp.evaluate(`localStorage.setItem('mw.theme', 'dark'); 'ok'`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise(r => setTimeout(r, 2500));
  await cdp.wait(() => cdp.evaluate(`Boolean(document.querySelector('[data-menu-key="agentSessions"]'))`), 20000);
  await cdp.evaluate(`(document.querySelector('[data-menu-key="agentSessions"] .mw-menu-button') || document.querySelector('[data-menu-key="agentSessions"] button')).click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`[...document.querySelectorAll('#mwLayout button')].some(b => b.textContent === '云端同步')`), 15000);
  await cdp.evaluate(`[...document.querySelectorAll('#mwLayout button')].find(b => b.textContent === '云端同步').click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`Boolean(document.querySelector('.csm-session-item'))`), 15000);

  // 选中 Codex 会话并等待详情消息
  await cdp.evaluate(`[...document.querySelectorAll('.csm-session-item')].find(el => el.textContent.includes('ADP 项目统筹'))?.click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`document.querySelectorAll('.csm-bubble').length >= 10`), 15000);
  const secretLeaked = await cdp.evaluate(`document.querySelector('.csm-modal')?.innerText.includes('sk-THISISASECRETKEY1234567890') || false`);
  assert.equal(secretLeaked, false);
  await cdp.shot('01-云端会话库浏览.png');

  // 进入跨机恢复向导：填本机目录与路径映射并刷新预览
  await cdp.evaluate(`[...document.querySelectorAll('.csm-detail-ops button')].find(b => b.textContent.includes('在此设备恢复'))?.click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`Boolean(document.querySelector('.csm-package-pre') && document.querySelector('.csm-package-pre').textContent.includes('【跨机历史会话恢复包'))`), 15000);
  await cdp.evaluate(`(() => {
    const wd = document.querySelector('.csm-target-grid')?.parentElement?.parentElement?.querySelector('.csm-inline input');
    return Boolean(wd);
  })()`).then(async found => {
    if (found) {
      await cdp.evaluate(`(() => {
        const inputs = [...document.querySelectorAll('.csm-resume-config input')];
        const wdInput = inputs.find(i => i.placeholder && i.placeholder.includes('/Users/'));
        wdInput.value = ${JSON.stringify(winProj)};
        wdInput.dispatchEvent(new Event('input', { bubbles: true }));
        const ta = document.querySelector('.csm-resume-config textarea');
        ta.value = ${JSON.stringify(macProj + ' => ' + winProj)};
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        const rtInput = inputs.find(i => i.type === 'number');
        if (rtInput) { rtInput.value = '6'; rtInput.dispatchEvent(new Event('input', { bubbles: true })); }
      })()`);
    }
  });
  await cdp.evaluate(`[...document.querySelectorAll('.csm-resume-config button')].find(b => b.textContent.includes('刷新恢复包预览'))?.click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`document.querySelector('.csm-package-pre')?.textContent.includes(${JSON.stringify(winProj)})`), 15000);
  await cdp.shot('02-跨机恢复向导预览.png');

  // 点击「在此设备新建会话并恢复」→ 真实 Electron 主进程走 agentChat.createSession + sendMessage + 假 CLI
  await cdp.evaluate(`[...document.querySelectorAll('.csm-resume-config button')].find(b => b.textContent.includes('在此设备新建会话并恢复'))?.click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`Boolean(document.querySelector('.csm-result-box'))`), 60000);
  const resultText = await cdp.evaluate(`document.querySelector('.csm-result-box')?.innerText || ''`);
  assert.ok(resultText.includes('已在新会话中恢复成功'), '恢复结果应为成功：' + resultText);
  await cdp.shot('03-恢复执行成功回执.png');

  // 点击「打开这个恢复的会话」→ 桌面端主详情页显示新会话与注入上下文
  await cdp.evaluate(`[...document.querySelectorAll('.csm-result-box button')].find(b => b.textContent.includes('打开这个恢复的会话'))?.click(); 'ok'`);
  await cdp.wait(() => cdp.evaluate(`!document.querySelector('.csm-overlay') && document.body.innerText.includes('已完成跨机交接上下文读取')`), 30000);
  await new Promise(r => setTimeout(r, 600));
  await cdp.shot('04-本机打开恢复的会话.png');

  // 网页云控制台截图：在当前页面导航到本地演练中继的同源 /cloud/ 控制台
  await cdp.send('Page.navigate', { url: `${baseUrl}/cloud/` });
  await new Promise(r => setTimeout(r, 1500));
  await cdp.wait(() => cdp.evaluate(`Boolean(document.querySelector('#tokenInput') && document.querySelector('#loginBtn'))`), 10000);
  await cdp.evaluate(`(() => {
    const tok = document.querySelector('#tokenInput');
    tok.value = ${JSON.stringify(tokenA)};
    tok.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('#loginBtn').click();
    return true;
  })()`);
  await cdp.wait(() => cdp.evaluate(`document.body.innerText.includes('ADP 项目统筹') && !document.querySelector('#mainView')?.hidden`), 15000);
  await cdp.evaluate(`(() => {
    const items = [...document.querySelectorAll('button, li, div')].filter(el => el.textContent.trim().startsWith('ADP 项目统筹') && el.textContent.length < 200);
    const target = items.sort((a, b) => a.textContent.length - b.textContent.length)[0];
    if (target) target.click();
    return Boolean(target);
  })()`);
  await new Promise(r => setTimeout(r, 1500));
  await cdp.shot('05-云端网页控制台.png');

  // 数据完整性核对
  const afterSourceDigest = sourceDigest();
  assert.deepEqual(afterSourceDigest, beforeDigest, '源 Mac 隔离库消息必须与演练前完全一致（零改动）');

  const winDetailSessions = srcMw; void winDetailSessions;
  // 直接读目标库验证新会话 external_id 不是源 external_id
  const checkMw = openMw(join(winHome, 'agenthub.sqlite'), { agentSessions: { indexFile: ':memory:' } });
  const winSessions = checkMw.agentSessions({ limit: 20 }).sessions;
  const restored = winSessions.find(s => s.title.includes('（云端恢复）'));
  assert.ok(restored, '目标库存在恢复的会话行');
  assert.notEqual(restored.external_id, 'src-mac-adp-001');
  assert.ok(!String(restored.external_id).startsWith('auto:'), `应已绑定新 external_id，实际 ${restored.external_id}`);
  checkMw.close();

  console.log(JSON.stringify({
    ok: true,
    screenshotsDir: shotDir,
    sourceIntegrity: { unchanged: true, sessions: afterSourceDigest.count },
    restoredSession: { id: restored.id, externalId: restored.external_id, agentType: restored.agent_type },
    windowSessionsCount: winSessions.length,
  }, null, 2));
  cdp.close();
}

try {
  await main();
} catch (err) {
  console.error('DRILL FAILED:', err);
  process.exitCode = 1;
} finally {
  for (const fn of cleanups.reverse()) { try { await fn(); } catch {} }
  rmSync(root, { recursive: true, force: true });
  rmSync(homeWorkBase, { recursive: true, force: true });
}
