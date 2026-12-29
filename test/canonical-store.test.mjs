import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openMw } from '../src/mw.mjs';
import { captureRawText, blocksFromMessage, projectSessionToCanonical } from '../src/mw/canonical-store.mjs';

function line(timestamp, payload, type = 'response_item') {
  return JSON.stringify({ timestamp, type, payload });
}

function writeSession(folder, { id = 'canonical-session-1', user = '请核对双存储结构', assistant = '已按原始层+适配层落地。', extra = [] } = {}) {
  const day = join(folder, '2026', '12', '29');
  mkdirSync(day, { recursive: true });
  const path = join(day, `rollout-${id}.jsonl`);
  writeFileSync(path, [
    line('2026-12-29T10:00:00.000Z', { id, session_id: id, timestamp: '2026-12-29T10:00:00.000Z', cwd: '/tmp/canonical-project', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    line('2026-12-29T10:00:01.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: user }] }),
    line('2026-12-29T10:00:02.000Z', { type: 'reasoning', summary: [{ type: 'summary_text', text: '先确认分层再写库' }] }),
    line('2026-12-29T10:00:03.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: assistant }] }),
    line('2026-12-29T10:00:04.000Z', { type: 'function_call', call_id: 'call-1', name: 'shell', arguments: { command: 'ls' } }),
    line('2026-12-29T10:00:05.000Z', { type: 'function_call_output', call_id: 'call-1', output: 'a.md' }),
    ...extra,
  ].join('\n') + '\n');
  return path;
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-canonical-'));
  const codexHome = join(root, 'codex-home');
  const codexDir = join(codexHome, 'sessions');
  mkdirSync(codexDir, { recursive: true });
  const dbFile = join(root, 'test.sqlite');
  const db = openMw(dbFile, { agentSessions: { codexSessionsDir: codexDir, codexHome } });
  db.setAgentSync({ enabled: true });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  return { root, codexDir, dbFile, db };
}

function rawDb(dbFile) {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  db.exec('PRAGMA busy_timeout=3000');
  return db;
}

test('Codex 同步同时落原始事件层与 canonical 适配层，且幂等不重复', t => {
  const { codexDir, dbFile, db } = setup(t);
  const path = writeSession(codexDir);
  const result = db.syncAgentSessions().sync;
  assert.equal(result.synced, 1);

  const reader = rawDb(dbFile);
  try {
    const source = reader.prepare("SELECT * FROM mw_raw_source WHERE agent_type='codex'").get();
    assert.ok(source, 'raw_source 应存在');
    assert.equal(source.format, 'codex-rollout-jsonl');
    assert.equal(source.event_count, 6);
    assert.equal(source.source_path, path);
    const events = reader.prepare('SELECT line_no,event_kind,event_type,external_id,payload FROM mw_raw_event WHERE source_id=? ORDER BY line_no').all(source.id);
    assert.equal(events.length, 6);
    assert.equal(events[0].event_kind, 'session_meta');
    assert.equal(events[2].event_type, 'reasoning');
    assert.ok(events[1].payload.includes('请核对双存储结构'), '原始 payload 必须原样保留');

    const canon = db.mwCanonicalSession({ id: 'codex:canonical-session-1' });
    assert.equal(canon.agent_type, 'codex');
    assert.equal(canon.title, '请核对双存储结构');
    assert.equal(canon.raw_source_id, source.id);
    assert.equal(canon.messages.length, 2);
    assert.equal(canon.messages[0].role, 'user');
    assert.equal(canon.messages[1].role, 'assistant');
    assert.equal(canon.messages[0].time_source, 'source');
    // 思考块 + 正文块
    const assistantBlocks = canon.messages[1].blocks.map(b => b.block_type);
    assert.ok(assistantBlocks.includes('thinking'), '应有 thinking 块');
    assert.ok(assistantBlocks.includes('text'), '应有 text 块');
    // 工具调用/结果作为会话级块
    const toolTypes = canon.sessionBlocks.map(b => b.block_type).sort();
    assert.deepEqual(toolTypes, ['tool_call', 'tool_result']);
    const call = canon.sessionBlocks.find(b => b.block_type === 'tool_call');
    assert.equal(call.call_id, 'call-1');
    assert.equal(call.name, 'shell');
    assert.equal(call.status, 'running');
    const output = canon.sessionBlocks.find(b => b.block_type === 'tool_result');
    assert.equal(output.payload.content, 'a.md');

    // 再次同步：签名未变跳过，raw 事件不重复、canonical 行数稳定
    const second = db.syncAgentSessions().sync;
    assert.equal(second.skipped, 1);
    const eventCount = reader.prepare('SELECT COUNT(*) n FROM mw_raw_event WHERE source_id=?').get(source.id).n;
    assert.equal(eventCount, 6);
    const canonAgain = db.mwCanonicalSession({ id: 'codex:canonical-session-1' });
    assert.equal(canonAgain.messages.length, 2);
  } finally {
    reader.close();
  }
});

test('backfill 可从旧投影缺失状态重建 canonical，且只处理缺失会话', t => {
  const { codexDir, dbFile, db } = setup(t);
  writeSession(codexDir);
  db.syncAgentSessions();
  const id = 'codex:canonical-session-1';

  const reader = new DatabaseSync(dbFile);
  reader.exec('DELETE FROM mw_canonical_block');
  reader.exec('DELETE FROM mw_canonical_message');
  reader.exec('DELETE FROM mw_canonical_session');
  reader.close();

  const first = db.mwCanonicalBackfill({ limit: 10 });
  assert.equal(first.processed, 1);
  assert.equal(first.remaining, 0);
  const canon = db.mwCanonicalSession({ id });
  assert.equal(canon.messages.length, 2);
  assert.ok(canon.sessionBlocks.length >= 2);

  const second = db.mwCanonicalBackfill({ limit: 10 });
  assert.equal(second.processed, 0);
  assert.equal(second.remaining, 0);
});

test('replaceSessionMessages 写入后 canonical 同步刷新（豆包/如意导出链路）', t => {
  const { codexDir, db } = setup(t);
  writeSession(codexDir);
  db.syncAgentSessions();
  const id = 'codex:canonical-session-1';

  db.replaceSessionMessages(id, [
    { role: 'user', body: '豆包导出的新问题', externalId: 'doubao-u-1', at: Date.now() },
    { role: 'assistant', body: '豆包导出的新回答', externalId: 'doubao-a-1', at: Date.now() + 1000 },
  ]);
  const canon = db.mwCanonicalSession({ id });
  assert.equal(canon.messages.length, 2);
  assert.equal(canon.messages[0].text, '豆包导出的新问题');
  assert.equal(canon.messages[0].external_id, 'doubao-u-1');
  assert.equal(canon.messages[0].dedupe_key, 'ext:doubao-u-1');
});

test('captureRawText 支持非 JSONL 整段留存与幂等追加', () => {
  const rows = [];
  const ctx = {
    one: () => ({ id: 'raw:x', event_count: 0 }),
    write: (sql, ...args) => { rows.push({ sql, args }); return { changes: 1, lastInsertRowid: rows.length }; },
  };
  const r1 = captureRawText(ctx, { agentType: 'doubao', format: 'doubao-export-json', sourcePath: '/tmp/d.json', text: '{"a":1}\n{"b":2}' });
  assert.equal(r1.inserted, 2);
  assert.equal(r1.eventCount, 0); // mock one 固定返回 0，仅验证调用
  const r2 = captureRawText(ctx, { agentType: 'doubao', format: 'doubao-export-json', sourcePath: '/tmp/d.json', text: '{"a":1}\n{"b":2}\n{"c":3}' });
  assert.equal(r2.inserted, 3);
});

test('blocksFromMessage 覆盖正文/思考/图片/进度/交接卡', () => {
  const blocks = blocksFromMessage(
    { kind: 'progress', body: '正在执行', external_id: 'local:1' },
    { steps: [{ key: 's1', title: '步骤一', status: 'running' }], images: [{ src: 'data:image/png;base64,AA==', mime: 'image/png' }] },
  );
  const types = blocks.map(b => b.block_type);
  assert.ok(types.includes('text'));
  assert.ok(types.includes('progress'));
  assert.ok(types.includes('attachment'));
  assert.equal(blocks.find(b => b.block_type === 'attachment').payload.kind, 'image');

  const handoff = blocksFromMessage({ kind: 'handoff', body: '交接内容' }, { fromSessionId: 'a', targetSessionId: 'b' });
  assert.ok(handoff.some(b => b.block_type === 'system_note' && b.payload.card === 'handoff'));

  const fallback = blocksFromMessage({ kind: 'chat', body: '' }, null);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].block_type, 'text');
});


test('如意本地历史同步留存 rawText 并投影 canonical；mwRawCaptureText 可用', t => {
  const { dbFile, db } = setup(t);
  const rawText = [
    JSON.stringify({ type: 'session_meta', payload: { id: 'ruyi-raw-1' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '如意原始问题' }] } }),
  ].join('\n');
  const res = db.syncExternalSessionHistory({
    agentType: 'ruyi', externalId: 'ruyi-raw-1', title: '如意原始会话',
    sourcePath: '/tmp/ruyi-raw-1.jsonl', sourceMtime: Date.now(), sourceSize: rawText.length,
    signature: 'sig-ruyi-1', rawText,
    messages: [
      { role: 'user', body: '如意原始问题', externalId: 'r-u1', at: Date.now() },
      { role: 'assistant', body: '如意回答', externalId: 'r-a1', at: Date.now() + 1000 },
    ],
  }, { force: true });
  assert.equal(res.changed, true);

  const reader = rawDb(dbFile);
  try {
    const source = reader.prepare("SELECT * FROM mw_raw_source WHERE agent_type='ruyi'").get();
    assert.ok(source, '如意原始层应留存');
    assert.equal(source.format, 'ruyi-jsonl');
    assert.equal(source.event_count, 2);
    const events = reader.prepare('SELECT line_no FROM mw_raw_event WHERE source_id=? ORDER BY line_no').all(source.id);
    assert.deepEqual(events.map(e => e.line_no), [1, 2]);
  } finally {
    reader.close();
  }

  const canon = db.mwCanonicalSession({ id: 'ruyi:ruyi-raw-1' });
  assert.equal(canon.messages.length, 2);
  assert.equal(canon.messages[0].text, '如意原始问题');

  const captured = db.mwRawCaptureText({
    agentType: 'doubao', format: 'doubao-export-json', externalId: 'd-1',
    sourcePath: '/tmp/d.json', text: '{"ok":true}', jsonLines: false,
  });
  assert.equal(captured.inserted, 1);
});
