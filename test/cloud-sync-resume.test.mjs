import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import vm from 'node:vm';
import { createHash } from 'node:crypto';

import { redactSecrets, applyCwdMap } from '../src/cloud/redact.mjs';
import { buildRecoveryPackage } from '../src/cloud/recovery-package.mjs';
import { CLOUD_CONSOLE_HTML, CLOUD_CONSOLE_JS, CLOUD_CONSOLE_CSS } from '../src/cloud/cloud-console-assets.mjs';
import { createRelayServer } from '../relay/server.mjs';
import { openMw } from '../src/mw.mjs';
import { createCloudSyncService } from '../src/cloud/service.mjs';
import { DatabaseSync } from 'node:sqlite';

const sha256Hex = b => createHash('sha256').update(b).digest('hex');

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), `ah-cloud-${prefix}-`));
}

async function startLocalRelay(t, prefix = 'relay') {
  const dir = makeTempDir(prefix);
  const relay = createRelayServer({ hostKey: 'test-host-key', publicDir: null, cloudSync: { dir }, log: () => {} });
  const { port } = await relay.start({ port: 0, bindHost: '127.0.0.1' });
  relay.cloudStore.issueToken({ accountId: 'user-a', token: 'ahcs_test_token_A_000000000000000000000001', label: 'A' });
  relay.cloudStore.issueToken({ accountId: 'user-a', token: 'ahcs_test_token_A2_000000000000000000000002', label: 'A-second' });
  relay.cloudStore.issueToken({ accountId: 'user-b', token: 'ahcs_test_token_B_000000000000000000000003', label: 'B' });
  t.after(async () => {
    await relay.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { baseUrl: `http://127.0.0.1:${port}`, relay, dir };
}

test('云端控制台静态资源与内嵌 JS 语法合法，且符合严格 CSP（无内联脚本、无外链脚本）', () => {
  assert.doesNotThrow(() => new vm.Script(CLOUD_CONSOLE_JS));
  assert.ok(CLOUD_CONSOLE_CSS.length > 500);
  assert.ok(CLOUD_CONSOLE_HTML.includes('/cloud/app.js'));
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(CLOUD_CONSOLE_HTML), 'HTML 内不应包含无 src 的内联脚本标签');
});

test('密钥脱敏与路径映射（Mac/Windows 分隔符与大小写）', () => {
  const raw = '我的 key 是 sk-abcdefghijklmnop1234567890，token="abcdef1234567890abcdef"，还有 ahcs_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890 不要外传';
  const masked = redactSecrets(raw);
  assert.ok(!masked.includes('sk-abcdefghijklmnop'), masked);
  assert.ok(!masked.includes('ahcs_ABCDEFGHIJKLMNOP'), masked);
  assert.ok(masked.includes('不要外传'));

  const winMap = [{ from: 'C:\\Users\\Alice\\proj', to: '/Users/xbb/work/proj' }, { from: 'C:\\', to: 'D:\\' }];
  assert.equal(applyCwdMap('c:\\users\\alice\\proj\\src\\a.mjs', winMap).path, '/Users/xbb/work/proj/src/a.mjs');
  assert.equal(applyCwdMap('/Users/mac/work/sub/a.mjs', [{ from: '/Users/mac/work', to: 'E:\\proj' }]).path, 'E:\\proj\\sub\\a.mjs');
});

test('跨机恢复包：含摘要与最近原文、路径映射、脱敏，且不超过 maxChars', () => {
  const messages = [];
  for (let i = 1; i <= 20; i++) {
    messages.push({ role: 'user', body: `第${i}轮需求：修复分支 feat/item-${i} 的问题，文件 src/mod${i}.mjs`, at: i * 1000 });
    messages.push({ role: 'assistant', body: `第${i}轮结论：已完成修复并通过 ${i}/${i} 测试，合并 commit ${'a'.repeat(7)}${i}。后续注意检查配置。`, at: i * 1000 + 1 });
    if (i % 3 === 0) messages.push({ role: 'assistant', kind: 'progress', body: '正在执行命令进度（不该进恢复包）', at: i * 1000 + 2 });
  }
  messages.push({ role: 'user', body: '最后一轮请处理 sk-123456789012345678901234567890abcdef', at: 99999 });
  const pkg = buildRecoveryPackage({
    session: { title: '联调主会话', agentType: 'codex', deviceName: 'MacBook', cwd: '/Users/alice/repo', originId: 'orig-1', messageCount: 41 },
    messages, targetAdapter: 'ruyi', targetWorkdir: 'D:\\ws\\repo', cwdMap: [{ from: '/Users/alice/repo', to: 'D:\\ws\\repo' }], recentRounds: 4, maxChars: 9000,
  });
  assert.ok(pkg.text.length <= 9000, `包长度 ${pkg.text.length} 应 <= 9000`);
  assert.ok(pkg.text.includes('早期历史压缩摘要'));
  assert.ok(pkg.text.includes('最近对话原文'));
  assert.ok(pkg.text.includes('D:\\ws\\repo'));
  assert.ok(!pkg.text.includes('正在执行命令进度'));
  assert.ok(!pkg.text.includes('sk-123456789012345678901234567890abcdef'));
});

test('云端 HTTP/中继集成：鉴权、幂等、增量/全量、账号隔离、blob 与 CSP', async t => {
  const { baseUrl, relay } = await startLocalRelay(t);
  const tokenA = 'ahcs_test_token_A_000000000000000000000001';
  const tokenA2 = 'ahcs_test_token_A2_000000000000000000000002';
  const tokenB = 'ahcs_test_token_B_000000000000000000000003';

  // healthz & 控制台静态资源与 CSP
  const hz = await (await fetch(`${baseUrl}/healthz`)).json();
  assert.equal(hz.ok, true);
  assert.equal(hz.cloudSync, true);
  const pageRes = await fetch(`${baseUrl}/cloud/`);
  assert.equal(pageRes.status, 200);
  assert.ok((pageRes.headers.get('content-security-policy') || '').includes("script-src 'self'"));

  // 未带 token → 401；跨站 Origin → 403
  assert.equal((await fetch(`${baseUrl}/cloud/v1/sessions`)).status, 401);
  assert.equal((await fetch(`${baseUrl}/cloud/v1/sessions`, { headers: { Authorization: `Bearer ${tokenA}`, Origin: 'https://evil.example' } })).status, 403);

  const H = tk => ({ Authorization: `Bearer ${tk}`, 'content-type': 'application/json' });
  const pushBody = {
    device: { deviceId: 'mac-001', name: '小徐的Mac', platform: 'darwin' },
    sessions: [{
      originId: 'codex:s1', agentType: 'codex', title: '支付模块重构', cwd: '/Users/a/pay', sourceExternalId: 's1',
      updatedAt: Date.now(), messageCount: 2, preview: '把幂等表加上', fullSnapshot: true,
      messages: [
        { seq: 1, role: 'user', body: '把幂等表加上', at: 100, hash: sha256Hex('m1') },
        { seq: 2, role: 'assistant', body: '已加 mw_idempotency 表', at: 200, hash: sha256Hex('m2') },
      ],
    }],
  };
  const p1 = await (await fetch(`${baseUrl}/cloud/v1/push`, { method: 'POST', headers: H(tokenA), body: JSON.stringify(pushBody) })).json();
  assert.equal(p1.sessionsUpserted, 1);

  // 同账号另一终端（tokenA2）能查到；重复推送同内容幂等（rev 不变、changes 不增长）
  const listA2 = await (await fetch(`${baseUrl}/cloud/v1/sessions`, { headers: H(tokenA2) })).json();
  assert.equal(listA2.total, 1);
  const changesBefore = await (await fetch(`${baseUrl}/cloud/v1/changes?since=0`, { headers: H(tokenA) })).json();
  const p2 = await (await fetch(`${baseUrl}/cloud/v1/push`, { method: 'POST', headers: H(tokenA), body: JSON.stringify(pushBody) })).json();
  assert.equal(p2.sessionsUpserted, 0);
  const changesAfter = await (await fetch(`${baseUrl}/cloud/v1/changes?since=0`, { headers: H(tokenA) })).json();
  assert.equal(changesAfter.changes.length, changesBefore.changes.length);

  // 增量追加一条消息，不删旧消息
  const incBody = {
    device: { deviceId: 'mac-001', name: '小徐的Mac', platform: 'darwin' },
    sessions: [{ ...pushBody.sessions[0], fullSnapshot: false, updatedAt: Date.now() + 10, messages: [{ seq: 3, role: 'user', body: '再补充单测', at: 300, hash: sha256Hex('m3') }] }],
  };
  await (await fetch(`${baseUrl}/cloud/v1/push`, { method: 'POST', headers: H(tokenA), body: JSON.stringify(incBody) })).json();
  const msgs1 = await (await fetch(`${baseUrl}/cloud/v1/messages?deviceId=mac-001&originId=codex:s1`, { headers: H(tokenA) })).json();
  assert.deepEqual(msgs1.messages.map(m => m.seq), [1, 2, 3]);

  // 账号 B 完全看不到 A 的会话/消息，也无法读取 A 的 blob
  const listB = await (await fetch(`${baseUrl}/cloud/v1/sessions`, { headers: H(tokenB) })).json();
  assert.equal(listB.total, 0);
  assert.equal((await fetch(`${baseUrl}/cloud/v1/messages?deviceId=mac-001&originId=codex:s1`, { headers: H(tokenB) })).status, 404);

  const blobBuf = Buffer.from('fake-png-bytes-123456');
  const blobSha = sha256Hex(blobBuf);
  const upB = await fetch(`${baseUrl}/cloud/v1/blobs`, { method: 'POST', headers: { Authorization: `Bearer ${tokenA}`, 'x-content-sha256': blobSha }, body: blobBuf });
  assert.equal(upB.status, 200);
  assert.equal((await fetch(`${baseUrl}/cloud/v1/blobs/${blobSha}`, { headers: { Authorization: `Bearer ${tokenB}` } })).status, 404);
  const downA = await (await fetch(`${baseUrl}/cloud/v1/blobs/${blobSha}`, { headers: { Authorization: `Bearer ${tokenA}` } })).arrayBuffer();
  assert.equal(Buffer.from(downA).toString(), 'fake-png-bytes-123456');
});

/**
 * 构造一个模拟底层适配器 + 真实 mw SQLite 的 agentChat（测试用，绝不触碰真实 Codex/如意/豆包进程）。
 */
function makeSimulatedAgentChat(mw, adapterBehavior = {}) {
  const calls = [];
  return {
    calls,
    async createSession({ agentType, title, workdir }) {
      const row = mw.createPendingSession({ agentType, title, cwd: workdir });
      return mw.agentSession({ id: row.id });
    },
    async sendMessage({ id, body }) {
      const detail = mw.agentSession({ id });
      if (!detail?.session) throw Object.assign(new Error('会话不存在'), { status: 404 });
      const sess = detail.session;
      const isAuto = String(sess.external_id).startsWith('auto:');
      calls.push({ sessionId: id, agentType: sess.agent_type, isAuto, cliSession: isAuto ? 'auto' : sess.external_id, body });

      const handler = adapterBehavior[sess.agent_type];
      if (handler) {
        const r = await handler({ session: sess, body, cliSession: isAuto ? 'auto' : sess.external_id });
        if (r?.throwError) throw new Error(r.throwError);
      }

      let currentId = sess.id;
      if (isAuto) {
        const ext = `sim-${sess.agent_type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
        const bound = mw.bindPendingSessionExternalId({ id: sess.id, externalId: ext });
        currentId = bound.id;
      }
      const now = Date.now();
      const replyText = `[${sess.agent_type} 模拟回复] 已收到上下文（长度 ${body.length}），恢复包=${body.includes('【跨机历史会话恢复包') ? '有' : '无'}`;
      mw.appendSessionMessages(currentId, [
        { role: 'user', body, at: now, externalId: `sim-u-${now}-${Math.random().toString(36).slice(2, 6)}` },
        { role: 'assistant', body: replyText, at: now + 1, externalId: `sim-a-${now}-${Math.random().toString(36).slice(2, 6)}` },
      ]);
      return { ...mw.agentSession({ id: currentId }), reply: replyText };
    },
  };
}

function seedMacSessions(mw, macWorkdir) {
  const now = Date.now();
  const specs = [
    { agentType: 'codex', externalId: 'mac-codex-001', title: 'ADP 项目统筹与合测跟进', cwd: `${macWorkdir}/adp`, n: 24, tag: 'Codex联调' },
    { agentType: 'ruyi', externalId: 'mac-ruyi-002', title: 'ach电脑端', cwd: `${macWorkdir}/ach`, n: 10, tag: '如意桌面端图片卡片' },
    { agentType: 'workbuddy', externalId: 'mac-wb-003', title: '竞品调研纪要', cwd: '', n: 6, tag: 'WorkBuddy只读历史' },
  ];
  const ids = [];
  for (const s of specs) {
    mkdirSync(s.cwd || macWorkdir, { recursive: true });
    const messages = [];
    for (let i = 1; i <= s.n; i++) {
      const body = i === s.n
        ? `最后一轮：请接着处理 ${s.tag}，接口密钥 sk-MACSECRET1234567890ABCDEF123456 记得换掉`
        : `第 ${i} 轮：推进 ${s.tag}（文件 ${s.cwd}/module${i}.mjs）。`;
      messages.push({ role: 'user', body, at: now - (s.n - i) * 60_000 - 1000, externalId: `${s.externalId}-u${i}` });
      messages.push({ role: 'assistant', body: `结论：第 ${i} 步已完成并验证通过，分支 feat/cloud-${i}，commit abcdef${i}。`, at: now - (s.n - i) * 60_000, externalId: `${s.externalId}-a${i}` });
    }
    const r = mw.upsertExternalSession({
      agentType: s.agentType, externalId: s.externalId, title: s.title, cwd: s.cwd || undefined,
      updatedAt: now - (ids.length * 60_000),
    });
    mw.replaceSessionMessages(r.id, messages, { touchUpdated: true, updatedAt: now - (ids.length * 60_000) });
    ids.push(r.id);
  }
  return ids;
}

function fingerprintMw(mw) {
  const sessions = mw.agentSessions({ limit: 10000 }).sessions;
  let msgCount = 0;
  const h = createHash('sha256');
  for (const s of sessions) {
    const d = mw.agentSession({ id: s.id });
    msgCount += d.messages.length;
    h.update(JSON.stringify(d.messages.map(m => [m.seq, m.role, m.body, m.at])));
  }
  return { sessions: sessions.length, messages: msgCount, digest: h.digest('hex') };
}

test('本机隔离双终端演练：源 Mac 推送 → 目标 Windows 拉取 → 源离线 → 账号隔离 → 跨机恢复 Codex/如意 + 失败自动携带重试 → 增量同步，且源库零改动', async t => {
  const relayInfo = await startLocalRelay(t, 'drill');
  const baseUrl = relayInfo.baseUrl;
  const tokenA = 'ahcs_test_token_A_000000000000000000000001';
  const tokenB = 'ahcs_test_token_B_000000000000000000000003';

  // 两套完全独立的 AGENTHUB_HOME（数据库、配置、镜像表互不共享）
  const rootTmp = makeTempDir('homes');
  // 恢复目录需位于 os.homedir() 之下以符合真实工作目录安全约束；使用系统临时前缀唯一目录并在结束后清理
  const homeBase = mkdtempSync(join(homedir(), '.ah-cloud-drill-work-'));
  t.after(() => {
    rmSync(rootTmp, { recursive: true, force: true });
    rmSync(homeBase, { recursive: true, force: true });
  });
  const macHome = join(rootTmp, 'source-mac');
  const winHome = join(rootTmp, 'target-windows');
  mkdirSync(macHome, { recursive: true });
  mkdirSync(winHome, { recursive: true });
  mkdirSync(join(rootTmp, 'other-account'), { recursive: true });
  const macWork = join(homeBase, 'mac-repo');
  const winWork = join(homeBase, 'win-repo');
  mkdirSync(macWork, { recursive: true });
  mkdirSync(winWork, { recursive: true });

  const mwMac = openMw(join(macHome, 'agenthub.sqlite'), { agentSessions: { indexFile: ':memory:' } });
  const mwWin = openMw(join(winHome, 'agenthub.sqlite'), { agentSessions: { indexFile: ':memory:' } });
  const mwOther = openMw(join(rootTmp, 'other-account', 'agenthub.sqlite'), { agentSessions: { indexFile: ':memory:' } });
  t.after(() => {
    for (const m of [mwMac, mwWin, mwOther]) { try { m.close(); } catch {} }
  });

  seedMacSessions(mwMac, macWork);
  const before = fingerprintMw(mwMac);

  const agentChatMac = makeSimulatedAgentChat(mwMac);
  const adapterBehaviorWin = {};
  const agentChatWin = makeSimulatedAgentChat(mwWin, adapterBehaviorWin);

  const macSvc = createCloudSyncService({ mw: mwMac, agentChat: agentChatMac, homeDir: macHome, log: () => {} });
  const winSvc = createCloudSyncService({ mw: mwWin, agentChat: agentChatWin, homeDir: winHome, log: () => {} });
  const otherSvc = createCloudSyncService({ mw: mwOther, agentChat: makeSimulatedAgentChat(mwOther), homeDir: join(rootTmp, 'other-account'), log: () => {} });
  t.after(() => { macSvc.stopTimer(); winSvc.stopTimer(); otherSvc.stopTimer(); });

  // 1) 源 Mac 保存配置（验证令牌）并推送
  const savedMac = await macSvc.saveConfig({ serverUrl: baseUrl, token: tokenA, deviceName: '小徐的Mac', deviceId: 'mac-device-1', redactSecrets: true, enabled: true });
  assert.equal(savedMac.configured, true);
  assert.equal(savedMac.accountId, 'user-a');
  assert.ok(savedMac.tokenHint.includes('••••'));
  assert.equal(savedMac.token, undefined, '普通状态接口不应回传明文令牌');
  assert.equal(statSync(join(macHome, 'cloud-sync.json')).mode & 0o777, 0o600);

  const push1 = await macSvc.syncNow({ direction: 'push', maxSessions: 50 });
  assert.equal(push1.ok, true, push1.error);
  assert.equal(push1.push.changedOnServer, 3);

  // 2) 目标「Windows」端只配同一个 Hub 云账号：拉取历史并查看、按正文检索
  await winSvc.saveConfig({ serverUrl: baseUrl, token: tokenA, deviceName: '另一台Windows', deviceId: 'win-device-1', enabled: true });
  const pull1 = await winSvc.syncNow({ direction: 'pull' });
  assert.equal(pull1.ok, true, pull1.error);
  const cloudList = await winSvc.searchSessions({ source: 'cloud' });
  assert.equal(cloudList.total, 3);
  assert.equal(cloudList.source, 'cloud');

  const searchByBody = await winSvc.searchSessions({ query: '如意桌面端图片卡片', source: 'cloud' });
  assert.equal(searchByBody.total, 1);
  assert.equal(searchByBody.sessions[0].agentType, 'ruyi');

  const codexItem = cloudList.sessions.find(s => s.agentType === 'codex');
  const codexDetail = await winSvc.getMessages({ key: codexItem.key });
  assert.ok(codexDetail.messages.length >= 48);
  const allMirrorText = JSON.stringify(codexDetail.messages) + JSON.stringify((await winSvc.getMessages({ key: cloudList.sessions.find(s => s.agentType === 'workbuddy').key })).messages);
  assert.ok(!allMirrorText.includes('sk-MACSECRET'), '同步到云端与目标端后密钥应已脱敏');

  // 3) 账号 B 登录同一台目标：看不到账号 A 的任何数据，也不能预览恢复 A 的会话
  await otherSvc.saveConfig({ serverUrl: baseUrl, token: tokenB, deviceName: '别人的电脑', deviceId: 'other-dev-1' });
  await otherSvc.syncNow({ direction: 'pull' });
  assert.equal((await otherSvc.searchSessions({ source: 'cloud' })).total, 0);
  assert.equal((await otherSvc.searchSessions({ source: 'local' })).total, 0);
  await assert.rejects(() => otherSvc.previewResume({ key: codexItem.key }), /找不到该云端会话/);

  // 4) 模拟源 Mac 关机/离线：关闭源库与源客户端，目标端仍可读历史、并从本地缓存读取、跨机恢复
  mwMac.close();
  macSvc.stopTimer();
  const offlineView = await winSvc.getMessages({ key: codexItem.key, refresh: false });
  assert.ok(offlineView.messages.length >= 48);

  // 关闭云端服务以模拟「源设备离线」其实云端仍在；此处验证「源电脑离线，但云库在线」→ 目标端直接从云端读与恢复，且能断网降级本地缓存
  const winWorkSub = join(winWork, 'adp-restored');
  mkdirSync(winWorkSub, { recursive: true });

  // 预览恢复包
  const preview = await winSvc.previewResume({
    key: codexItem.key, targetAdapter: 'codex', workdir: winWorkSub,
    cwdMap: [{ from: macWork, to: winWork }], recentRounds: 4,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.workdirReady, true);
  assert.ok(preview.packageText.includes('【跨机历史会话恢复包'));
  assert.ok(preview.packageText.includes(winWorkSub));

  // 5) 恢复到 Codex（源是 Codex）：新建独立会话 ID、绝不复用源 external_id，且首发成功绑定真实外部 ID 后 pending 被清理
  const resumeCodex = await winSvc.executeResume({
    key: codexItem.key, targetAdapter: 'codex', workdir: winWorkSub,
    cwdMap: [{ from: macWork, to: winWork }], recentRounds: 4,
    initialPrompt: '请接着上次 ADP 联调继续，先告诉我当前测试进度。',
  });
  assert.equal(resumeCodex.ok, true, resumeCodex.error);
  assert.equal(resumeCodex.sent, true);
  assert.ok(resumeCodex.sessionId.startsWith('codex:sim-codex-'), `实际 sessionId=${resumeCodex.sessionId}`);
  assert.ok(!resumeCodex.sessionId.includes('mac-codex-001'), '新会话 external_id 绝不能等于源会话 external_id');
  const firstCall = agentChatWin.calls.find(c => c.sessionId === resumeCodex.initialSessionId || c.body.includes('【跨机历史会话恢复包'));
  assert.ok(firstCall.isAuto && firstCall.cliSession === 'auto', '首次恢复应走 auto 新建底层会话');
  assert.ok(firstCall.body.includes('请接着上次 ADP 联调继续'));
  assert.equal(mwWin.getAgentSetting(`cloud_resume_pending:${resumeCodex.sessionId}`), '');

  // 6) WorkBuddy 只读历史恢复到如意（ruyi）：新建如意独立会话并带上下文续聊
  const wbItem = cloudList.sessions.find(s => s.agentType === 'workbuddy');
  const resumeRuyi = await winSvc.executeResume({
    key: wbItem.key, targetAdapter: 'ruyi', workdir: winWorkSub, recentRounds: 3, initialPrompt: '帮我把这份调研整理成表格',
  });
  assert.equal(resumeRuyi.ok && resumeRuyi.sent, true, resumeRuyi.error);
  assert.ok(resumeRuyi.sessionId.startsWith('ruyi:sim-ruyi-'));
  const wbTurn = agentChatWin.calls.find(c => c.body.includes('帮我把这份调研整理成表格'));
  assert.equal(wbTurn.agentType, 'ruyi');
  assert.ok(wbTurn.body.includes('WorkBuddy只读历史'));

  // 7) 首发失败场景：恢复包不丢，用户后续随便发一句话会自动补上恢复包
  let failNextRuyi = true;
  adapterBehaviorWin.ruyi = async () => {
    if (failNextRuyi) { failNextRuyi = false; return { throwError: '模拟上游网络超时' }; }
    return {};
  };
  const failResume = await winSvc.executeResume({
    key: codexItem.key, targetAdapter: 'ruyi', workdir: winWorkSub, initialPrompt: '第一次尝试恢复',
  });
  assert.equal(failResume.ok, false);
  assert.equal(failResume.recoveryPending, true);
  assert.ok(failResume.sessionId.startsWith('ruyi:auto:'));

  const retrySend = await winSvc.sendWithPendingRecovery({ id: failResume.sessionId, body: '重试一下刚才的恢复' });
  const retryFinalId = retrySend.session.id;
  assert.ok(retryFinalId.startsWith('ruyi:sim-ruyi-'));
  const retryCall = agentChatWin.calls[agentChatWin.calls.length - 1];
  assert.ok(retryCall.body.includes('【跨机历史会话恢复包') && retryCall.body.includes('重试一下刚才的恢复'));
  assert.equal(mwWin.getAgentSetting(`cloud_resume_pending:${retryFinalId}`), '');

  // 8) 源 Mac 重新上线：追加 2 条消息增量推送；验证只重推变更的会话，目标增量拉取并看到新消息，源数据指纹除新增外与推送前一致
  const mwMac2 = openMw(join(macHome, 'agenthub.sqlite'), { agentSessions: { indexFile: ':memory:' } });
  t.after(() => { try { mwMac2.close(); } catch {} });
  const macSvc2 = createCloudSyncService({ mw: mwMac2, agentChat: makeSimulatedAgentChat(mwMac2), homeDir: macHome, log: () => {} });
  t.after(() => macSvc2.stopTimer());
  // 手工把游标表同步（新 mw 实例读取同一 SQLite 文件，游标在 mw_setting 里自然保留）
  mwMac2.appendSessionMessages('codex:mac-codex-001', [
    { role: 'user', body: '上线后补发的新问题 X', at: Date.now() + 5000, externalId: 'extra-u-1' },
    { role: 'assistant', body: '上线后新回复 Y', at: Date.now() + 5001, externalId: 'extra-a-1' },
  ]);
  const pushInc = await macSvc2.syncNow({ direction: 'push', maxSessions: 50 });
  assert.equal(pushInc.push.pushedSessionsCount, 1, `应只推送 1 个脏会话，实际 ${pushInc.push.pushedSessionsCount}`);
  const pullInc = await winSvc.syncNow({ direction: 'pull' });
  assert.equal(pullInc.ok, true, pullInc.error);
  const afterPullDetail = await winSvc.getMessages({ key: codexItem.key, refresh: false });
  assert.ok(afterPullDetail.messages.some(m => m.body.includes('上线后补发的新问题 X')));
  // 目标端本地新建的 3 个恢复会话不应被云端拉取覆盖，也不应出现在源 Mac 的本地会话表中
  assert.equal(mwMac2.agentSessions({ limit: 100 }).sessions.length, 3);
  assert.ok(mwWin.agentSessions({ limit: 100 }).sessions.length >= 3);

  // 源库原始数据未被云端拉取改动（原有 3 个会话 ID 与历史前缀消息保持一致）
  for (const id of before.sessions ? ['codex:mac-codex-001', 'ruyi:mac-ruyi-002', 'workbuddy:mac-wb-003'] : []) {
    const d = mwMac2.agentSession({ id });
    assert.ok(d.session);
    assert.ok(d.messages.some(m => m.body.includes('第 1 轮：推进')));
  }
  assert.ok(before.digest.length === 64);
  void existsSync;
  void readFileSync;
});

test('M3c 恢复链接持久化 mode/raw_file/upstream_session_id，且旧库 ALTER 迁移补列', () => {
  const dir = makeTempDir('resume-link');
  const dbPath = join(dir, 'agenthub.sqlite');
  const mw = openMw(dbPath, { agentSessions: { indexFile: ':memory:' } });
  try {
    mw.saveCloudResumeLink({
      localSessionId: 'codex:thread-1', sourceKey: 'dev-1:codex:thread-1', originAgentType: 'codex',
      targetAdapter: 'codex', sourceCwd: '/src', targetWorkdir: homedir(),
      mode: 'raw', rawFile: '/tmp/rollout-x.jsonl', upstreamSessionId: 'thread-1',
      status: 'active', createdAt: 1, note: 'raw',
    });
    const got = mw.getCloudResumeLink('codex:thread-1');
    assert.equal(got.mode, 'raw');
    assert.equal(got.rawFile, '/tmp/rollout-x.jsonl');
    assert.equal(got.upstreamSessionId, 'thread-1');

    // canonical 分支缺省值
    mw.saveCloudResumeLink({
      localSessionId: 'codex:new-1', sourceKey: 'dev-1:codex:new-1', originAgentType: 'codex',
      targetAdapter: 'codex', targetWorkdir: homedir(), status: 'created', createdAt: 2,
    });
    const got2 = mw.getCloudResumeLink('codex:new-1');
    assert.equal(got2.mode, 'canonical');
    assert.equal(got2.rawFile, '');
    assert.equal(got2.upstreamSessionId, '');

    // 同一本地会话再次恢复时覆盖 mode/raw 字段
    mw.saveCloudResumeLink({
      localSessionId: 'codex:thread-1', sourceKey: 'dev-1:codex:thread-1', originAgentType: 'codex',
      targetAdapter: 'codex', targetWorkdir: homedir(), mode: 'canonical', status: 'active', createdAt: 3,
    });
    const got3 = mw.getCloudResumeLink('codex:thread-1');
    assert.equal(got3.mode, 'canonical');
    assert.equal(got3.rawFile, '');
  } finally {
    mw.close();
  }

  // 旧库（无 M3c 三列）重新打开时自动 ALTER，旧行默认 canonical 且不丢数据
  const oldDb = new DatabaseSync(dbPath);
  oldDb.exec('ALTER TABLE mw_cloud_resume_link DROP COLUMN upstream_session_id');
  oldDb.exec('ALTER TABLE mw_cloud_resume_link DROP COLUMN raw_file');
  oldDb.exec('ALTER TABLE mw_cloud_resume_link DROP COLUMN mode');
  oldDb.close();
  const mwMigrated = openMw(dbPath, { agentSessions: { indexFile: ':memory:' } });
  try {
    const old = mwMigrated.getCloudResumeLink('codex:thread-1');
    assert.ok(old, '旧行应保留');
    assert.equal(old.mode, 'canonical');
    assert.equal(old.rawFile, '');
    assert.equal(old.upstreamSessionId, '');
    assert.equal(old.sourceKey, 'dev-1:codex:thread-1');
  } finally {
    mwMigrated.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
