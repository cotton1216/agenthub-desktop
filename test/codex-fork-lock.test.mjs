import test from 'node:test';
import assert from 'node:assert/strict';
import { createCodexBridgeRunner } from '../src/codex-bridge-runner.mjs';
import { buildHubContextFallback } from '../src/agent-session-chat.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTurnStreamState, ingestTurnLine, streamStateSnapshot } from '../src/cli-stream-events.mjs';

function createMockClient({ resumeFails = true } = {}) {
  let forkSeq = 0;
  const calls = [];
  const listeners = new Set();
  const notify = msg => { for (const fn of listeners) fn(msg); };
  return {
    calls,
    async ensureReady() {},
    onNotification(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async close() {},
    async call(method, params = {}) {
      calls.push({ method, params });
      if (method === 'thread/resume') {
        if (resumeFails && !String(params.threadId).startsWith('fork-persist-')) throw new Error(`thread ${params.threadId} already has an active writer`);
        return { thread: { id: params.threadId } };
      }
      if (method === 'thread/fork') { forkSeq += 1; return { thread: { id: 'fork-persist-' + forkSeq, ephemeral: params.ephemeral } }; }
      if (method === 'thread/start') return { thread: { id: 'thread-new-x' } };
      if (method === 'thread/name/set') return {};
      if (method === 'thread/unsubscribe') return {};
      if (method === 'turn/start') {
        setTimeout(() => {
          notify({ method: 'thread/started', params: { threadId: params.threadId } });
          notify({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: 'turn-1', status: 'completed', items: [{ type: 'agentMessage', text: '分支执行回答' }] } } });
        }, 15);
        return { turn: { id: 'turn-1' } };
      }
      return {};
    },
  };
}

test('默认写锁策略：原线程 active writer 时自动 fork 落盘持久分支（桌面可见）并归属原 threadId', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({ env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile, AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: '0' }, clientFactory: () => mock });
  const lines = [];
  const r = await runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'thread-locked-1', workdir: '/tmp', prompt: '查看最新进展', threadTitle: 'ADP 项目统筹',
    timeoutMs: 5000, onEvent: line => lines.push(line), contextFallback: '用户：上一轮补充问题\n助手：上一轮补充回答',
  });
  assert.equal(r.text, '分支执行回答');
  assert.equal(r.cliSession, 'thread-locked-1', '返回归属仍为原 threadId');
  assert.equal(r.viaFork, true);
  assert.equal(r.forkThreadId, 'fork-persist-1');

  const forkCall = mock.calls.find(c => c.method === 'thread/fork');
  assert.ok(forkCall, '调用了 thread/fork');
  assert.equal(forkCall.params.ephemeral, false, '必须是 ephemeral=false 持久分支，落盘进 Codex 索引');
  assert.equal(forkCall.params.threadId, 'thread-locked-1');
  const nameCall = mock.calls.find(c => c.method === 'thread/name/set' && c.params.threadId === 'fork-persist-1');
  assert.ok(nameCall && nameCall.params.name.includes('· 手机分支'), '持久分支已命名并带「手机分支」标识');

  const turnCall = mock.calls.find(c => c.method === 'turn/start');
  assert.equal(turnCall.params.threadId, 'fork-persist-1', 'turn/start 在持久分支上执行');
  assert.ok(turnCall.params.input[0].text.includes('上一轮补充问题'), '首次新建分支带上 Hub 补充上下文');
  assert.ok(turnCall.params.input[0].text.includes('查看最新进展'));

  const unsubs = mock.calls.filter(c => c.method === 'thread/unsubscribe').map(c => c.params.threadId);
  assert.deepEqual(unsubs, ['fork-persist-1'], '释放分支订阅，不遗留写锁');
  assert.ok(lines.some(l => JSON.parse(l).thread_id === 'thread-locked-1'), '对外 stream thread_id 保持原会话');

  // 第二次写锁发送：复用同一持久分支，不再新建 fork，也不再重复注入历史 contextFallback
  mock.calls.length = 0;
  const r2 = await runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'thread-locked-1', workdir: '/tmp', prompt: '第二轮继续', threadTitle: 'ADP 项目统筹',
    timeoutMs: 5000, contextFallback: '不应重复注入的旧上下文',
  });
  assert.equal(r2.forkThreadId, 'fork-persist-1');
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false, '复用已有持久分支，不重复 fork');
  const turn2 = mock.calls.find(c => c.method === 'turn/start');
  assert.equal(turn2.params.threadId, 'fork-persist-1');
  assert.equal(turn2.params.input[0].text, '第二轮继续', '复用分支已有历史，不重复附 contextFallback');
});

test('流式 thread.started 携带 forkThreadId 时实时 snapshot 与 finish 合并均保留 forked 标记', () => {
  const state = createTurnStreamState();
  ingestTurnLine(state, 'codex', JSON.stringify({ type: 'thread.started', thread_id: 'orig-1', forkThreadId: 'fork-persist-9' }));
  const snap = streamStateSnapshot(state);
  assert.equal(snap.forked, true);
  assert.equal(snap.forkThreadId, 'fork-persist-9');
  assert.equal(snap.sessionId, 'orig-1', 'sessionId 不被 forkId 覆盖');
});

test('原线程写锁空闲时直连原线程，不触发 fork 且不附带 contextFallback', async () => {
  const mock = createMockClient({ resumeFails: false });
  const runner = createCodexBridgeRunner({ env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork' }, clientFactory: () => mock });
  const r = await runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'thread-free-1', workdir: '/tmp', prompt: '正常直连',
    timeoutMs: 5000, contextFallback: '用户：历史补充',
  });
  assert.equal(r.viaFork, undefined);
  assert.equal(r.text, '分支执行回答');
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false);
  const turnCall = mock.calls.find(c => c.method === 'turn/start');
  assert.equal(turnCall.params.threadId, 'thread-free-1');
  assert.equal(turnCall.params.input[0].text, '正常直连');
});

test('lockStrategy=error 时保持旧 409 写锁报错且不 fork', async () => {
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({ env: {}, clientFactory: () => mock });
  await assert.rejects(() => runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'thread-busy-err', workdir: '/tmp', prompt: 'hi', timeoutMs: 3000, lockStrategy: 'error',
  }), /占用写锁/);
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false);
});

test('buildHubContextFallback 只提取 Hub 本地轮次并排除当前提问与报错/进度', () => {
  const text = buildHubContextFallback([
    { role: 'user', body: '原线程历史1', externalId: 'codex-ext-1' },
    { role: 'user', body: 'Hub 本地问1', externalId: 'local:turn-user-a' },
    { role: 'assistant', body: 'Hub 本地答1', externalId: 'local:turn-live-a', kind: 'chat' },
    { role: 'assistant', body: '思考中…', externalId: 'local:turn-live-b', kind: 'progress' },
    { role: 'assistant', body: '> ⚠️ 报错', externalId: 'local:turn-live-c', kind: 'chat' },
    { role: 'user', body: '本次当前提问', externalId: 'local:turn-user-cur' },
  ], 'local:turn-user-cur');
  assert.ok(text.includes('Hub 本地问1'));
  assert.ok(text.includes('Hub 本地答1'));
  assert.ok(!text.includes('原线程历史1'), '不重复包含原线程 rollout 已有历史');
  assert.ok(!text.includes('思考中'));
  assert.ok(!text.includes('本次当前提问'));
});
