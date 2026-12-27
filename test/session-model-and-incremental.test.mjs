import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';
import { createCodexModelCatalog } from '../src/agent-session-model-catalog.mjs';
import { createCodexBridgeRunner } from '../src/codex-bridge-runner.mjs';

function line(timestamp, payload, type = 'response_item') {
  return JSON.stringify({ timestamp, type, payload });
}

function setupSessionDb(t) {
  const root = mkdtempSync(join(tmpdir(), 'ah-session-model-'));
  const codexHome = join(root, 'codex-home');
  const codexDir = join(codexHome, 'sessions');
  const day = join(codexDir, '2026', '12', '27');
  mkdirSync(day, { recursive: true });
  const id = 'fake-model-session';
  writeFileSync(join(day, `rollout-${id}.jsonl`), [
    line('2026-12-27T10:00:00.000Z', { id, session_id: id, timestamp: '2026-12-27T10:00:00.000Z', cwd: '/tmp/fake', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    ...Array.from({ length: 5 }, (_, i) => line(
      `2026-12-27T10:00:0${i + 1}.000Z`,
      { type: 'message', role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: i % 2 === 0 ? 'input_text' : 'output_text', text: `消息${i + 1}` }] },
    )),
  ].join('\n') + '\n');
  const db = openMw(join(root, 'test.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  const sessions = db.agentSessions().sessions;
  assert.ok(sessions.length >= 1);
  return { db, sessionId: sessions[0].id };
}

test('会话模型与推理强度：持久化、校验、列表与详情同步返回', t => {
  const { db, sessionId } = setupSessionDb(t);
  const before = db.agentSession({ id: sessionId });
  assert.equal(before.session.model, '');
  assert.equal(before.session.effort, '');

  const saved = db.agentSessionSetModel({ id: sessionId, model: 'gpt-6.2-astra', effort: 'HIGH' });
  assert.equal(saved.model, 'gpt-6.2-astra');
  assert.equal(saved.effort, 'high');
  assert.equal(db.agentSession({ id: sessionId }).session.model, 'gpt-6.2-astra');
  assert.equal(db.agentSession({ id: sessionId }).session.effort, 'high');
  const listRow = db.agentSessions({ query: '' }).sessions.find(s => s.id === sessionId);
  assert.equal(listRow.model, 'gpt-6.2-astra');
  assert.equal(listRow.effort, 'high');

  // 清空回默认
  db.agentSessionSetModel({ id: sessionId, model: '', effort: '' });
  assert.equal(db.agentSession({ id: sessionId }).session.model, '');

  assert.throws(() => db.agentSessionSetModel({ id: sessionId, model: 'bad model --flag', effort: 'low' }), /模型标识/);
  assert.throws(() => db.agentSessionSetModel({ id: sessionId, model: 'ok-model', effort: 'super-High-Extreme-999999' }), /推理强度/);
  assert.throws(() => db.agentSessionSetModel({ id: 'not-exist', model: 'ok', effort: 'low' }), /不存在/);
});

test('会话消息增量 fromSeq：只拉指定 seq 起的消息并返回全量统计供缓存对齐', t => {
  const { db, sessionId } = setupSessionDb(t);
  const full = db.agentSession({ id: sessionId });
  assert.equal(full.incremental, false);
  assert.equal(full.totalMessages, full.messages.length);
  assert.ok(full.totalMessages >= 4);
  const firstSeq = full.messages[0].seq;
  const cutSeq = full.messages[2].seq;
  const inc = db.agentSession({ id: sessionId, fromSeq: cutSeq });
  assert.equal(inc.incremental, true);
  assert.equal(inc.messages.length, full.totalMessages - 2);
  assert.equal(inc.messages[0].seq, cutSeq);
  assert.ok(inc.messages.every(m => m.seq >= cutSeq));
  assert.equal(inc.totalMessages, full.totalMessages);
  assert.equal(inc.maxSeq, full.messages.at(-1).seq);
  assert.equal(inc.minSeq, firstSeq);

  // 非法 fromSeq 退化为全量
  assert.equal(db.agentSession({ id: sessionId, fromSeq: -5 }).incremental, false);
  assert.equal(db.agentSession({ id: sessionId, fromSeq: 0 }).incremental, false);
});

test('移动端 RPC 白名单与参数收敛：模型切换与增量参数合法开放，危险方法仍拒绝', async () => {
  const calls = [];
  const invoke = createMobileRpcInvoker({
    actions: {
      mwAgentSession: p => (calls.push(['get', p]), p),
      mwAgentSessionModels: p => (calls.push(['models', p]), p),
      mwAgentSessionSetModel: p => (calls.push(['set', p]), p),
    },
  });
  assert.deepEqual(await invoke('mwAgentSession', { id: 's1', fromSeq: 12.9, evil: 1 }), { id: 's1', fromSeq: 12 });
  assert.deepEqual(await invoke('mwAgentSession', { id: 's1', fromSeq: -3 }), { id: 's1' });
  assert.deepEqual(await invoke('mwAgentSessionModels', { refresh: true, extra: 1 }), { refresh: true });
  assert.deepEqual(
    await invoke('mwAgentSessionSetModel', { id: 's1', model: '  gpt-6.2-astra ', effort: 'high', extra: 'x' }),
    { id: 's1', model: 'gpt-6.2-astra', effort: 'high' },
  );
  await assert.rejects(() => invoke('mwAgentSessionsClear', {}), /未对移动端开放/);
  assert.equal(calls.length, 4);
});

test('Codex 模型目录：解析 supportedReasoningEfforts 并落盘缓存，失败时回退缓存不阻断', async () => {
  let fail = false;
  const fakeClient = () => ({
    async call(method) {
      assert.equal(method, 'model/list');
      if (fail) throw new Error('app-server offline');
      return {
        data: [
          { id: 'm1', model: 'm1', displayName: 'Model One', description: 'd', isDefault: true, defaultReasoningEffort: 'low', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'max' }] },
          { id: 'm2', model: 'm2', displayName: 'Model Two', defaultReasoningEffort: 'medium', supportedReasoningEfforts: [] },
        ],
      };
    },
    async close() {},
  });
  const root = mkdtempSync(join(tmpdir(), 'ah-model-cat-'));
  try {
    const cat = createCodexModelCatalog({ cacheDir: root, clientFactory: fakeClient, env: {} });
    const r1 = await cat.list({ refresh: true });
    assert.equal(r1.source, 'app-server');
    assert.equal(r1.models.length, 2);
    assert.deepEqual(r1.models[0].efforts, ['low', 'high', 'max']);
    assert.ok(r1.models[1].efforts.includes('medium'));

    fail = true;
    const r2 = await cat.list({ refresh: true });
    assert.equal(r2.stale, true);
    assert.equal(r2.models[0].id, 'm1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Codex bridge runner 将 model/effort 透传到 thread/resume 与 turn/start', async () => {
  const calls = [];
  const listeners = new Set();
  const notify = msg => listeners.forEach(fn => fn(msg));
  const mock = {
    async ensureReady() {},
    onNotification(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async close() {},
    async call(method, params) {
      calls.push({ method, params });
      if (method === 'thread/resume') return { thread: { id: params.threadId } };
      if (method === 'thread/unsubscribe') return {};
      if (method === 'turn/start') {
        setTimeout(() => {
          notify({ method: 'turn/completed', params: { threadId: params.threadId, turn: { id: 't1', status: 'completed', items: [{ type: 'agentMessage', text: 'ok' }] } } });
        }, 10);
        return { turn: { id: 't1' } };
      }
      return {};
    },
  };
  const runner = createCodexBridgeRunner({ env: { AGENTHUB_CODEX_LOCK_STRATEGY: 'error' }, clientFactory: () => mock });
  try {
    await runner.runCodexTurn({
      bin: '/fake/codex', cliSession: 'thread-1', workdir: '/tmp', prompt: 'hi',
      model: 'gpt-6.2-astra', effort: 'high',
    });
  } finally {
    await runner.close();
  }
  const resume = calls.find(c => c.method === 'thread/resume');
  const turn = calls.find(c => c.method === 'turn/start');
  assert.equal(resume.params.model, 'gpt-6.2-astra');
  assert.equal(turn.params.model, 'gpt-6.2-astra');
  assert.equal(turn.params.effort, 'high');

});
