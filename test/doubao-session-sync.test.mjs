import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat, formatSyncSummary, withMonotonicTimes } from '../src/agent-session-chat.mjs';
import { listDoubaoCliSessions, parseDoubaoSessionListPage, parseDoubaoUpdatedAt } from '../src/cli-sessions.mjs';

function writeCodexSession(dir, cwd) {
  const day = join(dir, '2026', '12', '25');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-codex.jsonl'), [
    JSON.stringify({ timestamp: '2026-12-25T10:00:00.000Z', type: 'session_meta', payload: { id: 'codex-1', cwd } }),
    JSON.stringify({ timestamp: '2026-12-25T10:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'codex hi' }] } }),
  ].join('\n') + '\n');
}

function setup(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'doubao-sync-'));
  const codexDir = join(root, 'codex', 'sessions');
  mkdirSync(codexDir, { recursive: true });
  writeCodexSession(codexDir, root);
  const db = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: codexDir, codexHome: join(root, 'codex') } });
  t.after(() => { try { db.close(); } catch {} rmSync(root, { recursive: true, force: true }); });

  const state = { exportCalls: [] };
  const chat = createAgentSessionChat({
    mw: db,
    env: { ...process.env, AGENTHUB_WORKBUDDY_HOME: join(root, 'empty-wb'), AGENTHUB_RUYI_SESSIONS_DIR: join(root, 'empty-ruyi') },
    resolve: () => '/fake/doubao',
    listDoubao: overrides.listDoubao ?? (async () => []),
    runExport: overrides.runExport ?? (async ({ cliSession }) => {
      state.exportCalls.push(cliSession);
      return [{ role: 'user', body: '问题-' + cliSession }, { role: 'assistant', body: '回答-' + cliSession }];
    }),
    doubaoBodyBatch: overrides.doubaoBodyBatch ?? 24,
    doubaoBodyStaleMs: overrides.doubaoBodyStaleMs ?? 90_000,
    doubaoOpenStaleMs: overrides.doubaoOpenStaleMs ?? 30_000,
    doubaoHotStaleMs: overrides.doubaoHotStaleMs ?? 30_000,
  });
  return { db, chat, state };
}

test('parseDoubaoSessionListPage 兼容单行/多行 JSON 并返回游标与 has_more', () => {
  const page = parseDoubaoSessionListPage('日志前缀\n' + JSON.stringify({
    type: 'result',
    result: { sessions: [{ session_id: 'abc_1', title: '标题一', updated_at: '2026-12-27T10:00:00+08:00' }], next_cursor: 'CUR2', has_more: true },
  }, null, 2));
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].cliSession, 'abc_1');
  assert.equal(page.items[0].updatedAt, Date.parse('2026-12-27T10:00:00Z'), '豆包 updated_at 的 +08:00 是错误标签，墙上时间须按 UTC 解析');
  assert.equal(page.nextCursor, 'CUR2');
  assert.equal(page.hasMore, true);
});

test('listDoubaoCliSessions 游标分页合并去重并突破单页 100 条限制', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'fake-doubao-bin-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const script = join(dir, 'doubao');
  const body = (from, count, cursor) => JSON.stringify({
    type: 'result',
    result: {
      sessions: Array.from({ length: count }, (_, i) => ({
        session_id: 's' + (from + i), title: 'S' + (from + i), updated_at: new Date(1760000000000 - (from + i) * 1000).toISOString(),
      })),
      next_cursor: cursor,
      has_more: Boolean(cursor),
    },
  });
  // 第一页输出 s0..s119（next_cursor=CUR2），第二页 --cursor CUR2 输出 s120..s122
  writeFileSync(script, [
    '#!/bin/sh',
    'case " $* " in',
    '  *" --cursor CUR2 "*) cat <<\'EOF\'',
    body(120, 3, ''),
    'EOF',
    '  ;;',
    '  *) cat <<\'EOF\'',
    body(0, 120, 'CUR2'),
    'EOF',
    '  ;;',
    'esac',
  ].join('\n'));
  chmodSync(script, 0o755);

  const items = await listDoubaoCliSessions({ env: {}, resolve: () => script, maxPages: 3 });
  assert.equal(items.length, 123, '120 + 3 页去重合并（含重叠 s120）');
  assert.equal(items.some(i => i.cliSession === 's122'), true);
});

test('parseDoubaoUpdatedAt 修正豆包 UTC 墙上时间被标成 +08:00 的偏差', () => {
  const now = Date.parse('2026-12-27T19:00:00+08:00');
  assert.equal(parseDoubaoUpdatedAt('2026-12-27T10:28:02+08:00', { now }), Date.parse('2026-12-27T10:28:02Z'));
  assert.equal(parseDoubaoUpdatedAt('2026-12-27 10:28:02', { now }), Date.parse('2026-12-27T10:28:02Z'));
});

test('parseDoubaoUpdatedAt 区分本地 cwd 会话与云端混杂墙上时间且绝不产生未来时间', () => {
  // 固定当前时间为 2026-12-27 18:37 CST
  const now = Date.parse('2026-12-27T18:37:00+08:00');
  // 本地 CLI 会话（带 cwd）：+08:00 标签正确，不应再加 8 小时
  assert.equal(parseDoubaoUpdatedAt('2026-12-25T18:49:16+08:00', { isLocal: true, now }), Date.parse('2026-12-25T18:49:16+08:00'));
  assert.equal(parseDoubaoUpdatedAt('2026-12-26T10:09:22+08:00', { isLocal: true, now }), Date.parse('2026-12-26T10:09:22+08:00'));
  // 云端会话：UTC 墙上时间 12:01 按 UTC 解会落到未来 20:01，应回退本地 12:01（中午而非未来）
  assert.equal(parseDoubaoUpdatedAt('2026-12-27T12:01:45+08:00', { now }), Date.parse('2026-12-27T12:01:45+08:00'));
  assert.equal(parseDoubaoUpdatedAt('2026-12-27T11:40:35+08:00', { now }), Date.parse('2026-12-27T11:40:35+08:00'));
  // 云端会话正常 UTC 墙上时间 03:11 -> 本地 11:11（非未来则采用 UTC 解释）
  assert.equal(parseDoubaoUpdatedAt('2026-12-27T03:11:11+08:00', { now }), Date.parse('2026-12-27T03:11:11Z'));

  const page = parseDoubaoSessionListPage(JSON.stringify({
    type: 'result',
    result: {
      sessions: [
        { session_id: 's-local', title: '本地', cwd: '/Users/binny/work', updated_at: '2026-12-25T18:49:16+08:00' },
        { session_id: 's-cloud', title: '云端', updated_at: '2026-12-27T12:01:45+08:00' },
      ],
      has_more: false,
    },
  }), { now });
  assert.equal(page.items[0].workdir, '/Users/binny/work');
  assert(page.items.every(i => i.updatedAt <= now), '解析出的 updatedAt 均不在未来');
});

test('withMonotonicTimes 继承本机直聊真实时间、未知导出时间标记 timeApprox 且顺序严格递增', () => {
  const realAt = 1798366200000;
  const out = withMonotonicTimes(
    [{ role: 'user', body: '早上好' }, { role: 'user', body: '刚发的置顶问题' }, { role: 'assistant', body: '刚发的回答' }],
    1798366282000,
    [{ seq: 1, role: 'user', body: '刚发的置顶问题', at: realAt, external_id: 'local:turn-user-9' }],
  );
  assert.equal(out[1].at, realAt);
  assert.equal(out[1].meta.timeApprox, false);
  assert.equal(out[0].meta.timeApprox, true);
  assert(out[0].at < out[1].at && out[1].at < out[2].at, '插值后仍严格单调递增保持会话顺序');
  // 旧版伪造的 export:* 等差时间不可信，不会当成真实时间继承
  const legacy = withMonotonicTimes([{ role: 'user', body: '老问题' }], 1798366282000, [
    { seq: 1, role: 'user', body: '老问题', at: 1798338302000, external_id: 'export:1' },
  ]);
  assert.equal(legacy[0].meta.timeApprox, true);
});

test('withMonotonicTimes 为无时间戳豆包消息生成严格递增时间且不超会话 updatedAt', () => {
  const end = 1760000060000;
  const out = withMonotonicTimes([{ role: 'user', body: 'a' }, { role: 'assistant', body: 'b' }, { role: 'user', body: 'c' }], end);
  assert(out[2].at <= end, '最后一条不超过会话 updatedAt');
  assert(out[0].at < out[1].at && out[1].at < out[2].at);
  assert(out.every(m => m.at <= end));
});

test('同步自动补齐缺失正文，源 updatedAt 推进后自动重导最新正文且时间不乱序', async t => {
  let currentUpdatedAt = 1760000100000;
  let listVersion = 1;
  const bodies = { 'd1': '第一轮答', 'd2': '第二轮答', 'd3': '' };
  const { db, chat, state } = setup(t, {
    listDoubao: async () => [
      { adapter: 'doubao', cliSession: 'd1', title: '豆包D1', updatedAt: 1760000100000 },
      { adapter: 'doubao', cliSession: 'd2', title: '豆包D2', updatedAt: currentUpdatedAt },
      { adapter: 'doubao', cliSession: 'd3', title: '豆包空会话', updatedAt: 1760000000000 },
    ],
    runExport: async ({ cliSession }) => {
      state.exportCalls.push(cliSession);
      if (cliSession === 'd3' || bodies[cliSession] === '') return [];
      const tag = cliSession === 'd2' ? bodies.d2 : bodies.d1;
      return [{ role: 'user', body: '问 ' + tag }, { role: 'assistant', body: tag }];
    },
  });
  db.setAgentSync({ enabled: true });

  // 第一轮同步：d1 和 d2 被自动补正文，d3 为空只记录导出签名
  const r1 = await chat.syncAll({ notifySummary: false });
  assert.equal(r1.doubaoBodyExported, 2);
  assert(state.exportCalls.includes('d1') && state.exportCalls.includes('d2'));
  assert.equal(new Set(state.exportCalls).size, state.exportCalls.length, '每个候选会话每轮只导出一次');
  const d2Row = db.agentSessions().sessions.find(s => s.external_id === 'd2');
  const d2Detail = db.agentSession({ id: d2Row.id });
  assert(d2Detail.messages.length === 2);
  assert(d2Detail.messages[0].at < d2Detail.messages[1].at, '豆包两条消息 at 必须严格递增');

  // 再次同步：源未变不重复导出（d3 空会话 24h 内也不重探）
  state.exportCalls.length = 0;
  await chat.syncAll({ notifySummary: false });
  assert.equal(state.exportCalls.length, 0);

  // d2 在豆包外部继续聊天导致 updatedAt 推进：下一次同步自动重导最新正文，openSession 也无需手动 refresh
  currentUpdatedAt = 1760000200000;
  bodies.d2 = '第二轮答（已追加最新对话）';
  listVersion++;
  const r2 = await chat.syncAll({ notifySummary: false });
  assert(listVersion > 1 && r2.doubaoBodyExported === 1);
  assert.deepEqual(state.exportCalls, ['d2']);
  const opened = await chat.openSession({ id: d2Row.id });
  assert.equal(opened.messages.at(-1).body, '第二轮答（已追加最新对话）');
  assert.equal(state.exportCalls.length, 1, '源未再变化时 openSession 命中新缓存');

  // 空导出不清空已有非空正文缓存
  const originalRun = bodies.d1;
  bodies.d1 = '';
  db.upsertExternalSession({ agentType: 'doubao', externalId: 'd1', title: '豆包D1', updatedAt: 1760000300000 });
  const d1Row = db.agentSessions().sessions.find(s => s.external_id === 'd1');
  const afterEmpty = await chat.openSession({ id: d1Row.id });
  assert.equal(afterEmpty.messages.length, 2, '云端偶发返回空数组时不应抹掉本地已有正文');
  assert(originalRun && afterEmpty.warning === '');
});

test('单轮补正文批次上限受 doubaoBodyBatch 控制', async t => {
  const list = Array.from({ length: 10 }, (_, i) => ({ adapter: 'doubao', cliSession: 'b' + i, title: '批量' + i, updatedAt: 1760000100000 + i }));
  const { db, chat, state } = setup(t, { listDoubao: async () => list, doubaoBodyBatch: 4 });
  db.setAgentSync({ enabled: true });
  const r = await chat.syncAll({ notifySummary: false });
  assert.equal(r.doubaoBodyExported, 4);
  assert.equal(state.exportCalls.length, 4);
});

test('formatSyncSummary 追加补正文统计且不影响默认格式', () => {
  assert.equal(formatSyncSummary({ synced: 1 }, 2), '已同步 1 个会话，收录 2 个豆包会话');
  assert.equal(formatSyncSummary({ synced: 1 }, 2, null, { exported: 3 }), '已同步 1 个会话，收录 2 个豆包会话，补豆包正文 3 个');
});

test('hideEmpty 过滤空会话并返回 preview，syncHot 只补源有新消息的活跃会话', async t => {
  let upToDate = false;
  let listCalls = 0;
  const { db, chat, state } = setup(t, {
    listDoubao: async () => {
      listCalls++;
      return [
        { adapter: 'doubao', cliSession: 'hot1', title: '活跃会话', updatedAt: upToDate ? 1760000200000 : 1760000100000 },
        { adapter: 'doubao', cliSession: 'empty1', title: '空壳会话', updatedAt: 1760000300000 },
        { adapter: 'doubao', cliSession: 'stale1', title: '静态会话', updatedAt: 1760000050000 },
      ];
    },
    runExport: async ({ cliSession }) => {
      state.exportCalls.push(cliSession);
      if (cliSession === 'empty1') return [];
      return [
        { role: 'user', body: '用户提问 ' + cliSession },
        { role: 'assistant', body: (upToDate ? '最新答复更新后' : '首次答复') + ' 的正文内容，用于预览测试与空白   压缩' },
      ];
    },
  });
  db.setAgentSync({ enabled: true });
  await chat.syncAll({ notifySummary: false });
  const allRows = db.agentSessions().sessions;
  assert.equal(allRows.filter(s => s.agent_type === 'doubao').length, 3);

  // 不带 hideEmpty 默认返回全部
  assert.equal(db.agentSessions({}).sessions.length, 4);
  // hideEmpty: true 过滤掉 0 条空壳会话 empty1
  const nonEmpty = db.agentSessions({ hideEmpty: true });
  assert.equal(nonEmpty.hideEmpty, true);
  assert(!nonEmpty.sessions.some(s => s.external_id === 'empty1'));
  assert(nonEmpty.sessions.every(s => Number(s.message_count) > 0));
  const hotRow = nonEmpty.sessions.find(s => s.external_id === 'hot1');
  assert(hotRow.preview.startsWith('首次答复'), 'preview 应取最后一条正文并压缩空白: ' + hotRow.preview);
  assert(!hotRow.preview.includes('\n'));

  // 无变化时 syncHot 不重导任何豆包会话
  state.exportCalls.length = 0;
  listCalls = 0;
  const hot1Res = await chat.syncHot();
  assert.equal(hot1Res.doubaoExported, 0);
  assert.equal(state.exportCalls.length, 0);
  assert.equal(listCalls, 1, 'syncHot 只请求第一页豆包列表');

  // hot1 源 updatedAt 推进后，syncHot 自动补导最新正文并返回 preview
  upToDate = true;
  const hot2Res = await chat.syncHot();
  assert.equal(hot2Res.doubaoExported, 1);
  assert.deepEqual(state.exportCalls, ['hot1']);
  const after = db.agentSessions({ agentType: 'doubao', query: 'hot1' });
  const row = after.sessions.find(s => s.external_id === 'hot1');
  assert(row.preview.startsWith('最新答复更新后'), '热同步后 preview 立即更新');
});

test('syncHot 在未开启同步时直接跳过且不调用外部列表', async t => {
  let listCalls = 0;
  const { chat } = setup(t, { listDoubao: async () => { listCalls++; return []; } });
  const r = await chat.syncHot();
  assert.equal(r.skipped, 'disabled');
  assert.equal(listCalls, 0);
});

test('豆包导出落库合并本地直聊：真实时间保留且匹配后不重复残留在末尾', async t => {
  const { db, chat } = setup(t, {
    runExport: async () => [
      { role: 'user', body: '历史第一条' },
      { role: 'assistant', body: '历史回答一' },
      { role: 'user', body: '刚刚在手机上发的真实问题' },
      { role: 'assistant', body: '真实回答' },
    ],
  });
  db.setAgentSync({ enabled: true });
  const row = db.upsertExternalSession({ agentType: 'doubao', externalId: 'd-real', title: 'ach电脑端', updatedAt: 1760000100000 });
  const realUserAt = 1798366200000;
  const realAsstAt = 1798366215000;
  db.appendSessionMessages(row.id, [
    { role: 'user', body: '刚刚在手机上发的真实问题', at: realUserAt, externalId: 'local:turn-user-t1' },
    { role: 'assistant', body: '真实回答', at: realAsstAt, externalId: 'local:live-t1' },
  ]);
  const detail = await chat.openSession({ id: row.id, refresh: true });
  assert.equal(detail.messages.length, 4, '匹配的 local 消息被导出项吸收，不重复残留');
  const u = detail.messages.find(m => m.body === '刚刚在手机上发的真实问题');
  const a = detail.messages.find(m => m.body === '真实回答');
  assert.equal(Number(u.at), realUserAt);
  assert.equal(u.meta?.timeApprox, false);
  assert.equal(Number(a.at), realAsstAt);
  assert.equal(a.meta?.timeApprox, false);
  const byAt = [...detail.messages].sort((x, y) => x.at - y.at);
  assert.deepEqual(byAt.map(m => m.body), ['历史第一条', '历史回答一', '刚刚在手机上发的真实问题', '真实回答'], '按 at 排序不乱序');
});

test('列表 updatedAt 停滞但云端正文新增时：syncHot TTL 到期自动重导并更新 preview，且不伪造列表时间', async t => {
  const frozenUpdatedAt = 1760000100000;
  let extraReply = '';
  const { db, chat, state } = setup(t, {
    doubaoHotStaleMs: 40,
    listDoubao: async () => [{ adapter: 'doubao', cliSession: 'stuck1', title: '停滞豆包会话', updatedAt: frozenUpdatedAt }],
    runExport: async () => {
      state.exportCalls.push('stuck1');
      const arr = [{ role: 'user', body: '旧问题' }, { role: 'assistant', body: '旧答复内容' }];
      if (extraReply) arr.push({ role: 'user', body: '刚刚在豆包 App 发的新问题' }, { role: 'assistant', body: extraReply });
      return arr;
    },
  });
  db.setAgentSync({ enabled: true });
  await chat.syncAll({ notifySummary: false });
  const row1 = db.agentSessions().sessions.find(s => s.external_id === 'stuck1');
  assert(row1.preview.startsWith('旧答复内容'));
  const oldAt = row1.updated_at;

  // 云端已新增回复，但列表 updated_at 未变：TTL 内不重复打 CLI
  extraReply = '刚刚生成的最新答复，应该成为新摘要';
  state.exportCalls.length = 0;
  await chat.syncHot();
  assert.equal(state.exportCalls.length, 0, 'TTL 未过期不重导');

  await new Promise(r => setTimeout(r, 60));
  const hotRes = await chat.syncHot();
  assert.equal(hotRes.doubaoExported, 1, '列表 updatedAt 停滞也能按 TTL 重导出新正文');
  const row2 = db.agentSessions().sessions.find(s => s.external_id === 'stuck1');
  assert(row2.preview.startsWith('刚刚生成的最新答复'), 'preview 更新为最新回复: ' + row2.preview);
  assert.equal(row2.updated_at, frozenUpdatedAt, '无本地真实时间锚点时列表 updated_at 保持上游真实时间，不刷成重导检查时刻');
  assert(Math.max(...db.agentSession({ id: row2.id }).messages.map(m => Number(m.at))) <= frozenUpdatedAt + 1000, '导出插值时间锚定源时间不拉到当前时间');
});

test('历史豆包会话重导校验绝不把 updated_at 刷成当前时间；旧 meta 缺 sourceHash 或已被污染时间自动幂等并回落修复', async t => {
  const oldSourceAt = Date.now() - 48 * 3600_000; // 两天前的真实会话
  const { db, chat, state } = setup(t, {
    doubaoHotStaleMs: 20,
    listDoubao: async () => [{ adapter: 'doubao', cliSession: 'old-session', title: '两天前的旧会话', updatedAt: oldSourceAt }],
    runExport: async () => {
      state.exportCalls.push('old-session');
      return [{ role: 'user', body: '前天的问题' }, { role: 'assistant', body: '前天的回答' }];
    },
  });
  db.setAgentSync({ enabled: true });
  await chat.syncAll({ notifySummary: false });
  let row = db.agentSessions().sessions.find(s => s.external_id === 'old-session');
  assert.equal(row.updated_at, oldSourceAt, '首次导入保持两天前的真实源时间');

  // 模拟旧版 meta 没有 sourceHash 但内容其实未变：也不应重写消息或把 updated_at 刷成当前时间
  const sqliteMetaKey = 'doubao_export_meta:old-session';
  db.setAgentSetting(sqliteMetaKey, JSON.stringify({ sourceUpdatedAt: oldSourceAt, exportedAt: Date.now() - 3600_000, count: 2 }));
  await new Promise(r => setTimeout(r, 30));
  await chat.syncHot();
  row = db.agentSessions().sessions.find(s => s.external_id === 'old-session');
  assert.equal(row.updated_at, oldSourceAt, '缺 sourceHash 的旧 meta 重检内容一致时 updated_at 仍为真实源时间');

  // 模拟曾被 22:26 版本污染抬高的 updated_at：下一轮 TTL 校验自动回落修复回源时间
  db.setSessionUpdatedAt(row.id, Date.now());
  await new Promise(r => setTimeout(r, 30));
  await chat.syncHot();
  row = db.agentSessions().sessions.find(s => s.external_id === 'old-session');
  assert.equal(row.updated_at, oldSourceAt, '被污染的 updated_at 自动回落修复到上游真实时间');
  assert.equal(row.preview, '前天的回答');
});

test('local 本地消息重影前缀去重、超期清理与按 at 归位，不污染队尾与列表摘要', async t => {
  const { db } = setup(t);
  const row = db.upsertExternalSession({ agentType: 'doubao', externalId: 'ghost1', title: 'ach电脑端模拟', updatedAt: 1760000100000 });
  const now = Date.now();
  db.appendSessionMessages(row.id, [
    { role: 'user', body: '历史问题A', at: now - 3600_000, externalId: 'local:turn-user-old' },
    { role: 'assistant', body: '先核实一下当前环境里的仓库、测试提交与真机状态，再给你结论。\n\n本地流式版', at: now - 3600_000 + 5000, externalId: 'local:turn-live-dup' },
    { role: 'assistant', body: '两小时内未匹配的幽灵回复残留', at: now - 2 * 3600_000, externalId: 'local:turn-live-ghost' },
    { role: 'assistant', kind: 'handoff', body: '@交接卡片正文', at: now - 30 * 60_000, externalId: 'local:handoff-card-1' },
    { role: 'assistant', body: '刚刚本地正在流式回复的最新内容', at: now, externalId: 'local:turn-live-new' },
  ]);
  const detail = db.replaceSessionMessages(row.id, [
    { role: 'user', body: '历史问题A', at: now - 3600_000 },
    { role: 'assistant', body: '先核实一下当前环境里的仓库、测试提交与真机状态，再给你结论。\n\n导出最终完整版（带额外过程行）', at: now - 3600_000 + 8000 },
    { role: 'user', body: '最新远端问题B', at: now - 60_000 },
    { role: 'assistant', body: '最新远端回答B', at: now - 30_000 },
  ]);
  const extIds = detail.messages.map(m => m.external_id);
  assert(!extIds.includes('local:turn-live-dup'), '前缀匹配的重影 local 回复已被吸收，不重复残留');
  assert(!extIds.includes('local:turn-live-ghost'), '超 30 分钟未吸收的本地轮次幽灵被清理');
  assert(extIds.includes('local:handoff-card-1'), '交接卡完整保留');
  const ats = detail.messages.map(m => Number(m.at));
  for (let i = 1; i < ats.length; i++) assert(ats[i] >= ats[i - 1], 'seq 顺序与 at 单调一致');
  assert.equal(detail.messages.at(-1).body, '刚刚本地正在流式回复的最新内容', '最新的本地未导出回复按时间排在队尾');
  const preview = db.agentSessions().sessions.find(s => s.id === row.id).preview;
  assert(preview.startsWith('刚刚本地正在流式回复'), '列表 preview 取真正的最新消息而非旧 local 残留: ' + preview);
});

test('openSession 非强刷在 TTL 过期后可补导上游新消息，TTL 内直接命中缓存', async t => {
  let version = 1;
  const { db, chat, state } = setup(t, {
    doubaoOpenStaleMs: 40,
    runExport: async () => [{ role: 'user', body: 'Q' }, { role: 'assistant', body: 'A-v' + version }],
  });
  db.setAgentSync({ enabled: true });
  const row = db.upsertExternalSession({ agentType: 'doubao', externalId: 'open1', title: '打开测试', updatedAt: 1760000100000 });
  const d1 = await chat.openSession({ id: row.id });
  assert.equal(d1.messages.at(-1).body, 'A-v1');
  version = 2;
  const d2 = await chat.openSession({ id: row.id });
  assert.equal(d2.messages.at(-1).body, 'A-v1', 'TTL 内直接读缓存秒开');
  await new Promise(r => setTimeout(r, 60));
  const d3 = await chat.openSession({ id: row.id });
  assert.equal(d3.messages.at(-1).body, 'A-v2', 'TTL 过期后非强刷 openSession 自动补到新版正文');
});
