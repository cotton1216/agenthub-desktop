import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCodexAppServerClient } from '../src/codex-app-server.mjs';
import { createCodexBridgeRunner } from '../src/codex-bridge-runner.mjs';

const FAKE_APPSERVER = `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
let turn = 0;
const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
rl.on('line', line => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    // 故意在 initialize 响应前先推送一条通知与一个服务端请求，验证乱序与客户端回错
    send({ method: 'account/updated', params: {} });
    send({ id: 'srv-1', method: 'item/tool/requestUserInput', params: {} });
    send({ id: req.id, result: { userAgent: 'fake' } });
    return;
  }
  if (req.id === undefined) return;
  if (req.method === 'thread/start') send({ id: req.id, result: { thread: { id: 'thread-new-' + (++turn) } } });
  else if (req.method === 'thread/resume') send({ id: req.id, result: { thread: { id: req.params.threadId } } });
  else if (req.method === 'turn/start') {
    const turnId = 't-' + req.params.threadId;
    if (process.env.FAKE_TURN_STARTED_FILE) require('node:fs').writeFileSync(process.env.FAKE_TURN_STARTED_FILE, 'started');
    send({ id: req.id, result: { turn: { id: turnId } } });
    if (req.params.input[0].text.includes('慢任务')) return;
    setTimeout(() => {
      send({ method: 'item/completed', params: { threadId: req.params.threadId, turnId, item: { type: 'reasoning', text: '内部推理不取' } } });
      send({ method: 'item/completed', params: { threadId: req.params.threadId, turnId, item: { type: 'agentMessage', text: '最终回答A' } } });
      send({ method: 'item/completed', params: { threadId: req.params.threadId, turnId, item: { type: 'agentMessage', text: '最终回答B' } } });
      send({ method: 'turn/completed', params: { threadId: req.params.threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', text: '最终回答A' }, { type: 'agentMessage', text: '最终回答B' }] } } });
    }, 20);
  } else if (req.method === 'turn/interrupt') {
    require('node:fs').writeFileSync(process.env.FAKE_INTERRUPT_FILE, 'interrupted');
    send({ id: req.id, result: {} });
  } else {
    if (req.method === 'thread/unsubscribe') require('node:fs').appendFileSync(process.env.FAKE_UNSUB_FILE, req.params.threadId + '\\n');
    send({ id: req.id, result: {} });
  }
});
`;

function tempEnv(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-as-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'fake-appserver.cjs');
  const unsubscribeFile = join(dir, 'unsubscribe.log');
  const interruptFile = join(dir, 'interrupt.flag');
  const turnStartedFile = join(dir, 'turn-started.flag');
  writeFileSync(script, FAKE_APPSERVER, { mode: 0o755 });
  chmodSync(script, 0o755);
  return { dir, script, unsubscribeFile, interruptFile, turnStartedFile };
}

test('Codex app-server 客户端通过真实 stdio JSON-RPC 初始化并正确处理乱序响应与服务端请求', async t => {
  const { script, dir } = tempEnv(t);
  const client = createCodexAppServerClient({ bin: script, args: ['app-server'], env: { ...process.env, FAKE_UNSUB_FILE: join(dir, 'u'), FAKE_INTERRUPT_FILE: join(dir, 'i') } });
  t.after(() => client.close());
  const events = [];
  const off = client.onNotification(m => events.push(m.method));
  await client.ensureReady();
  await new Promise(r => setTimeout(r, 30));
  assert(events.includes('account/updated'), '能收到响应之前的通知');
  const res = await client.call('thread/resume', { threadId: 'abc' });
  assert.equal(res.thread.id, 'abc');
  off();
  await client.close();
  await assert.rejects(() => client.call('thread/list'), /已关闭/);
});

test('Codex 桥接轮次执行器：auto 新建命名、只取最终 agentMessage、每轮结束释放写锁', async t => {
  const { script, dir, unsubscribeFile } = tempEnv(t);
  const env = { ...process.env, FAKE_UNSUB_FILE: unsubscribeFile, FAKE_INTERRUPT_FILE: join(dir, 'interrupt.flag') };
  const runner = createCodexBridgeRunner({
    env,
    clientFactory: opts => createCodexAppServerClient({ ...opts, args: ['app-server'] }),
  });
  t.after(() => runner.close());

  const r1 = await runner.runCodexTurn({ bin: script, cliSession: 'auto', workdir: dir, prompt: '你好', threadTitle: 'AH · 项目总调度', timeoutMs: 5000 });
  assert.equal(r1.cliSession, 'thread-new-1');
  assert.equal(r1.text, '最终回答A\n\n最终回答B', '只拼接 agentMessage，忽略 reasoning 等内部项');

  const r2 = await runner.runCodexTurn({ bin: script, cliSession: 'thread-new-1', workdir: dir, prompt: '再来一轮', timeoutMs: 5000 });
  assert.equal(r2.cliSession, 'thread-new-1');
  const unsubbed = requireUnsubscribe(unsubscribeFile);
  assert.equal(unsubbed.filter(id => id === 'thread-new-1').length, 2, '两轮结束都调用了 thread/unsubscribe');
});

test('Codex 桥接轮次超时/中止会发送 turn/interrupt 并释放写锁', async t => {
  const { script, dir, unsubscribeFile, interruptFile, turnStartedFile } = tempEnv(t);
  const env = {
    ...process.env,
    FAKE_UNSUB_FILE: unsubscribeFile,
    FAKE_INTERRUPT_FILE: interruptFile,
    FAKE_TURN_STARTED_FILE: turnStartedFile,
  };
  const runner = createCodexBridgeRunner({
    env,
    clientFactory: opts => createCodexAppServerClient({ ...opts, args: ['app-server'] }),
  });
  t.after(() => runner.close());

  const controller = new AbortController();
  const pending = runner.runCodexTurn({ bin: script, cliSession: 'slow-thread', workdir: dir, prompt: '慢任务不要结束', timeoutMs: 10000, signal: controller.signal });
  await waitFor(() => existsSync(turnStartedFile), '等待 turn/start 到达假 app-server');
  controller.abort('手动停止桥接');
  await assert.rejects(() => pending, /手动停止桥接/);
  await waitFor(() => existsSync(interruptFile), '中止时发送了 turn/interrupt');
  await waitFor(() => {
    if (!existsSync(unsubscribeFile)) return false;
    return requireUnsubscribe(unsubscribeFile).includes('slow-thread');
  }, '中止后释放写锁');
});

async function waitFor(check, message, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      if (await check()) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error(message + (lastError ? `：${lastError.message}` : ''));
}

function requireUnsubscribe(file) {
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
}

test('Codex app-server 进程在轮次中途退出时立即报错而不是等满超时', async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-crash-test-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'crash-appserver.cjs');
  writeFileSync(script, `#!/usr/bin/env node
let buf='';
process.stdin.on('data', d => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    const req = JSON.parse(line);
    const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
    if (req.method === 'initialize') send({ id: req.id, result: {} });
    else if (req.method === 'thread/resume') send({ id: req.id, result: { thread: { id: req.params.threadId } } });
    else if (req.method === 'turn/start') { send({ id: req.id, result: { turn: { id: 't-crash' } } }); setTimeout(() => process.exit(1), 30); }
    else if (req.id !== undefined) send({ id: req.id, result: {} });
  }
});`, { mode: 0o755 });
  chmodSync(script, 0o755);
  const runner = createCodexBridgeRunner({ clientFactory: opts => createCodexAppServerClient({ ...opts, args: ['app-server'] }) });
  t.after(() => runner.close());
  const started = Date.now();
  await assert.rejects(() => runner.runCodexTurn({ bin: script, cliSession: 'th-crash', workdir: dir, prompt: 'hi', timeoutMs: 30000 }), /app-server 已退出/);
  assert(Date.now() - started < 8000, '进程崩溃应在数秒内返回');
});
