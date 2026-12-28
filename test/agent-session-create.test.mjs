import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createMobileRpcInvoker, MOBILE_RPC_METHODS } from '../src/remote/rpc-policy.mjs';

function setup(t, { ruyiBus, codexBus } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ah-new-sess-'));
  const mw = openMw(path.join(dir, 'mw.sqlite'));
  t.after(() => { try { mw.close?.(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });
  const chat = createAgentSessionChat({
    mw,
    codexBus,
    ruyiBus,
    // 本文件注入总线桩，不依赖 CI 镜像是否安装 Codex/豆包 CLI；真实 CLI 解析由其他集成测试覆盖。
    resolve: () => '/fake/agent-cli',
    env: {
      AGENTHUB_RUYI_TRANSPORT: ruyiBus ? 'acp' : 'off',
      AGENTHUB_CODEX_TRANSPORT: codexBus ? 'app-server' : 'exec',
    },
    fallbackWorkdir: dir,
    liveIntervalMs: 50,
  });
  return { dir, mw, chat };
}

test('手机新建如意会话：占位 auto 会话创建、openSession 空读不报错、首发后绑定真实上游 ID 且消息完整保留', async t => {
  const ruyiBus = {
    isSessionBusy: () => false,
    runTurn: async ({ cliSession, prompt }) => {
      assert.equal(cliSession, 'auto', '占位会话首发应传 auto 触发上游 session/new');
      assert.ok(prompt.includes('第一条问题'));
      return { text: '如意新会话回复', sessionId: 'session-real-ruyi-001', cliSession: 'session-real-ruyi-001' };
    },
  };
  const { mw, chat } = setup(t, { ruyiBus });
  const created = await chat.createSession({ agentType: 'ruyi', title: '测试新会话', workdir: '' });
  assert.equal(created.session.agent_type, 'ruyi');
  assert.ok(String(created.session.external_id).startsWith('auto:'));

  const opened = await chat.openSession({ id: created.session.id, refresh: true });
  assert.deepEqual(opened.messages, []);

  const sent = await chat.sendMessage({ id: created.session.id, body: '第一条问题' });
  assert.equal(sent.reply, '如意新会话回复');
  assert.equal(sent.session.external_id, 'session-real-ruyi-001');
  assert.equal(sent.session.id, 'ruyi:session-real-ruyi-001');
  assert.ok(sent.messages.some(m => m.role === 'user' && m.body === '第一条问题'));
  assert.ok(sent.messages.some(m => m.role === 'assistant' && m.body === '如意新会话回复'));

  // 列表中同名真实会话只有一条，占位旧行已消失
  const all = mw.agentSessions({}).sessions.filter(s => s.agent_type === 'ruyi');
  assert.equal(all.filter(s => s.external_id === 'session-real-ruyi-001').length, 1);
  assert.equal(all.some(s => String(s.external_id).startsWith('auto:')), false);
});

test('手机新建 Codex 会话：首发拿到真实 cliSession 后主键与消息外键同步迁移', async t => {
  const codexBus = {
    isThreadBusy: () => null,
    runTurn: async ({ cliSession }) => {
      assert.equal(cliSession, 'auto');
      return { text: 'Codex 你好', cliSession: 'codex-thread-abc123' };
    },
  };
  const { mw, chat } = setup(t, { codexBus });
  const created = await chat.createSession({ agentType: 'codex' });
  const sent = await chat.sendMessage({ id: created.session.id, body: 'hi codex' });
  assert.equal(sent.session.external_id, 'codex-thread-abc123');
  assert.equal(sent.session.id, 'codex:codex-thread-abc123');
  assert.ok(sent.messages.some(m => m.body === 'hi codex'));
  assert.equal(mw.agentSessions({}).sessions.filter(s => s.agent_type === 'codex').length, 1);
});

test('WorkBuddy 只读类型新建直聊会话返回 400 明确提示；RPC 白名单允许 mwAgentSessionCreate 并清洗参数', async t => {
  const { chat } = setup(t);
  await assert.rejects(() => chat.createSession({ agentType: 'workbuddy' }), err => err.status === 400 && /不支持新建直聊会话/.test(err.message));
  assert.ok(MOBILE_RPC_METHODS.has('mwAgentSessionCreate'));
  let received = null;
  const caller = createMobileRpcInvoker({ actions: { mwAgentSessionCreate: async arg => { received = arg; return { ok: true }; } } });
  // createMobileRpcInvoker 签名为 (method, params)
  await caller('mwAgentSessionCreate', { agentType: 'ruyi', title: ' 新标题 ', workdir: '/tmp', evil: 'x' });
  assert.deepEqual(received, { agentType: 'ruyi', title: '新标题', workdir: '/tmp' });
});
