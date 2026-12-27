import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { openMw } from '../src/mw.mjs';
import { parseCodexSessionFile } from '../src/codex-sessions.mjs';
import { readWorkBuddySessionMessages, readRuyiSessionById } from '../src/local-agent-history.mjs';
import { toolValueToText, withChatBlocks, sanitizeJournalBlocks } from '../src/mw/journal-blocks.mjs';
import { MOBILE_RPC_METHODS, createMobileRpcInvoker } from '../src/remote/rpc-policy.mjs';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ah-blocks-index-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}

test('Journal blocks 工具函数：值归一化、密钥脱敏与长度截断', () => {
  assert.equal(toolValueToText([{ type: 'input_text', text: '第一行' }, { type: 'text', text: '第二行' }]), '第一行\n第二行');
  assert.match(toolValueToText('token = sk-1234567890abcdefghijklmnop1234'), /\[已隐藏\]/);
  assert.ok(toolValueToText('x'.repeat(5000), 100).length < 200, '超长输出被截断');
  const meta = withChatBlocks({ images: [{ src: 'data:image/png;base64,AA' }] }, { text: '答复正文', reasoning: '先想想再答' });
  assert.equal(meta.images.length, 1, '保留原有图片 meta');
  assert.deepEqual(meta.blocks.map(b => b.type), ['reasoning', 'text']);
  assert.equal(sanitizeJournalBlocks([{ type: 'unknown' }, { type: 'reasoning', text: '  ' }, { type: 'text', text: 'ok' }]).length, 1);
});

test('Codex 解析器产出独立 toolEvents 与 reasoning block，聊天消息条数不变', t => {
  const dir = tempDir(t);
  const file = join(dir, 'rollout-019c0000-1111-2222-3333-444455556666.jsonl');
  const rows = [
    { timestamp: '2026-12-27T10:00:00Z', type: 'session_meta', payload: { id: '019c0000-1111-2222-3333-444455556666', cwd: '/tmp/demo' } },
    { timestamp: '2026-12-27T10:00:01Z', type: 'response_item', payload: { type: 'message', id: 'u1', role: 'user', content: [{ type: 'input_text', text: '帮我跑一下测试' }] } },
    { timestamp: '2026-12-27T10:00:02Z', type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '需要先执行 npm test' }] } },
    { timestamp: '2026-12-27T10:00:03Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: 'npm test' }), call_id: 'call-1' } },
    { timestamp: '2026-12-27T10:00:04Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'call-1', output: '所有测试通过 passed' } },
    { timestamp: '2026-12-27T10:00:05Z', type: 'response_item', payload: { type: 'message', id: 'a1', role: 'assistant', content: [{ type: 'output_text', text: '测试已经全部通过。' }] } },
  ];
  writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const parsed = parseCodexSessionFile(file);
  assert.equal(parsed.messages.length, 2, '工具调用与推理不单独计入聊天消息条数');
  assert.equal(parsed.messages[1].meta.blocks[0].type, 'reasoning');
  assert.equal(parsed.messages[1].meta.blocks[0].text, '需要先执行 npm test');
  assert.equal(parsed.toolEvents.length, 2);
  assert.equal(parsed.toolEvents[0].type, 'tool-call');
  assert.match(parsed.toolEvents[0].input, /npm test/);
  assert.equal(parsed.toolEvents[1].output, '所有测试通过 passed');
});

test('WorkBuddy 与如意解析器分离工具块与思考块', t => {
  const dir = tempDir(t);
  const wbFile = join(dir, 'wb.jsonl');
  const wbRows = [
    { type: 'message', role: 'user', id: 'w1', timestamp: 1700000001000, content: [{ type: 'input_text', text: '读一下文件' }] },
    { type: 'function_call', id: 'fc1', callId: 'wc-1', name: 'Read', arguments: '{"path":"a.js"}', timestamp: 1700000002000 },
    { type: 'function_call_result', id: 'fr1', callId: 'wc-1', name: 'Read', status: 'success', output: { content: 'file body ok' }, timestamp: 1700000003000 },
    { type: 'reasoning', content: [{ type: 'text', text: '文件已读到' }], timestamp: 1700000003500 },
    { type: 'message', role: 'assistant', id: 'w2', timestamp: 1700000004000, content: [{ type: 'output_text', text: '文件内容没问题。' }] },
  ];
  writeFileSync(wbFile, wbRows.map(r => JSON.stringify(r)).join('\n') + '\n');
  const wb = readWorkBuddySessionMessages(wbFile);
  assert.equal(wb.messages.length, 2, 'WorkBuddy 聊天消息条数保持 2');
  assert.equal(wb.toolEvents.length, 2);
  assert.equal(wb.toolEvents[0].name, 'Read');
  assert.equal(wb.toolEvents[1].output, 'file body ok');
  assert.ok(wb.messages[1].meta.blocks.some(b => b.type === 'reasoning' && b.text.includes('文件已读到')));

  // 如意 v4：唯一 externalId 避免跨用例路径缓存串扰
  const ruyiId = 'session-blocks-test-' + Date.now().toString(36);
  const ruyiRoot = join(dir, 'ruyi-sessions');
  const sDir = join(ruyiRoot, 'cwd-a', ruyiId);
  mkdirSync(sDir, { recursive: true });
  const lines = [
    { type: 'session', id: ruyiId, cwd: '/tmp/ruyi-a', createdAt: 1700000000000, time: 1700000000000 },
    { type: 'user/message', time: 1700000001000, data: { id: 'ru1', source: { kind: 'user' }, content: [{ type: 'text', text: '改个 bug' }] } },
    { type: 'tool/call', time: 1700000002000, data: { turn: 1, step: 1, callId: 'rc-1', name: 'Edit', arguments: '{"file":"app.js"}' } },
    { type: 'tool/result', time: 1700000003000, data: { turn: 1, step: 1, callId: 'rc-1', output: 'edited ok' } },
    { type: 'assistant/message', time: 1700000004000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'bug 已修好。' }] } } },
  ];
  writeFileSync(join(sDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(lines.map(l => JSON.stringify(l)).join('\n') + '\n')));
  const env = { AGENTHUB_RUYI_SESSIONS_DIR: ruyiRoot };
  const ruyi = readRuyiSessionById(ruyiId, { env, homeDir: dir });
  assert.ok(ruyi, '能读取到该如意会话');
  assert.equal(ruyi.messages.length, 2);
  assert.equal(ruyi.toolEvents.length, 2);
  assert.equal(ruyi.toolEvents[0].name, 'Edit');
  assert.equal(ruyi.toolEvents[1].output, 'edited ok');
});

test('正文索引严格 opt-in：未授权不建文件不搜正文；工具输出永不入索引；关闭删文件且远程白名单禁开', async t => {
  assert.equal(MOBILE_RPC_METHODS.has('mwAgentSessionsIndex'), false, '手机/远程端不允许私自修改本机正文索引授权');
  let remoteCalled = false;
  const invokeMobile = createMobileRpcInvoker({
    actions: { mwAgentSessionsIndex: () => { remoteCalled = true; }, mwAgentSession: arg => arg },
  });
  await assert.rejects(invokeMobile('mwAgentSessionsIndex', { enabled: true }), err => err.status === 403);
  assert.equal(remoteCalled, false, '远程请求被拒，本机开关未被触碰');
  assert.deepEqual(await invokeMobile('mwAgentSession', { id: 's1' }), { id: 's1' });
  assert.deepEqual(await invokeMobile('mwAgentSession', { id: 's1', includeTools: true }), { id: 's1', includeTools: true });

  const root = tempDir(t);
  const indexPath = join(root, 'session-body-index.sqlite');
  const db = openMw(join(root, 'hub.sqlite'), { agentSessions: { indexFile: indexPath } });
  t.after(() => { try { db.close(); } catch {} });

  const r = db.syncExternalSessionHistory({
    agentType: 'workbuddy', externalId: 'wb-privacy-1', title: '普通项目讨论', updatedAt: Date.now(),
    messages: [{ role: 'user', body: '讨论一下蓝山项目迁移方案' }, { role: 'assistant', body: '建议分阶段迁移' }],
    toolEvents: [{ type: 'tool-call', name: 'Bash', input: 'cat 绝密工具参数暗号XYZZY' }],
  });
  assert.ok(r.id);
  const detailDefault = db.agentSession({ id: r.id });
  assert.equal(detailDefault.toolBlocksCount, 1);
  assert.equal(detailDefault.toolBlocks, undefined, '默认不附带工具块列表');
  assert.equal(db.agentSession({ id: r.id, includeTools: true }).toolBlocks[0].name, 'Bash');

  // 1. 默认关闭：绝不建文件、不搜正文
  assert.equal(db.agentSessions({ query: '蓝山项目' }).sessions.length, 0, '未授权时正文关键词搜不到');
  assert.equal(db.agentSessions({ query: '普通项目' }).sessions.length, 1, '未授权时标题关键词正常搜到');
  assert.equal(db.agentSessions().bodyIndex.enabled, false);
  assert.equal(existsSync(indexPath), false);

  // 2. 开启授权：创建独立索引文件，中文子串与短词均可搜，工具参数暗号不可搜
  const onState = db.bodySearchIndex({ enabled: true });
  assert.equal(onState.enabled, true);
  assert.equal(existsSync(indexPath), true);
  assert.equal(db.agentSessions({ query: '蓝山项目' }).sessions.length, 1, 'FTS5 中文子串命中');
  assert.equal(db.agentSessions({ query: '蓝山' }).sessions.length, 1, '两字短词回退 LIKE 命中');
  assert.equal(db.agentSessions({ query: 'XYZZY' }).sessions.length, 0, '工具调用参数绝不进入正文索引');

  // 3. 新增正文增量可搜，会话重导后旧正文不残留误命中
  db.syncExternalSessionHistory({
    agentType: 'workbuddy', externalId: 'wb-privacy-2', title: '第二个会话', updatedAt: Date.now(),
    messages: [{ role: 'user', body: '聊聊翠竹计划可行性' }],
    toolEvents: [],
  });
  assert.equal(db.agentSessions({ query: '翠竹计划' }).sessions.length, 1, '增量同步后新正文自动可搜');

  // 4. 关闭授权：立即恢复只搜标题并删除独立索引文件
  const offState = db.bodySearchIndex({ enabled: false });
  assert.equal(offState.enabled, false);
  assert.equal(existsSync(indexPath), false, '关闭授权时独立索引文件被删除');
  assert.equal(db.agentSessions({ query: '蓝山项目' }).sessions.length, 0, '关闭后立即不再命中正文');
  assert.equal(db.agentSession({ id: r.id }).session.title, '普通项目讨论', '主库聊天数据不受关闭索引影响');
});
