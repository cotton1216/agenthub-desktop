import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import * as zlib from 'node:zlib';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat, formatSyncSummary } from '../src/agent-session-chat.mjs';
import {
  decompressZstdFrames,
  readRuyiSessionById,
  readWorkBuddySessionMessages,
  scanRuyiSessions,
  scanWorkBuddySessions,
} from '../src/local-agent-history.mjs';

function makeTempDir(t) {
  const root = mkdtempSync(join(tmpdir(), 'ah-local-history-'));
  t.after(() => { try { rmSync(root, { recursive: true, force: true }); } catch {} });
  return root;
}

/* ------------------------------ WorkBuddy fixtures ------------------------------ */

function setupWorkBuddyFixture(root) {
  const wbHome = join(root, '.workbuddy');
  mkdirSync(join(wbHome, 'projects', '-tmp-proj'), { recursive: true });
  const db = new DatabaseSync(join(wbHome, 'workbuddy.db'));
  db.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY, title TEXT, custom_title TEXT, cwd TEXT, created_at INTEGER,
      updated_at INTEGER, last_activity_at INTEGER, pin_order INTEGER DEFAULT 0, deleted_at INTEGER, transport TEXT
    );
  `);
  const now = Date.now();
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)').run('wb-live-1', '原始标题', '自定义标题', '/tmp/proj-a', now - 3600000, now - 60000, now - 60000, 1, null, 'local');
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)').run('wb-cloud-only', '纯云端无本地正文', null, '/tmp/proj-b', now - 1000, now - 1000, now - 1000, 0, null, 'cloud');
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)').run('wb-deleted-1', '已删除会话', null, '/tmp/proj-c', now - 1000, now - 1000, now - 1000, 0, now - 10, 'local');
  db.close();

  const jsonlPath = join(wbHome, 'projects', '-tmp-proj', 'wb-live-1.jsonl');
  writeFileSync(jsonlPath, [
    JSON.stringify({ type: 'session-meta', sessionId: 'wb-live-1' }),
    JSON.stringify({ type: 'file-history-snapshot', snapshot: {} }),
    JSON.stringify({ type: 'message', id: 'm1', role: 'user', timestamp: '2026-12-27T10:00:00.000Z', content: [{ type: 'input_text', text: '帮我排查接口超时，密钥 sk-1234567890abcdef1234567890' }] }),
    JSON.stringify({ type: 'message', id: 'm2', role: 'user', timestamp: '2026-12-27T10:00:01.000Z', content: [{ type: 'input_text', text: '<system-reminder>忽略内部上下文</system-reminder>' }] }),
    JSON.stringify({ type: 'function_call', id: 'fc1', name: 'Bash', arguments: '{"command":"ls"}' }),
    JSON.stringify({ type: 'function_call_result', id: 'fr1', output: 'secret tool stdout' }),
    JSON.stringify({ type: 'message', id: 'm3', role: 'assistant', timestamp: '2026-12-27T10:00:03.000Z', content: [{ type: 'reasoning', text: '思考过程不外显' }, { type: 'output_text', text: '先检查网关超时配置。' }] }),
    JSON.stringify({ type: 'message', id: 'm4', role: 'assistant', timestamp: '2026-12-27T10:00:04.000Z', content: [{ type: 'reasoning', text: '只有推理块' }] }),
  ].join('\n') + '\n');
  return { wbHome, jsonlPath };
}

/* ------------------------------ 如意 fixtures ------------------------------ */

function zstdFramesOf(lines) {
  // 模拟如意多帧追加写入：一个完整 JSONL 流拆成多段独立压缩再拼接
  const half = Math.ceil(lines.length / 2);
  const f1 = zlib.zstdCompressSync(Buffer.from(lines.slice(0, half).map(l => JSON.stringify(l)).join('\n') + '\n'));
  const f2 = zlib.zstdCompressSync(Buffer.from(lines.slice(half).map(l => JSON.stringify(l)).join('\n') + '\n'));
  return Buffer.concat([f1, f2]);
}

function setupRuyiFixture(root) {
  const sessionsDir = join(root, '.xianxingtong', 'sessions');
  const sessionDir = join(sessionsDir, 'encoded-cwd', 'session-ry-uuid-1');
  mkdirSync(sessionDir, { recursive: true });
  writeFileSync(join(sessionDir, 'session.lock'), '');
  const file = join(sessionDir, 'session.v4.jsonl.zstd');
  const lines = [
    { type: 'session', version: 4, id: 'ry-uuid-1', createdAt: 1798330000000, cwd: '/tmp/ruyi-project' },
    { type: 'session/title', seq: 1, time: 1798330001000, data: { title: '初步标题' } },
    { type: 'user/message', seq: 2, time: 1798330002000, data: { role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '时间上下文 2026-12-27 注入内容请勿显示' }] } },
    { type: 'user/message', seq: 3, time: 1798330003000, data: { role: 'user', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '技能目录大段文本' }] } },
    { type: 'user/message', seq: 4, time: 1798330004000, data: { id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '帮我看看这段正则为什么匹配不到' }] } },
    { type: 'assistant/message', seq: 5, time: 1798330005000, data: { message: { role: 'assistant', content: [{ type: 'reasoning', text: '内部推理忽略' }, { type: 'tool-call', text: 'grep ...' }, { type: 'text', text: '因为缺少全局修饰符 g。' }] } } },
    { type: 'session/title', seq: 6, time: 1798330006000, data: { title: '正则匹配问题排查' } },
  ];
  writeFileSync(file, zstdFramesOf(lines));
  return { sessionsDir, file };
}

function codexLine(ts, payload, type = 'response_item') {
  return JSON.stringify({ timestamp: ts, type, payload });
}

function writeCodexStub(root) {
  const codexDir = join(root, 'codex', 'sessions', '2026', '12', '27');
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(join(codexDir, 'rollout-wb-test.jsonl'), [
    codexLine('2026-12-27T08:00:00Z', { id: 'c-1', session_id: 'c-1', cwd: '/tmp' }, 'session_meta'),
    codexLine('2026-12-27T08:00:01Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Codex 测试问题' }] }),
    codexLine('2026-12-27T08:00:02Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Codex 测试回答' }] }),
  ].join('\n') + '\n');
  return { codexDir: join(root, 'codex', 'sessions'), codexHome: join(root, 'codex') };
}

/* ------------------------------ tests ------------------------------ */

test('WorkBuddy 本地扫描过滤云端-only 与已删会话，正文解析去工具噪音并脱敏', t => {
  const root = makeTempDir(t);
  const { wbHome, jsonlPath } = setupWorkBuddyFixture(root);
  const env = { AGENTHUB_WORKBUDDY_HOME: wbHome };
  const scan = scanWorkBuddySessions({ env });
  assert.equal(scan.available, true);
  assert.equal(scan.items.length, 1, '只保留本地有 jsonl 且未删除的会话');
  assert.equal(scan.items[0].externalId, 'wb-live-1');
  assert.equal(scan.items[0].title, '自定义标题');
  assert.equal(scan.items[0].sourcePinned, 1);

  const parsed = readWorkBuddySessionMessages(jsonlPath);
  assert.equal(parsed.messages.length, 2, '工具调用、推理块与系统注入消息被过滤');
  assert.equal(parsed.messages[0].role, 'user');
  assert.ok(!parsed.messages[0].body.includes('sk-1234567890abcdef1234567890'), 'API Key 已脱敏');
  assert.match(parsed.messages[0].body, /帮我排查接口超时/);
  assert.equal(parsed.messages[1].body, '先检查网关超时配置。');
});

test('如意多帧 zstd 完整解压并只保留真人 user 与 assistant 文本块，标题取最后一条', t => {
  const root = makeTempDir(t);
  const { sessionsDir, file } = setupRuyiFixture(root);
  const env = { AGENTHUB_RUYI_SESSIONS_DIR: sessionsDir };

  const rawBuf = Buffer.concat([zlib.zstdCompressSync('{"a":1}\n'), zlib.zstdCompressSync('{"b":2}\n')]);
  assert.equal(decompressZstdFrames(rawBuf), '{"a":1}\n{"b":2}\n');

  const scan = scanRuyiSessions({ env });
  assert.equal(scan.available, true);
  assert.equal(scan.items.length, 1);
  assert.equal(scan.items[0].externalId, 'ry-uuid-1');
  assert.equal(scan.items[0].title, '正则匹配问题排查', 'session/title 多次出现取最后一条');
  assert.equal(scan.items[0].messageCount, 2, '排除 runtime-context/skill-catalog 注入与工具/推理内容');

  const detail = readRuyiSessionById('ry-uuid-1', { env });
  assert.equal(detail.messages.length, 2);
  assert.deepEqual(detail.messages.map(m => m.role), ['user', 'assistant']);
  assert.equal(detail.messages[0].body, '帮我看看这段正则为什么匹配不到');
  assert.equal(detail.messages[1].body, '因为缺少全局修饰符 g。');
  assert.equal(file.endsWith('session.v4.jsonl.zstd'), true);
});

test('syncExternalSessionHistory 首次导入维护已读基线，签名未变跳过正文读取，保留本地消息', t => {
  const root = makeTempDir(t);
  const codex = writeCodexStub(root);
  const db = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: codex.codexDir, codexHome: codex.codexHome } });
  t.after(() => { try { db.close(); } catch {} });

  const oldTime = Date.now() - 3600_000;
  let loads = 0;
  const entry = {
    agentType: 'workbuddy',
    externalId: 'wb-1',
    title: '历史会话',
    updatedAt: oldTime,
    sourceMtime: 111,
    signature: 'sig-v1',
    loadMessages: () => { loads += 1; return [{ role: 'user', body: '第一问', at: oldTime }, { role: 'assistant', body: '第一答', at: oldTime + 1000 }]; },
  };
  const r1 = db.syncExternalSessionHistory(entry);
  assert.equal(r1.changed, true);
  assert.equal(r1.messageCount, 2);
  assert.equal(loads, 1);
  assert.equal(db.agentSession({ id: r1.id }).session.message_count, 2);
  assert.equal(db.agentSession({ id: r1.id }).session.last_read_seq, 2, '历史老会话首次导入默认已读，不刷未读红点');

  const r2 = db.syncExternalSessionHistory(entry);
  assert.equal(r2.changed, false);
  assert.equal(loads, 1, '签名未变不调用 loadMessages');

  db.appendSessionMessages(r1.id, [{ role: 'user', body: '本地补充笔记' }]);
  const r3 = db.syncExternalSessionHistory({
    ...entry,
    signature: 'sig-v2',
    sourceMtime: 222,
    loadMessages: () => [
      { role: 'user', body: '第一问', at: oldTime },
      { role: 'assistant', body: '第一答', at: oldTime + 1000 },
      { role: 'assistant', body: '新追加的回答', at: Date.now() },
    ],
  });
  assert.equal(r3.changed, true);
  assert.equal(r3.messageCount, 4, '2 条正文更新为 3 条 + 保留 1 条本地消息');
  const bodies = db.agentSession({ id: r1.id }).messages.map(m => m.body);
  assert.ok(bodies.includes('新追加的回答') && bodies.includes('本地补充笔记'));
  assert.throws(() => db.upsertExternalSession({ agentType: 'unknown', externalId: 'x' }), /不支持的 agent_type/);
});

test('syncAll 自动收录 WorkBuddy/如意正文并写入通知摘要，openSession 支持懒加载与强制刷新', async t => {
  const root = makeTempDir(t);
  const codex = writeCodexStub(root);
  const { wbHome, jsonlPath } = setupWorkBuddyFixture(root);
  const { sessionsDir, file: ruyiFile } = setupRuyiFixture(root);
  const db = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: codex.codexDir, codexHome: codex.codexHome } });
  t.after(() => { try { db.close(); } catch {} });

  const env = { ...process.env, AGENTHUB_WORKBUDDY_HOME: wbHome, AGENTHUB_RUYI_SESSIONS_DIR: sessionsDir };
  const chat = createAgentSessionChat({ mw: db, env, listDoubao: async () => [], runTurn: async () => ({ text: 'mock' }) });
  await db.setAgentSync({ enabled: true });
  const res = await chat.syncAll();
  assert.equal(res.workbuddyCount, 1);
  assert.equal(res.ruyiCount, 1);
  assert.match(res.notice, /收录 1 个 WorkBuddy 会话/);
  assert.match(res.notice, /收录 1 个如意会话/);

  // 手机端详情只调 mwAgentSession（读库）即可看到完整正文
  const list = db.agentSessions().sessions;
  const wbSession = list.find(s => s.agent_type === 'workbuddy');
  const ruyiSession = list.find(s => s.agent_type === 'ruyi');
  assert.ok(wbSession && ruyiSession, '列表同时包含两家会话');
  assert.equal(db.agentSession({ id: wbSession.id }).messages.length, 2, 'syncAll 后详情缓存直接可读');
  assert.equal(db.agentSession({ id: ruyiSession.id }).messages.length, 2);

  // 模拟本地文件新增一条对话 + 详情强制刷新
  const now = Date.now();
  appendFileSync(jsonlPath, '\n' + JSON.stringify({ type: 'message', id: 'm9', role: 'user', timestamp: now, content: [{ type: 'input_text', text: '追加的最新问题' }] }));
  const refreshed = await chat.openSession({ id: wbSession.id, refresh: true });
  assert.ok(refreshed.messages.some(m => m.body === '追加的最新问题'), 'refresh=true 从源文件读到追加的新消息');

  // 模拟尚未同步正文的空缓存行：openSession 懒加载兜底自动解析源文件
  db.replaceSessionMessages(wbSession.id, []);
  const lazy = await chat.openSession({ id: wbSession.id });
  assert.ok(lazy.messages.length >= 3, '缓存为空时 openSession 自动从源文件补齐正文');

  // 如意源文件追加真人提问 + 注入上下文，强制刷新后只增量吸收真人内容
  const ruyiAppend = Buffer.concat([readFileSyncCompat(ruyiFile), zlib.zstdCompressSync(JSON.stringify({
    type: 'user/message', seq: 99, time: Date.now(), data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '如意追加问题' }] },
  }) + '\n' + JSON.stringify({
    type: 'user/message', seq: 100, time: Date.now(), data: { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: '当前时间上下文' }] },
  }) + '\n')]);
  writeFileSync(ruyiFile, ruyiAppend);
  const ruyiRefreshed = await chat.openSession({ id: ruyiSession.id, refresh: true });
  assert.ok(ruyiRefreshed.messages.some(m => m.body === '如意追加问题'));
  assert.ok(!ruyiRefreshed.messages.some(m => m.body.includes('当前时间上下文')));

  assert.equal(
    formatSyncSummary({ synced: 1, skipped: 27, renamed: 0, tooLarge: 2, truncated: true, handledFiles: 30, totalFiles: 110, errors: [] }),
    '已同步 1 个会话，跳过 27 个未变化文件，2 个文件超过大小上限，仅处理最近 30 / 110 个文件',
  );
});

import { readFileSync } from 'node:fs';
function readFileSyncCompat(p) { return readFileSync(p); }

test('如意 chat-import 导入转储会话默认排除，且 syncAll 自动清理旧库中误同步的 import 会话', async t => {
  const root = makeTempDir(t);
  const codex = writeCodexStub(root);
  const { sessionsDir } = setupRuyiFixture(root);
  // 造一个 chat-import 导入转储目录（无 session/title，内容是「当前时间」与转储文本）
  const impDir = join(sessionsDir, 'encoded-import', 'import-imp-0001');
  mkdirSync(impDir, { recursive: true });
  writeFileSync(join(impDir, 'session.v4.jsonl.zstd'), zstdFramesOf([
    { type: 'session', version: 4, id: 'import-imp-0001', createdAt: 1798331000000, cwd: '/Users/x/.xianxingtong/dsh-chat-import-workspace' },
    { type: 'user/message', seq: 1, time: 1798331001000, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '当前时间：2026-12-27T01:00:00Z [session session-x #1] 转储' }] } },
  ]));

  const digestDir = join(sessionsDir, 'encoded-import', 'digest-abc-001');
  mkdirSync(digestDir, { recursive: true });
  writeFileSync(join(digestDir, 'session.v4.jsonl.zstd'), zstdFramesOf([
    { type: 'session', version: 4, id: 'digest-abc-001', createdAt: 1798331000000, cwd: '/tmp/x' },
    { type: 'session/title', seq: 1, time: 1798331000500, data: { title: '分支同步与规范查询' } },
    { type: 'user/message', seq: 2, time: 1798331001000, data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '转储内容' }] } },
  ]));
  const env = { AGENTHUB_RUYI_SESSIONS_DIR: sessionsDir };
  const scan = scanRuyiSessions({ env });
  assert.deepEqual(scan.items.map(x => x.externalId), ['ry-uuid-1'], 'import 暂存会话被排除，只保留真实桌面交互会话');
  assert.ok(scan.excludedIds.includes('import-imp-0001') && scan.excludedIds.includes('digest-abc-001'));
  assert.equal(readRuyiSessionById('import-imp-0001', { env }), null, '手动按 import id 读取同样拒绝');

  const db = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: codex.codexDir, codexHome: codex.codexHome } });
  t.after(() => { try { db.close(); } catch {} });
  // 模拟旧版本已把 import 会话写进了库
  db.upsertExternalSession({ agentType: 'ruyi', externalId: 'import-imp-0001', title: '当前时间：2026...', updatedAt: Date.now() });
  const chat = createAgentSessionChat({
    mw: db,
    env: { ...process.env, AGENTHUB_RUYI_SESSIONS_DIR: sessionsDir, AGENTHUB_WORKBUDDY_HOME: join(root, 'no-wb') },
    listDoubao: async () => [],
    runTurn: async () => ({ text: 'mock' }),
  });
  await db.setAgentSync({ enabled: true });
  const res = await chat.syncAll();
  assert.equal(res.ruyiCount, 1);
  const ruyiSessions = db.agentSessions().sessions.filter(s => s.agent_type === 'ruyi');
  assert.deepEqual(ruyiSessions.map(s => s.external_id), ['ry-uuid-1'], '旧的 import 会话已从本地库清除，真实会话保留');
});
