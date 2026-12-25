import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMw } from '../src/mw.mjs';

function line(timestamp, payload, type = 'response_item') {
  return JSON.stringify({ timestamp, type, payload });
}

function sessionContent({ id, user, assistant, extra = [], baseTime = Date.parse('2026-12-20T08:00:00.000Z') }) {
  const t = sec => new Date(baseTime + sec * 1000).toISOString();
  return [
    line(t(0), { id, session_id: id, timestamp: t(0), cwd: '/tmp/fake-unread', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    line(t(1), { type: 'message', role: 'user', content: [{ type: 'input_text', text: user }] }),
    line(t(2), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: assistant }] }),
    ...extra,
  ].join('\n') + '\n';
}

function writeSessionFile(dir, spec) {
  const day = join(dir, '2026', '12', '20');
  mkdirSync(day, { recursive: true });
  const file = join(day, `rollout-${spec.id}.jsonl`);
  writeFileSync(file, sessionContent(spec));
  return file;
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-unread-test-'));
  const codexHome = join(root, 'codex-home');
  const codexDir = join(codexHome, 'sessions');
  mkdirSync(codexDir, { recursive: true });
  const file = join(root, 'test.sqlite');
  const opts = { agentSessions: { codexSessionsDir: codexDir, codexHome } };
  let db = openMw(file, opts);
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  return { root, codexDir, file, opts, dbRef: () => db, reopen: () => { db.close(); db = openMw(file, opts); }, reopenAfterExternalClose: () => { db = openMw(file, opts); } };
}

test('首次同步旧历史不产生未读，后续新增助手回复按会话计数且只算 assistant', t => {
  const ctx = setup(t);
  const base = { id: 'u-a', user: '核对一下清单', assistant: '第一轮结论' };
  writeSessionFile(ctx.codexDir, base);
  writeSessionFile(ctx.codexDir, { id: 'u-b', user: 'B 会话问题', assistant: 'B 首轮回复' });

  ctx.dbRef().setAgentSync({ enabled: true });
  let st = ctx.dbRef().syncAgentSessions();
  assert.equal(st.sessions.every(s => Number(s.unread) === 0), true, '历史会话初次导入基线已读');
  assert.deepEqual(ctx.dbRef().agentSessionUnread(), { unreadMessages: 0, unreadSessions: 0, byType: { codex: { messages: 0, sessions: 0 } } });

  // A 追加 1 条用户 + 1 条助手 + 1 条纯用户回复（外部自己补一句），B 追加 2 条助手回复
  writeSessionFile(ctx.codexDir, {
    ...base,
    extra: [
      line('2026-12-20T08:01:00.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '再补充一句' }] }),
      line('2026-12-20T08:02:00.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '第二轮回复' }] }),
      line('2026-12-20T08:03:00.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '用户自己在终端又发了一句' }] }),
    ],
  });
  writeSessionFile(ctx.codexDir, {
    id: 'u-b', user: 'B 会话问题', assistant: 'B 首轮回复',
    extra: [
      line('2026-12-20T08:04:00.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'B 追加回复 1' }] }),
      line('2026-12-20T08:05:00.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'B 追加回复 2' }] }),
    ],
  });
  st = ctx.dbRef().syncAgentSessions();
  const a = st.sessions.find(s => s.external_id === 'u-a');
  const b = st.sessions.find(s => s.external_id === 'u-b');
  assert.equal(a.unread, 1, '自己的 user 消息不计未读，只算未读助手回复');
  assert.equal(b.unread, 2);
  assert.deepEqual(ctx.dbRef().agentSessionUnread(), {
    unreadMessages: 3,
    unreadSessions: 2,
    byType: { codex: { messages: 3, sessions: 2 } },
  });
  assert.equal(ctx.dbRef().agentSession({ id: a.id }).session.unread, 1, '单会话详情也返回 unread');

  // Hub 直聊 appendSessionMessages 路径同样触发未读
  ctx.dbRef().appendSessionMessages(a.id, [{ role: 'user', body: 'Hub 里追问一句' }, { role: 'assistant', body: 'Hub 里的助手答复' }]);
  assert.equal(ctx.dbRef().agentSession({ id: a.id }).session.unread, 2);
  assert.equal(ctx.dbRef().agentSessionUnread().unreadMessages, 4);
});

test('单会话已读单调递增、全部已读、只看未读筛选与跨重启持久化', t => {
  const ctx = setup(t);
  writeSessionFile(ctx.codexDir, { id: 'r-1', user: '一', assistant: '回一' });
  writeSessionFile(ctx.codexDir, { id: 'r-2', user: '二', assistant: '回二' });
  ctx.dbRef().setAgentSync({ enabled: true });
  ctx.dbRef().syncAgentSessions();

  const st = ctx.dbRef().agentSessions();
  const s1 = st.sessions.find(s => s.external_id === 'r-1');
  const s2 = st.sessions.find(s => s.external_id === 'r-2');
  ctx.dbRef().appendSessionMessages(s1.id, [{ role: 'assistant', body: 'r1 新回复 1' }, { role: 'assistant', body: 'r1 新回复 2' }]);
  ctx.dbRef().appendSessionMessages(s2.id, [{ role: 'assistant', body: 'r2 新回复' }]);

  assert.deepEqual(ctx.dbRef().markAgentSessionRead({ id: s1.id }), {
    unreadMessages: 1, unreadSessions: 1, byType: { codex: { messages: 1, sessions: 1 } },
  });
  assert.equal(ctx.dbRef().agentSession({ id: s1.id }).session.unread, 0);

  // 用旧 seq 重复上报不能把游标倒退
  const beforeSeq = ctx.dbRef().agentSession({ id: s1.id }).session.last_read_seq;
  ctx.dbRef().markAgentSessionRead({ id: s1.id, seq: 1 });
  assert.equal(ctx.dbRef().agentSession({ id: s1.id }).session.last_read_seq, beforeSeq, '游标单调递增不倒退');

  const filtered = ctx.dbRef().agentSessions({ unreadOnly: true });
  assert.equal(filtered.sessions.length, 1);
  assert.equal(filtered.sessions[0].external_id, 'r-2');
  assert.equal(filtered.unreadSummary.unreadMessages, 1, 'unreadSummary 始终是全局汇总');

  // 重启后已读状态保持
  ctx.reopen();
  assert.equal(ctx.dbRef().agentSession({ id: s1.id }).session.unread, 0, '重启后已读游标持久化');
  assert.equal(ctx.dbRef().agentSession({ id: s2.id }).session.unread, 1);
  assert.deepEqual(ctx.dbRef().markAgentSessionRead({ all: true }), { unreadMessages: 0, unreadSessions: 0, byType: { codex: { messages: 0, sessions: 0 } } });
  assert.equal(ctx.dbRef().agentSessions({ unreadOnly: true }).sessions.length, 0);
  assert.throws(() => ctx.dbRef().markAgentSessionRead({ id: 'missing-id' }), /不存在|无效/);
});

test('最近 10 分钟活跃的新会话首次导入保留末条助手回复未读；旧库升级迁移以当前进度为已读基线', t => {
  const ctx = setup(t);
  const nowIso = new Date(Date.now() - 30_000).toISOString();
  const fresh = [
    line(nowIso, { id: 'fresh-1', session_id: 'fresh-1', timestamp: nowIso, cwd: '/tmp/fresh' }, 'session_meta'),
    line(new Date(Date.now() - 20_000).toISOString(), { type: 'message', role: 'user', content: [{ type: 'input_text', text: '刚提的问题' }] }),
    line(nowIso, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '刚生成的回答' }] }),
  ].join('\n') + '\n';
  const day = join(ctx.codexDir, '2026', '12', '20');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-fresh-1.jsonl'), fresh);

  ctx.dbRef().setAgentSync({ enabled: true });
  const st = ctx.dbRef().syncAgentSessions();
  const fsRow = st.sessions.find(s => s.external_id === 'fresh-1');
  assert.equal(fsRow.unread, 1, '刚活跃的新会话首次收录保留最后一条回复未读');

  // 模拟老库：删掉 last_read_seq 列后重开触发迁移
  ctx.dbRef().close();
  const raw = new DatabaseSync(ctx.file);
  raw.exec('ALTER TABLE mw_agent_session DROP COLUMN last_read_seq');
  raw.close();
  ctx.reopenAfterExternalClose();
  const migrated = ctx.dbRef().agentSession({ id: fsRow.id }).session;
  assert.equal(migrated.unread, 0, '老库迁移时历史消息回填为已读基线');
  ctx.dbRef().appendSessionMessages(fsRow.id, [{ role: 'assistant', body: '迁移后新回复' }]);
  assert.equal(ctx.dbRef().agentSession({ id: fsRow.id }).session.unread, 1, '迁移后新消息正常触发未读');
});


