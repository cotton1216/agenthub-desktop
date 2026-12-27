import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { parseCodexSessionFile } from '../src/codex-sessions.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';

function makeTmp(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }

test('Codex 解析剥离纯 environment_context 消息，混合消息保留正文且不误删心跳卡片', () => {
  const dir = makeTmp('ah-codex-env-');
  try {
    const file = join(dir, 'rollout-test.jsonl');
    const rows = [
      { type: 'session_meta', payload: { id: '01a00000-0000-0000-0000-0000000000ee', cwd: '/Users/binny', timestamp: 1766900000000 } },
      { type: 'response_item', timestamp: 1766900001000, payload: { id: 'msg_env1', type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <cwd>/Users/binny</cwd>\n  <shell>zsh</shell>\n</environment_context>' }] } },
      { type: 'response_item', timestamp: 1766900002000, payload: { id: 'msg_u1', type: 'message', role: 'user', content: [{ type: 'input_text', text: '你的工作目录是什么' }] } },
      { type: 'response_item', timestamp: 1766900003000, payload: { id: 'msg_mix', type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context><cwd>/tmp</cwd></environment_context>\n帮我看下这个目录' }] } },
      { type: 'response_item', timestamp: 1766900004000, payload: { id: 'msg_hb', type: 'message', role: 'user', content: [{ type: 'input_text', text: '<heartbeat>检查任务</heartbeat>' }] } },
      { type: 'response_item', timestamp: 1766900005000, payload: { id: 'msg_a1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '目录是 /Users/binny' }] } },
    ];
    writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const parsed = parseCodexSessionFile(file);
    assert.equal(parsed.messages.some(m => m.externalId === 'msg_env1'), false);
    const mixed = parsed.messages.find(m => m.externalId === 'msg_mix');
    assert.equal(mixed?.text, '帮我看下这个目录');
    assert.ok(parsed.messages.some(m => m.externalId === 'msg_hb'), '心跳消息须保留供卡片渲染');
    assert.deepEqual(parsed.messages.filter(m => m.role === 'user').map(m => m.text), ['你的工作目录是什么', '帮我看下这个目录', '<heartbeat>检查任务</heartbeat>']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('默认工作目录优先最近项目目录而非家目录；目录浏览限制在家目录内且受 RPC 白名单保护', async () => {
  const home = homedir();
  // browseWorkdir 限定家目录内，测试目录直接建在家目录下的独立临时文件夹
  const proj = realpathSync(mkdtempSync(join(home, 'ah-proj-test-')));
  try {
    const sub = join(proj, 'sub-a');
    mkdirSync(sub);
    let pendingCwd = '';
    const mw = {
      agentSessions: () => ({ sessions: [{ id: 's1', cwd: proj }] }),
      createPendingSession: ({ cwd }) => { pendingCwd = cwd; return { session: { id: 'codex:auto:test-1', cwd, agentType: 'codex' }, sessionId: 'codex:auto:test-1' }; },
      agentSession: ({ id }) => ({ session: { id, cwd: pendingCwd, agentType: 'codex' }, messages: [] }),
      list: () => [],
    };
    const chat = createAgentSessionChat({ mw, fallbackWorkdir: () => '' });
    const created = await chat.createSession({ agentType: 'codex', title: '测试默认目录' });
    assert.equal(created.session.cwd, pendingCwd);
    assert.equal(pendingCwd, proj);

    const b = chat.browseWorkdir({ path: proj });
    assert.equal(b.current, proj);
    assert.ok(b.dirs.some(d => d.name === 'sub-a' && d.path === sub));
    assert.equal(b.parent, proj.split('/').slice(0, -1).join('/') || '/');

    assert.throws(() => chat.browseWorkdir({ path: '/etc' }), /仅支持浏览/);
    assert.throws(() => chat.browseWorkdir({ path: join(home, '__no_such_dir_ah__') }), /不存在/);

    const actions = { mwAgentBrowseWorkdir: arg => chat.browseWorkdir(arg) };
    const invoke = createMobileRpcInvoker({ actions, dataDir: proj });
    const ok = await invoke('mwAgentBrowseWorkdir', { path: proj });
    assert.equal(ok.current, proj);
    await assert.rejects(() => invoke('mwAgentBrowseWorkdir', { path: '/etc' }), /仅支持浏览/);
  } finally {
    rmSync(proj, { recursive: true, force: true });
  }
});
