import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createDoubaoAcpBus } from '../src/doubao-acp-bus.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createTurnStreamState, ingestTurnLine, streamStateSnapshot } from '../src/cli-stream-events.mjs';
import { Fault } from '../src/store.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function writeFakeAcpServer(dir) {
  const scriptPath = join(dir, 'fake-doubao-acp.cjs');
  const logPath = join(dir, 'fake-acp-log.jsonl');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const LOG = process.env.FAKE_ACP_LOG || ${JSON.stringify(logPath)};
const log = obj => fs.appendFileSync(LOG, JSON.stringify(obj) + '\\n');
log({ type: 'spawn', argv: process.argv.slice(2) });
let seq = 0;
let buf = '';
const sessions = new Map([
  ['conversation-conv-123', { cwd: process.env.FAKE_ACP_CWD || ${JSON.stringify(dir)}, title: '豆包会话一' }],
  ['uuid-native-1', { cwd: process.env.FAKE_ACP_CWD || ${JSON.stringify(dir)}, title: '原生ACP会话' }],
]);
let activePrompts = new Map();
let pendingPerm = null;

const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
const chunk = (sessionId, messageId, text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } } });

function handle(msg) {
  // 服务端反向请求（session/request_permission）的响应
  if (msg.id === 9001 && !msg.method) {
    log({ type: 'perm-response', result: msg.result });
    if (pendingPerm && pendingPerm.slow) return;
    if (pendingPerm && msg.result?.outcome?.outcome === 'selected') {
      const { id, sessionId } = pendingPerm;
      pendingPerm = null;
      chunk(sessionId, 'm-perm', '权限放行后的回复');
      activePrompts.delete(sessionId);
      send({ id, result: { stopReason: 'end_turn' } });
    }
    return;
  }
  if (!msg.method) return;
  const p = msg.params || {};
  if (msg.method === 'session/cancel') {
    log({ type: 'cancel', sessionId: p.sessionId });
    const active = activePrompts.get(p.sessionId);
    if (active) {
      activePrompts.delete(p.sessionId);
      if (pendingPerm && pendingPerm.id === active.id) pendingPerm = null;
      send({ id: active.id, result: { stopReason: 'cancelled' } });
    }
    return;
  }
  if (msg.id === undefined) return;
  log({ type: 'rpc', method: msg.method, params: p });
  if (msg.method === 'initialize') {
    if (!p.clientInfo || !p.clientInfo.name) { send({ id: msg.id, error: { code: -32602, message: 'Product name is required' } }); return; }
    send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-doubao', version: '1.0.0' }, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }, authMethods: [] } });
    return;
  }
  if (msg.method === 'session/list') {
    send({ id: msg.id, result: { sessions: [...sessions.entries()].map(([sessionId, v]) => ({ sessionId, cwd: v.cwd, title: v.title })) } });
    return;
  }
  if (msg.method === 'session/new') {
    const id = 'acp-sess-' + (++seq);
    sessions.set(id, { cwd: p.cwd, title: '新会话' + seq });
    send({ id: msg.id, result: { sessionId: id, modes: { currentModeId: 'bypass_permissions', availableModes: [{ id: 'default' }, { id: 'auto' }, { id: 'bypass_permissions' }] } } });
    return;
  }
  if (msg.method === 'session/load') {
    if (!p.cwd || !p.cwd.startsWith('/') || !Array.isArray(p.mcpServers)) {
      send({ id: msg.id, error: { code: -32602, message: 'invalid params' } }); return;
    }
    if (p.sessionId === 'missing-session' || p.sessionId.includes('cloud-only')) { send({ id: msg.id, error: { code: -32002, message: 'Resource not found', data: { sessionId: p.sessionId } } }); return; }
    if (!sessions.has(p.sessionId)) sessions.set(p.sessionId, { cwd: p.cwd, title: '续接会话' });
    // 模拟真实豆包：返回响应之前先重放历史
    chunk(p.sessionId, 'replay-1', 'REPLAY_OLD_1');
    chunk(p.sessionId, 'replay-2', 'REPLAY_OLD_2');
    send({ id: msg.id, result: { modes: { currentModeId: 'auto', availableModes: [{ id: 'default' }, { id: 'auto' }, { id: 'bypass_permissions' }] } } });
    return;
  }
  if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/prompt') {
    const sid = p.sessionId;
    const text = (p.prompt && p.prompt[0] && p.prompt[0].text) || '';
    if (text.includes('BUSY')) {
      send({ id: msg.id, error: { code: -32901, message: 'session_busy', data: { reason: 'session_busy' } } });
      return;
    }
    activePrompts.set(sid, { id: msg.id, text });
    send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_thought_chunk', messageId: 'th-' + msg.id, content: { type: 'text', text: '内部思考不应混入正文' } } } });
    if (text.includes('PERM_LONG')) {
      pendingPerm = { id: msg.id, sessionId: sid, slow: true };
      send({ id: 9001, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 'tc-p', title: '执行长审批命令' }, options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }] } });
      return;
    }
    if (text.includes('PERM_TEST')) {
      pendingPerm = { id: msg.id, sessionId: sid };
      send({ id: 9001, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 'tc-p', title: '执行测试命令' }, options: [{ optionId: 'reject_once', name: 'Reject', kind: 'reject_once' }, { optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }] } });
      return;
    }
    if (text.includes('CRASH')) {
      chunk(sid, 'm-crash', '崩溃前部分输出');
      setTimeout(() => process.exit(9), 20);
      return;
    }
    if (text.includes('LONG')) {
      send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-long', title: '运行长任务', kind: 'execute', rawInput: { command: 'sleep 60' }, status: 'in_progress' } } });
      chunk(sid, 'm-long', '前半段部分输出');
      return;
    }
    send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: '读取 README.md', kind: 'read', rawInput: { path: 'README.md' }, status: 'in_progress' } } });
    send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', rawOutput: 'ok' } } });
    chunk(sid, 'm-reply', 'ACP分段回复：');
    chunk(sid, 'm-reply', '完成');
    activePrompts.delete(sid);
    send({ id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ id: msg.id, error: { code: -32601, message: 'unknown method' } });
}
process.stdin.on('data', c => {
  buf += c.toString('utf8');
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
process.stdin.resume();
`;
  writeFileSync(scriptPath, script, { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  return { scriptPath, logPath };
}

function readLog(logPath) {
  try {
    return readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  } catch { return []; }
}

async function waitFor(cond, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cond()) return true;
    await sleep(20);
  }
  return false;
}

function setupBus(t, extraOpts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'doubao-acp-'));
  const { scriptPath, logPath } = writeFakeAcpServer(dir);
  const workdir = join(dir, 'project');
  writeFileSync(join(dir, 'README.md'), 'placeholder');
  const env = { ...process.env, FAKE_ACP_LOG: logPath, FAKE_ACP_CWD: workdir };
  const bus = createDoubaoAcpBus({ env, cancelGraceMs: 1500, ...extraOpts });
  t.after(() => bus.close());
  return { dir, workdir, scriptPath, logPath, bus };
}

test('豆包 ACP 总线：session/new 新建后同进程复用，流式归一化为正文与工具步骤', async t => {
  const { bus, scriptPath, workdir, logPath } = setupBus(t);
  const lines = [];
  const state = createTurnStreamState();
  const r1 = await bus.runTurn({
    bin: scriptPath, cliSession: 'auto', workdir, prompt: '你好', permissionMode: 'always_allow',
    onEvent: line => { lines.push(line); ingestTurnLine(state, 'doubao-acp', line); },
  });
  assert.ok(r1.cliSession.startsWith('acp-sess-'));
  assert.equal(r1.text, 'ACP分段回复：完成');
  const snap = streamStateSnapshot(state);
  assert.equal(snap.currentText, 'ACP分段回复：完成', '思考块与工具输出不混入当前回复正文');
  assert.ok(state.steps.some(s => s.key === 'tool:tc-1' && s.status === 'done'));

  // 同一进程内已打开的新会话再次续聊，不重复 session/load，也不重启进程
  const r2 = await bus.runTurn({ bin: scriptPath, cliSession: r1.cliSession, workdir, prompt: '再来一轮', permissionMode: 'always_allow' });
  assert.equal(r2.text, 'ACP分段回复：完成');
  assert.equal(r2.cliSession, r1.cliSession);
  const log = readLog(logPath);
  assert.equal(log.filter(e => e.type === 'spawn').length, 1, '多轮对话复用同一个常驻 ACP 进程');
  assert.equal(log.filter(e => e.type === 'rpc' && e.method === 'session/load').length, 0, 'session/new 创建的会话已在本进程打开，无需重复 load');
  assert.equal(log.filter(e => e.type === 'rpc' && e.method === 'session/new').length, 1);
});

test('豆包 ACP 总线：external_id(conversationId) 经 session/list 映射并加载，忽略历史重放且自动对齐权限模式', async t => {
  const { bus, scriptPath, workdir, logPath } = setupBus(t);
  const lines = [];
  const r = await bus.runTurn({
    bin: scriptPath, cliSession: 'conv-123', workdir, prompt: '续接老会话', permissionMode: 'always_allow',
    onEvent: l => lines.push(l),
  });
  assert.equal(r.cliSession, 'conversation-conv-123');
  assert.equal(r.text, 'ACP分段回复：完成', '回复不包含 session/load 重放的旧历史');
  assert.ok(!lines.some(l => l.includes('REPLAY_OLD')), 'onEvent 不转发 load 阶段的历史重放');
  const log = readLog(logPath);
  const load = log.find(e => e.type === 'rpc' && e.method === 'session/load');
  assert.equal(load.params.sessionId, 'conversation-conv-123');
  assert.equal(load.params.cwd, workdir);
  assert.deepEqual(load.params.mcpServers, []);
  assert.ok(log.some(e => e.type === 'rpc' && e.method === 'session/set_mode' && e.params.modeId === 'bypass_permissions' && e.params.sessionId === 'conversation-conv-123'), 'always_allow 映射为 bypass_permissions 并对齐到会话');
});

test('豆包 ACP 总线：权限请求自动选择 allow 选项，会话忙映射为 409，不存在映射为 404', async t => {
  const { bus, scriptPath, workdir, logPath } = setupBus(t);
  const r = await bus.runTurn({ bin: scriptPath, cliSession: 'auto', workdir, prompt: 'PERM_TEST' });
  assert.equal(r.text, '权限放行后的回复');
  await waitFor(() => readLog(logPath).some(e => e.type === 'perm-response'));
  const perm = readLog(logPath).find(e => e.type === 'perm-response');
  assert.deepEqual(perm.result, { outcome: { outcome: 'selected', optionId: 'allow_once' } });

  await assert.rejects(() => bus.runTurn({ bin: scriptPath, cliSession: 'auto', workdir, prompt: 'BUSY' }), err => {
    assert.equal(err.status, 409);
    assert.match(err.message, /正忙/);
    return true;
  });
  await assert.rejects(() => bus.runTurn({ bin: scriptPath, cliSession: 'missing-session', workdir, prompt: 'hi' }), err => {
    assert.equal(err.status, 404);
    return true;
  });
});

test('豆包 ACP 总线：手动打断发送 session/cancel 并保留部分输出，进程存活可继续下轮；取消挂起权限防卡死', async t => {
  const { bus, scriptPath, workdir, logPath } = setupBus(t);
  const r0 = await bus.runTurn({ bin: scriptPath, cliSession: 'auto', workdir, prompt: 'warmup' });
  const sid = r0.cliSession;
  const lines = [];
  const ctrl = new AbortController();
  const pending = bus.runTurn({
    bin: scriptPath, cliSession: sid, workdir, prompt: 'LONG', signal: ctrl.signal,
    onEvent: l => lines.push(l),
  }).catch(e => e);
  await waitFor(() => lines.some(l => l.includes('前半段部分输出')));
  ctrl.abort('用户手动打断');
  const err = await pending;
  assert.equal(err.status, 499);
  assert.ok(lines.some(l => l.includes('前半段部分输出')));
  assert.ok(readLog(logPath).some(e => e.type === 'cancel' && e.sessionId === sid), '打断通过 ACP session/cancel 通知下发');

  // 进程未因正常打断而重启，下一轮可立即继续
  const next = await bus.runTurn({ bin: scriptPath, cliSession: sid, workdir, prompt: '打断后继续' });
  assert.equal(next.text, 'ACP分段回复：完成');
  assert.equal(readLog(logPath).filter(e => e.type === 'spawn').length, 1);

  // 卡在权限审批时打断：客户端立即回复 cancelled outcome，不会等到 5 秒强杀
  const ctrl2 = new AbortController();
  const p2 = bus.runTurn({ bin: scriptPath, cliSession: sid, workdir, prompt: 'PERM_LONG', signal: ctrl2.signal }).catch(e => e);
  await sleep(150);
  ctrl2.abort('取消审批');
  const err2 = await p2;
  assert.equal(err2.status, 499);
  assert.ok(readLog(logPath).some(e => e.type === 'cancel' && e.sessionId === sid));
});

test('豆包 ACP 总线：进程中途崩溃下一轮自动拉起新进程并重新加载会话', async t => {
  const { bus, scriptPath, workdir, logPath } = setupBus(t);
  await assert.rejects(() => bus.runTurn({ bin: scriptPath, cliSession: 'conv-123', workdir, prompt: 'CRASH' }), err => {
    assert.equal(err.status, 502);
    return true;
  });
  const r = await bus.runTurn({ bin: scriptPath, cliSession: 'conv-123', workdir, prompt: '崩溃后恢复' });
  assert.equal(r.text, 'ACP分段回复：完成');
  assert.equal(readLog(logPath).filter(e => e.type === 'spawn').length, 2, '崩溃后自动拉起新进程');
});

test('createAgentSessionChat 集成：默认走豆包 ACP 通道并支持打断保留部分输出，env=cli 可回退旧 runTurn', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-doubao-acp-chat-'));
  const workdir = join(dir, 'project');
  mkdirSync(workdir, { recursive: true });
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(() => db.close());
  const { scriptPath, logPath } = writeFakeAcpServer(dir);
  const env = { ...process.env, AGENTHUB_DOUBAO_CLI: scriptPath, FAKE_ACP_LOG: logPath, FAKE_ACP_CWD: workdir };
  const doubaoBus = createDoubaoAcpBus({ env });
  t.after(() => doubaoBus.close());

  let legacyCalls = 0;
  const chat = createAgentSessionChat({
    mw: db, env, doubaoBus,
    runTurn: async () => { legacyCalls += 1; return { text: '旧通道回复' }; },
    fallbackWorkdir: () => workdir,
    liveIntervalMs: 20,
  });
  const row = db.upsertExternalSession({ agentType: 'doubao', externalId: 'conv-123', title: '豆包会话一', cwd: workdir });
  // 补齐 session.cwd 使 workdir 校验一致
  db.upsertExternalSession({ agentType: 'doubao', externalId: 'conv-123', title: '豆包会话一', cwd: workdir, updatedAt: Date.now() });

  const sent = await chat.sendMessage({ id: row.id, body: 'PERM_TEST' });
  assert.equal(sent.reply, '权限放行后的回复');
  assert.equal(legacyCalls, 0, '注入 doubaoBus 后默认不再走每轮 spawn 的旧 runCliTurn');
  const progressMsgs = sent.messages.filter(m => m.kind === 'progress' || m.meta?.steps !== undefined);
  assert.ok(sent.messages.some(m => m.role === 'assistant' && m.body.includes('权限放行后的回复')));

  // 打断集成：进度卡写入 interrupted 并保留部分输出
  let caught = null;
  const turnPromise = chat.sendMessage({ id: row.id, body: 'LONG' }).catch(e => { caught = e; });
  await waitFor(() => {
    const detail = db.agentSession({ id: row.id });
    return detail.messages.some(m => m.kind === 'progress' && m.meta?.status === 'running' && m.body.includes('前半段部分输出'));
  }, 3000);
  chat.interrupt({ id: row.id });
  await turnPromise;
  assert.equal(caught?.status, 499);
  const after = db.agentSession({ id: row.id });
  const interrupted = after.messages.find(m => m.meta?.status === 'interrupted');
  assert.ok(interrupted && interrupted.body.includes('前半段部分输出') && interrupted.body.includes('已被手动打断'), '打断后进度卡保留部分输出并标记 interrupted');
  void progressMsgs;

  // 显式设置 AGENTHUB_DOUBAO_TRANSPORT=cli 回退旧通道
  const legacyBus = { runTurn: async () => { throw new Error('不应调用 ACP'); }, isSessionBusy: () => false };
  const chatLegacy = createAgentSessionChat({
    mw: db, env: { ...env, AGENTHUB_DOUBAO_TRANSPORT: 'cli' }, doubaoBus: legacyBus,
    runTurn: async () => { legacyCalls += 1; return { text: '回退旧通道回复' }; },
    fallbackWorkdir: () => workdir,
  });
  const legacyRow = db.upsertExternalSession({ agentType: 'doubao', externalId: 'conv-legacy-1', title: '旧通道会话', cwd: workdir });
  const legacyRes = await chatLegacy.sendMessage({ id: legacyRow.id, body: '测试回退' });
  assert.equal(legacyRes.reply, '回退旧通道回复');
  assert.equal(legacyCalls, 1);
});

test('豆包云端/跨设备会话不在本机 ACP 索引时自动回退 runCliTurn，进度卡标注切换且负缓存避免重复探测', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-doubao-fallback-'));
  const workdir = join(dir, 'project');
  mkdirSync(workdir, { recursive: true });
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(() => db.close());
  const { scriptPath, logPath } = writeFakeAcpServer(dir);
  const env = { ...process.env, AGENTHUB_DOUBAO_CLI: scriptPath, FAKE_ACP_LOG: logPath, FAKE_ACP_CWD: workdir };
  const doubaoBus = createDoubaoAcpBus({ env });
  t.after(() => doubaoBus.close());

  const legacyCalls = [];
  const chat = createAgentSessionChat({
    mw: db, env, doubaoBus,
    runTurn: async args => {
      legacyCalls.push(args);
      assert.equal(args.outputFormat, 'stream-json');
      args.onEvent?.(JSON.stringify({ type: 'assistant', message: { id: 'm-fb', content: [{ type: 'text', text: '云端CLI实时片段' }] } }));
      return { text: '云端CLI回退成功回复', cliSession: args.cliSession };
    },
    fallbackWorkdir: () => workdir,
    liveIntervalMs: 20,
  });
  const row = db.upsertExternalSession({ agentType: 'doubao', externalId: 'cloud-only-999', title: '跨设备云端豆包会话', cwd: workdir, updatedAt: Date.now() });

  const r1 = await chat.sendMessage({ id: row.id, body: '给云端会话发第一条' });
  assert.equal(r1.reply, '云端CLI回退成功回复');
  const r2 = await chat.sendMessage({ id: row.id, body: '给云端会话发第二条' });
  assert.equal(r2.reply, '云端CLI回退成功回复');
  assert.equal(legacyCalls.length, 2, '两轮都走了回退 runTurn');
  assert.ok(legacyCalls.every(c => c.cliSession === 'cloud-only-999'));

  const log = readLog(logPath).filter(e => e.type === 'rpc');
  assert.equal(log.filter(e => e.method === 'session/load' && e.params.sessionId === 'cloud-only-999').length, 1, '负缓存使命中过 404 的云端会话后续不再重复 session/load 探测');
  assert.ok(r2.messages.some(m => m.role === 'assistant' && m.meta?.steps?.some(st => String(st.title || '').includes('自动改用 CLI'))), '消息步骤里保留自动切换通道的说明');

  // 非 404（如会话忙 409）绝不自动回退重发，避免重复执行
  const busyBus = { runTurn: async () => { throw new Fault(409, '豆包会话正忙'); }, isSessionBusy: () => false };
  let busyLegacy = 0;
  const chatBusy = createAgentSessionChat({
    mw: db, env, doubaoBus: busyBus,
    runTurn: async () => { busyLegacy += 1; return { text: '不应执行' }; },
    fallbackWorkdir: () => workdir,
  });
  const busyRow = db.upsertExternalSession({ agentType: 'doubao', externalId: 'busy-session-1', title: '忙碌会话', cwd: workdir });
  await assert.rejects(() => chatBusy.sendMessage({ id: busyRow.id, body: 'hi' }), err => err.status === 409);
  assert.equal(busyLegacy, 0, '409 会话忙不触发回退重发');
});
