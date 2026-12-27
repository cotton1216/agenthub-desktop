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

function createMockClient({ resumeFails = true, archiveError = null } = {}) {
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
        if (resumeFails && !String(params.threadId).startsWith('fork-persist-')) {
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
        setTimeout(() => {
          notify({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: 'turn-1', status: 'completed', items: [{ type: 'agentMessage', text: '分支执行回答' }] } } });
        }, 10);
        return { turn: { id: 'turn-1' } };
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

  assert.equal(shouldAutoArchiveFork({}), true, '默认开启自动归档');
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

test('默认自动归档：代跑完成后调用 thread/archive 并标记映射归档，下次写锁新建干净分支而非复用已归档分支', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-arch-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile },
    clientFactory: () => mock,
  });

  const r1 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第一问', timeoutMs: 5000 });
  assert.equal(r1.text, '分支执行回答');
  assert.equal(r1.forkThreadId, 'fork-persist-1');
  const archiveCalls1 = mock.calls.filter(c => c.method === 'thread/archive');
  assert.deepEqual(archiveCalls1.map(c => c.params.threadId), ['fork-persist-1']);
  assert.equal(readForkMapData(mapFile)['origin-1'].archived, true);
  assert.deepEqual(readForkMapData(mapFile)[KNOWN_FORK_IDS_KEY], ['fork-persist-1']);

  mock.calls.length = 0;
  const r2 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第二问', timeoutMs: 5000 });
  assert.equal(r2.forkThreadId, 'fork-persist-2');
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), true, '已归档分支不复用，新建干净分支');
  assert.deepEqual(mock.calls.filter(c => c.method === 'thread/archive').map(c => c.params.threadId), ['fork-persist-2']);
  assert.deepEqual([...loadKnownCodexForkIds(mapFile)].sort(), ['fork-persist-1', 'fork-persist-2']);
});

test('归档被拒容错：桌面占用分支写锁导致归档失败时不阻断结果返回，保留映射使下次继续复用同一分支不新建', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-archerr-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  let blockArchive = true;
  const mock = createMockClient({ resumeFails: true });
  const origCall = mock.call;
  mock.call = async (method, params = {}) => {
    if (method === 'thread/archive') {
      mock.calls.push({ method, params });
      if (blockArchive) throw new Error(`thread ${params.threadId} already has an active writer`);
      return {};
    }
    return origCall(method, params);
  };
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile },
    clientFactory: () => mock,
  });

  const r1 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第一问', timeoutMs: 5000 });
  assert.equal(r1.text, '分支执行回答');
  assert.equal(readForkMapData(mapFile)['origin-1'].archived, undefined, '归档失败不标记归档，保留活跃映射');

  mock.calls.length = 0;
  const r2 = await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第二问', timeoutMs: 5000 });
  assert.equal(r2.forkThreadId, 'fork-persist-1', '归档失败时下次继续复用同一分支');
  assert.equal(mock.calls.some(c => c.method === 'thread/fork'), false, '不因归档失败额外新建 fork');

  blockArchive = false;
  await runner.runCodexTurn({ bin: '/fake/codex', cliSession: 'origin-1', workdir: '/tmp', prompt: '第三问', timeoutMs: 5000 });
  assert.equal(readForkMapData(mapFile)['origin-1'].archived, true, '写锁释放后再次自动归档成功并标记归档');
});

test('关闭自动归档（AGENTHUB_CODEX_FORK_AUTO_ARCHIVE=0）：保持旧持久分支复用行为且不调用 thread/archive', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-fork-noarch-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const mapFile = path.join(tmp, 'branches.json');
  const mock = createMockClient({ resumeFails: true });
  const runner = createCodexBridgeRunner({
    env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'fork', AGENTHUB_CODEX_FORK_MAP_FILE: mapFile, AGENTHUB_CODEX_FORK_AUTO_ARCHIVE: '0' },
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
