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
  const runTurn = async opts => {
    turnCalls.push(opts);
    const { prompt, cliSession, signal } = opts;
    const ms = prompt.includes('SLOW_TARGET_TASK') ? 260 : prompt.includes('FAST_TARGET_TASK') ? 30 : 10;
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
  assert.ok(msgsA.some(m => m.kind === 'handoff' && m.meta.targetLabel === b.title));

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
  assert.ok(mw.agentSession({ id: list1[0].target_session }).messages.length >= 2);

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
  assert.equal(mw.agentSession({ id: srcA.id }).messages.filter(m => m.kind === 'receipt' && m.meta?.status === 'failed').length, 1);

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
