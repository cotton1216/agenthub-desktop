import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createAgentHandoff } from '../src/agent-handoff.mjs';
import { createA2aServer } from '../src/a2a-server.mjs';
import { createA2aClient, extractTaskReplyText } from '../src/a2a-client.mjs';
import { Fault } from '../src/store.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

test('A2A 服务端与客户端：Agent Card、非阻塞/阻塞 send、tasks/get、tasks/cancel、SSE 与安全限制', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-a2a-'));
  const workdir = join(root, 'work');
  mkdirSync(workdir, { recursive: true });
  const mw = openMw(join(root, 'mw.sqlite'));
  const runTurn = async ({ prompt, cliSession, signal }) => {
    if (prompt.includes('LONG_RUNNING')) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 8000);
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new Fault(499, 'aborted')); }, { once: true });
      });
      return { text: '长任务不该完成', cliSession: cliSession === 'auto' ? 'new-long-id' : cliSession };
    }
    await sleep(90);
    return { text: 'A2A 回复：' + (prompt.includes('附件') ? '含交接附件' : '已处理'), cliSession: cliSession === 'auto' ? 'new-a2a-id-' + Date.now() : cliSession };
  };
  const agentChat = createAgentSessionChat({ mw, runTurn, resolve: () => '/fake/cli', fallbackWorkdir: workdir, liveIntervalMs: 50 });
  const handoff = createAgentHandoff({ mw, agentChat, a2aClient: null, dataDir: root });
  const server = createA2aServer({
    mw, port: 0,
    runTask: ({ text, metadata, signal }) => handoff.executeInboundTask({ text, metadata, signal }),
  });
  const info = await server.start();
  t.after(async () => { await server.stop(); try { mw.close(); } catch {} rmSync(root, { recursive: true, force: true }); });

  const client = createA2aClient({ pollIntervalMs: 40, timeoutMs: 8000 });

  // 1. Agent Card
  const cardRes = await fetch(info.cardUrl);
  assert.equal(cardRes.status, 200);
  const cardJson = await cardRes.json();
  assert.equal(cardJson.name, 'AgentHub Desktop');
  assert.equal(cardJson.capabilities.streaming, true);
  assert.equal(cardJson.url, info.url);

  const { card } = await client.fetchAgentCard(info.url);
  assert.equal(card.name, 'AgentHub Desktop');

  // 2. 目标已有会话：非阻塞 message/send + tasks/get 轮询
  const target = mw.upsertExternalSession({ agentType: 'codex', externalId: 'a2a-target-1', title: 'A2A 目标会话', cwd: workdir });
  const initialTask = await client.rpc(info.url, 'message/send', {
    message: { kind: 'message', role: 'user', messageId: 'm1', parts: [{ kind: 'text', text: '执行这个任务' }], metadata: { sessionId: target.id } },
  });
  assert.equal(initialTask.kind, 'task');
  assert.ok(['working', 'submitted'].includes(initialTask.status.state));

  let finalTask = initialTask;
  for (let i = 0; i < 50; i++) {
    await sleep(40);
    finalTask = await client.rpc(info.url, 'tasks/get', { id: initialTask.id });
    if (finalTask.status.state === 'completed') break;
  }
  assert.equal(finalTask.status.state, 'completed');
  assert.match(extractTaskReplyText(finalTask), /A2A 回复：已处理/);
  assert.ok(mw.agentSession({ id: target.id }).messages.some(m => m.body.includes('执行这个任务')));

  // 3. client.sendA2aTask 阻塞轮询封装
  const viaClient = await client.sendA2aTask({ card, text: '客户端发任务', metadata: { sessionId: target.id } });
  assert.equal(viaClient.state, 'completed');
  assert.match(viaClient.text, /A2A 回复/);

  // 4. configuration.blocking = true 直接等到终态
  const blocking = await client.rpc(info.url, 'message/send', {
    message: { kind: 'message', role: 'user', messageId: 'm-block', parts: [{ kind: 'text', text: '同步阻塞模式' }], metadata: { sessionId: target.id } },
    configuration: { blocking: true },
  });
  assert.equal(blocking.status.state, 'completed');

  // 5. tasks/cancel 真正中止运行中的回合
  const slowTask = await client.rpc(info.url, 'message/send', {
    message: { kind: 'message', role: 'user', messageId: 'm-slow', parts: [{ kind: 'text', text: 'LONG_RUNNING 任务' }] },
  });
  await sleep(80);
  const canceled = await client.rpc(info.url, 'tasks/cancel', { id: slowTask.id });
  assert.equal(canceled.status.state, 'canceled');
  await sleep(120);
  const checked = await client.rpc(info.url, 'tasks/get', { id: slowTask.id });
  assert.equal(checked.status.state, 'canceled');

  // 6. SSE message/stream 流式事件
  const sseRes = await fetch(info.url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'sse-1', method: 'message/stream', params: { message: { kind: 'message', role: 'user', messageId: 'm-sse', parts: [{ kind: 'text', text: 'SSE 流式测试' }], metadata: { sessionId: target.id } } } }),
  });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
  const sseText = await sseRes.text();
  assert.match(sseText, /"kind":"task"/);
  assert.match(sseText, /artifact-update/);
  assert.match(sseText, /"final":true/);

  // 7. 安全校验：带浏览器 Origin 拒绝、未注册任务 tasks/get 返回 -32001
  const badOrigin = await fetch(info.url, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { id: 'x' } }),
  });
  assert.equal(badOrigin.status, 403);
  await assert.rejects(client.rpc(info.url, 'tasks/get', { id: 'no-such-task' }), /Task not found/);
});

test('Hub 通过 handoff 把任务交接给外部 A2A 智能体并拿回原会话回执', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-a2a-e2e-'));
  const workdir = join(root, 'work');
  mkdirSync(workdir, { recursive: true });
  const remoteDb = openMw(join(root, 'remote.sqlite'));
  const remoteChat = createAgentSessionChat({
    mw: remoteDb,
    runTurn: async ({ prompt }) => ({ text: '远端 A2A 智能体已完成，收到附件交接文档并处理。', cliSession: 'remote-new-1' }),
    resolve: () => '/fake/cli', fallbackWorkdir: workdir,
  });
  const remoteHandoff = createAgentHandoff({ mw: remoteDb, agentChat: remoteChat, dataDir: join(root, 'remote-data') });
  const server = createA2aServer({ mw: remoteDb, port: 0, runTask: ({ text, metadata, signal }) => remoteHandoff.executeInboundTask({ text, metadata, signal }) });
  const info = await server.start();

  const localDb = openMw(join(root, 'local.sqlite'));
  const localChat = createAgentSessionChat({ mw: localDb, runTurn: async () => ({ text: 'unused' }), resolve: () => '/fake', fallbackWorkdir: workdir });
  const localClient = createA2aClient({ pollIntervalMs: 30, timeoutMs: 6000 });
  const localHandoff = createAgentHandoff({ mw: localDb, agentChat: localChat, a2aClient: localClient, dataDir: join(root, 'local-data') });
  const src = localDb.upsertExternalSession({ agentType: 'codex', externalId: 'local-src-a2a', title: '本机发起会话', cwd: workdir });
  localDb.appendSessionMessages(src.id, [{ role: 'user', body: '请外部 A2A 帮我审核方案' }]);

  try {
    await localHandoff.start({
      sourceSessionId: src.id, body: '审核这个架构方案并给出改进建议',
      targets: [{ kind: 'a2a', ref: info.url, label: '远端 A2A 专家' }],
      needReceipt: true, wait: true,
    });
    const msgs = localDb.agentSession({ id: src.id }).messages;
    const receipt = msgs.find(m => m.kind === 'receipt');
    assert.ok(receipt);
    assert.equal(receipt.meta.status, 'completed');
    assert.match(receipt.body, /远端 A2A 智能体已完成/);
    assert.ok(localDb.listA2aAgents().some(a => a.url === info.url));
  } finally {
    await server.stop();
    remoteDb.close();
    localDb.close();
    rmSync(root, { recursive: true, force: true });
  }
});
