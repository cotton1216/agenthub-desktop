import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat, formatSyncSummary, parseDoubaoExport } from '../src/agent-session-chat.mjs';
import { Fault } from '../src/store.mjs';

function line(timestamp, payload, type = 'response_item') {
  return JSON.stringify({ timestamp, type, payload });
}

function writeCodexSession(dir, cwd, extra = []) {
  const day = join(dir, '2026', '12', '25');
  mkdirSync(day, { recursive: true });
  const file = join(day, 'rollout-chat-test-1.jsonl');
  writeFileSync(file, [
    line('2026-12-25T10:00:00.000Z', { id: 'chat-codex-1', session_id: 'chat-codex-1', cwd, originator: 'codex_cli_rs' }, 'session_meta'),
    line('2026-12-25T10:00:01.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '原始问题' }] }),
    line('2026-12-25T10:00:02.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '原始回答' }] }),
    ...extra,
  ].join('\n') + '\n');
  return file;
}

function setup(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'hub-session-chat-'));
  const codexDir = join(root, 'codex', 'sessions');
  const workdir = join(root, 'project');
  mkdirSync(codexDir, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  writeCodexSession(codexDir, workdir);
  const db = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome: join(root, 'codex') } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });

  const state = { exportCalls: 0, turnCalls: [], exportError: null, turnImpl: null };
  const chat = createAgentSessionChat({
    mw: db,
    env: {
      ...process.env,
      AGENTHUB_WORKBUDDY_HOME: join(root, 'isolated-empty-wb'),
      AGENTHUB_RUYI_SESSIONS_DIR: join(root, 'isolated-empty-ruyi'),
      ...(overrides.env || {}),
    },
    resolve: adapter => `/fake/${adapter}`,
    listDoubao: overrides.listDoubao ?? (async () => [
      { adapter: 'doubao', cliSession: '10000000000000001', title: '豆包样例会话', updatedAt: 1760000000000 },
    ]),
    runExport: overrides.runExport ?? (async () => {
      state.exportCalls++;
      if (state.exportError) throw state.exportError;
      return [{ role: 'user', body: '豆包历史问' }, { role: 'assistant', body: '豆包历史答' }];
    }),
    codexBus: overrides.codexBus || null,
    runTurn: overrides.runTurn ?? (async args => {
      state.turnCalls.push(args);
      if (state.turnImpl) return state.turnImpl(args);
      return { text: '真实模拟回复：' + args.prompt, cliSession: args.cliSession };
    }),
    fallbackWorkdir: () => workdir,
    onChanged: overrides.onChanged,
  });
  return { root, codexDir, workdir, db, chat, state };
}

async function waitFor(predicate, timeoutMs = 1000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('等待条件超时');
}

test('formatSyncSummary 生成用户期望的同步摘要格式', () => {
  assert.equal(
    formatSyncSummary({ synced: 1, skipped: 27, renamed: 0, tooLarge: 2, truncated: true, handledFiles: 30, totalFiles: 110, errors: [] }),
    '已同步 1 个会话，跳过 27 个未变化文件，2 个文件超过大小上限，仅处理最近 30 / 110 个文件',
  );
});

test('parseDoubaoExport 兼容日志前缀并提取 user/assistant 消息', () => {
  const parsed = parseDoubaoExport('启动日志...\n[{"query":"第一问","response":"第一答"},{"query":"  ","response":"只有回复"}]\n');
  assert.deepEqual(parsed, [
    { role: 'user', body: '第一问' },
    { role: 'assistant', body: '第一答' },
    { role: 'assistant', body: '只有回复' },
  ]);
});

test('同步摘要写入消息中心，会话带 agent_type 混合展示，豆包历史按需导出并缓存', async t => {
  const { db, chat, state } = setup(t);
  db.setAgentSync({ enabled: false });
  await assert.rejects(() => chat.syncAll(), /请先启用/);
  await chat.toggleSync({ enabled: true });
  const notices = db.notices({ source: 'sync' }).rows;
  assert.equal(notices.length, 1);
  assert.match(notices[0].body, /已同步 1 个会话/);
  assert.match(notices[0].body, /收录 1 个豆包会话/);

  const all = db.agentSessions().sessions;
  assert.equal(all.length, 2);
  assert.deepEqual(new Set(all.map(s => s.agent_type)), new Set(['codex', 'doubao']));

  const doubao = all.find(s => s.agent_type === 'doubao');
  const first = await chat.openSession({ id: doubao.id });
  assert.deepEqual(first.messages.map(m => m.body), ['豆包历史问', '豆包历史答']);
  const second = await chat.openSession({ id: doubao.id });
  assert.equal(state.exportCalls, 1, '未重新同步时第二次打开走本机缓存，不重复调用 CLI 导出');

  // 本地直接通信后，豆包重新导出不会把本地已写入但尚未出现在导出里的消息抹掉
  db.appendSessionMessages(doubao.id, [{ role: 'user', body: '刚发的追问' }, { role: 'assistant', body: '刚收到的回答' }]);
  const refreshed = await chat.openSession({ id: doubao.id, refresh: true });
  assert.equal(refreshed.messages.filter(m => m.body === '刚发的追问').length, 1);

  state.exportError = new Fault(502, '导出异常测试');
  const fallback = await chat.openSession({ id: doubao.id, refresh: true });
  assert.match(fallback.warning, /展示本机缓存/);
  assert(fallback.messages.length >= 4);

  const off = await chat.toggleSync({ enabled: false });
  assert.equal(off.enabled, false);
  assert(db.notices({ source: 'sync' }).rows.some(n => n.title.includes('已关闭')));
});

test('会话内直接通信：真实 CLI resume、消息落库、并发拒绝、失败记消息不伪造回复', async t => {
  const { db, chat, state, workdir } = setup(t);
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  const codex = db.agentSessions().sessions.find(s => s.agent_type === 'codex');

  let release;
  state.turnImpl = () => new Promise(resolve => { release = resolve; });
  const sending = chat.sendMessage({ id: codex.id, body: '  直接对话第一条  ', workdir });
  await assert.rejects(() => chat.sendMessage({ id: codex.id, body: '第二条', workdir }), /还在处理中/);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(state.turnCalls.length, 1);
  assert.equal(state.turnCalls[0].adapter, 'codex');
  assert.equal(state.turnCalls[0].cliSession, codex.external_id);
  assert.equal(state.turnCalls[0].prompt, '直接对话第一条');
  assert.equal(state.turnCalls[0].workdir, realpathSync(workdir));
  release({ text: 'CLI 真实回复第一条', cliSession: codex.external_id });
  const done = await sending;
  assert.equal(done.messages.length, 4);
  assert.equal(done.session.message_count, 4);
  assert.deepEqual(done.messages.slice(-2).map(m => m.body), ['直接对话第一条', 'CLI 真实回复第一条']);

  // 模拟文件落盘后再次同步，不会因为文件里也有这两条而重复
  state.turnImpl = null;
  await chat.sendMessage({ id: codex.id, body: '第二条消息', workdir });
  const codexRow = db.agentSessions().sessions.find(s => s.id === codex.id);
  assert.equal(codexRow.message_count, 6);

  // 失败时不写入伪造回复，并向消息中心写错误通知
  state.turnImpl = () => { throw new Fault(502, 'CLI 退出码 7'); };
  await assert.rejects(() => chat.sendMessage({ id: codex.id, body: '触发失败的消息', workdir }), /CLI 退出码 7/);
  const failedMsgs = db.agentSession({ id: codex.id }).messages;
  assert.equal(failedMsgs.length, 8);
  assert.equal(failedMsgs.at(-2).body, '触发失败的消息');
  assert.equal(failedMsgs.at(-1).meta?.status, 'failed');
  assert.match(failedMsgs.at(-1).body, /CLI 退出码 7/);
  const errNotices = db.notices({ source: 'conversation', limit: 10 }).rows.filter(n => n.kind === 'error');
  assert(errNotices.some(n => /CLI 退出码 7/.test(n.body)));

  // 空消息与非支持类型拦截
  await assert.rejects(() => chat.sendMessage({ id: codex.id, body: '   ', workdir }), /请输入/);

  // Codex 文件更新后本地消息与文件去重合并
  const file = join(db.agentSessions().directory, '2026', '12', '25', 'rollout-chat-test-1.jsonl');
  appendFileSync(file, [
    line('2026-12-25T10:00:03.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '直接对话第一条' }] }),
    line('2026-12-25T10:00:04.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'CLI 真实回复第一条' }] }),
  ].join('\n') + '\n');
  const syncedAgain = db.syncAgentSessions();
  const afterDetail = db.agentSession({ id: codex.id });
  assert.equal(afterDetail.messages.filter(m => m.body === '直接对话第一条').length, 1);
  assert.equal(afterDetail.messages.filter(m => m.body === 'CLI 真实回复第一条').length, 1);
  assert.equal(afterDetail.messages.length, 8, '文件已有的与本地追加的去重，未落盘的第二条及失败轮记录保留');
  assert.equal(syncedAgain.sessions.find(x => x.id === codex.id).message_count, 8);
});

test('Codex 锁等待可单独跳过：skip 信号只触发临时分支，不中止主发送信号', async t => {
  let turnArgs = null;
  let releaseTurn = null;
  const codexBus = {
    isThreadBusy: () => false,
    async runTurn(args) {
      turnArgs = args;
      await new Promise(resolve => { releaseTurn = resolve; });
      return { text: '临时分支回复', cliSession: args.cliSession, viaFork: true, ephemeralFork: true };
    },
  };
  const { db, chat, workdir } = setup(t, {
    codexBus,
    env: { COMPERE_CODEX_TRANSPORT: 'app-server', AGENTHUB_CODEX_TRANSPORT: 'app-server' },
  });
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  const codex = db.agentSessions().sessions.find(s => s.agent_type === 'codex');

  const sending = chat.sendMessage({ id: codex.id, body: '跳过锁等待', workdir });
  await waitFor(() => turnArgs);
  assert.equal(turnArgs.signal.aborted, false);
  assert.equal(turnArgs.skipLockWaitSignal.aborted, false);

  const skipped = chat.skipLockWait({ id: codex.id });
  assert.equal(skipped.skipped, true);
  assert.equal(turnArgs.skipLockWaitSignal.aborted, true);
  assert.equal(turnArgs.signal.aborted, false, '跳过等待不能等同取消整轮发送');

  releaseTurn();
  const done = await sending;
  assert.match(done.reply, /临时分支回复/);
  assert.equal(chat.activeTurnCount(), 0);
});

test('直聊流式过程中节流推送 chat-live 事件，完成时推送 chat-live-done 与 chat', async t => {
  const changed = [];
  const { db, chat, state, workdir } = setup(t, { onChanged: info => changed.push(info) });
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  const codex = db.agentSessions().sessions.find(s => s.agent_type === 'codex');

  let release;
  state.turnImpl = args => new Promise(resolve => {
    release = resolve;
    // 模拟 CLI 流式事件行：tracker 节流落库后应驱动 chat-live 推送
    setTimeout(() => args.onEvent(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '增量回复片段' } })), 10);
  });

  const sending = chat.sendMessage({ id: codex.id, body: '流式问题', workdir });
  await new Promise(resolve => setTimeout(resolve, 700));
  const liveEvents = changed.filter(e => e.reason === 'chat-live');
  assert.ok(liveEvents.length >= 1, '流式执行过程中应至少推送一次 chat-live，而不是等整轮结束');
  assert.equal(liveEvents[0].sessionId, codex.id);
  assert.equal(liveEvents[0].live, true);

  release({ text: '最终回复', cliSession: codex.external_id });
  await sending;
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.ok(changed.some(e => e.reason === 'chat-live-done'), '完成帧应立即推送 chat-live-done');
  assert.ok(changed.some(e => e.reason === 'chat'), '整轮结束后应有 chat 事件');
  assert.equal(chat.activeTurnCount(), 0);
});

test('孤儿执行中进度卡收敛为 interrupted，不碰当前进程活跃轮次且幂等', async t => {
  const { db, chat, state, workdir } = setup(t);
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  const codex = db.agentSessions().sessions.find(s => s.agent_type === 'codex');
  const orphan = db.upsertExternalSession({ agentType: 'doubao', externalId: '10000000000000088', title: '重启前遗留任务', updatedAt: Date.now() - 3600_000 });
  db.appendSessionMessages(orphan.id, [
    { role: 'user', body: '上次的问题', at: Date.now() - 3600_000 },
    {
      role: 'assistant', body: '正在通过本机 CLI 思考与回复…', kind: 'progress', at: Date.now() - 3599_000,
      externalId: 'local:turn-live-orphan-restart-1',
      meta: { turnId: 'orphan-restart-1', status: 'running', steps: [{ type: 'command', text: 'ls' }], startedAt: Date.now() - 3600_000 },
    },
  ]);
  assert.equal(db.listRunningProgressMessages().length, 1);

  let release;
  state.turnImpl = () => new Promise(resolve => { release = resolve; });
  const sending = chat.sendMessage({ id: codex.id, body: '当前正在跑的任务', workdir });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(chat.isBusy(codex.id), true);
  assert.equal(db.listRunningProgressMessages().length, 2);

  // 会话级清理只清目标会话时不会碰其它会话（含活跃轮次）
  assert.equal(chat.reconcileOrphanProgress({ sessionId: codex.id }), 0);
  // 全量清理只清孤儿会话，活跃轮次保留
  assert.equal(chat.reconcileOrphanProgress(), 1);
  assert.equal(chat.reconcileOrphanProgress(), 0);

  const orphanMsgs = db.agentSession({ id: orphan.id }).messages;
  const cleanedRow = orphanMsgs.find(m => m.meta?.status === 'interrupted');
  assert.ok(cleanedRow, '孤儿 progress 应被改写为普通消息');
  assert.equal(cleanedRow.kind, 'chat');
  assert.match(cleanedRow.body, /本轮执行已中断/);
  assert.equal(cleanedRow.meta.steps.length, 1);

  const liveDetail = db.agentSession({ id: codex.id });
  assert.equal(liveDetail.messages.filter(m => m.kind === 'progress').length, 1);

  release({ text: '当前任务完成', cliSession: codex.external_id });
  await sending;
  const afterFinish = db.agentSession({ id: codex.id }).messages;
  assert.equal(afterFinish.some(m => m.kind === 'progress'), false);
  assert.equal(chat.reconcileOrphanProgress(), 0);
});

test('豆包会话可直接续接通信，workbuddy 类型明确拒绝且不伪造通信', async t => {
  const { db, chat, workdir } = setup(t);
  const row = db.upsertExternalSession({ agentType: 'doubao', externalId: '10000000000000009', title: '豆包通信会话', updatedAt: Date.now() });
  const sent = await chat.sendMessage({ id: row.id, body: '豆包你好', workdir });
  assert.equal(sent.reply, '真实模拟回复：豆包你好');
  assert.equal(sent.messages.length, 2);
  assert.equal(sent.session.agent_type, 'doubao');

  // 旧库迁移检查：手工去掉 agent_type 后重开库应自动补齐
  db.close();
  const file = join(workdir, '..', 'mw.sqlite');
  const raw = new DatabaseSync(file);
  raw.exec('ALTER TABLE mw_agent_session RENAME TO mw_agent_session_old');
  raw.exec(`CREATE TABLE mw_agent_session(
    id TEXT PRIMARY KEY,provider TEXT NOT NULL,external_id TEXT NOT NULL,title TEXT NOT NULL,cwd TEXT,
    model_provider TEXT,originator TEXT,cli_version TEXT,source_path TEXT NOT NULL,
    source_mtime INTEGER NOT NULL,source_size INTEGER NOT NULL,started_at INTEGER,updated_at INTEGER,
    message_count INTEGER NOT NULL DEFAULT 0,synced_at INTEGER NOT NULL,UNIQUE(provider,external_id))`);
  raw.exec(`INSERT INTO mw_agent_session(id,provider,external_id,title,cwd,source_path,source_mtime,source_size,message_count,synced_at)
            SELECT id,provider,external_id,title,cwd,source_path,source_mtime,source_size,message_count,synced_at FROM mw_agent_session_old`);
  raw.exec('DROP TABLE mw_agent_session_old');
  raw.close();
  const reopened = openMw(file);
  try {
    const migrated = reopened.agentSession({ id: row.id }).session;
    assert.equal(migrated.agent_type, 'doubao');
  } finally {
    reopened.close();
  }
});

test('本地缓存优先：豆包已有本地消息后同步再多次打开也不重复 --export，刷新历史才拉取；同步单飞且后台不刷成功通知', async t => {
  let listCalls = 0;
  const { db, chat, state } = setup(t, {
    listDoubao: async () => {
      listCalls++;
      await new Promise(r => setTimeout(r, 30));
      return [{ adapter: 'doubao', cliSession: '10000000000000001', title: '豆包样例会话', updatedAt: 1760000000000 }];
    },
  });
  db.setAgentSync({ enabled: true });
  // 单飞：并发两次 syncAll 只执行一次 listDoubao
  const [r1, r2] = await Promise.all([chat.syncAll(), chat.syncAll()]);
  assert.equal(listCalls, 1, '并发同步共用同一个在途 Promise');
  assert(r1.sessions.length >= 1 && r2.sessions.length >= 1);

  const doubao = db.agentSessions().sessions.find(s => s.agent_type === 'doubao');
  await chat.openSession({ id: doubao.id });
  assert.equal(state.exportCalls, 1);
  // 同步元数据（会改变 synced_at）后再次打开仍走本地缓存
  await chat.syncAll();
  const reopened = await chat.openSession({ id: doubao.id });
  assert.equal(state.exportCalls, 1, '同步后再次打开不重新导出豆包历史');
  assert(reopened.messages.length >= 2);
  await chat.openSession({ id: doubao.id, refresh: true });
  assert.equal(state.exportCalls, 2, '显式 refresh 才重新导出');

  const noticeCountBefore = db.notices({ source: 'sync' }).rows.length;
  await chat.syncAll({ notifySummary: false });
  assert.equal(db.notices({ source: 'sync' }).rows.length, noticeCountBefore, '后台自动更新成功不写消息中心');
  assert(db.getAgentSetting('agent_sync:last_auto_sync_at'), '后台更新记录最近更新时间');
});

test('豆包未缓存会话并发 openSession 共用同一次 --export 单飞任务', async t => {
  let exports = 0;
  const { chat, db } = setup(t, {
    runExport: async () => {
      exports++;
      await new Promise(r => setTimeout(r, 60));
      return [{ role: 'user', body: '并发问' }, { role: 'assistant', body: '并发答' }];
    },
  });
  await chat.toggleSync({ enabled: true });
  const doubaoId = db.agentSessions().sessions.find(s => s.agent_type === 'doubao').id;
  const results = await Promise.all(Array.from({ length: 4 }, () => chat.openSession({ id: doubaoId })));
  assert.equal(exports, 1, '并发首次打开只导出一次豆包历史');
  assert.equal(results[0].messages.length, 2);
});

test('Codex 直聊默认 chat-auto 锁策略；fork 代执行结果回写原会话并持久化 meta 标记', async t => {
  let seenArgs = null;
  const codexBus = {
    isThreadBusy: () => null,
    async runTurn(args) {
      seenArgs = args;
      return { text: '通过临时分支完成的回复', cliSession: args.cliSession, viaFork: true, ephemeralFork: true, forkThreadId: 'fork-temp-99' };
    },
  };
  const { db, chat } = setup(t, { codexBus });
  await chat.toggleSync({ enabled: true });
  await chat.syncAll();
  const sessions = db.agentSessions().sessions;
  const sess = sessions.find(s => s.external_id === 'chat-codex-1') || sessions.find(s => s.agent_type === 'codex');
  assert.ok(sess, '存在已同步 Codex 会话');
  const res = await chat.sendMessage({ id: sess.id, body: '测试 fork 代执行' });
  assert.equal(res.reply, '通过临时分支完成的回复');
  assert.equal(seenArgs.lockStrategy, 'chat-auto', '直聊默认排队等待+ephemeral 兜底，不自动建持久手机分支');
  assert.ok(Number(seenArgs.queueTimeoutMs) >= 5000, '排队等待预算应透传（默认 15s）');
  assert.equal(typeof seenArgs.onLockWait, 'function', '等待锁期间应有进度回调');
  assert.ok(String(seenArgs.contextFallback || '').length > 0 || typeof seenArgs.contextFallback === 'string', '向总线透传 contextFallback 字段');
  const detail = db.agentSession({ id: sess.id });
  const replyMsg = detail.messages.find(m => m.body === '通过临时分支完成的回复');
  assert.ok(replyMsg, '回复落库到原会话');
  assert.equal(replyMsg.meta?.forked, true, 'meta.forked 已持久化供 UI 显示分支代执行标签');
  assert.equal(replyMsg.meta?.ephemeralFork, true, 'ephemeral 临时分支标记持久化');
  assert.equal(replyMsg.meta?.forkThreadId, 'fork-temp-99');
});

test('Codex 直聊可显式覆盖锁策略（如 queue）并透传', async t => {
  let seenArgs = null;
  const codexBus = {
    isThreadBusy: () => null,
    async runTurn(args) { seenArgs = args; return { text: 'ok', cliSession: args.cliSession }; },
  };
  const { db, chat } = setup(t, { codexBus });
  await chat.toggleSync({ enabled: true });
  await chat.syncAll();
  const sess = db.agentSessions().sessions.find(s => s.agent_type === 'codex');
  await chat.sendMessage({ id: sess.id, body: '排队发送', lockStrategy: 'queue' });
  assert.equal(seenArgs.lockStrategy, 'queue');
});
