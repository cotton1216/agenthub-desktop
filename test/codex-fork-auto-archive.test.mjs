import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexBridgeRunner } from '../src/codex-bridge-runner.mjs';
import {
  defaultForkMapFile,
  KNOWN_FORK_IDS_KEY,
  loadKnownCodexForkIds,
  readForkMapData,
  shouldAutoArchiveFork,
} from '../src/codex-fork-map.mjs';
import { openMw } from '../src/mw.mjs';

function createMockClient({ resumeFails = true, archiveError = null, isLocked = null } = {}) {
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
    async call(method, params = {}) {
      calls.push({ method, params });
      if (method === 'thread/resume') {
        const lockedNow = typeof isLocked === 'function' ? isLocked(params.threadId) : resumeFails;
        if (lockedNow && !String(params.threadId).startsWith('fork-persist-')) {
          throw new Error(`thread ${params.threadId} already has an active writer`);
        }
        return { thread: { id: params.threadId } };
      }
      if (method === 'thread/fork') { forkSeq += 1; return { thread: { id: 'fork-persist-' + forkSeq, ephemeral: false } }; }
      if (method === 'thread/archive') {
        if (archiveError) throw archiveError;
        return {};
      }
      if (method === 'turn/start') {
        turnSeq += 1;
        const tid = 'turn-' + turnSeq;
        setTimeout(() => {
          notify({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: tid, status: 'completed', items: [{ type: 'agentMessage', text: '分支执行回答:' + params.threadId }] } } });
        }, 15);
        return { turn: { id: tid } };
      }
      return {};
    },
  };
}

test('fork 映射文件：loadKnownCodexForkIds 兼容旧格式、已归档条目与 __knownForkIds，归档开关默认开启', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-map-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  assert.equal(defaultForkMapFile({ AGENTHUB_CODEX_FORK_MAP_FILE: mapFile }), mapFile);
  assert.equal(defaultForkMapFile({ AGENTHUB_HOME: tmp }), path.join(tmp, 'codex-fork-branches.json'));

  assert.equal(shouldAutoArchiveFork({}), false, '默认跨轮复用未归档分支而非每次立即归档');
  assert.equal(shouldAutoArchiveFork({ AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: '1' }), true);
  assert.equal(shouldAutoArchiveFork({ AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: '0' }), false);
  assert.equal(shouldAutoArchiveFork({ AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: 'false' }), false);

  fs.writeFileSync(mapFile, JSON.stringify({
    'origin-1': { forkId: 'Fork-A', updatedAt: 1 },
    'origin-2': { forkId: 'fork-b', archived: true, updatedAt: 2 },
    [KNOWN_FORK_IDS_KEY]: ['fork-c', 'fork-a', '', null],
  }));
  const ids = loadKnownCodexForkIds(mapFile);
  assert.deepEqual([...ids].sort(), ['fork-a', 'fork-b', 'fork-c']);
});

test('默认跨轮复用同一未归档分支：连续多轮写锁只产生 1 个 fork，不再在侧边栏堆积同名分支', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-reuse-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile },
    clientFactory: () => mock,
  });

  const r1 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第一问', timeoutMs: 5000 });
  assert.equal(r1.forkThreadId, 'fork-persist-1');
  const r2 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第二问', timeoutMs: 5000 });
  assert.equal(r2.forkThreadId, 'fork-persist-1', '未归档分支跨轮复用同一 forkId');
  assert.equal(mock.calls.filter(c => c.method === 'thread/fork').length, 1, '两轮代跑只新建一次分支');
  assert.equal(mock.calls.some(c => c.method === 'thread/archive'), false, '代跑完成后不立即归档以便下次复用');
});

test('并发对同一原会话发起多轮：runner 内串行排队且只产生 1 个 fork 分支', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-conc-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile },
    clientFactory: () => mock,
  });
  const results = await Promise.all([
    runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '并发1', timeoutMs: 5000 }),
    runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '并发2', timeoutMs: 5000 }),
    runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '并发3', timeoutMs: 5000 }),
  ]);
  assert.deepEqual(results.map(r => r.forkThreadId), ['fork-persist-1', 'fork-persist-1', 'fork-persist-1']);
  assert.equal(mock.calls.filter(c => c.method === 'thread/fork').length, 1, '并发请求也只建 1 个分支');
});

test('原会话解锁直连回切后自动归档闲置 fork 分支', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-retarch-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  let locked = true;
  const mock = createMockClient({ isLocked: tid => locked && !String(tid).startsWith('fork-persist-') });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile },
    clientFactory: () => mock,
  });
  const r1 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '锁时代跑', timeoutMs: 5000 });
  assert.equal(r1.forkThreadId, 'fork-persist-1');

  locked = false; // 原会话解锁
  mock.calls.length = 0;
  const r2 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '回切原线程', timeoutMs: 5000 });
  assert.equal(r2.viaFork, undefined);
  assert.deepEqual(mock.calls.filter(c => c.method === 'thread/archive').map(c => c.params.threadId), ['fork-persist-1']);
  assert.equal(readForkMapData(mapFile)['origin-1'].archived, true);
});

test('显式开启每次立即归档（AGENTHUB_CODEX_FORK_AUTO_ARCHIVE=1）：保持跑完即归档旧模式', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-arch-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile, AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: '1' },
    clientFactory: () => mock,
  });
  const r1 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第一问', timeoutMs: 5000 });
  assert.equal(r1.forkThreadId, 'fork-persist-1');
  assert.deepEqual(mock.calls.filter(c => c.method === 'thread/archive').map(c => c.params.threadId), ['fork-persist-1']);
  assert.equal(readForkMapData(mapFile)['origin-1'].archived, true);
  const r2 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第二问', timeoutMs: 5000 });
  assert.equal(r2.forkThreadId, 'fork-persist-2');
});

test('关闭自动归档与回切归档（=0）：保持持久分支复用且不调用 thread/archive', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-noarch-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile, AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: '0', AGENTHUB_CODEX_FORK_RETURN_ARCHIVE: '0' },
    clientFactory: () => mock,
  });
  await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第一问', timeoutMs: 5000 });
  const r2 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第二问', timeoutMs: 5000 });
  assert.equal(r2.forkThreadId, 'fork-persist-1');
  assert.equal(mock.calls.some(c => c.method === 'thread/archive'), false);
});

test('同步器过滤影子线程：forkMap 中记录的代跑 forkId 不作为独立会话入库 Hub，原会话正常同步', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-sync-'));
  const codexHome = path.join(root, 'codex-home');
  const codexDir = path.join(codexHome, 'sessions');
  const day = path.join(codexDir, '2026', '12', '27');
  fs.mkdirSync(day, { recursive: true });
  const originId = '01a2ad3d-15a9-79a0-b40e-fe6bcc104485';
  const forkId = '01a2b5c3-ce85-73d0-975b-1aeaf855c5af';
  const mapFile = path.join(root, 'codex-fork-branches.json');

  const writeRollout = (id, userText, minute) => {
    const file = path.join(day, `rollout-2026-12-27T12-${minute}-00-${id}.jsonl`);
    fs.writeFileSync(file, [
      JSON.stringify({ timestamp: `2026-12-27T12:${minute}:00.000Z`, type: 'session_meta', payload: { id, session_id: id, timestamp: `2026-12-27T12:${minute}:00.000Z`, cwd: '/tmp/fake-project' } }),
      JSON.stringify({ timestamp: `2026-12-27T12:${minute}:01.000Z`, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: userText }] } }),
      JSON.stringify({ timestamp: `2026-12-27T12:${minute}:02.000Z`, type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已完成核对。' }] } }),
    ].join('\n') + '\n');
  };
  writeRollout(originId, '原会话真实问题', '00');
  writeRollout(forkId, '补充单元测试覆盖 token 过期与异常分支 · 手机分支代跑', '30');

  // 先不拉黑：模拟旧行为把 fork 同步进库
  fs.writeFileSync(mapFile, JSON.stringify({}));
  const db = openMw(path.join(root, 'test.sqlite'), {
    agentSessions: { codexSessionsDir: codexDir, codexHome, forkMapFile: mapFile },
  });
  t.after(() => { try { db.close(); } catch {} fs.rmSync(root, { recursive: true, force: true }); });

  db.setAgentSync({ enabled: true });
  const first = db.syncAgentSessions();
  assert.equal(first.sessions.length, 2, '未拉黑时原会话与 fork 均入库（模拟历史存量）');
  assert.ok(first.sessions.some(s => s.external_id === forkId));

  // 再拉黑：后续同步不仅跳过 fork，还应自动清除库内残留的 fork 会话及其消息
  fs.writeFileSync(mapFile, JSON.stringify({
    [originId]: { forkId, archived: true, updatedAt: 1 },
    [KNOWN_FORK_IDS_KEY]: [forkId],
  }));
  const synced = db.syncAgentSessions();
  assert.equal(synced.sync.synced, 0, '原会话签名未变无需重写，fork 被跳过不入库');
  assert.equal(synced.sessions.length, 1);
  assert.equal(synced.sync.forkPurged, 1, '自动清除 1 条已入库的 fork 残留会话');
  assert.equal(synced.sessions.length, 1);
  assert.equal(synced.sessions[0].external_id, originId);
  assert.ok(!synced.sessions.some(s => s.external_id === forkId || /手机分支/.test(s.title)));
});
