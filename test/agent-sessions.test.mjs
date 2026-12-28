import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMw } from '../src/mw.mjs';

function line(timestamp, payload, type = 'response_item') {
  return JSON.stringify({ timestamp, type, payload });
}

function writeSession(folder, { id = 'fake-session-1', user = '请帮我核对虚构记录', assistant = '已完成核对。', extra = [] } = {}) {
  const day = join(folder, '2026', '12', '25');
  mkdirSync(day, { recursive: true });
  const path = join(day, `rollout-${id}.jsonl`);
  writeFileSync(path, [
    line('2026-12-25T10:00:00.000Z', { id, session_id: id, timestamp: '2026-12-25T10:00:00.000Z', cwd: '/tmp/fake-project', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    line('2026-12-25T10:00:01.000Z', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '系统指令不应同步' }] }),
    line('2026-12-25T10:00:02.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: user }] }),
    line('2026-12-25T10:00:03.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: assistant }] }),
    ...extra,
  ].join('\n') + '\n');
  return path;
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-agent-sessions-'));
  const codexHome = join(root, 'codex-home');
  const codexDir = join(codexHome, 'sessions');
  mkdirSync(codexDir, { recursive: true });
  const db = openMw(join(root, 'test.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  return { root, codexHome, codexDir, db };
}

function writeStateNames(codexHome, rows) {
  const file = join(codexHome, 'state_5.sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS threads(id TEXT,rollout_path TEXT,name TEXT)');
  db.exec('DELETE FROM threads');
  const insert = db.prepare('INSERT INTO threads VALUES (?,?,?)');
  for (const [id, path, name] of rows) insert.run(id, path, name);
  db.close();
}

test('Agent 会话同步默认自动开启，显式暂停拒绝同步，恢复后同步并增量跳过保留只读详情', t => {
  const { codexDir, db } = setup(t);
  writeSession(codexDir);
  const initial = db.agentSessions();
  assert.equal(initial.enabled, true);
  assert.equal(initial.directoryExists, true);
  assert.deepEqual(initial.sessions, []);

  db.setAgentSync({ enabled: false });
  assert.equal(db.agentSessions().enabled, false);
  assert.throws(() => db.syncAgentSessions(), /请先启用/);

  db.setAgentSync({ enabled: true });
  const synced = db.syncAgentSessions();
  assert.equal(synced.enabled, true);
  assert.equal(synced.sync.synced, 1);
  assert.equal(synced.sync.skipped, 0);
  assert.equal(synced.sessions.length, 1);
  assert.equal(synced.sessions[0].title, '请帮我核对虚构记录');
  assert.equal(synced.sessions[0].message_count, 2);
  assert.equal(synced.sessions[0].cwd, '/tmp/fake-project');
  assert.equal('source_path' in synced.sessions[0], false);

  const detail = db.agentSession({ id: synced.sessions[0].id });
  assert.deepEqual(detail.messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(detail.messages[0].body, '请帮我核对虚构记录');
  assert.doesNotMatch(JSON.stringify(detail), /系统指令不应同步/);

  const again = db.syncAgentSessions();
  assert.equal(again.sync.synced, 0);
  assert.equal(again.sync.skipped, 1);
});

test('源文件追加消息后重新解析；关闭同步保留历史，清空同时关闭并删除', t => {
  const { codexDir, db } = setup(t);
  const path = writeSession(codexDir);
  db.setAgentSync({ enabled: true });
  const first = db.syncAgentSessions();
  const id = first.sessions[0].id;
  writeFileSync(path, [
    JSON.stringify({ timestamp: '2026-12-25T10:00:04.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '补充结果：已复查。' }] } }),
  ].join('\n') + '\n', { flag: 'a' });
  const second = db.syncAgentSessions();
  assert.equal(second.sync.synced, 1);
  assert.equal(second.sessions[0].message_count, 3);
  assert.equal(db.agentSession({ id }).messages.at(-1).body, '补充结果：已复查。');

  const disabled = db.setAgentSync({ enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.sessions.length, 1);
  assert.throws(() => db.syncAgentSessions(), /请先启用/);

  const cleared = db.clearAgentSessions();
  assert.equal(cleared.enabled, false);
  assert.equal(cleared.sessions.length, 0);
  assert.equal(cleared.lastSyncAt, null);
  assert.throws(() => db.agentSession({ id }), /不存在或已清空/);
});

test('会话标题优先使用 Codex 列表名称，重命名后未改动的文件也会更新标题', t => {
  const { codexHome, codexDir, db } = setup(t);
  const path = writeSession(codexDir);
  writeStateNames(codexHome, [['fake-session-1', path, 'Codex 列表里的名字']]);
  db.setAgentSync({ enabled: true });
  const first = db.syncAgentSessions();
  assert.equal(first.sessions[0].title, 'Codex 列表里的名字');
  writeStateNames(codexHome, [['fake-session-1', path, '重命名后的会话']]);
  const second = db.syncAgentSessions();
  assert.equal(second.sync.synced, 0);
  assert.equal(second.sync.renamed, 1);
  assert.equal(second.sync.skipped, 0);
  assert.equal(second.sessions[0].title, '重命名后的会话');
  const again = db.syncAgentSessions();
  assert.equal(again.sync.renamed, 0);
  assert.equal(again.sync.skipped, 1);
});

test('Codex 会话目录缺失时给出明确错误，非法详情 ID 被拒绝', t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-agent-missing-'));
  const db = openMw(join(root, 'test.sqlite'), { agentSessions: { codexSessionsDir: join(root, 'not-exist') } });
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const state = db.agentSessions();
  assert.equal(state.enabled, true);
  assert.equal(state.directoryExists, false);
  assert.throws(() => db.agentSession({ id: '' }), /无效的会话 ID/);
  assert.throws(() => db.agentSession({ id: 'missing' }), /不存在或已清空/);
  db.setAgentSync({ enabled: true });
  assert.throws(() => db.syncAgentSessions(), /未找到 Codex 会话目录/);
});
function writePinState(codexHome, rows) {
  const file = join(codexHome, 'state_5.sqlite');
  const db = new DatabaseSync(file);
  db.exec('DROP TABLE IF EXISTS threads');
  db.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,is_pinned INTEGER)');
  const insert = db.prepare('INSERT INTO threads VALUES (?,?,?,?)');
  for (const row of rows) insert.run(...row);
  db.close();
}

test('Codex is_pinned 同步置顶排序、手动置顶优先于同步且支持恢复跟随', t => {
  const { codexDir, codexHome, db } = setup(t);
  const pathA = writeSession(codexDir, { id: 'pin-a' });
  writeSession(codexDir, {
    id: 'pin-b',
    extra: [line('2026-12-25T18:00:00.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '更晚的消息' }] })],
  });
  writePinState(codexHome, [
    ['pin-a', pathA, '会话A', 1],
    ['pin-b', join(codexDir, '2026', '12', '25', 'rollout-pin-b.jsonl'), '会话B', 0],
  ]);
  db.setAgentSync({ enabled: true });
  const synced = db.syncAgentSessions();
  assert.equal(synced.sessions[0].id, 'codex:pin-a', 'Codex 置顶会话排在更晚的非置顶会话前面');
  assert.equal(synced.sessions[0].pinned, 1);
  assert.equal(synced.sessions[0].source_pinned, 1);
  assert.equal(synced.sessions[0].pin_manual, 0);
  assert.equal(synced.sessions[1].id, 'codex:pin-b');

  // 文件内容不变时，仅修改 state_5.sqlite 的 is_pinned 也应同步
  const rawState = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  rawState.exec("UPDATE threads SET is_pinned=1 WHERE id='pin-b'");
  rawState.close();
  const afterPinChange = db.syncAgentSessions();
  assert.equal(afterPinChange.sync.pinUpdated, 1);
  const bPinned = afterPinChange.sessions.find(s => s.id === 'codex:pin-b');
  assert.equal(bPinned.pinned, 1);
  assert.equal(afterPinChange.sessions[0].id, 'codex:pin-b', '两个都置顶时按更新时间倒序');

  // 本机手动取消 Codex 置顶后，同步不覆盖手动选择
  const manualOff = db.setAgentSessionPin({ id: 'codex:pin-b', pinned: false });
  assert.equal(manualOff.sessions.find(s => s.id === 'codex:pin-b').pin_manual, 1);
  assert.equal(manualOff.sessions.find(s => s.id === 'codex:pin-b').pinned, 0);
  const afterSyncAgain = db.syncAgentSessions();
  assert.equal(afterSyncAgain.sessions.find(s => s.id === 'codex:pin-b').pinned, 0, '手动取消不被 Codex 同步覆盖');
  assert.equal(afterSyncAgain.sessions.find(s => s.id === 'codex:pin-b').source_pinned, 1, '仍记录 Codex 源置顶状态');
  assert.equal(afterSyncAgain.sessions[0].id, 'codex:pin-a');

  // 恢复跟随客户端置顶
  const follow = db.setAgentSessionPin({ id: 'codex:pin-b', followSource: true });
  assert.equal(follow.sessions.find(s => s.id === 'codex:pin-b').pin_manual, 0);
  assert.equal(follow.sessions.find(s => s.id === 'codex:pin-b').pinned, 1);

  // 豆包等无源置顶字段的会话支持纯本地置顶，重复 upsert 不掉
  db.upsertExternalSession({ agentType: 'doubao', externalId: 'db-pin-1', title: '豆包会话', updatedAt: 1 });
  const dbPinned = db.setAgentSessionPin({ id: 'doubao:db-pin-1', pinned: true });
  assert.equal(dbPinned.sessions.find(s => s.id === 'doubao:db-pin-1').pinned, 1);
  db.upsertExternalSession({ agentType: 'doubao', externalId: 'db-pin-1', title: '豆包会话（新标题）', updatedAt: 9999999999999 });
  const dbAfterUpsert = db.agentSessions().sessions.find(s => s.id === 'doubao:db-pin-1');
  assert.equal(dbAfterUpsert.pinned, 1);
  assert.throws(() => db.setAgentSessionPin({ id: 'codex:not-exist', pinned: true }), /不存在/);
  assert.throws(() => db.setAgentSessionPin({ id: '', pinned: true }), /无效的会话 ID/);
});

test('旧库缺少置顶列时重开自动补齐迁移', t => {
  const root = mkdtempSync(join(tmpdir(), 'hub-pin-mig-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'test.sqlite');
  const opts = { agentSessions: { codexSessionsDir: join(root, 'codex-home', 'sessions'), codexHome: join(root, 'codex-home') } };
  openMw(file, opts).close();
  const raw = new DatabaseSync(file);
  raw.exec('ALTER TABLE mw_agent_session DROP COLUMN pinned');
  raw.exec('ALTER TABLE mw_agent_session DROP COLUMN pin_manual');
  raw.exec('ALTER TABLE mw_agent_session DROP COLUMN source_pinned');
  raw.close();
  const reopened = openMw(file, opts);
  t.after(() => reopened.close());
  const session = reopened.upsertExternalSession({ agentType: 'doubao', externalId: 'mig-1', title: '迁移样例' });
  assert.equal(session.pinned, 0);
  assert.equal(session.pin_manual, 0);
  assert.equal(session.source_pinned, 0);
  const pinned = reopened.setAgentSessionPin({ id: session.id, pinned: true });
  assert.equal(pinned.sessions[0].pinned, 1);
});

test('本地会话搜索与筛选查询只读 SQLite，支持正文摘要与特殊字符转义', t => {
  const rootDir = mkdtempSync(join(tmpdir(), 'hub-search-only-'));
  const dir = join(rootDir, 'codex');
  mkdirSync(dir, { recursive: true });
  const db = openMw(join(rootDir, 's.sqlite'), { agentSessions: { codexSessionsDir: dir, codexHome: rootDir } });
  t.after(() => { try { db.close(); } catch {} rmSync(rootDir, { recursive: true, force: true }); });
    db.upsertExternalSession({ agentType: 'doubao', externalId: 'db-alpha-1', title: '季度目标规划', updatedAt: 100 });
    db.replaceSessionMessages('doubao:db-alpha-1', [{ role: 'user', body: '这里有一段独特的暗号蓝色鲸鱼讨论进度 100%' }]);
    db.upsertExternalSession({ agentType: 'codex', externalId: 'cx-beta-2', title: '修复登录异常', updatedAt: 200 });
    db.upsertExternalSession({ agentType: 'doubao', externalId: 'db-gamma-3', title: '季度目标复盘', updatedAt: 300 });
    db.setAgentSessionPin({ id: 'doubao:db-gamma-3', pinned: true });

    assert.equal(db.agentSessions({ query: '季度目标' }).sessions.length, 2, '按标题模糊匹配');
    assert.equal(db.agentSessions({ query: 'db-alpha' }).sessions.length, 1, '按 external_id 匹配');
    assert.equal(db.agentSessions({ query: '蓝色鲸鱼' }).sessions.length, 0, '默认未授权正文索引：不搜聊天正文');
    assert.equal(existsSync(join(rootDir, 'session-body-index.sqlite')), false, '未授权前绝不创建索引文件');
    db.bodySearchIndex({ enabled: true });
    assert.equal(existsSync(join(rootDir, 'session-body-index.sqlite')), true, '授权后创建独立索引文件');
    assert.equal(db.agentSessions({ query: '蓝色鲸鱼' }).sessions.length, 1, '授权开启后按消息正文匹配');
    const bodyHit = db.agentSessions({ query: '蓝色鲸鱼' }).sessions[0];
    assert.match(bodyHit.snippet, /蓝色鲸鱼/, '正文命中返回匹配片段');
    assert.equal(db.agentSessions({ query: '蓝色鲸鱼' }).sessions[0].external_id, 'db-alpha-1');
    assert.equal(db.agentSessions({ query: '100%' }).sessions.length, 1, '百分号字面量转义不误匹配');
    db.bodySearchIndex({ enabled: false });
    assert.equal(db.agentSessions({ query: '蓝色鲸鱼' }).sessions.length, 0, '关闭授权后立即恢复只搜标题/ID');
    assert.equal(existsSync(join(rootDir, 'session-body-index.sqlite')), false, '关闭授权时删除独立索引文件');
    assert.equal(db.agentSessions({ query: 'db_alpha' }).sessions.length, 0, '下划线不作为通配符');
    assert.equal(db.agentSessions({ query: '季度目标', agentType: 'doubao', pinnedOnly: true }).sessions.length, 1, '组合类型与只看置顶');
    assert.equal(db.agentSessions({ query: '季度目标', agentType: 'codex' }).sessions.length, 0);
    assert.equal(db.agentSessions({ query: '不存在的词xyz' }).sessions.length, 0);

    const defAuto = db.agentSessions().autoSyncMs;
    assert.equal(defAuto, 5000, '默认每 5 秒自动更新');
    assert.equal(db.setAgentAutoSync({ intervalMs: 15000 }).autoSyncMs, 15000);
    assert.equal(db.setAgentAutoSync({ intervalMs: 300000 }).autoSyncMs, 300000);
    assert.equal(db.setAgentAutoSync({ intervalMs: 0 }).autoSyncMs, 0);
    assert.throws(() => db.setAgentAutoSync({ intervalMs: 12345 }), /无效的自动更新间隔/);
});

test('同步 Codex 图片进 mw_agent_message.meta.images，且本地去重不受影响', t => {
  const { codexDir, db } = setup(t);
  const pngData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAACcUlEQVR42u3TQQ2AQAxFwdXCCRFYwApKkIAhnHAiOFhEkNB2Mz9PQdNp83pKKlpzAglgSQBLAlgCWFJBwNfTJSUMYAlgSQBLAlgCGGAJYEkASwJYAlgSwJIAlgAGWAJYEsCSAJYABlgCWBLAkgCWAJYEsCSAJYABlgCWBLAkgCWAJQEsCWBJAEsASwJYEsASwABLAEsCWBLAEsCSAJYEsAQwwBLAkgCWBLAEMMDSCIC7maUcwGYAmxnAZgawGcAAmwFsZgCbGcBmAJsZwGYGsBnAAJsBbGYAmxnAZgADbAawmQFsZn8AnvZNUX38iftYFBXAAhhggAEWwAJYAAtggAEGGGCAAQZYAAtgASyAAQYYYIABBhhgASyAAQYYYIABBhhgASyABbAABhhggAEGGGCABbAAFsACGGCAAQYYYIABFsACGGCAAQYYYIABFsACWAALYIABBhhggAEGWAALYAEsgAEGGGCQAAYJYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBhhggAWwAAYYYIABBhhggAWwABbAAhhggAEGGGCAARbAAlgAC2CAAQYYYIABBlgAC2CAAQYYYIABBlgAC2ABLIABBhhggAEGGGABLIAFsAAGGGCAAQYYYIAFsAAGGGCAAQYYYIAFsAAWwAIYYIABBhhggAEWwAJYAAtggAEGWAALYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBtjMAgawGcBmBrCZAWwGMMBmAJsZwGYGsBnAZgawmQFsBjDAZgCbGcBmBrAZwACbAWxmAJsZwGYAmxnAZgawGcAAm40HWFKVAJYAlgSwJIAlgCWl7wV5OBKydszZngAAAABJRU5ErkJggg==';
  writeSession(codexDir, {
    extra: [line('2026-12-25T10:00:05.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '带图提问' }, { type: 'input_image', image_url: pngData }] })],
  });
  db.setAgentSync({ enabled: true });
  const res = db.syncAgentSessions();
  assert.equal(res.sync.synced >= 1, true);
  const sess = db.agentSessions().sessions.find(s => s.external_id === 'fake-session-1');
  const detail = db.agentSession({ id: sess.id });
  const imgMsg = detail.messages.find(m => m.body === '带图提问');
  assert.ok(imgMsg?.meta?.images?.length === 1, 'meta.images 持久化并正确反序列化');
  assert.ok(imgMsg.meta.images[0].src.startsWith('data:image/png;base64,'));
  const again = db.syncAgentSessions();
  assert.equal(again.sync.synced, 0, '二次同步跳过未变化文件不重复插入');
  assert.equal(db.agentSession({ id: sess.id }).messages.filter(m => m.body === '带图提问').length, 1);
});

test('同一 Codex 线程多个 rollout 分段合并去重：旧段绝不覆盖新段，定向 paths 同步自动扩展同线程全部段', t => {
  const { root, codexDir, codexHome, db } = setup(t);
  const tid = '01a2ad3d-15a9-79a0-b40e-fe6bcc104485';
  const segId = '01a2aef4-4ed6-7b82-9560-b51f642a33ac';
  const oldDir = join(codexDir, '2026', '12', '25');
  const newDir = join(codexDir, '2026', '12', '26');
  mkdirSync(oldDir, { recursive: true });
  mkdirSync(newDir, { recursive: true });
  const oldPath = join(oldDir, `rollout-2026-12-25T20-46-31-${tid}.jsonl`);
  const newPath = join(newDir, `rollout-2026-12-26T04-46-16-${tid}_${segId}.jsonl`);
  const msg = (ts, id, role, text) => line(ts, { type: 'message', id, role, content: [{ type: 'input_text', text }] });
  writeFileSync(oldPath, [
    line('2026-12-25T20:46:31.000Z', { id: tid, session_id: tid, timestamp: '2026-12-25T20:46:31.000Z', cwd: '/tmp/fake-project' }, 'session_meta'),
    msg('2026-12-25T20:46:32.000Z', 'm-agents', 'user', '# AGENTS.md instructions for /tmp/fake-project\n<INSTRUCTIONS>rules</INSTRUCTIONS>'),
    msg('2026-12-25T20:46:33.000Z', 'm-env', 'user', '<environment_context><cwd>/tmp/fake-project</cwd></environment_context>'),
    msg('2026-12-25T20:47:00.000Z', 'm-u1', 'user', '压缩前的真实需求'),
    msg('2026-12-25T20:50:00.000Z', 'm-a1', 'assistant', '压缩前的助手回复'),
  ].join('\n') + '\n');
  writeFileSync(newPath, [
    line('2026-12-26T04:46:16.000Z', { id: tid, session_id: tid, timestamp: '2026-12-26T04:46:16.000Z', cwd: '/tmp/fake-project' }, 'session_meta'),
    msg('2026-12-26T04:47:00.000Z', 'm-u2', 'user', '跨天续接后的新提问'),
    msg('2026-12-26T04:47:30.000Z', 'm-a2', 'assistant', '新分段最新回复'),
  ].join('\n') + '\n');

  const state = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  state.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,title TEXT)');
  state.prepare('INSERT INTO threads VALUES (?,?,?,?)').run(tid, newPath, 'ADP｜项目统筹与合测跟进', '自动摘要标题');
  state.close();

  db.setAgentSync({ enabled: true });
  const first = db.syncAgentSessions();
  assert.equal(first.sync.synced, 1, '同一线程两个分段只算一个会话同步一次');
  assert.equal(first.sessions.length, 1);
  assert.equal(first.sessions[0].id, `codex:${tid}`);
  assert.equal(first.sessions[0].title, 'ADP｜项目统筹与合测跟进', '即使旧段不在 rollout_path 中，标题也按线程 ID 取到 threads.name');
  assert.equal(first.sessions[0].updated_at, Date.parse('2026-12-26T04:47:30.000Z'));
  const detail1 = db.agentSession({ id: `codex:${tid}` });
  const bodies = detail1.messages.map(m => m.body);
  assert.deepEqual([bodies.at(-1), bodies.at(-2)], ['新分段最新回复', '跨天续接后的新提问'], '新分段最新回复排在最末尾');
  assert.ok(bodies.includes('压缩前的真实需求') && bodies.includes('压缩前的助手回复'), '旧段历史消息保留');
  assert.equal(detail1.session.message_count, detail1.messages.length);

  const again = db.syncAgentSessions();
  assert.equal(again.sync.synced, 0);
  assert.equal(again.sync.skipped, 1, '两个分段签名未变时整组跳过 1 次');
  const oldTarget = db.syncAgentSessions({ paths: [oldPath] });
  assert.equal(oldTarget.sync.handledFiles, 2, '定向传入旧段路径会扩展到同线程全部段文件');
  assert.equal(oldTarget.sync.skipped, 1);
  assert.equal(db.agentSession({ id: `codex:${tid}` }).messages.at(-1).body, '新分段最新回复', '旧段定向触发不会覆盖回旧段消息');

  // 模拟新段继续追加消息，但文件监听只投递了旧段路径
  writeFileSync(newPath, msg('2026-12-26T04:55:00.000Z', 'm-a3', 'assistant', '最新追加的助手回复') + '\n', { flag: 'a' });
  const fromOld = db.syncAgentSessions({ paths: [oldPath] });
  assert.equal(fromOld.sync.synced, 1);
  assert.deepEqual(fromOld.sync.syncedIds, [`codex:${tid}`]);
  assert.equal(db.agentSession({ id: `codex:${tid}` }).messages.at(-1).body, '最新追加的助手回复');

  // 删除 threads.name 后标题回退首条真人发言而非 AGENTS.md / environment_context
  stateCloseAndClearTitle(join(codexHome, 'state_5.sqlite'), tid);
  const hubRaw = new DatabaseSync(join(root, 'test.sqlite'));
  hubRaw.exec("UPDATE mw_setting SET value='2' WHERE key='agent_sync:codex:parser_version'");
  hubRaw.close();
  const noName = db.syncAgentSessions();
  assert.equal(noName.sessions[0].title, '压缩前的真实需求');

  const raw = new DatabaseSync(join(root, 'test.sqlite'), { readOnly: true });
  assert.equal(raw.prepare("SELECT value FROM mw_setting WHERE key='agent_sync:codex:parser_version'").get().value, '6');
  assert.ok(raw.prepare('SELECT source_signature FROM mw_agent_session WHERE id=?').get(`codex:${tid}`).source_signature.includes(newPath));
  raw.close();
});

function stateCloseAndClearTitle(file, tid) {
  const db = new DatabaseSync(file);
  db.exec('UPDATE threads SET name=\'\', title=\'\'');
  db.close();
}

test('旧库缺少 source_signature 列时自动迁移并一次性重扫修复旧数据', t => {
  const { root, codexDir, db } = setup(t);
  writeSession(codexDir);
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions();
  db.close();
  const file = join(root, 'test.sqlite');
  const raw = new DatabaseSync(file);
  raw.exec("ALTER TABLE mw_agent_session DROP COLUMN source_signature");
  raw.exec("UPDATE mw_setting SET value='2' WHERE key='agent_sync:codex:parser_version'");
  raw.close();
  const reopened = openMw(file, { agentSessions: { codexSessionsDir: codexDir, codexHome: join(root, 'codex-home') } });
  t.after(() => { try { reopened.close(); } catch {} });
  reopened.setAgentSync({ enabled: true });
  const healed = reopened.syncAgentSessions();
  assert.equal(healed.sync.synced, 1, 'parser_version 过旧触发一次性重扫，不依赖空签名');
  assert.equal(healed.sessions[0].title, '请帮我核对虚构记录');
});

test('超过 20MB 的 Codex 长会话不再被丢弃：尾部增量解析最近消息、签名缓存幂等、追加内容实时入库', t => {
  const { codexDir, db } = setup(t);
  db.setAgentSync({ enabled: true });
  db.syncAgentSessions(); // 先做一次全量同步写入最新 parser_version
  const dir = join(codexDir, '2026', '12', '15');
  mkdirSync(dir, { recursive: true });
  const id = '019c1234-5678-7890-abcd-ef1234567890';
  const file = join(dir, `rollout-2026-12-15T10-00-00-${id}.jsonl`);
  const padText = 'x'.repeat(1024 * 1024); // 1MB 填充块用于快速造出超 20MB 文件
  const lines = [
    line('2026-12-15T10:00:00.000Z', { id, session_id: id, timestamp: '2026-12-15T10:00:00.000Z', cwd: '/tmp/long-proj', originator: 'Codex Desktop' }, 'session_meta'),
  ];
  // 造 24 行含 1MB 大字段的非消息记录（developer 噪音或 function_call_output），文件体积约 24MB
  for (let i = 0; i < 24; i += 1) {
    lines.push(line(`2026-12-15T10:0${i % 10}:00.000Z`, { type: 'function_call_output', call_id: `c${i}`, output: padText }));
  }
  lines.push(line('2026-12-27T02:30:00.000Z', { id: 'msg-first-1', type: 'message', role: 'user', content: [{ type: 'input_text', text: '大文件最新提问A' }] }));
  lines.push(line('2026-12-27T02:30:05.000Z', { id: 'msg-assist-1', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '大文件最新回复A' }] }));
  writeFileSync(file, lines.join('\n') + '\n');

  const r1 = db.syncAgentSessions({ paths: [file] });
  assert.equal(r1.sync.tooLarge, 0, '超限大文件不再计入丢弃上限告警');
  assert.ok(r1.sync.largeTail >= 1, '标记了尾部增量解析');
  assert.equal(r1.sync.synced, 1);
  const d1 = db.agentSession({ id: `codex:${id}` });
  assert.ok(d1.messages.some(m => m.body === '大文件最新提问A'), '大文件尾部新提问已入库');
  assert.ok(d1.messages.some(m => m.body === '大文件最新回复A'), '大文件尾部新回复已入库');

  // 文件未变时再次同步走签名缓存 skip，不重复写
  const r2 = db.syncAgentSessions({ paths: [file] });
  assert.equal(r2.sync.synced, 0);

  // 追加新消息后再次同步，新内容立即入库且不重复旧消息
  const appendLine = line('2026-12-27T02:31:10.000Z', { id: 'msg-assist-2', type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '追加的新回复B' }] }) + '\n';
  writeFileSync(file, appendLine, { flag: 'a' });
  const r3 = db.syncAgentSessions({ paths: [file] });
  assert.equal(r3.sync.synced, 1);
  const d3 = db.agentSession({ id: `codex:${id}` });
  assert.equal(d3.messages.filter(m => m.body === '大文件最新回复A').length, 1, '旧回复不重复');
  assert.equal(d3.messages.filter(m => m.body === '追加的新回复B').length, 1, '追加回复已实时入库');
  assert.equal(d3.session.external_id, id, '会话归属到正确的 meta.session_id');
});

test('upsertExternalSession 自愈豆包异常未来 updated_at 且正常 MAX 语义不被停滞源时间覆盖', () => {
  const root = mkdtempSync(join(tmpdir(), 'hub-upsert-fix-'));
  const file = join(root, 'test.sqlite');
  const db = openMw(file);
  try {
    const now = Date.now();
    const ext = 'fix-doubao-updated-at-1';
    const t12 = now - 6 * 3600_000;
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '同步配置', updatedAt: t12 });
    const rawDb = new DatabaseSync(file);
    rawDb.prepare('UPDATE mw_agent_session SET updated_at=? WHERE id=?').run(now + 83 * 60_000, `doubao:${ext}`);
    rawDb.close();
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '同步配置', updatedAt: t12 });
    let row = db.agentSession({ id: `doubao:${ext}` }).session;
    assert.equal(row.updated_at, t12, '存量未来时间污染在下次列表同步时回落');

    // 已确认新增内容推进出的较晚活跃时间（比上游停滞 updated_at 晚约 8 小时），不能被 7.5~8.5h 启发式误伤回落
    const activeAt = now - 2 * 3600_000;
    db.setSessionUpdatedAt(`doubao:${ext}`, activeAt);
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '同步配置', updatedAt: now - 10 * 3600_000 });
    row = db.agentSession({ id: `doubao:${ext}` }).session;
    assert.equal(row.updated_at, activeAt, '正常活跃时间按 MAX 保留，不被停滞上游时间拉回');

    const newer = activeAt + 2 * 60_000;
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '同步配置', updatedAt: newer });
    row = db.agentSession({ id: `doubao:${ext}` }).session;
    assert.equal(row.updated_at, newer);
  } finally {
    try { db.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});

test('会话名双向覆盖：本地改名不被上游未变的同步冲掉，上游改名则覆盖本地', t => {
  const { codexHome, codexDir, db } = setup(t);
  // Codex 线程 ID 必须落在 rollout 文件名里才能被标题索引按 ID 命中
  const uuid = '11111111-2222-3333-4444-555555555555';
  const day = join(codexDir, '2026', '12', '25');
  mkdirSync(day, { recursive: true });
  const path = join(day, `rollout-2026-12-25T10-00-00-${uuid}.jsonl`);
  const writeRollout = assistant => writeFileSync(path, [
    line('2026-12-25T10:00:00.000Z', { id: uuid, session_id: uuid, timestamp: '2026-12-25T10:00:00.000Z', cwd: '/tmp/fake-project', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    line('2026-12-25T10:00:02.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '请帮我核对虚构记录' }] }),
    line('2026-12-25T10:00:03.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: assistant }] }),
  ].join('\n') + '\n');
  writeRollout('已完成核对。');
  const first = db.syncAgentSessions();
  const id = `codex:${uuid}`;
  assert.equal(first.sessions[0].id, id);
  assert.equal(first.sessions[0].title, '请帮我核对虚构记录', '首次入库标题来自首条用户消息');

  // 上游（Codex 侧边栏）给出名字：视为上游改名，覆盖本地并记录水位
  writeStateNames(codexHome, [[uuid, path, '上游会话名 A']]);
  const renamedBySource = db.syncAgentSessions();
  assert.equal(renamedBySource.sync.renamed, 1);
  let row = db.agentSession({ id }).session;
  assert.equal(row.title, '上游会话名 A');
  assert.equal(row.title_source, '上游会话名 A');
  assert.equal(Number(row.title_manual), 0);

  // 本机手动改名
  db.renameAgentSession({ id, title: '本机改的名字' });
  row = db.agentSession({ id }).session;
  assert.equal(row.title, '本机改的名字');
  assert.equal(Number(row.title_manual), 1);

  // 上游没改名 → 同步不得冲掉本地名（签名未变走快速分支）
  const kept = db.syncAgentSessions();
  assert.equal(kept.sync.renamed, 0);
  row = db.agentSession({ id }).session;
  assert.equal(row.title, '本机改的名字', '上游未改名时保留本地标题');

  // 上游改名 → 覆盖本地名并清掉手动标记
  writeStateNames(codexHome, [[uuid, path, '上游会话名 B']]);
  db.syncAgentSessions();
  row = db.agentSession({ id }).session;
  assert.equal(row.title, '上游会话名 B', '上游改名后覆盖本地');
  assert.equal(Number(row.title_manual), 0);

  // 再次本机改名后，源文件内容变化走全量重解析分支，同样保留本地名
  db.renameAgentSession({ id, title: '本机改的名字 2' });
  writeRollout('已完成核对，并补充了一条。');
  db.syncAgentSessions();
  row = db.agentSession({ id }).session;
  assert.equal(row.title, '本机改的名字 2', '全量重解析分支也不冲掉本地名');

  // 全量分支下上游改名同样覆盖
  writeStateNames(codexHome, [[uuid, path, '上游会话名 C']]);
  writeRollout('已完成核对，并补充了两条。');
  db.syncAgentSessions();
  row = db.agentSession({ id }).session;
  assert.equal(row.title, '上游会话名 C');
  assert.equal(Number(row.title_manual), 0);

  // 恢复跟随上游（followSourceTitle）与非法输入校验
  db.renameAgentSession({ id, title: '本机改的名字 3' });
  db.followSourceTitle({ id });
  row = db.agentSession({ id }).session;
  assert.equal(row.title, '上游会话名 C');
  assert.equal(Number(row.title_manual), 0);
  assert.throws(() => db.renameAgentSession({ id, title: '   ' }), /不能为空/);
  assert.throws(() => db.renameAgentSession({ id: 'codex:not-exist', title: 'x' }), /不存在/);
});

test('豆包等外部会话名同样双向覆盖：上游改名覆盖，未改名保留本地', () => {
  const root = mkdtempSync(join(tmpdir(), 'hub-title-bidi-'));
  const db = openMw(join(root, 'test.sqlite'));
  try {
    const ext = 'title-bidi-doubao-1';
    const id = `doubao:${ext}`;
    const now = Date.now();
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '豆包上游名 A', updatedAt: now - 60_000 });
    db.renameAgentSession({ id, title: '我改的豆包会话' });
    // 上游没改名，只是又同步了一次
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '豆包上游名 A', updatedAt: now - 30_000 });
    assert.equal(db.agentSession({ id }).session.title, '我改的豆包会话');
    // 上游改名
    db.upsertExternalSession({ agentType: 'doubao', externalId: ext, title: '豆包上游名 B', updatedAt: now });
    const row = db.agentSession({ id }).session;
    assert.equal(row.title, '豆包上游名 B');
    assert.equal(Number(row.title_manual), 0);
  } finally {
    try { db.close(); } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});

test('旧库缺少 title_manual/title_source 列时自动迁移并把存量标题记为上游水位', () => {
  const root = mkdtempSync(join(tmpdir(), 'hub-title-migrate-'));
  const file = join(root, 'test.sqlite');
  try {
    const legacy = new DatabaseSync(file);
    legacy.exec(`CREATE TABLE mw_agent_session(
      id TEXT PRIMARY KEY,provider TEXT NOT NULL,external_id TEXT NOT NULL,title TEXT NOT NULL,cwd TEXT,
      model_provider TEXT,originator TEXT,cli_version TEXT,source_path TEXT NOT NULL,
      source_mtime INTEGER NOT NULL,source_size INTEGER NOT NULL,started_at INTEGER,updated_at INTEGER,
      message_count INTEGER NOT NULL DEFAULT 0,synced_at INTEGER NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,pin_manual INTEGER NOT NULL DEFAULT 0,source_pinned INTEGER NOT NULL DEFAULT 0,
      last_read_seq INTEGER NOT NULL DEFAULT 0,source_signature TEXT NOT NULL DEFAULT '',
      UNIQUE(provider,external_id))`);
    legacy.prepare('INSERT INTO mw_agent_session(id,provider,external_id,title,source_path,source_mtime,source_size,synced_at) VALUES(?,?,?,?,?,?,?,?)')
      .run('codex:legacy-1', 'codex', 'legacy-1', '存量会话名', '/tmp/x.jsonl', 0, 0, Date.now());
    legacy.close();

    const db = openMw(file);
    const raw = new DatabaseSync(file);
    const cols = raw.prepare('PRAGMA table_info(mw_agent_session)').all().map(c => c.name);
    assert.ok(cols.includes('title_manual'));
    assert.ok(cols.includes('title_source'));
    const row = raw.prepare('SELECT title,title_source,title_manual FROM mw_agent_session WHERE id=?').get('codex:legacy-1');
    assert.equal(row.title, '存量会话名');
    assert.equal(row.title_source, '存量会话名', '存量标题记为已见到的上游名，避免迁移后被判为上游改名');
    assert.equal(Number(row.title_manual), 0);
    raw.close();
    db.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
