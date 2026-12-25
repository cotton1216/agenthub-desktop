import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createBridge } from '../src/bridge.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createCodexTurnBus } from '../src/codex-turn-bus.mjs';

const FAKE_APPSERVER_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const logPath = process.env.FAKE_CLI_LOG;
const log = entry => { if (logPath) fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n'); };
if (!args.includes('app-server')) {
  log({ exec: true, args });
  process.exit(0);
}
let created = 0;
let turnSeq = 0;
const timers = new Map();
const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
let buf = '';
process.stdin.on('data', chunk => {
  buf += chunk.toString('utf8');
  let idx;
  while ((idx = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    const p = req.params || {};
    if (req.method === 'initialize') { send({ id: req.id, result: { userAgent: 'fake-bus' } }); continue; }
    if (req.id === undefined) continue;
    log({ appServer: true, method: req.method, params: p, input: req.method === 'turn/start' ? (p.input?.[0]?.text || '') : '' });
    if (req.method === 'thread/start') {
      created += 1;
      send({ id: req.id, result: { thread: { id: 'bus-new-thread-' + created, source: 'vscode' } } });
    } else if (req.method === 'thread/resume') {
      send({ id: req.id, result: { thread: { id: p.threadId } } });
    } else if (req.method === 'thread/unsubscribe' || req.method === 'thread/name/set') {
      send({ id: req.id, result: { status: 'unsubscribed' } });
    } else if (req.method === 'turn/start') {
      turnSeq += 1;
      const turnId = 'bus-turn-' + turnSeq;
      const threadId = p.threadId;
      const text = p.input?.[0]?.text || '';
      send({ id: req.id, result: { turn: { id: turnId } } });
      if (text.includes('长任务') || text.includes('桥接慢任务')) {
        const releaseFile = text.includes('桥接慢任务') ? process.env.BRIDGE_RELEASE_FILE : process.env.RELEASE_FILE;
        setTimeout(() => {
          send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'cmd-slow', type: 'commandExecution', command: 'npm run long-smoke', status: 'completed', aggregatedOutput: '长任务执行中输出' } } });
          send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'msg-slow', delta: '部分输出：阶段性结论已生成' } });
        }, 30);
        const timer = setInterval(() => {
          if (releaseFile && fs.existsSync(releaseFile)) {
            clearInterval(timer);
            timers.delete(threadId);
            send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'msg-slow', type: 'agentMessage', text: '慢任务最终完成回复' } } });
            send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', text: '慢任务最终完成回复' }] } } });
          }
        }, 35);
        timers.set(threadId, timer);
      } else {
        setTimeout(() => {
          send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'cmd-fast', type: 'commandExecution', command: 'ls docs', status: 'completed', aggregatedOutput: 'README.md' } } });
          send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'msg-fast', delta: '增量草稿：' } });
        }, 40);
        setTimeout(() => {
          send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'msg-fast', type: 'agentMessage', text: 'app-server 直聊最终回复' } } });
          send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', text: 'app-server 直聊最终回复' }] } } });
        }, 320);
      }
    } else if (req.method === 'turn/interrupt') {
      const timer = timers.get(p.threadId);
      if (timer) { clearInterval(timer); timers.delete(p.threadId); }
      send({ id: req.id, result: {} });
    } else {
      send({ id: req.id, result: {} });
    }
  }
});
process.stdin.resume();
`;

function setupEnv(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'codex-turn-bus-')));
  const workdir = join(home, 'work');
  mkdirSync(workdir, { recursive: true });
  const fakeCli = join(home, 'fake-cli.cjs');
  writeFileSync(fakeCli, FAKE_APPSERVER_CLI, { mode: 0o755 });
  chmodSync(fakeCli, 0o755);
  const logPath = join(home, 'calls.jsonl');
  const env = {
    ...process.env,
    FAKE_CLI_LOG: logPath,
    RELEASE_FILE: join(home, 'release.flag'),
    BRIDGE_RELEASE_FILE: join(home, 'bridge-release.flag'),
  };
  const readLog = () => existsSync(logPath)
    ? readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : [];
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, workdir, fakeCli, logPath, env, readLog };
}

async function waitFor(check, label, timeout = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 30));
  }
  throw new Error('等待超时：' + label);
}

function makeChat(db, env, extra = {}) {
  return createAgentSessionChat({
    mw: db, env, codexBus: extra.codexBus,
    resolve: () => extra.fakeCli,
    fallbackWorkdir: extra.workdir,
    liveIntervalMs: 20,
    timeoutMs: 15000,
  });
}

test('Codex 直聊默认走共享 app-server：实时事件进进度卡、跑完释放写锁且关闭空闲子进程、不 spawn exec', async t => {
  const { workdir, fakeCli, env, readLog } = setupEnv(t);
  const db = openMw(join(workdir, 'chat.sqlite'));
  const codexBus = createCodexTurnBus({ env });
  t.after(async () => { await codexBus.close(); db.close(); });
  const chat = makeChat(db, env, { codexBus, fakeCli, workdir });
  const row = db.upsertExternalSession({ agentType: 'codex', externalId: 'thread-bus-chat-1', title: '总调度会话', cwd: workdir });

  const sending = chat.sendMessage({ id: row.id, body: '直聊测试：核对目录结构', workdir });
  // 轮次进行中：进度卡实时包含命令步骤与 delta 文本
  await waitFor(() => {
    const msgs = db.agentSession({ id: row.id }).messages;
    const p = msgs.find(m => m.kind === 'progress');
    return p && p.body.includes('ls docs') && p.body.includes('增量草稿');
  }, '进度卡实时同步 app-server 命令与文本增量');
  const done = await sending;
  assert.equal(done.reply, 'app-server 直聊最终回复');
  const last = db.agentSession({ id: row.id }).messages.at(-1);
  assert(last.meta.steps.some(s => s.kind === 'tool' && String(s.title || s.name || '').includes('ls docs')));

  const logs = readLog();
  assert(logs.some(l => l.method === 'thread/resume' && l.params.threadId === 'thread-bus-chat-1'));
  assert(logs.some(l => l.method === 'turn/start' && l.params.threadId === 'thread-bus-chat-1' && l.input === '直聊测试：核对目录结构'));
  const turnStartIdx = logs.findIndex(l => l.method === 'turn/start' && l.params.threadId === 'thread-bus-chat-1');
  const unsubIdx = logs.findIndex((l, i) => i > turnStartIdx && l.method === 'thread/unsubscribe' && l.params.threadId === 'thread-bus-chat-1');
  assert(unsubIdx > turnStartIdx, '轮次结束后调用 thread/unsubscribe 释放写锁');
  assert(!logs.some(l => l.exec), '全程没有 spawn codex exec');
  await waitFor(() => codexBus.debugState().hasRunner === false, '无桥接租约且无在途轮次后关闭 app-server 子进程');
});

test('直聊手动打断：通过 app-server turn/interrupt 中止并保留部分输出，写锁释放后可立即再发', async t => {
  const { workdir, fakeCli, env, readLog } = setupEnv(t);
  const db = openMw(join(workdir, 'chat.sqlite'));
  const codexBus = createCodexTurnBus({ env });
  t.after(async () => { await codexBus.close(); db.close(); });
  const chat = makeChat(db, env, { codexBus, fakeCli, workdir });
  const row = db.upsertExternalSession({ agentType: 'codex', externalId: 'thread-bus-interrupt', title: '长任务会话', cwd: workdir });

  const sending = chat.sendMessage({ id: row.id, body: '长任务：跑一遍全量检查', workdir });
  await waitFor(() => db.agentSession({ id: row.id }).messages.some(m => m.kind === 'progress' && m.body.includes('部分输出：阶段性结论已生成')), '出现部分输出');
  const interruptResult = chat.interrupt({ id: row.id });
  assert.equal(interruptResult.interrupted, true);
  await assert.rejects(() => sending, err => err.status === 499);

  const last = db.agentSession({ id: row.id }).messages.at(-1);
  assert.equal(last.meta.status, 'interrupted');
  assert.match(last.body, /部分输出：阶段性结论已生成/);

  const logs = readLog();
  const interruptIdx = logs.findIndex(l => l.method === 'turn/interrupt' && l.params.threadId === 'thread-bus-interrupt');
  assert(interruptIdx > 0, '发送了 JSON-RPC turn/interrupt');
  assert(logs.some((l, i) => i > interruptIdx && l.method === 'thread/unsubscribe' && l.params.threadId === 'thread-bus-interrupt'), '打断后释放写锁');
  assert(!logs.some(l => l.exec), '未调用 codex exec');

  // 打断后同一线程锁已释放，立即再发可以正常完成
  writeFileSync(env.RELEASE_FILE, '1'); // 不影响短消息分支
  const again = await chat.sendMessage({ id: row.id, body: '短消息再问一次', workdir });
  assert.equal(again.reply, 'app-server 直聊最终回复');
});

test('同线程互斥（直聊→桥接）：直聊执行时桥接暂缓 claim 不计失败，直聊结束后桥接自动唤醒续投', async t => {
  const { home, workdir, fakeCli, env, readLog } = setupEnv(t);
  const db = openMw(join(home, 'bridge.sqlite'));
  const space = db.create({ name: '互斥项目集', root: workdir });
  const dispatcher = db.dispatcher({ id: space.id, name: '项目总调度', agent: 'Codex' }).sessions.find(s => s.kind === 'dispatcher');
  db.bindCli({ id: space.id, session: dispatcher.id, adapter: 'codex', cliSession: 'thread-shared-mutex', workdir });

  const codexBus = createCodexTurnBus({ env });
  const bridge = createBridge({ mw: db, env, codexBus, resolve: () => fakeCli, pollMs: 30 });
  t.after(async () => { await bridge.stop(); await codexBus.close(); db.close(); });
  const chat = makeChat(db, env, { codexBus, fakeCli, workdir });
  const row = db.upsertExternalSession({ agentType: 'codex', externalId: 'thread-shared-mutex', title: '共享线程会话', cwd: workdir });

  bridge.start();
  const directSending = chat.sendMessage({ id: row.id, body: '长任务：先整理共享线程上下文', workdir });
  await waitFor(() => codexBus.isThreadBusy('thread-shared-mutex'), '直聊已占用线程锁');

  db.message({ id: space.id, sender: null, recipient: dispatcher.id, body: '桥接该做的任务：汇总结果' });
  bridge.wake();
  await new Promise(r => setTimeout(r, 450));

  const statusDuringDirect = db.bridgeStatus(space.id).find(r => r.session === dispatcher.id);
  assert(!statusDuringDirect || (statusDuringDirect.running === 0 && statusDuringDirect.failed === 0), '直聊占用期间桥接不 claim 该消息');
  assert.equal(readLog().filter(l => l.method === 'turn/start' && l.params.threadId === 'thread-shared-mutex').length, 1, '同线程没有并发第二个 turn/start');

  writeFileSync(env.RELEASE_FILE, '1');
  const directDone = await directSending;
  assert.equal(directDone.reply, '慢任务最终完成回复');
  await waitFor(() => db.messages({ id: space.id, a: null, b: dispatcher.id }).some(m => m.sender === dispatcher.id), '直聊结束后桥接自动消费排队消息', 8000);
  await bridge.stop();

  const logs = readLog();
  const firstUnsub = logs.findIndex(l => l.method === 'thread/unsubscribe' && l.params.threadId === 'thread-shared-mutex');
  const bridgeTurnStart = logs.findIndex((l, i) => i > 0 && l.method === 'turn/start' && l.params.threadId === 'thread-shared-mutex' && l.input.includes('汇总结果'));
  assert(firstUnsub > 0 && bridgeTurnStart > firstUnsub, '桥接在直聊 thread/unsubscribe 释放写锁之后才发起 turn/start');
});

test('同线程互斥（桥接→直聊）：桥接执行时直聊立即 409 提示且不写入会话消息', async t => {
  const { home, workdir, fakeCli, env, readLog } = setupEnv(t);
  const db = openMw(join(home, 'bridge2.sqlite'));
  const space = db.create({ name: '互斥项目集2', root: workdir });
  const dispatcher = db.dispatcher({ id: space.id, name: '项目总调度', agent: 'Codex' }).sessions.find(s => s.kind === 'dispatcher');
  db.bindCli({ id: space.id, session: dispatcher.id, adapter: 'codex', cliSession: 'thread-bridge-busy', workdir });

  const codexBus = createCodexTurnBus({ env });
  const bridge = createBridge({ mw: db, env, codexBus, resolve: () => fakeCli, pollMs: 30 });
  t.after(async () => { await bridge.stop(); await codexBus.close(); db.close(); });
  const chat = makeChat(db, env, { codexBus, fakeCli, workdir });
  const row = db.upsertExternalSession({ agentType: 'codex', externalId: 'thread-bridge-busy', title: '总调度绑定线程', cwd: workdir });

  bridge.start();
  db.message({ id: space.id, sender: null, recipient: dispatcher.id, body: '桥接慢任务：检查项目配置' });
  bridge.wake();
  await waitFor(() => readLog().some(l => l.method === 'turn/start' && l.params.threadId === 'thread-bridge-busy'), '桥接已启动 turn/start');

  await assert.rejects(
    () => chat.sendMessage({ id: row.id, body: '直聊撞上桥接执行', workdir }),
    err => err.status === 409 && /CLI 桥接执行任务/.test(err.message),
  );
  assert.equal(db.agentSession({ id: row.id }).messages.length, 0, '被互斥拒绝的直聊不写入消息');
  assert.equal(readLog().filter(l => l.method === 'turn/start' && l.params.threadId === 'thread-bridge-busy').length, 1);

  writeFileSync(env.BRIDGE_RELEASE_FILE, '1');
  await waitFor(() => db.messages({ id: space.id, a: null, b: dispatcher.id }).some(m => m.sender === dispatcher.id), '桥接慢任务正常完成');
  await bridge.stop();
});

test('AGENTHUB_CODEX_TRANSPORT=exec 显式回退时仍走注入 runTurn，不调用 codexBus', async t => {
  const { workdir, env } = setupEnv(t);
  const db = openMw(join(workdir, 'exec.sqlite'));
  let busCalls = 0;
  const fakeBus = {
    isThreadBusy: () => null,
    busyError: () => null,
    runTurn: async () => { busCalls++; return { text: 'should not', cliSession: 'x' }; },
  };
  let runTurnCalls = 0;
  const chat = createAgentSessionChat({
    mw: db,
    env: { ...env, AGENTHUB_CODEX_TRANSPORT: 'exec' },
    codexBus: fakeBus,
    runTurn: async ({ cliSession }) => { runTurnCalls++; return { text: 'exec 回退回复', cliSession }; },
    resolve: () => '/bin/true',
    fallbackWorkdir: workdir,
  });
  t.after(() => db.close());
  const row = db.upsertExternalSession({ agentType: 'codex', externalId: 'thread-exec-fallback', title: 'exec 回退', cwd: workdir });
  const res = await chat.sendMessage({ id: row.id, body: '测试回退', workdir });
  assert.equal(res.reply, 'exec 回退回复');
  assert.equal(runTurnCalls, 1);
  assert.equal(busCalls, 0);
});
