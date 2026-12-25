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
  t.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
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

test('Agent 会话同步默认关闭，显式开启后同步、增量跳过并保留只读详情', t => {
  const { codexDir, db } = setup(t);
  writeSession(codexDir);
  const initial = db.agentSessions();
  assert.equal(initial.enabled, false);
  assert.equal(initial.directoryExists, true);
  assert.deepEqual(initial.sessions, []);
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
  assert.equal(state.enabled, false);
  assert.equal(state.directoryExists, false);
  assert.throws(() => db.agentSession({ id: '' }), /无效的会话 ID/);
  assert.throws(() => db.agentSession({ id: 'missing' }), /不存在或已清空/);
  db.setAgentSync({ enabled: true });
  assert.throws(() => db.syncAgentSessions(), /未找到 Codex 会话目录/);
});