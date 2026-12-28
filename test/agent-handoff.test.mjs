import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createAgentHandoff, compressHistory } from '../src/agent-handoff.mjs';
import { createA2aClient } from '../src/a2a-client.mjs';
import { Fault } from '../src/store.mjs';
import { handoffGroupKey, findDuplicateGroupKey } from '../src/handoff-target-rules.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function line(ts, payload, type = 'response_item') {
  return JSON.stringify({ timestamp: ts, type, payload });
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-handoff-'));
  const codexDir = join(root, 'codex', 'sessions', '2026', '12', '25');
  const workdir = join(root, 'project');
  mkdirSync(codexDir, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  writeFileSync(join(workdir, 'README.md'), '# 项目说明\n这里是重要的构建与验收说明文档。\n');
  const docFile = join(codexDir, 'rollout-src-a.jsonl');
  writeFileSync(docFile, [
    line('2026-12-25T10:00:00.000Z', { id: 'src-a', session_id: 'src-a', cwd: workdir, originator: 'codex_cli_rs' }, 'session_meta'),
    line('2026-12-25T10:00:01.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: `背景资料见 ${join(workdir, 'README.md')} 请先分析` }] }),
    line('2026-12-25T10:00:02.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已完成初步分析，准备派发任务' }] }),
  ].join('\n') + '\n');
  const mw = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: join(root, 'codex', 'sessions'), codexHome: join(root, 'codex') } });
  mw.setAgentSync({ enabled: true });
  mw.syncAgentSessions();
  const srcA = mw.agentSessions().sessions.find(s => s.external_id === 'src-a');

  let newSeq = 0;
  const turnCalls = [];
  let flakyLockCount = 0;
  const runTurn = async opts => {
    turnCalls.push(opts);
    const { prompt, cliSession, signal } = opts;
    const ms = prompt.includes('SLOW_TARGET_TASK') ? 260 : prompt.includes('FAST_TARGET_TASK') ? 30 : 10;
    if (prompt.includes('LOCK_TASK')) {
      throw new Fault(409, 'Codex 会话 01a2ac42 正在 Codex 桌面（或其他客户端）中打开并占用写锁（仅切走标签页不会释放写锁）。可在 Codex 桌面关闭该会话标签页、稍候几秒后再点「重试」；或点下方「改绑 auto 新线程重试」直接新建独立线程收发（保留失败回执，请勿点「解绑」）。');
    }
    if (prompt.includes('FLAKY_WRITER_BUSY')) {
      flakyLockCount += 1;
      if (flakyLockCount === 1) throw new Fault(409, 'Codex 会话 01a2ac42 正在 Codex 桌面占用写锁。或点下方「改绑 auto 新线程重试」，请勿点「解绑」。');
      return { text: '锁释放后重试成功回复', cliSession };
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Fault(499, '已被手动打断')); }, { once: true });
    });
    if (prompt.includes('FAIL_TASK')) throw new Fault(502, '目标模拟故障');
    if (cliSession === 'auto') {
      newSeq += 1;
      return { text: '新建会话执行结果：已收到交接任务', cliSession: `new-cli-${newSeq}` };
    }
    if (prompt.includes('SLOW_TARGET_TASK')) return { text: 'B 的慢回执内容', cliSession };
    if (prompt.includes('FAST_TARGET_TASK')) return { text: 'D 的快回执内容', cliSession };
    if (prompt.startsWith('【交接回执】')) return { text: '原会话已消化回执并继续推进', cliSession };
    return { text: '普通回复', cliSession };
  };

  const agentChat = createAgentSessionChat({
    mw, runTurn, resolve: () => '/fake/cli', workdir, fallbackWorkdir: workdir, liveIntervalMs: 50,
  });
  const a2aClient = createA2aClient({ pollIntervalMs: 30, timeoutMs: 4000 });
  const handoff = createAgentHandoff({ mw, agentChat, a2aClient, dataDir: root });

  t.after(() => { try { mw.close(); } catch {} rmSync(root, { recursive: true, force: true }); });

  const makeSession = (externalId, title) => {
    const s = mw.upsertExternalSession({ agentType: 'codex', externalId, title, cwd: workdir });
    mw.appendSessionMessages(s.id, [{ role: 'user', body: `${title} 初始需求` }, { role: 'assistant', body: `${title} 初始回复` }]);
    return s;
  };

  return { root, workdir, mw, srcA, makeSession, handoff, turnCalls, docFile };
}

test('并发多路交接乱序完成时，回执仍准确回到各自 from_session，不串会话', async t => {
  const { mw, srcA, makeSession, handoff, workdir } = setup(t);
  const b = makeSession('tgt-b', 'B 执行智能体');
  const c = makeSession('src-c', 'C 源会话');
  const d = makeSession('tgt-d', 'D 执行智能体');
  const docPath = join(workdir, 'README.md');

  const pA = handoff.start({
    sourceSessionId: srcA.id,
    body: 'SLOW_TARGET_TASK 请完成 B 模块分析',
    targets: [{ kind: 'session', ref: b.id, label: b.title, agentType: 'codex' }],
    docPaths: [docPath], needReceipt: true, injectCli: false, wait: true,
  });
  const pC = handoff.start({
    sourceSessionId: c.id,
    body: 'FAST_TARGET_TASK 请完成 D 模块分析',
    targets: [{ kind: 'session', ref: d.id, label: d.title, agentType: 'codex' }],
    needReceipt: true, injectCli: false, wait: true,
  });
  await Promise.all([pA, pC]);

  const msgsA = mw.agentSession({ id: srcA.id }).messages;
  const receiptsA = msgsA.filter(m => m.kind === 'receipt');
  assert.equal(receiptsA.length, 1);
  assert.match(receiptsA[0].body, /B 的慢回执内容/);
  assert.equal(receiptsA[0].meta.status, 'completed');
  assert.equal(receiptsA[0].meta.targetLabel, b.title);
  assert.ok(!msgsA.some(m => String(m.body).includes('D 的快回执内容') && m.kind === 'receipt'));
  const handoffCardA = msgsA.find(m => m.kind === 'handoff' && m.meta.targetLabel === b.title);
  assert.ok(handoffCardA);
  assert.equal(handoffCardA.meta.fromSessionId, srcA.id);
  // 目标会话收到的交接指令带「来自哪个会话」的来源标识，可点击跳回来源会话
  const targetMsgsB = mw.agentSession({ id: b.id }).messages;
  const incomingA = targetMsgsB.find(m => m.kind === 'handoff-in');
  assert.ok(incomingA, '目标会话写入 kind=handoff-in 的交接来源消息');
  assert.equal(incomingA.meta.fromSessionId, srcA.id);
  assert.equal(incomingA.meta.fromLabel, srcA.title);
  assert.equal(incomingA.meta.fromAgentType, 'codex');
  assert.equal(incomingA.meta.handoffId, handoffCardA.meta.handoffId);
  assert.equal(receiptsA[0].meta.targetSessionId, b.id);

  const msgsC = mw.agentSession({ id: c.id }).messages;
  const receiptsC = msgsC.filter(m => m.kind === 'receipt');
  assert.equal(receiptsC.length, 1);
  assert.match(receiptsC[0].body, /D 的快回执内容/);
  assert.ok(!msgsC.some(m => String(m.body).includes('B 的慢回执内容') && m.kind === 'receipt'));

  const handoffsA = mw.listHandoffs({ sessionId: srcA.id });
  assert.equal(handoffsA.length, 1);
  assert.equal(handoffsA[0].status, 'completed');
  assert.equal(handoffsA[0].from_session, srcA.id);
  assert.equal(handoffsA[0].target_session, b.id);
  assert.ok(existsSync(handoffsA[0].doc_path));
  const docText = readFileSync(handoffsA[0].doc_path, 'utf8');
  assert.match(docText, /项目说明/);
  assert.match(docText, /构建与验收说明文档/);
  assert.ok(docText.includes(workdir));
});

test('交接目标支持新建会话、失败回执、injectCli 唤醒原会话，且重同步不丢 kind/meta', async t => {
  const { mw, srcA, makeSession, handoff, docFile } = setup(t);
  const docPath = join(mw.agentSession({ id: srcA.id }).session.cwd, 'README.md');

  // 新建 Codex 会话
  await handoff.start({
    sourceSessionId: srcA.id, body: '为新模块编写落地页结构',
    targets: [{ kind: 'new', agentType: 'codex', label: '新建 Codex 会话' }],
    needReceipt: true, injectCli: false, wait: true,
  });
  const list1 = mw.listHandoffs({ sessionId: srcA.id });
  assert.equal(list1[0].status, 'completed');
  assert.match(list1[0].target_session, /^codex:new-cli-/);
  const newSessionMsgs = mw.agentSession({ id: list1[0].target_session }).messages;
  assert.ok(newSessionMsgs.length >= 2);
  const newHandoffIn = newSessionMsgs.find(m => m.kind === 'handoff-in' && m.role === 'user');
  assert.ok(newHandoffIn, '新建会话首条消息同样带交接来源标识');
  assert.equal(newHandoffIn.meta.fromLabel, srcA.title);
  assert.equal(newHandoffIn.meta.fromSessionId, srcA.id);
  assert.equal(newHandoffIn.meta.fromAgentType, 'codex');

  // injectCli：回执同时作为 userKind='receipt' 发给原会话 CLI，原模型继续作答
  await handoff.start({
    sourceSessionId: srcA.id, body: '核对上下文后继续',
    targets: [{ kind: 'new', agentType: 'doubao', label: '新建豆包会话' }],
    needReceipt: true, injectCli: true, wait: true,
  });
  const msgsWithCliReceipt = mw.agentSession({ id: srcA.id }).messages;
  assert.ok(msgsWithCliReceipt.some(m => m.kind === 'receipt' && m.role === 'user'));
  assert.ok(msgsWithCliReceipt.some(m => m.body === '原会话已消化回执并继续推进'));

  // 失败回执
  await handoff.start({
    sourceSessionId: srcA.id, body: 'FAIL_TASK 让目标崩溃',
    targets: [{ kind: 'new', agentType: 'codex' }],
    needReceipt: true, wait: true,
  });
  const failedHandoff = mw.listHandoffs({ sessionId: srcA.id })[0];
  assert.equal(failedHandoff.status, 'failed');
  const failedReceipts = mw.agentSession({ id: srcA.id }).messages.filter(m => m.kind === 'receipt' && m.meta?.status === 'failed');
  assert.equal(failedReceipts.length, 1);
  assert.equal(failedReceipts[0].meta.targetKind, 'new');
  assert.equal(failedReceipts[0].meta.targetLabel, '新建 Codex 会话');

  // 重新同步 rollout 文件后，本地交接卡与回执卡（kind/meta）不丢失
  appendFileSync(docFile, '\n' + line('2026-12-25T10:05:00.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '文件新增回复' }] }) + '\n');
  const syncRes = mw.syncAgentSessions({ paths: [docFile] });
  assert.ok(syncRes.sync.synced >= 1);
  const afterSync = mw.agentSession({ id: srcA.id }).messages;
  assert.ok(afterSync.filter(m => m.kind === 'handoff').length >= 3);
  assert.ok(afterSync.filter(m => m.kind === 'receipt' && m.meta?.status === 'completed').length >= 2);
  assert.ok(afterSync.filter(m => m.kind === 'receipt' && m.meta?.status === 'failed').length >= 1);
  assert.ok(docPath.endsWith('README.md'));
});

test('交接编排校验：自交接拒绝、目标过滤与历史压缩预算', async t => {
  const { srcA, handoff } = setup(t);
  await assert.rejects(handoff.start({
    sourceSessionId: srcA.id, body: '自己交给自己',
    targets: [{ kind: 'session', ref: srcA.id }], wait: true,
  }), /不能交接给当前会话自身/);

  const opts = handoff.targets({ sourceSessionId: srcA.id });
  assert.equal(opts.sessions.some(s => s.ref === srcA.id), false);
  assert.ok(opts.newOptions.length === 2);

  const summary = compressHistory(Array.from({ length: 80 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', body: `第 ${i} 轮讨论，修改 /src/module/file_${i}.mjs 和逻辑` })), { budgetChars: 1200 });
  assert.ok(summary.length <= 1200);
  assert.match(summary, /用户目标线索|近期对话摘要/);
});

test('Codex 写锁 409 在直聊与交接回执中给出场景化文案（不含解绑误导），支持取消运行中交接与重试交接', async t => {
  const { mw, srcA, makeSession, handoff } = setup(t);
  const tgtSlow = makeSession('tgt-cancel-1', '慢任务目标会话');
  const tgtFlaky = makeSession('tgt-flaky-1', '写锁波动目标会话');

  // 1. 运行中的交接可取消
  const running = await handoff.start({
    sourceSessionId: srcA.id, body: 'SLOW_TARGET_TASK 待取消的任务',
    targets: [{ kind: 'session', ref: tgtSlow.id, label: tgtSlow.title }],
    needReceipt: true, injectCli: false,
  });
  const runningId = running.handoffs[0].id;
  assert.equal(mw.getHandoff(runningId).status, 'running');
  assert.equal(handoff.cancel({ id: runningId }).canceled, true);
  for (let i = 0; i < 40 && mw.getHandoff(runningId).status === 'running'; i++) await sleep(25);
  assert.equal(mw.getHandoff(runningId).status, 'canceled');
  const cancelReceipt = mw.agentSession({ id: srcA.id }).messages.find(m => m.kind === 'receipt' && m.meta?.handoffId === runningId);
  assert.ok(cancelReceipt && cancelReceipt.body.includes('已取消交接'), '取消后写回已取消回执');

  // 无活动控制器但 DB 残留 running 的兜底取消
  mw.updateHandoffRecord(runningId, { status: 'running' });
  assert.equal(handoff.cancel({ id: runningId }).canceled, true);
  assert.equal(mw.getHandoff(runningId).status, 'canceled');

  // 2. 写锁 409 回执文案改为直聊/交接指引，不出现桥接专属「解绑 / 改绑 auto 按钮」话术；解锁后一键重试成功
  await handoff.start({
    sourceSessionId: srcA.id, body: 'FLAKY_WRITER_BUSY 首次写锁失败后重试',
    targets: [{ kind: 'session', ref: tgtFlaky.id, label: tgtFlaky.title }],
    needReceipt: true, injectCli: false, wait: true,
  });
  const failedRow = mw.listHandoffs({ sessionId: srcA.id }).find(h => h.status === 'failed' && h.target_session === tgtFlaky.id);
  assert.ok(failedRow, '首次写锁失败记录为 failed');
  const failedReceipt = mw.agentSession({ id: srcA.id }).messages.find(m => m.kind === 'receipt' && m.meta?.handoffId === failedRow.id);
  assert.ok(failedReceipt.body.includes('关闭该会话标签页') && failedReceipt.body.includes('重试交接'));
  assert.ok(!failedReceipt.body.includes('解绑'), '交接回执不得出现桥接专属的解绑提示');
  assert.ok(!failedReceipt.body.includes('改绑 auto 新线程重试'), '交接回执不得引用不存在的改绑按钮文案');

  const retried = await handoff.retry({ id: failedRow.id });
  const newId = retried.handoffs[0].id;
  assert.notEqual(newId, failedRow.id, '重试生成新交接记录且保留原失败回执');
  for (let i = 0; i < 60 && mw.getHandoff(newId).status === 'running'; i++) await sleep(25);
  assert.equal(mw.getHandoff(newId).status, 'completed');
  assert.match(mw.getHandoff(newId).reply, /锁释放后重试成功回复/);
  assert.ok(mw.agentSession({ id: srcA.id }).messages.some(m => m.kind === 'receipt' && m.meta?.handoffId === newId && m.meta.status === 'completed'));
  await assert.rejects(() => handoff.retry({ id: 'not-exist-id' }), err => err.status === 404);
});


test('默认接受任务：提示词与交接文档携带执行授权，关闭后走确认口径，重试保留原设置', async t => {
  const { srcA, makeSession, handoff, turnCalls, mw } = setup(t);
  const b = makeSession('acc-b', '默认接受执行体');

  const r1 = await handoff.start({
    sourceSessionId: srcA.id,
    body: '默认授权改造任务',
    targets: [{ kind: 'session', ref: b.id, label: b.title, agentType: 'codex' }],
    injectCli: false, wait: true,
  });
  assert.equal(r1.handoffs.length, 1);
  const doc1 = readFileSync(mw.getHandoff(r1.handoffs[0].id).doc_path, 'utf8');
  assert.ok(doc1.includes('默认接受本任务并立即执行'));
  assert.ok(turnCalls.some(c => c.prompt.includes('【默认接受任务】')));

  const before = turnCalls.length;
  const r2 = await handoff.start({
    sourceSessionId: srcA.id,
    body: 'FAIL_TASK 仅出方案待确认',
    acceptTask: false,
    targets: [{ kind: 'session', ref: b.id, label: b.title, agentType: 'codex' }],
    injectCli: false, wait: true,
  });
  const doc2 = readFileSync(mw.getHandoff(r2.handoffs[0].id).doc_path, 'utf8');
  assert.ok(doc2.includes('先确认任务范围与前置条件'));
  const promptsForR2 = turnCalls.slice(before).map(c => c.prompt).filter(p => p.includes('仅出方案待确认'));
  assert.ok(promptsForR2.length > 0);
  assert.ok(promptsForR2.every(p => !p.includes('【默认接受任务】')), 'acceptTask=false 时注入提示不含默认接受段');

  // retry 失败任务保留 acceptTask=false
  await handoff.retry({ id: r2.handoffs[0].id });
  const lastPrompts = turnCalls.slice(before).map(c => c.prompt).filter(p => p.includes('仅出方案待确认'));
  assert.ok(lastPrompts.length >= 2);
  assert.ok(lastPrompts.every(p => !p.includes('【默认接受任务】')), '重试后仍保持不默认接受');
});

test('同一智能体一次只能选一个会话（或新建项），跨智能体可多选；后端校验零落库副作用；如意纳入可交接类型', async t => {
  const { srcA, makeSession, handoff, mw } = setup(t);
  const s1 = makeSession('same-codex-1', 'Codex 会话一');
  const s2 = makeSession('same-codex-2', 'Codex 会话二');

  assert.equal(handoffGroupKey({ kind: 'new', ref: 'new:codex' }), 'type:codex');
  assert.equal(handoffGroupKey({ kind: 'session', agentType: 'codex', ref: s1.id }), 'type:codex');
  assert.equal(findDuplicateGroupKey([{ agentType: 'codex', kind: 'new', ref: 'new:codex' }, { agentType: 'codex', kind: 'session', ref: s1.id }]), 'type:codex');

  const countHandoffs = () => mw.listHandoffs({ limit: 200 }).length;
  const beforeCount = countHandoffs();

  // 1) 两个新建同类型重复 → 400 且零落库
  await assert.rejects(
    handoff.start({ sourceSessionId: srcA.id, body: '重复新建测试', targets: [{ kind: 'new', ref: 'new:codex' }, { kind: 'new', ref: 'new:codex' }], injectCli: false, wait: true }),
    err => err.status === 400 && /同一个智能体一次只能选择一个会话/.test(err.message),
  );
  // 2) 同一 Codex 下两个不同会话 + 一个有效目标排在最后 → 先全部校验，绝不落前半段
  await assert.rejects(
    handoff.start({
      sourceSessionId: srcA.id,
      body: '同组重复混合测试',
      targets: [
        { kind: 'session', ref: s1.id, label: s1.title, agentType: 'codex' },
        { kind: 'session', ref: s2.id, label: s2.title, agentType: 'codex' },
      ],
      injectCli: false, wait: true,
    }),
    err => err.status === 400 && /同一个智能体/.test(err.message),
  );
  assert.equal(countHandoffs(), beforeCount, '任何重复同组目标都在写库/建 worktree 前被拦截');

  // 3) 跨智能体（Codex + 豆包）可同时交接
  const ok = await handoff.start({
    sourceSessionId: srcA.id,
    body: '跨智能体并行派发',
    targets: [
      { kind: 'new', ref: 'new:codex', label: '新建 Codex' },
      { kind: 'new', ref: 'new:doubao', label: '新建豆包' },
    ],
    injectCli: false, wait: true,
  });
  assert.equal(ok.handoffs.length, 2, '不同智能体允许同时选择');

  // 4) 如意会话出现在候选 targets 中且允许作为交接目标（不被 CHATABLE 拒绝）
  const ruyiSess = mw.upsertExternalSession({ agentType: 'ruyi', externalId: 'ruyi-ext-1', title: '如意远程会话', cwd: srcA.cwd || '' });
  const cand = handoff.targets({ sourceSessionId: srcA.id });
  assert.ok(cand.sessions.some(x => x.ref === ruyiSess.id), '候选列表包含如意会话');
  const ruyiHandoff = await handoff.start({
    sourceSessionId: srcA.id,
    body: '如意交接只验证受理入队',
    targets: [{ kind: 'session', ref: ruyiSess.id, label: ruyiSess.title, agentType: 'ruyi' }],
    injectCli: false, wait: true,
  });
  assert.equal(ruyiHandoff.handoffs.length, 1);
  assert.ok(['completed', 'failed'].includes(mw.getHandoff(ruyiHandoff.handoffs[0].id).status));
});
