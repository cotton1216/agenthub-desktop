import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createAgentHandoff } from '../src/agent-handoff.mjs';
import { canMove, canStart, manualMoves, wpActionCheck, wpUiActionPlan, WP_STATES } from '../src/task-state.mjs';
import { committedHead, createTaskWorktree, inspectWorktreeDiff, removeWorktreeIfSafe, worktreeSafetyCheck } from '../src/worktree.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, timeoutMs = 4000, stepMs = 25) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await fn();
    if (v) return v;
    await sleep(stepMs);
  }
  throw new Error('waitFor 超时');
}

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function makeGitRepo(root, name = 'demo-repo') {
  const dir = join(root, name);
  execFileSync('git', ['init', '-b', 'main', dir], { stdio: 'ignore' });
  git(dir, ['config', 'user.email', '487008159@qq.com']);
  git(dir, ['config', 'user.name', 'oymy']);
  writeFileSync(join(dir, 'README.md'), '初始内容\n');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
}

function writeCodexSession(codexDir, id, cwd) {
  const day = join(codexDir, '2026', '12', '27');
  execFileSync('mkdir', ['-p', day]);
  const ts = '2026-12-27T10:00:00.000Z';
  const lines = [
    JSON.stringify({ timestamp: ts, type: 'session_meta', payload: { id, session_id: id, cwd, originator: 'codex_cli_rs' } }),
    JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '原始问题' }] } }),
    JSON.stringify({ timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '原始回答' }] } }),
  ].join('\n') + '\n';
  writeFileSync(join(day, `rollout-${id}.jsonl`), lines);
}

function setupChatFixture(t, { gitRepo = false, runTurn, codexBus = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hub-gov-'));
  const codexDir = join(root, 'codex', 'sessions');
  const workdir = gitRepo ? makeGitRepo(root, 'project') : join(root, 'project');
  execFileSync('mkdir', ['-p', workdir, codexDir]);
  writeCodexSession(codexDir, 'codex-gov-1', workdir);
  const db = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome: join(root, 'codex') } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  const session = db.agentSessions().sessions.find(s => s.external_id === 'codex-gov-1');
  const calls = [];
  const chat = createAgentSessionChat({
    mw: db,
    env: { ...process.env, AGENTHUB_WORKBUDDY_HOME: join(root, 'empty-wb'), AGENTHUB_RUYI_SESSIONS_DIR: join(root, 'empty-ruyi') },
    resolve: adapter => `/fake/${adapter}`,
    listDoubao: async () => [],
    codexBus,
    runTurn: runTurn || (async args => {
      calls.push(args);
      return { text: '回复：' + args.prompt, cliSession: args.cliSession };
    }),
    fallbackWorkdir: () => workdir,
  });
  return { root, workdir, db, chat, session, calls };
}

test('task-state：全状态迁移与权限矩阵收口，纯函数与 canStart/manualMoves 一致', () => {
  assert.deepEqual(WP_STATES, ['planned', 'active', 'handoff', 'review', 'done']);
  assert.equal(canStart({ state: 'planned' }), true);
  assert.equal(canStart({ state: 'active' }), false);

  const task = { state: 'planned', owner: 'w1', target: null, manager: null };
  assert.equal(canMove(task, 'assign', { actorId: 'm1', canManage: true }), true);
  assert.equal(canMove(task, 'assign', { actorId: 'w1', canManage: false }), false);
  assert.equal(canMove(task, 'submit', { actorId: 'w1' }), false);

  task.state = 'active';
  assert.equal(canMove(task, 'offer', { actorId: 'w1' }), true);
  assert.equal(canMove(task, 'offer', { actorId: 'other' }), false);
  assert.equal(canMove(task, 'submit', { actorId: 'w1' }), true);
  assert.equal(canMove(task, 'submit', { actorId: 'm1', canManage: true }), false);
  // checkNote 打开时必填 note 拦截
  assert.equal(wpActionCheck(task, 'submit', { actorId: 'w1', checkNote: true, note: '  ' }).ok, false);
  assert.equal(wpActionCheck(task, 'submit', { actorId: 'w1', checkNote: true, note: '证据' }).ok, true);

  task.state = 'handoff'; task.target = 'w2';
  assert.deepEqual(manualMoves(task, { actorId: 'w2' }), ['accept', 'return']);
  assert.deepEqual(manualMoves(task, { actorId: 'w1' }), []);

  task.state = 'review'; task.manager = 'm1';
  assert.equal(canMove(task, 'approve', { actorId: 'm1', canManage: true }), true);
  assert.equal(canMove(task, 'rework', { actorId: 'm1', canManage: true }), true);
  assert.equal(canMove(task, 'approve', { actorId: 'm2', canManage: true }), false);
  assert.equal(canMove(task, 'approve', { actorId: 'm1', canManage: false }), false);

  task.state = 'done';
  assert.deepEqual(manualMoves(task, { actorId: 'm1', canManage: true }), []);

  // UI 动作清单
  const uiTask = { state: 'active', owner: 'w1', target: null, manager: 'm1' };
  assert.deepEqual(
    wpUiActionPlan(uiTask, { ownerId: 'w1', managerId: 'm1', managerCanManage: true, firstOfferTargetId: 'w2', hasOtherSession: true }),
    ['offer', 'submit'],
  );
});

test('worktree：脏检查含 untracked、独立目录隔离、固定 baseCommit diff 与安全清理永不 force', t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-wt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = makeGitRepo(root, 'repo');
  const wtRoot = join(root, 'worktrees');
  const base = committedHead(repo);

  // untracked 未跟踪文件也算脏，拒绝开工
  writeFileSync(join(repo, 'untracked.txt'), 'dirty');
  assert.throws(() => committedHead(repo), err => err?.code === 'repo-dirty' && err?.status === 409);
  rmSync(join(repo, 'untracked.txt'));
  assert.equal(committedHead(repo), base);

  const wt1 = createTaskWorktree({ repoPath: repo, feature: '修复登录 A', tag: 'h1', rootDir: wtRoot });
  const wt2 = createTaskWorktree({ repoPath: repo, feature: '修复登录 A', tag: 'h2', rootDir: wtRoot });
  assert.notEqual(wt1.path, wt2.path);
  assert.ok(wt1.path.startsWith(wtRoot + '/wt-repo-'));
  assert.equal(wt1.baseCommit, base);
  assert.notEqual(wt1.branch, wt2.branch);

  // 在 wt1 内：1) 修改已跟踪文件（不提交）2) 新建未跟踪文件 3) 提交一个新文件
  writeFileSync(join(wt1.path, 'README.md'), '初始内容\n修改行\n');
  writeFileSync(join(wt1.path, 'new-untracked.mjs'), 'export const a = 1;\n');
  writeFileSync(join(wt1.path, 'committed.mjs'), 'export const b = 2;\n');
  git(wt1.path, ['add', 'committed.mjs']);
  git(wt1.path, ['commit', '-m', 'add committed']);
  // 主仓库保持干净且原 README 未被污染
  assert.equal(committedHead(repo), base);

  const d = inspectWorktreeDiff({ path: wt1.path, baseCommit: wt1.baseCommit });
  const paths = d.files.map(f => f.path).sort();
  assert.deepEqual(paths, ['README.md', 'committed.mjs', 'new-untracked.mjs']);
  assert.equal(d.fileCount, 3);
  assert.ok(d.additions >= 2);
  assert.ok(d.patch.includes('committed.mjs'));

  // 未提交改动 + 未合并提交时拒绝清理（目录保留）
  const r1 = removeWorktreeIfSafe({ repoRoot: repo, path: wt1.path });
  assert.equal(r1.removed, false);
  assert.ok(existsSync(wt1.path));

  // 清理未提交改动，仅剩未合并提交时同样拒绝自动删目录（防止误删未沉淀工作）
  rmSync(join(wt1.path, 'new-untracked.mjs'));
  git(wt1.path, ['checkout', '--', 'README.md']);
  const r2 = removeWorktreeIfSafe({ repoRoot: repo, path: wt1.path });
  assert.equal(r2.removed, false);
  assert.match(r2.reasons.join(' '), /尚未合并/);

  // wt2 无新提交且干净：可安全移除目录，且 git 分支保留
  const safe2 = worktreeSafetyCheck({ repoRoot: repo, path: wt2.path });
  assert.equal(safe2.safe, true);
  const r3 = removeWorktreeIfSafe({ repoRoot: repo, path: wt2.path });
  assert.equal(r3.removed, true);
  assert.equal(existsSync(wt2.path), false);
  assert.ok(git(repo, ['branch', '--list', wt2.branch]).includes(wt2.branch));
});

test('先起后发与发送队列：忙时 queue 持久排队、不写半截消息、前序完成后自动按序续跑', async t => {
  let releaseFirst;
  const order = [];
  const { db, chat, session, workdir } = setupChatFixture(t, {
    runTurn: async args => {
      order.push(args.prompt);
      if (args.prompt === '第一条') await new Promise(r => { releaseFirst = r; });
      return { text: '回复：' + args.prompt, cliSession: args.cliSession };
    },
  });

  const p1 = chat.sendMessage({ id: session.id, body: '第一条', workdir });
  await waitFor(() => Boolean(releaseFirst));

  // 不带 queue 时保持原有报错文案并带 chat-busy 错误码
  await assert.rejects(
    () => chat.sendMessage({ id: session.id, body: '不排队第二条', workdir }),
    err => err?.code === 'chat-busy' && err?.status === 409 && /还在处理中/.test(err.message),
  );

  // 带 queue:true 入队两条
  const q1 = await chat.sendMessage({ id: session.id, body: '排队第二条', workdir, queue: true });
  const q2 = await chat.sendMessage({ id: session.id, body: '排队第三条', workdir, queue: true });
  assert.equal(q1.queued, true);
  assert.equal(q1.position, 1);
  assert.equal(q2.position, 2);

  // 入队时绝不提前写入 mw_agent_message，避免“发了但卡住”假象
  const mid = db.agentSession({ id: session.id });
  assert.ok(!mid.messages.some(m => m.body.includes('排队第二条')));

  // 取消其中一条，验证取消接口生效
  const qCancel = await chat.sendMessage({ id: session.id, body: '将被取消的第四条', workdir, queue: true });
  chat.cancelQueuedSend({ queueId: qCancel.queueId });

  // 幂等 continueConversation：运行中直接返回不重启
  const cont = await chat.continueConversation({ id: session.id });
  assert.equal(cont.running, true);
  assert.equal(cont.continued, false);
  assert.equal(cont.queuedCount, 2);

  releaseFirst({ text: 'ok' });
  await p1;
  await waitFor(() => {
    const rows = db.listAgentSendQueue({ sessionId: session.id, limit: 20 });
    return rows.filter(x => x.id === q1.queueId || x.id === q2.queueId).every(x => x.status === 'done');
  });
  assert.deepEqual(order, ['第一条', '排队第二条', '排队第三条']);
  const finalDetail = db.agentSession({ id: session.id });
  assert.ok(finalDetail.messages.some(m => m.body === '回复：排队第二条'));
  assert.ok(!finalDetail.messages.some(m => m.body.includes('将被取消')));

  // 无 external_id 会话触发 chat-not-running（mock agentSession 返回未绑定线程的会话）
  const mwStub = Object.create(db, {
    agentSession: { value: () => ({ session: { ...session, id: 'custom:no-ext', external_id: '' }, messages: [] }) },
  });
  const chatStub = createAgentSessionChat({ mw: mwStub, runTurn: async () => ({ text: 'x' }), fallbackWorkdir: () => workdir });
  await assert.rejects(() => chatStub.continueConversation({ id: 'custom:no-ext' }), err => err?.code === 'chat-not-running');
  await assert.rejects(() => chatStub.sendMessage({ id: 'custom:no-ext', body: 'hi', queue: true }), err => err?.code === 'chat-not-running');
});

test('发送队列崩溃恢复：running 残留重启后重置为 queued', t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-qrecover-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'mw.sqlite');
  const db1 = openMw(dbPath, { agentSessions: { codexSessionsDir: join(root, 'none') } });
  const row = db1.enqueueAgentSend({ sessionId: 's1', body: '重启前正在跑的队列项' });
  db1.markSendQueueStatus(row.id, 'running');
  db1.close();

  const db2 = openMw(dbPath, { agentSessions: { codexSessionsDir: join(root, 'none') } });
  const affected = db2.recoverInterruptedSendQueue();
  assert.deepEqual(affected, ['s1']);
  assert.equal(db2.listAgentSendQueue({ sessionId: 's1' })[0].status, 'queued');
  db2.close();
});

test('交接 worktree 隔离：脏仓库拒绝且不留半截交接；干净仓库隔离执行、产出 diff 验收与安全清理', async t => {
  const fixture = setupChatFixture(t, { gitRepo: true });
  const { db, root, workdir, session } = fixture;
  // 再写一个目标会话供 session 类型交接
  writeCodexSession(join(root, 'codex', 'sessions'), 'codex-gov-target', workdir);
  db.syncAgentSessions();
  const targetSession = db.agentSessions().sessions.find(s => s.external_id === 'codex-gov-target');
  assert.ok(targetSession);
  const wtRoot = join(root, 'wt-container');

  const seenWorkdirs = [];
  const fakeAgentChat = {
    isBusy: () => false,
    sendMessage: async args => {
      seenWorkdirs.push(args.workdir);
      writeFileSync(join(args.workdir, `agent-out-${seenWorkdirs.length}.txt`), `任务执行于 ${args.workdir}\n`);
      return { reply: '已在隔离目录完成代码修改', session: { id: args.id } };
    },
  };
  const handoffSvc = createAgentHandoff({ mw: db, agentChat: fakeAgentChat, a2aClient: {}, dataDir: join(root, 'docs'), worktreesRootDir: wtRoot });

  // 1. 仓库有未提交改动：直接拒绝 repo-dirty，且不创建任何交接记录
  writeFileSync(join(workdir, 'dirty.txt'), '未提交');
  await assert.rejects(
    () => handoffSvc.start({ sourceSessionId: session.id, body: '实现需求X', targets: [{ kind: 'session', ref: targetSession.id, label: '目标会话' }], isolateWorktree: true }),
    err => err?.code === 'repo-dirty',
  );
  assert.equal(db.listHandoffs({ sessionId: session.id, limit: 10 }).length, 0);
  rmSync(join(workdir, 'dirty.txt'));

  // 2. 干净仓库发起隔离交接并等待完成
  const started = await handoffSvc.start({
    sourceSessionId: session.id, body: '实现需求X',
    targets: [{ kind: 'session', ref: targetSession.id, label: '目标会话' }],
    isolateWorktree: true, wait: true,
  });
  const h0 = started.handoffs[0];
  const h = db.getHandoff(h0.id);
  assert.equal(h.status, 'completed');
  assert.notEqual(h.workdir, workdir);
  assert.ok(h.workdir.startsWith(wtRoot + '/'));
  assert.equal(seenWorkdirs[0], h.workdir);
  assert.ok(existsSync(join(h.workdir, 'agent-out-1.txt')));
  assert.ok(!existsSync(join(workdir, 'agent-out-1.txt')), '原工作目录未被改动');

  // 3. diff 查看与安全清理：未提交新文件时拒绝删目录，回执卡包含 worktree 信息
  const detail = handoffSvc.worktreeDetail({ id: h.id });
  assert.ok(detail.info);
  assert.ok(detail.diff.fileCount >= 1);
  assert.ok(detail.diff.files.some(f => f.path === 'agent-out-1.txt'));
  assert.equal(detail.safety.safe, false);

  const cleanup1 = handoffSvc.cleanupWorktree({ id: h.id });
  assert.equal(cleanup1.removed, false);
  assert.ok(existsSync(h.workdir));

  const fromDetail = db.agentSession({ id: session.id });
  const receipt = fromDetail.messages.find(m => m.kind === 'receipt' && m.meta?.handoffId === h.id);
  assert.ok(receipt && receipt.body.includes('独立工作树'));

  // 清掉未提交改动（无新提交）后可安全移除目录且分支保留
  rmSync(join(h.workdir, 'agent-out-1.txt'));
  const cleanup2 = handoffSvc.cleanupWorktree({ id: h.id });
  assert.equal(cleanup2.removed, true);
  assert.equal(existsSync(h.workdir), false);
  assert.ok(git(workdir, ['branch', '--list', detail.info.branch]).includes(detail.info.branch));
});

test('远程方法白名单：新增方法与 queue 参数受控透传，非白名单方法仍拒绝', async () => {
  const { MOBILE_RPC_METHODS, createMobileRpcInvoker } = await import('../src/remote/rpc-policy.mjs');
  for (const m of ['mwAgentSessionContinue', 'mwAgentSendQueue', 'mwAgentSendQueueCancel', 'mwAgentHandoffWorktree']) {
    assert.ok(MOBILE_RPC_METHODS.has(m), `${m} 应在手机白名单`);
  }
  assert.ok(!MOBILE_RPC_METHODS.has('mwAgentHandoffWorktreeCleanup'), '清理目录不对远程手机开放，防误删');

  const received = [];
  const invoker = createMobileRpcInvoker({
    actions: {
      mwAgentSessionSend: async arg => { received.push(arg); return { ok: true }; },
      mwAgentSendQueue: async arg => { received.push(arg); return { queue: [] }; },
    },
  });
  await invoker('mwAgentSessionSend', { id: 's1', body: 'hi', clientMsgId: 'c-1', queue: true, hacker: 1 }, {});
  assert.equal(received[0].queue, true);
  assert.equal(received[0].hacker, undefined);
  await invoker('mwAgentSessionSend', { id: 's1', body: 'hi', clientMsgId: 'c-2' }, {});
  assert.ok(!('queue' in received[1]), '未传 queue 时保持原有参数结构');
  await assert.rejects(() => invoker('mwAgentHandoffWorktreeCleanup', { id: 'h1' }, {}));
});
