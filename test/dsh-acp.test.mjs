import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createDshAcpBus } from '../src/dsh-acp-bus.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * 模拟 `dsh --profile acp`：JSON-RPC over stdio，覆盖 resume/prompt/close、
 * 反向权限请求（dsh 真实 optionId 为 allow-once 连字符）、cancel 与各类错误。
 */
function writeFakeDshServer(dir) {
  const scriptPath = join(dir, 'fake-dsh-acp.cjs');
  const logPath = join(dir, 'fake-dsh-log.jsonl');
  const script = `#!/usr/bin/env node
const fs = require('node:fs');
const LOG = process.env.FAKE_DSH_LOG || ${JSON.stringify(logPath)};
const EXPECTED_CWD = process.env.FAKE_DSH_CWD || ${JSON.stringify(dir)};
const log = obj => fs.appendFileSync(LOG, JSON.stringify(obj) + '\\n');
log({ type: 'spawn', argv: process.argv.slice(2) });
let buf = '';
let seq = 0;
const activePrompts = new Map();
let pendingPerm = null;

const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
const chunk = (sessionId, messageId, text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } } });

function handle(msg) {
  // 服务端反向请求 session/request_permission 的响应（无 method）
  if (msg.id === 9001 && !msg.method) {
    log({ type: 'perm-response', result: msg.result });
    if (pendingPerm) {
      const { id, sessionId } = pendingPerm;
      pendingPerm = null;
      if (msg.result?.outcome?.outcome === 'selected') {
        chunk(sessionId, 'm-perm', '权限放行后的回复');
        activePrompts.delete(sessionId);
        send({ id, result: { stopReason: 'end_turn' } });
      } else {
        send({ id, error: { code: -32000, message: 'permission rejected' } });
      }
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
      if (pendingPerm && pendingPerm.sessionId === p.sessionId) pendingPerm = null;
      send({ id: active.id, result: { stopReason: 'cancelled' } });
    }
    return;
  }
  if (msg.id === undefined) return;
  log({ type: 'rpc', method: msg.method, params: p });

  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'deepseek-harness-acp', version: '0.0.1' }, agentCapabilities: {}, authMethods: [] } });
    return;
  }
  if (msg.method === 'session/resume') {
    if (p.sessionId === 'already-active') { send({ id: msg.id, error: { code: -32602, message: 'session is already active: ' + p.sessionId } }); return; }
    if (p.sessionId === 'missing-session') { send({ id: msg.id, error: { code: -32602, message: 'session is not resumable: ' + p.sessionId } }); return; }
    if (!p.cwd || p.cwd !== EXPECTED_CWD) { send({ id: msg.id, error: { code: -32602, message: 'session cwd does not match: ' + String(p.cwd) + ' vs ' + EXPECTED_CWD } }); return; }
    send({ id: msg.id, result: { configOptions: [] } });
    return;
  }
  if (msg.method === 'session/new') {
    const id = 'session-new-' + (++seq);
    send({ id: msg.id, result: { sessionId: id, configOptions: [] } });
    return;
  }
  if (msg.method === 'session/close') {
    log({ type: 'close', sessionId: p.sessionId });
    send({ id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/prompt') {
    const sid = p.sessionId;
    const text = (p.prompt && p.prompt[0] && p.prompt[0].text) || '';
    if (text.includes('PROMPT_401')) {
      send({ id: msg.id, error: { code: -32603, message: '401: {"code":"INVALID_API_KEY","message":"Invalid API key"}' } });
      return;
    }
    if (text.includes('PERM_TEST')) {
      pendingPerm = { id: msg.id, sessionId: sid };
      send({ id: 9001, method: 'session/request_permission', params: {
        sessionId: sid,
        toolCall: { toolCallId: 'tc-perm', title: '执行命令' },
        options: [
          { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
        ],
      } });
      return;
    }
    if (text.includes('LONG')) {
      activePrompts.set(sid, { id: msg.id });
      chunk(sid, 'm-long', '前半段输出');
      return;
    }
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
    if (line.trim()) { try { handle(JSON.parse(line)); } catch (e) { log({ type: 'bad-json', error: String(e) }); } }
  }
});
process.stdin.resume();
`;
  writeFileSync(scriptPath, script, { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  return { scriptPath, logPath };
}

function writeExitScript(dir) {
  const scriptPath = join(dir, 'fake-dsh-exit.cjs');
  writeFileSync(scriptPath, '#!/usr/bin/env node\nprocess.stderr.write("dsh: boom startup\\n"); process.exit(1);\n', { mode: 0o755 });
  chmodSync(scriptPath, 0o755);
  return scriptPath;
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

function setupBus(t, extraEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-'));
  const workdir = join(dir, 'project');
  mkdirSync(workdir, { recursive: true });
  const realWorkdir = realpathSync(workdir);
  const { scriptPath, logPath } = writeFakeDshServer(dir);
  const dshHome = join(dir, 'dsh-home');
  mkdirSync(dshHome, { recursive: true });
  const env = { ...process.env, AGENTHUB_DSH_HOME: dshHome, AGENTHUB_DSH_CLI: scriptPath, FAKE_DSH_LOG: logPath, FAKE_DSH_CWD: realWorkdir, ...extraEnv };
  const patchDir = join(dir, 'patch');
  const bus = createDshAcpBus({ env, patchDir, cancelGraceMs: 1200 });
  t.after(() => { try { bus.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  return { dir, workdir, realWorkdir, scriptPath, logPath, bus, env, patchDir };
}

test('dsh ACP 总线：resume 既有会话 → 流式聚合 → prompt 后 session/close，同进程复用', async t => {
  const { bus, scriptPath, realWorkdir, logPath } = setupBus(t);
  const r1 = await bus.runTurn({ bin: scriptPath, cliSession: 'session-real-1', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: '你好' });
  assert.equal(r1.cliSession, 'session-real-1');
  assert.equal(r1.text, 'ACP分段回复：完成');

  const log = readLog(logPath);
  const resume = log.find(e => e.type === 'rpc' && e.method === 'session/resume');
  assert.deepEqual(resume.params, { sessionId: 'session-real-1', cwd: realWorkdir, mcpServers: [] });
  assert.equal(log.filter(e => e.type === 'rpc' && e.method === 'session/prompt').length, 1);
  assert.equal(log.filter(e => e.type === 'close' && e.sessionId === 'session-real-1').length, 1, '每轮结束 best-effort close 释放会话');

  const r2 = await bus.runTurn({ bin: scriptPath, cliSession: 'session-real-1', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: '再来一轮' });
  assert.equal(r2.text, 'ACP分段回复：完成');
  const log2 = readLog(logPath);
  assert.equal(log2.filter(e => e.type === 'spawn').length, 1, '常驻进程复用');
  assert.equal(log2.filter(e => e.type === 'rpc' && e.method === 'session/resume').length, 2, 'close 后下一轮重新 resume');
  assert.equal(log2.filter(e => e.type === 'close').length, 2);
});

test('dsh ACP 总线：session/new 新会话也能跑通并 close', async t => {
  const { bus, scriptPath, realWorkdir, logPath } = setupBus(t);
  const r = await bus.runTurn({ bin: scriptPath, cliSession: 'auto', workdir: realWorkdir, prompt: '新建' });
  assert.match(r.cliSession, /^session-new-/);
  assert.equal(r.text, 'ACP分段回复：完成');
  const log = readLog(logPath);
  assert.equal(log.filter(e => e.type === 'rpc' && e.method === 'session/new').length, 1);
  assert.ok(log.some(e => e.type === 'close' && e.sessionId === r.cliSession));
});

test('dsh ACP 总线：权限请求自动选择 allow-once（连字符 optionId）', async t => {
  const { bus, scriptPath, realWorkdir, logPath } = setupBus(t);
  const r = await bus.runTurn({ bin: scriptPath, cliSession: 'session-perm', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: 'PERM_TEST' });
  assert.equal(r.text, '权限放行后的回复');
  await waitFor(() => readLog(logPath).some(e => e.type === 'perm-response'));
  const perm = readLog(logPath).find(e => e.type === 'perm-response');
  assert.deepEqual(perm.result, { outcome: { outcome: 'selected', optionId: 'allow-once' } });
});

test('dsh ACP 总线：resume/prompt 错误归一化为 409/404/401', async t => {
  const { bus, scriptPath, realWorkdir } = setupBus(t);
  await assert.rejects(
    () => bus.runTurn({ bin: scriptPath, cliSession: 'already-active', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: 'x' }),
    err => err.status === 409 && /占用/.test(err.message),
  );
  await assert.rejects(
    () => bus.runTurn({ bin: scriptPath, cliSession: 'missing-session', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: 'x' }),
    err => err.status === 404 && /不存在/.test(err.message),
  );
  await assert.rejects(
    () => bus.runTurn({ bin: scriptPath, cliSession: 'session-cwd', sessionCwd: '/tmp/definitely-different-cwd-xyz', workdir: realWorkdir, prompt: 'x' }),
    err => err.status === 409 && /工作目录/.test(err.message),
  );
  await assert.rejects(
    () => bus.runTurn({ bin: scriptPath, cliSession: 'session-401', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: 'PROMPT_401' }),
    err => err.status === 401 && /重新登录/.test(err.message),
  );
});

test('dsh ACP 总线：同会话并发第二发立即 409；手动打断下发 session/cancel', async t => {
  const { bus, scriptPath, realWorkdir, logPath } = setupBus(t);
  const lines = [];
  const ctrl = new AbortController();
  const first = bus.runTurn({
    bin: scriptPath, cliSession: 'session-long', sessionCwd: realWorkdir, workdir: realWorkdir,
    prompt: 'LONG', signal: ctrl.signal, onEvent: l => lines.push(l),
  }).catch(e => e);
  await waitFor(() => lines.some(l => l.includes('前半段输出')));

  await assert.rejects(
    () => bus.runTurn({ bin: scriptPath, cliSession: 'session-long', sessionCwd: realWorkdir, workdir: realWorkdir, prompt: '并发' }),
    err => err.status === 409,
  );

  ctrl.abort('用户打断');
  const err = await first;
  assert.equal(err.status, 499);
  assert.ok(readLog(logPath).some(e => e.type === 'cancel' && e.sessionId === 'session-long'));
});

test('dsh ACP 总线：进程启动即退出报 502 且标记可回退 headless', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-acp-exit-'));
  const exitScript = writeExitScript(dir);
  const dshHome = join(dir, 'dsh-home');
  mkdirSync(dshHome, { recursive: true });
  const env = { ...process.env, AGENTHUB_DSH_HOME: dshHome };
  const bus = createDshAcpBus({ env, patchDir: join(dir, 'patch'), cancelGraceMs: 500 });
  t.after(() => { try { bus.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  await assert.rejects(
    () => bus.runTurn({ bin: exitScript, cliSession: 'session-x', workdir: dir, prompt: 'hi' }),
    err => err.status === 502 && err.dshFallbackSafe === true,
  );
});

test('createAgentSessionChat 集成：ruyi 会话走 dshBus，cwd 强制取 session.cwd', async t => {
  const { dir, workdir, realWorkdir, scriptPath, logPath, bus, env, patchDir } = setupBus(t);
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(() => db.close());
  const chat = createAgentSessionChat({
    mw: db, env, dshBus: bus, dshPatchDir: patchDir,
    fallbackWorkdir: () => workdir, liveIntervalMs: 20,
  });
  const row = db.upsertExternalSession({ agentType: 'ruyi', externalId: 'session-real-1', title: '如意会话', cwd: realWorkdir, updatedAt: Date.now() });
  // 故意传另一个 workdir，验证 ruyi 优先使用 session.cwd（resume 强校验）
  const other = join(dir, 'other-cwd');
  mkdirSync(other, { recursive: true });
  const sent = await chat.sendMessage({ id: row.id, body: '你好', workdir: other });
  assert.equal(sent.reply, 'ACP分段回复：完成');
  const resume = readLog(logPath).find(e => e.type === 'rpc' && e.method === 'session/resume');
  assert.equal(resume.params.cwd, realWorkdir, 'resume cwd 必须是会话持久化目录而非前端传入目录');
  assert.ok(readLog(logPath).some(e => e.type === 'spawn' && e.argv.includes('--profile') && e.argv.includes('acp')));
});

test('createAgentSessionChat 集成：未注入 bus 时 ruyi 走 headless runTurn（adapter=dsh，注入 runtime）', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-chat-headless-'));
  const workdir = join(dir, 'project');
  mkdirSync(workdir, { recursive: true });
  const realWorkdir = realpathSync(workdir);
  const { scriptPath } = writeFakeDshServer(dir);
  const dshHome = join(dir, 'dsh-home');
  mkdirSync(join(dshHome, 'profiles', 'desktop'), { recursive: true });
  writeFileSync(join(dshHome, 'profiles', 'desktop', 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      aiServer:',
    '        apiKeyEnv: AI_SERVER_API_KEY',
    '        baseURL: https://ai.thchengtay.com/aiserver/v1',
    '- id: agent-default-model',
    '  config:',
    '    provider: aiServer',
    '    model: deepseek-v4-pro',
    '',
  ].join('\n'));
  const env = { ...process.env, AGENTHUB_DSH_HOME: dshHome, AGENTHUB_DSH_CLI: scriptPath, FAKE_DSH_CWD: realWorkdir };
  const calls = [];
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const chat = createAgentSessionChat({
    mw: db, env, dshPatchDir: join(dir, 'patch'),
    runTurn: async args => { calls.push(args); return { text: 'headless 回复', cliSession: args.cliSession }; },
    fallbackWorkdir: () => workdir,
  });
  const row = db.upsertExternalSession({ agentType: 'ruyi', externalId: 'session-headless-1', title: '如意无头会话', cwd: realWorkdir, updatedAt: Date.now() });
  const sent = await chat.sendMessage({ id: row.id, body: '走 headless' });
  assert.equal(sent.reply, 'headless 回复');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].adapter, 'dsh', 'Hub 类型 ruyi 映射到 CLI adapter dsh');
  assert.equal(calls[0].env.DSH_HOME, dshHome);
  assert.ok(typeof calls[0].patchFile === 'string' && calls[0].patchFile.endsWith('.yml'));
});

test('createAgentSessionChat 集成：ACP 启动失败（dshFallbackSafe）自动回退 headless runTurn', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-chat-fallback-'));
  const workdir = join(dir, 'project');
  mkdirSync(workdir, { recursive: true });
  const realWorkdir = realpathSync(workdir);
  const exitScript = writeExitScript(dir);
  const dshHome = join(dir, 'dsh-home');
  mkdirSync(dshHome, { recursive: true });
  const env = { ...process.env, AGENTHUB_DSH_HOME: dshHome, AGENTHUB_DSH_CLI: exitScript };
  const patchDir = join(dir, 'patch');
  const bus = createDshAcpBus({ env, patchDir, cancelGraceMs: 400 });
  const calls = [];
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(() => { bus.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const chat = createAgentSessionChat({
    mw: db, env, dshBus: bus, dshPatchDir: patchDir,
    runTurn: async args => { calls.push(args); return { text: '回退 headless 成功', cliSession: args.cliSession }; },
    fallbackWorkdir: () => workdir,
  });
  const row = db.upsertExternalSession({ agentType: 'ruyi', externalId: 'session-fb-1', title: '如意回退会话', cwd: realWorkdir, updatedAt: Date.now() });
  const sent = await chat.sendMessage({ id: row.id, body: '启动失败回退' });
  assert.equal(sent.reply, '回退 headless 成功');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].adapter, 'dsh');
  assert.ok(sent.messages.some(m => m.role === 'assistant' && /headless/.test(m.body) && /自动改用|回退/.test(m.body)), '进度卡说明通道切换');
});

test('createAgentSessionChat 集成：workbuddy 仍被拒绝，不进入 dsh 通道', async t => {
  const { dir, workdir, env, patchDir } = setupBus(t);
  const db = openMw(join(dir, 'mw.sqlite'));
  t.after(() => db.close());
  const bus = createDshAcpBus({ env, patchDir });
  t.after(() => bus.close());
  const chat = createAgentSessionChat({
    mw: db, env, dshBus: bus, dshPatchDir: patchDir,
    runTurn: async () => { throw new Error('不应调用 CLI'); },
    fallbackWorkdir: () => workdir,
  });
  const row = db.upsertExternalSession({ agentType: 'workbuddy', externalId: 'wb-1', title: 'WB 会话', cwd: workdir, updatedAt: Date.now() });
  await assert.rejects(() => chat.sendMessage({ id: row.id, body: 'hi' }), err => err.status === 400 && /暂不支持直接 CLI 通信/.test(err.message));
});
