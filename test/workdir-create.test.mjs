import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, existsSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';

test('新建会话目录：家目录内新建文件夹、自动创建显式新路径、拒绝越界与非法名称', async () => {
  const home = realpathSync(homedir());
  const base = mkdtempSync(join(home, 'ah-mkdir-test-'));
  try {
    let capturedCwd = '';
    const mw = {
      agentSessions: () => ({ sessions: [] }),
      createPendingSession: ({ cwd }) => { capturedCwd = cwd; return { id: 'codex:auto:mk-1' }; },
      agentSession: ({ id }) => ({ session: { id, cwd: capturedCwd }, messages: [] }),
    };
    const chat = createAgentSessionChat({ mw, fallbackWorkdir: () => '' });

    const c1 = chat.createWorkdir({ parent: base, name: 'my-new-proj' });
    assert.equal(c1.path, join(base, 'my-new-proj'));
    assert.equal(existsSync(c1.path), true);
    const c2 = chat.createWorkdir({ parent: base, name: 'my-new-proj' });
    assert.equal(c2.existed, true);

    assert.throws(() => chat.createWorkdir({ parent: base, name: '../escape' }), /斜杠|点号/);
    assert.throws(() => chat.createWorkdir({ parent: base, name: '.hidden' }), /斜杠|点号/);
    assert.throws(() => chat.createWorkdir({ parent: base, name: '  ' }), /文件夹名称/);

    assert.throws(() => chat.createWorkdir({ parent: '/etc', name: 'ah-should-not-exist' }), /用户目录|文件夹/);
    assert.throws(() => chat.createWorkdir({ parent: '/nonexistent-outside-home-ah', name: 'x' }), /用户目录/);
    assert.throws(() => chat.createWorkdir({ parent: home, name: 'x'.repeat(101) }), /100/);

    const target = join(base, 'sub-dir');
    assert.equal(existsSync(target), false);
    const created = await chat.createSession({ agentType: 'codex', title: '新目录测试', workdir: target });
    assert.equal(existsSync(target), true);
    assert.equal(created.session.cwd, realpathSync(target));
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
  assert.equal(existsSync('/etc/ah-should-not-exist'), false);
});
