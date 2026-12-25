import test from 'node:test';
import assert from 'node:assert/strict';
import { invitePrompt, inboxPrompt } from '../desktop/mw/invite-prompt.mjs';

test('总调度邀请指令包含邀请码、会话信息与注册步骤', () => {
  const prompt = invitePrompt({
    code: 'ABC123_invite-code',
    expires: Date.now() + 15 * 60_000,
    agent: 'Codex',
    sessions: [{ kind: 'dispatcher', name: '项目总调度' }],
  });
  assert.match(prompt, /ABC123_invite-code/);
  assert.match(prompt, /所属 Agent：Codex/);
  assert.match(prompt, /邀请会话：总调度 · 项目总调度/);
  assert.match(prompt, /POST http:\/\/127\.0\.0\.1:43819\/mw\/register/);
  assert.match(prompt, /Authorization: Bearer ABC123_invite-code/);
  assert.match(prompt, /仅可使用一次/);
  assert.match(prompt, /不要输出 token 或邀请码/);
});

test('Agent 接入包邀请指令列出管理会话和全部工作会话', () => {
  const prompt = invitePrompt({
    code: 'AGENT_invite_code',
    expires: Date.now() + 15 * 60_000,
    agent: '豆包',
    sessions: [
      { kind: 'master', name: '项目管理' },
      { kind: 'worker', name: '工作' },
      { kind: 'worker', name: '测试' },
    ],
  });
  assert.match(prompt, /所属 Agent：豆包/);
  assert.match(prompt, /管理会话：项目管理/);
  assert.match(prompt, /工作会话：工作、测试/);
  assert.match(prompt, /不同会话的 token 必须分别使用/);
  assert.match(prompt, /仓库根目录 README\.md/);
  assert.doesNotMatch(prompt, /\/Users\//);
});

test('收件箱轮询指令列出会话并说明轮询、确认与线程回复', () => {
  const prompt = inboxPrompt({
    agent: 'Codex',
    sessions: [{ kind: 'dispatcher', name: '项目总调度' }, { kind: 'worker', name: '实现会话' }],
  });
  assert.match(prompt, /Agent（Codex）/);
  assert.match(prompt, /总调度 · 项目总调度/);
  assert.match(prompt, /工作会话 · 实现会话/);
  assert.match(prompt, /\/mw\/inbox\?after=/);
  assert.match(prompt, /\/mw\/inbox\/ack/);
  assert.match(prompt, /\/mw\/threads\//);
  assert.match(prompt, /不要把 token 输出/);
  assert.doesNotMatch(prompt, /\/Users\//);
});
