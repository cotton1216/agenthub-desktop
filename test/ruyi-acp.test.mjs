import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import {
  createRuyiAcpBus,
  friendlyRuyiAcpError,
  isRuyiWriterHeldError,
  loadRuyiDesktopModelConfig,
  mapRuyiEffortValue,
  resolveRuyiModelValue,
} from '../src/ruyi-acp-bus.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const readLog = p => { try { return readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };

async function waitFor(fn, timeoutMs = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true;
    await sleep(30);
  }
  return Boolean(fn());
}

function writeFakeRuyiAcp(dir) {
  const scriptPath = join(dir, 'fake-ruyi-acp.cjs');
  const logPath = join(dir, 'fake-ruyi-log.jsonl');
  const statePath = join(dir, 'fake-ruyi-state.json');
  writeFileSync(statePath, JSON.stringify({ lockFailuresLeft: 0 }));
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const LOG = ${JSON.stringify(logPath)};
const STATE = ${JSON.stringify(statePath)};
const log = obj => fs.appendFileSync(LOG, JSON.stringify(obj) + '\\n');
const readState = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { lockFailuresLeft: 0 }; } };
const writeState = s => fs.writeFileSync(STATE, JSON.stringify(s));
log({ type: 'spawn', argv: process.argv.slice(2) });
let buf = '';
let seq = 0;
const activePrompts = new Map();
const opened = new Set();
const defaultConfig = () => ([
  { id: 'model', type: 'select', currentValue: '["aiServer","deepseek-v4-pro"]', options: [
    { group: 'aiServer', options: [
      { value: '["aiServer","deepseek-v4-pro"]', name: 'deepseek-v4-pro' },
      { value: '["aiServer","deepseek-flash"]', name: 'deepseek-flash' },
    ] },
  ] },
  { id: 'reasoning_effort', type: 'select', currentValue: 'high', options: [
    { value: 'low', name: '低' }, { value: 'high', name: '高' }, { value: 'max', name: '最高' },
  ] },
]);
const sessionCfg = new Map();
const cfgFor = sid => sessionCfg.get(sid) || defaultConfig();
const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
const chunk = (sid, mid, text) => send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', messageId: mid, content: { type: 'text', text } } } });

function handle(msg) {
  if (msg.id === 9001 && !msg.method) {
    log({ type: 'perm-response', result: msg.result });
    const active = [...activePrompts.entries()][0];
    if (active && msg.result?.outcome?.outcome === 'selected') {
      const [sid, reqId] = active;
      activePrompts.delete(sid);
      chunk(sid, 'm-perm', '权限放行回复');
      send({ id: reqId, result: { stopReason: 'end_turn' } });
    }
    return;
  }
  if (!msg.method) return;
  const p = msg.params || {};
  if (msg.method === 'session/cancel') {
    log({ type: 'cancel', sessionId: p.sessionId });
    const reqId = activePrompts.get(p.sessionId);
    if (reqId !== undefined) {
      activePrompts.delete(p.sessionId);
      send({ id: reqId, result: { stopReason: 'cancelled' } });
    }
    return;
  }
  if (msg.id === undefined) return;
  log({ type: 'rpc', method: msg.method, params: p });
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'fake-ruyi', version: '1.0.0' }, agentCapabilities: { sessionCapabilities: { close: {}, list: {}, resume: {} } }, authMethods: [] } });
    return;
  }
  if (msg.method === 'session/new') {
    const sid = 'session-new-' + (++seq);
    opened.add(sid);
    sessionCfg.set(sid, defaultConfig());
    send({ id: msg.id, result: { sessionId: sid, configOptions: defaultConfig() } });
    return;
  }
  if (msg.method === 'session/list') {
    send({ id: msg.id, result: { sessions: [...opened].map(id => ({ sessionId: id, cwd: ${JSON.stringify(dir)} })) } });
    return;
  }
  if (msg.method === 'session/resume') {
    const st = readState();
    if (st.lockFailuresLeft > 0) {
      st.lockFailuresLeft -= 1;
      writeState(st);
      send({ id: msg.id, error: { code: -32603, message: 'Internal error', data: { details: 'session "' + p.sessionId + '" is already owned by an active write handle' } } });
      return;
    }
    if (p.sessionId === 'session-missing') {
      send({ id: msg.id, error: { code: -32603, message: 'Internal error', data: { details: 'session not found: ' + p.sessionId } } });
      return;
    }
    if (p.sessionId === 'session-unresumable') {
      send({ id: msg.id, error: { code: -32602, message: 'Invalid params: session is not resumable: ' + p.sessionId } });
      return;
    }
    opened.add(p.sessionId);
    sessionCfg.set(p.sessionId, defaultConfig());
    send({ id: msg.id, result: { configOptions: cfgFor(p.sessionId) } });
    return;
  }
  if (msg.method === 'session/set_config_option') {
    const next = cfgFor(p.sessionId).map(c => c.id === p.configId ? { ...c, currentValue: p.value } : c);
    sessionCfg.set(p.sessionId, next);
    send({ id: msg.id, result: { configOptions: next } });
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = (p.prompt || []).map(c => c.text || '').join('');
    if (text.includes('PERM_RUYI')) {
      activePrompts.set(p.sessionId, msg.id);
      send({ id: 9001, method: 'session/request_permission', params: { sessionId: p.sessionId, toolCall: { title: '执行命令' }, options: [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }] } });
      return;
    }
    if (text.includes('慢回复')) {
      activePrompts.set(p.sessionId, msg.id);
      chunk(p.sessionId, 'm-slow', '前半段');
      return;
    }
    chunk(p.sessionId, 'm1', '如意分段回复：');
    chunk(p.sessionId, 'm1', '收到');
    send({ id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (msg.method === 'session/close') {
    opened.delete(p.sessionId);
    send({ id: msg.id, result: {} });
    return;
  }
  send({ id: msg.id, error: { code: -32601, message: 'unknown ' + msg.method } });
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', d => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    try { handle(JSON.parse(line)); } catch {}
  }
});
`;
  writeFileSync(scriptPath, script);
  return { scriptPath, logPath, statePath };
}

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-ruyi-acp-'));
  const ruyiHome = join(dir, 'ruyi-home');
  mkdirSync(join(ruyiHome, 'profiles'), { recursive: true });
  const { scriptPath, logPath, statePath } = writeFakeRuyiAcp(dir);
  const env = {
    AGENTHUB_RUYI_FORK_ENABLED: process.env.AGENTHUB_RUYI_FORK_ENABLED || '0',
    ...process.env,
    AGENTHUB_RUYI_HOME: ruyiHome,
    AGENTHUB_RUYI_DSH_ENTRY: scriptPath,
    AGENTHUB_RUYI_NODE_BIN: process.execPath,
  };
  const bus = createRuyiAcpBus({
    env,
    cacheDir: join(dir, 'cache'),
    lockRetryDelaysMs: [40, 60],
    readPersisted: () => null,
  });
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(async () => {
    bus.close();
    try { db.close(); } catch {}
    await sleep(50);
  });
  const seedSession = (externalId = 'session-ruyi-cold-1', title = '如意测试会话') => db.syncExternalSessionHistory({
    agentType: 'ruyi', externalId, title, cwd: dir,
    updatedAt: Date.now(), sourceMtime: Date.now(), sourceSize: 10, signature: 'test:' + externalId,
    messages: [{ role: 'user', body: '历史问题', at: Date.now() - 60000 }],
  });
  const makeChat = () => createAgentSessionChat({ mw: db, env, ruyiBus: bus, liveIntervalMs: 10 });
  return { dir, env, bus, db, logPath, statePath, seedSession, makeChat };
}

test('如意 ACP 参数映射：模型元组/斜杠/纯模型名解析与推理强度映射', () => {
  const configOptions = [{
    id: 'model', currentValue: '["aiServer","deepseek-v4-pro"]',
    options: [{ group: 'aiServer', options: [
      { value: '["aiServer","deepseek-v4-pro"]', name: 'deepseek-v4-pro' },
      { value: '["custom-ai-thchengtay","gpt-6"]', name: 'gpt-6' },
    ] }],
  }];
  assert.equal(resolveRuyiModelValue('deepseek-flash', configOptions), '["aiServer","deepseek-flash"]');
  assert.equal(resolveRuyiModelValue('gpt-6', configOptions), '["custom-ai-thchengtay","gpt-6"]');
  assert.equal(resolveRuyiModelValue('aiServer/deepseek-flash', configOptions), '["aiServer","deepseek-flash"]');
  assert.equal(resolveRuyiModelValue('["aiServer","gpt-6"]', configOptions), '["aiServer","gpt-6"]');

  const effortOpt = { id: 'reasoning_effort', options: [{ value: 'off' }, { value: 'low' }, { value: 'high' }, { value: 'max' }] };
  assert.equal(mapRuyiEffortValue('none', effortOpt), 'off');
  assert.equal(mapRuyiEffortValue('minimal', effortOpt), 'low');
  assert.equal(mapRuyiEffortValue('xhigh', effortOpt), 'max');
  assert.equal(mapRuyiEffortValue('medium', { id: 'reasoning_effort', options: [{ value: 'low' }, { value: 'high' }] }), 'high');
});

test('如意写锁错误识别：兼容 RPC message=Internal error 而 details 携带原因的真实结构', () => {
  const err = { message: 'Internal error', code: -32603, rpcError: { code: -32603, message: 'Internal error', data: { details: 'session "s-1" is already owned by an active write handle' } } };
  assert.equal(isRuyiWriterHeldError(err), true);
  const friendly = friendlyRuyiAcpError(err, 's-1');
  assert.equal(friendly.status, 409);
  assert.match(friendly.message, /如意AI/);
  assert.match(friendly.message, /关闭该会话的标签页/);
});

test('如意模型补丁提取：从桌面 profile 提取 llm-pi-ai 与默认模型，缺失或异常时安全降级', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ah-ruyi-patch-'));
  const ruyiHome = join(dir, '.xianxingtong');
  mkdirSync(join(ruyiHome, 'profiles', 'desktop'), { recursive: true });
  writeFileSync(join(ruyiHome, 'profiles', 'desktop', 'cordis.patch.yml'), '- id: llm-pi-ai\n');
  const fixture = [
    { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { aiServer: { baseURL: 'https://ai.example/v1', apiKeyEnv: 'AI_SERVER_API_KEY', models: [{ id: 'm1' }] } } } },
    { id: 'agent-default-model', config: { provider: 'aiServer', model: 'deepseek-v4-pro', reasoningEffort: 'high' } },
  ];
  const got = loadRuyiDesktopModelConfig({ ruyiHome, yamlParse: () => fixture });
  assert.equal(got.llmPiAiItem.config.providers.aiServer.apiKeyEnv, 'AI_SERVER_API_KEY');
  assert.deepEqual(got.defaultModel, { provider: 'aiServer', model: 'deepseek-v4-pro' });
  assert.deepEqual(loadRuyiDesktopModelConfig({ ruyiHome: join(dir, 'empty'), yamlParse: () => fixture }), { llmPiAiItem: null, defaultModel: null });
});

test('如意直聊端到端：sendMessage 走 session/resume + prompt + session/close，每轮释放写锁并落库回复', async t => {
  const { db, logPath, seedSession, makeChat } = setup(t);
  const seeded = seedSession('session-ruyi-e2e', '磁盘分析');
  const chat = makeChat();
  const r1 = await chat.sendMessage({ id: seeded.id, body: '第一条问题' });
  assert.equal(r1.reply, '如意分段回复：收到');
  assert.equal(r1.session.agent_type, 'ruyi');
  assert.ok(r1.messages.some(m => m.role === 'user' && m.body === '第一条问题'));
  assert.ok(r1.messages.some(m => m.role === 'assistant' && m.body === '如意分段回复：收到' && m.kind === 'chat'));

  const r2 = await chat.sendMessage({ id: seeded.id, body: 'PERM_RUYI' });
  assert.equal(r2.reply, '权限放行回复');

  const log = readLog(logPath);
  const resumes = log.filter(e => e.type === 'rpc' && e.method === 'session/resume');
  assert.equal(resumes.length, 2, '两轮各 resume 一次');
  assert.equal(resumes[0].params.sessionId, 'session-ruyi-e2e');
  assert.equal(resumes[0].params.cwd, r1.session.cwd);
  assert.deepEqual(resumes[0].params.mcpServers, []);
  const closes = log.filter(e => e.type === 'rpc' && e.method === 'session/close');
  assert.equal(closes.length, 2, '每轮结束都调用 session/close 释放写句柄');
  assert.ok(log.some(e => e.type === 'perm-response' && e.result.outcome.optionId === 'allow-once'), 'dsh allow-once 权限自动放行');
  assert.equal(chat.isBusy(seeded.id), false);
});

test('如意模型与推理强度切换：经 session/set_config_option 下发合法 value', async t => {
  const { db, logPath, seedSession, makeChat } = setup(t);
  const seeded = seedSession('session-ruyi-model');
  db.agentSessionSetModel({ id: seeded.id, model: 'deepseek-flash', effort: 'low' });
  const chat = makeChat();
  const r = await chat.sendMessage({ id: seeded.id, body: '换模型测试' });
  assert.equal(r.reply, '如意分段回复：收到');
  const log = readLog(logPath);
  const sets = log.filter(e => e.type === 'rpc' && e.method === 'session/set_config_option');
  assert.ok(sets.some(e => e.params.sessionId === 'session-ruyi-model' && e.params.configId === 'model' && e.params.value === '["aiServer","deepseek-flash"]'), '模型切换参数为 JSON 元组字符串');
  assert.ok(sets.some(e => e.params.sessionId === 'session-ruyi-model' && e.params.configId === 'reasoning_effort' && e.params.value === 'low'));
});

test('如意桌面写锁占用：瞬时写锁自动重试成功；持续占用返回 409 明确指引且不残留忙状态', async t => {
  const { db, logPath, statePath, seedSession, makeChat } = setup(t);
  const seeded = seedSession('session-ruyi-lock');
  writeFileSync(statePath, JSON.stringify({ lockFailuresLeft: 2 }));
  const chat = makeChat();
  const ok = await chat.sendMessage({ id: seeded.id, body: '写锁重试后成功' });
  assert.equal(ok.reply, '如意分段回复：收到');
  assert.equal(readLog(logPath).filter(e => e.method === 'session/resume').length, 3, '失败后重试 2 次共 3 次 resume');

  writeFileSync(statePath, JSON.stringify({ lockFailuresLeft: 99 }));
  await assert.rejects(() => chat.sendMessage({ id: seeded.id, body: '桌面占用时发送' }), err => {
    assert.equal(err.status, 409);
    assert.match(err.message, /关闭该会话的标签页/);
    return true;
  });
  const afterFailLog = readLog(logPath);
  assert.equal(afterFailLog.filter(e => e.method === 'session/prompt').length, 1, '持续占用时不会发出 prompt');
  assert.equal(chat.isBusy(seeded.id), false);
});

test('如意会话不存在与手动打断：404 友好提示；打断发送 session/cancel 并释放写锁', async t => {
  const { logPath, seedSession, makeChat } = setup(t);
  const missing = seedSession('session-missing');
  const chat = makeChat();
  await assert.rejects(() => chat.sendMessage({ id: missing.id, body: 'hi' }), err => {
    assert.equal(err.status, 404);
    assert.match(err.message, /如意会话/);
    return true;
  });

  const slow = seedSession('session-ruyi-slow');
  const p = chat.sendMessage({ id: slow.id, body: '慢回复' });
  const promptSeen = await waitFor(() => readLog(logPath).some(e => e.method === 'session/prompt' && e.params.sessionId === 'session-ruyi-slow'));
  assert.ok(promptSeen);
  const stop = chat.interrupt({ id: slow.id });
  assert.equal(stop.interrupted, true);
  await assert.rejects(() => p, err => {
    assert.equal(err.status, 499);
    return true;
  });
  await waitFor(() => readLog(logPath).some(e => e.method === 'session/close' && e.params.sessionId === 'session-ruyi-slow'));
  assert.ok(readLog(logPath).some(e => e.type === 'cancel' && e.sessionId === 'session-ruyi-slow'), '手动打断已发 session/cancel');
  assert.equal(chat.isBusy(slow.id), false);
});

test('如意原始文件已删除（session is not resumable）：友好 404 并自动清理孤儿会话与消息', async t => {
  const { db, seedSession, makeChat } = setup(t);
  const orphan = seedSession('session-unresumable', '已删除的测试会话');
  const chat = makeChat();
  await assert.rejects(() => chat.sendMessage({ id: orphan.id, body: '上海天气' }), err => {
    assert.equal(err.status, 404);
    assert.match(err.message, /原始文件已不存在/);
    assert.doesNotMatch(err.message, /Invalid params/);
    return true;
  });
  assert.equal(db.agentSessions({ agentType: 'ruyi' }).sessions.some(s => s.id === orphan.id), false, '孤儿会话已从列表移除');
  assert.throws(() => db.agentSession({ id: orphan.id }), /不存在|已清空/);
});

test('未支持直接对话的 WorkBuddy 类型报错文案更新且通道可关闭', async t => {
  const { db, seedSession, env } = setup(t);
  seedSession('session-ruyi-wb-gate');
  db.syncExternalSessionHistory({
    agentType: 'workbuddy', externalId: 'wb-1', title: 'WB', cwd: db.agentSessions().sessions[0]?.cwd || '/tmp',
    updatedAt: Date.now(), sourceMtime: Date.now(), sourceSize: 1, signature: 'wb:1',
    messages: [{ role: 'user', body: '旧消息', at: Date.now() }],
  });
  const wb = db.agentSessions().sessions.find(s => s.agent_type === 'workbuddy');
  const chat = createAgentSessionChat({ mw: db, env: { ...env, AGENTHUB_RUYI_TRANSPORT: 'off' } });
  await assert.rejects(() => chat.sendMessage({ id: wb.id, body: 'hi' }), err => {
    assert.equal(err.status, 400);
    assert.match(err.message, /当前支持 Codex、豆包与如意/);
    return true;
  });
  const ruyi = db.agentSessions().sessions.find(s => s.external_id === 'session-ruyi-wb-gate');
  await assert.rejects(() => chat.sendMessage({ id: ruyi.id, body: 'hi' }), err => {
    assert.equal(err.status, 503);
    assert.match(err.message, /如意 ACP 通道未启用/);
    return true;
  });
});
