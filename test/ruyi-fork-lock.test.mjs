import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuyiAcpBus } from '../src/ruyi-acp-bus.mjs';
import { loadKnownRuyiForkIds, readRuyiForkMap } from '../src/ruyi-fork-map.mjs';

function makeMockClient({ behavior = {} } = {}) {
  const calls = [];
  const handlers = new Set();
  return {
    calls,
    async ensureReady() {},
    onNotification(fn) { handlers.add(fn); return () => handlers.delete(fn); },
    isClosed() { return false; },
    close() {},
    cancelPermissionsForSession() {},
    notify() {},
    async call(method, params) {
      calls.push({ method, params });
      if (method === 'session/new') return { sessionId: 'session-new-123', configOptions: [] };
      if (method === 'session/resume') {
        const fn = behavior.onResume;
        if (fn) return fn(params.sessionId);
        return { configOptions: [] };
      }
      if (method === 'session/prompt') {
        const fn = behavior.onPrompt;
        if (fn) {
          const r = fn(params.sessionId, params.prompt?.[0]?.text);
          if (r && typeof r === 'object' && 'throw' in r) throw r.throw;
          const text = typeof r === 'string' ? r : (r?.text || '默认回复');
          for (const fn2 of handlers) {
            fn2({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
          }
          return { stopReason: 'end_turn' };
        }
        for (const fn2 of handlers) {
          fn2({ method: 'session/update', params: { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'mock回复:' + params.sessionId } } } });
        }
        return { stopReason: 'end_turn' };
      }
      if (method === 'session/close') return {};
      return {};
    },
  };
}

function lockError() {
  return new Error('session "x" is already owned by an active write handle');
}

function setupBus(behavior = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruyi-fork-test-'));
  const fakeEntry = path.join(dir, 'dsh-entry.js');
  fs.writeFileSync(fakeEntry, '// fake entry for path check\n');
  const mapFile = path.join(dir, 'fork-map.json');
  const mock = makeMockClient({ behavior });
  let forkCounter = 0;
  const forkCalls = [];
  const bus = createRuyiAcpBus({
    env: { AGENTHUB_RUYI_DSH_ENTRY: fakeEntry, AGENTHUB_RUYI_HOME: path.join(dir, 'ruyi-home') },
    clientFactory: () => mock,
    lockRetryDelaysMs: [],
    forkMapFile: mapFile,
    readPersisted: () => ({ messages: [] }),
    forkSessionImpl: async ({ originId, cwd }) => {
      forkCounter += 1;
      forkCalls.push({ originId, cwd });
      return { forkId: `session-fork-${forkCounter}`, cwd: cwd || '/tmp' };
    },
  });
  return { dir, mapFile, mock, bus, forkCalls };
}

test('如意原会话未锁时直连原会话，不创建 fork', async () => {
  const { dir, bus, forkCalls, mock } = setupBus();
  try {
    const res = await bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp', prompt: '你好' });
    assert.equal(res.text, 'mock回复:session-orig-1');
    assert.equal(res.viaFork, undefined);
    assert.equal(forkCalls.length, 0);
    assert.ok(mock.calls.some(c => c.method === 'session/resume' && c.params.sessionId === 'session-orig-1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('如意桌面持写锁时自动 fork 代跑，且对外 cliSession 保持原会话 ID', async () => {
  const { dir, mapFile, bus, forkCalls, mock } = setupBus({
    onResume: sid => { if (sid === 'session-orig-1') throw lockError(); return { configOptions: [] }; },
  });
  try {
    const res = await bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp/work', prompt: '继续干活' });
    assert.equal(res.text, 'mock回复:session-fork-1');
    assert.equal(res.cliSession, 'session-orig-1');
    assert.equal(res.viaFork, true);
    assert.equal(res.forkThreadId, 'session-fork-1');
    assert.equal(forkCalls.length, 1);
    assert.ok(mock.calls.some(c => c.method === 'session/prompt' && c.params.sessionId === 'session-fork-1'));
    const map = readRuyiForkMap(mapFile);
    assert.equal(map['session-orig-1'].forkId, 'session-fork-1');
    assert.ok(loadKnownRuyiForkIds(mapFile).has('session-fork-1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('持续持锁时复用已有 fork 不重复新建；解锁后自动切回原会话并补上下文摘要', async () => {
  let locked = true;
  const { dir, mapFile, bus, forkCalls, mock } = setupBus({
    onResume: sid => { if (sid === 'session-orig-1' && locked) throw lockError(); return { configOptions: [] }; },
  });
  try {
    const r1 = await bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp', prompt: '第一句' });
    const r2 = await bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp', prompt: '第二句' });
    assert.equal(r1.forkThreadId, 'session-fork-1');
    assert.equal(r2.forkThreadId, 'session-fork-1');
    assert.equal(forkCalls.length, 1, '复用已有 fork 不应重复新建');

    locked = false;
    const r3 = await bus.runTurn({
      cliSession: 'session-orig-1', workdir: '/tmp', prompt: '第三句',
      contextFallback: '用户：第一句\n助手：第一句回复',
    });
    assert.equal(r3.viaFork, undefined);
    assert.equal(r3.cliSession, 'session-orig-1');
    const lastOrigPrompt = [...mock.calls].reverse().find(c => c.method === 'session/prompt' && c.params.sessionId === 'session-orig-1');
    assert.ok(lastOrigPrompt.params.prompt[0].text.includes('<hub_recent_turns>'));
    assert.ok(lastOrigPrompt.params.prompt[0].text.includes('第一句回复'));
    // 活跃映射已清理，但历史 fork 黑名单仍在（防同步器扫出影子分身）
    assert.equal(readRuyiForkMap(mapFile)['session-orig-1'], undefined);
    assert.ok(loadKnownRuyiForkIds(mapFile).has('session-fork-1'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('安全边界：prompt 执行阶段报错或超时不触发 fork、不重发用户消息', async () => {
  const { dir, bus, forkCalls } = setupBus({
    onPrompt: () => ({ throw: new Error('model provider timeout upstream') }),
  });
  try {
    await assert.rejects(() => bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp', prompt: '不要重复发' }));
    assert.equal(forkCalls.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('AGENTHUB_RUYI_FORK_ENABLED=0 可关闭自动代跑回退为原 409 提示', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruyi-fork-off-'));
  const fakeEntry = path.join(dir, 'dsh-entry.js');
  fs.writeFileSync(fakeEntry, '// fake\n');
  let forkCreated = 0;
  try {
    const bus = createRuyiAcpBus({
      env: { AGENTHUB_RUYI_DSH_ENTRY: fakeEntry, AGENTHUB_RUYI_HOME: path.join(dir, 'home'), AGENTHUB_RUYI_FORK_ENABLED: '0' },
      clientFactory: () => makeMockClient({ behavior: { onResume: () => { throw lockError(); } } }),
      lockRetryDelaysMs: [],
      forkMapFile: path.join(dir, 'map.json'),
      forkSessionImpl: async () => { forkCreated += 1; return { forkId: 'x' }; },
    });
    await assert.rejects(() => bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp', prompt: 'hi' }), err => err.status === 409);
    assert.equal(forkCreated, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('auto 新建会话走 session/new 并返回新会话真实 ID', async () => {
  const { dir, bus, mock } = setupBus();
  try {
    const res = await bus.runTurn({ cliSession: 'auto', workdir: '/tmp', prompt: '新会话第一条' });
    assert.equal(res.sessionId, 'session-new-123');
    assert.equal(res.cliSession, 'session-new-123');
    assert.ok(mock.calls.some(c => c.method === 'session/new'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
