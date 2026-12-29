import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexBridgeRunner } from '../src/codex-bridge-runner.mjs';
import { readForkMapData, loadKnownCodexForkIds } from '../src/codex-fork-map.mjs';

function createMockClient({ locked = true, forkEphemeral = true } = {}) {
  let forkSeq = 0;
  let turnSeq = 0;
  const calls = [];
  const listeners = new Set();
  const notify = msg => { for (const fn of listeners) fn(msg); };
  return {
    calls,
    async ensureReady() {},
    onNotification(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async close() {},
    async call(method, params = {}, options = {}) {
      calls.push({ method, params, options });
      if (method === 'thread/resume') {
        if (locked && !String(params.threadId).startsWith('fork-tmp-')) {
          throw new Error(`thread ${params.threadId} already has an active writer`);
        }
        return { thread: { id: params.threadId } };
      }
      if (method === 'thread/fork') {
        forkSeq += 1;
        return { thread: { id: 'fork-tmp-' + forkSeq, ephemeral: Boolean(params.ephemeral) } };
      }
      if (method === 'thread/archive' || method === 'thread/unsubscribe') return {};
      if (method === 'thread/name/set') return {};
      if (method === 'turn/start') {
        turnSeq += 1;
        const tid = 'turn-' + turnSeq;
        setTimeout(() => {
          notify({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: tid, status: 'completed', items: [{ type: 'agentMessage', text: '临时分支回答' }] } } });
        }, 10);
        return { turn: { id: tid } };
      }
      return {};
    },
  };
}

function setup(t, envExtra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-lock-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient();
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_FORK_MAP_FILE: mapFile, ...envExtra },
    clientFactory: () => mock,
  });
  return { tmp, mapFile, mock, runner };
}

test('chat-auto：原线程被锁且等待超时后，只创建 ephemeral 临时分支（不命名、不建持久映射）', async t => {
  const { mapFile, mock, runner } = setup(t);
  const waits = [];
  const r = await runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '在原会话追问',
    timeoutMs: 5000, lockStrategy: 'chat-auto', queueTimeoutMs: 60,
    onLockWait: info => waits.push(info),
  });

  assert.equal(r.viaFork, true);
  assert.equal(r.ephemeralFork, true);
  assert.equal(r.cliSession, 'origin-1', '对外仍归属原线程');
  assert.match(r.text, /临时分支回答/);

  const forkCall = mock.calls.find(c => c.method === 'thread/fork');
  assert.ok(forkCall, '应创建一次临时分支');
  assert.equal(forkCall.params.ephemeral, true, '必须是 ephemeral 分支，不进 Codex 侧边栏');
  assert.equal(mock.calls.some(c => c.method === 'thread/name/set'), false, '临时分支不命名「手机分支」');
  assert.ok(mock.calls.some(c => c.method === 'thread/archive' && c.params.threadId === 'fork-tmp-1'), '跑完尝试归档/清理临时分支');
  assert.ok(waits.length >= 1, '等待锁期间应回调 onLockWait 供前端提示');

  const map = readForkMapData(mapFile);
  assert.equal(map['origin-1'], undefined, '不建立原线程→临时分支的持久复用映射');
  assert.ok(loadKnownCodexForkIds(mapFile).has('fork-tmp-1'), '临时 forkId 必须进同步黑名单，避免被扫成新会话');
});

test('queue：等待超时直接抛 codex-lock-busy，绝不创建任何分支', async t => {
  const { mock, runner } = setup(t);
  await assert.rejects(
    runner.runCodexTurn({
      bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '排队等锁',
      timeoutMs: 5000, lockStrategy: 'queue', queueTimeoutMs: 60,
    }),
    err => err.status === 409 && err.code === 'codex-lock-busy',
  );
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false);
});

test('chat-auto：手动打断可立即中止锁等待，返回 499 且不创建分支', async t => {
  const { mock, runner } = setup(t);
  const controller = new AbortController();
  let lockInfo = null;
  const run = runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'origin-abort', workdir: '/tmp', prompt: '等待时取消',
    timeoutMs: 5000, lockStrategy: 'chat-auto', queueTimeoutMs: 5000,
    signal: controller.signal,
    onLockWait: info => {
      lockInfo = info;
      setTimeout(() => controller.abort('用户手动打断'), 0);
    },
  });

  await assert.rejects(run, err => err.status === 499);
  assert.ok(lockInfo, '应先进入锁等待并给出回调');
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false);
  const resumeCall = mock.calls.find(c => c.method === 'thread/resume');
  assert.ok(resumeCall?.options?.signal, 'thread/resume 应接收可取消信号');
  assert.equal(resumeCall.options.signal.aborted, true);
});

test('chat-auto：跳过等待信号立即转成锁忙并复用 ephemeral 临时分支代跑', async t => {
  const { mapFile, mock, runner } = setup(t);
  const skipController = new AbortController();
  let lockInfo = null;
  const run = runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'origin-skip', workdir: '/tmp', prompt: '不等了直接代跑',
    timeoutMs: 5000, lockStrategy: 'chat-auto', queueTimeoutMs: 5000,
    skipLockWaitSignal: skipController.signal,
    onLockWait: info => {
      lockInfo = info;
      setTimeout(() => skipController.abort('skip-lock-wait'), 0);
    },
  });

  const result = await run;
  assert.ok(lockInfo);
  assert.equal(result.viaFork, true);
  assert.equal(result.ephemeralFork, true);
  assert.equal(result.cliSession, 'origin-skip');
  assert.equal(mock.calls.filter(c => c.method === 'thread/fork').length, 1);
  const resumeCall = mock.calls.find(c => c.method === 'thread/resume');
  assert.ok(resumeCall?.options?.signal);
  assert.equal(resumeCall.options.signal.aborted, true);
  assert.ok(readForkMapData(mapFile)['origin-skip'] === undefined);
});

test('chat-auto：原线程可直连时不创建任何分支', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-lock-ok-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ locked: false });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_FORK_MAP_FILE: mapFile },
    clientFactory: () => mock,
  });
  const r = await runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'origin-ok', workdir: '/tmp', prompt: '正常追问',
    timeoutMs: 5000, lockStrategy: 'chat-auto', queueTimeoutMs: 60,
  });
  assert.equal(r.viaFork, undefined);
  assert.equal(r.cliSession, 'origin-ok');
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false);
  assert.ok(mock.calls.some(c => c.method === 'turn/start' && c.params.threadId === 'origin-ok'));
});

test('fork（桥接旧策略）：仍创建持久分支并命名「手机分支」，保持向后兼容', async t => {
  const { mapFile, mock, runner } = setup(t, { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork' });
  const r = await runner.runCodexTurn({
    bin: '/fake/codex', cliSession: 'origin-bridge', workdir: '/tmp', prompt: '桥接任务',
    timeoutMs: 5000, lockStrategy: 'fork',
  });
  assert.equal(r.viaFork, true);
  assert.equal(r.ephemeralFork, undefined);
  const forkCall = mock.calls.find(c => c.method === 'thread/fork');
  assert.equal(forkCall.params.ephemeral, false);
  const nameCall = mock.calls.find(c => c.method === 'thread/name/set');
  assert.match(nameCall.params.name, /手机分支/);
  assert.ok(readForkMapData(mapFile)['origin-bridge']?.forkId);
});
