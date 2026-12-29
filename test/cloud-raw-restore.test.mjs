import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync, statSync, mkdirSync, readdirSync } from 'node:fs';
import { join, basename } from 'node:path';
import { tmpdir, homedir } from 'node:os';

import { buildRecoveryPackage, renderBlocksCompact } from '../src/cloud/recovery-package.mjs';
import {
  matchRawSource,
  matchRawSources,
  parseRolloutFileName,
  reconstructJsonl,
  parseCodexSessionMeta,
  codexRolloutTargetPath,
  writeRestoredCodexRollout,
  writeRestoredCodexRolloutPage,
  restoreCodexRawForResume,
} from '../src/cloud/raw-restore.mjs';
import { createResumeManager } from '../src/cloud/resume-manager.mjs';

function tempDir(prefix = 'm3c') {
  return mkdtempSync(join(tmpdir(), `ah-${prefix}-`));
}

function codexEvent(lineNo, payload) {
  return { lineNo, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) };
}

const META_LINE = JSON.stringify({
  type: 'session_meta',
  timestamp: '2026-12-29T10:00:00.000Z',
  payload: { id: 'thread-abc123def456', cwd: '/Users/binny/proj', originator: 'codex-cli' },
});
const RESP_LINE = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '继续' }] } });

test('renderBlocksCompact：思考/工具调用/工具结果/附件渲染为可读文本，未知块不炸', () => {
  const text = renderBlocksCompact([
    { block_type: 'text', payload: { text: '结论：已修复' } },
    { block_type: 'thinking', payload: { text: '先检查锁与游标' } },
    { block_type: 'tool_call', name: 'shell', payload: { arguments: { command: 'npm test' } } },
    { block_type: 'tool_result', payload: { output: '294 passed' } },
    { block_type: 'attachment', name: 'a.png', payload: { mime: 'image/png', src: 'data:image/png;base64,AAAA' } },
    { block_type: 'progress', payload: { steps: [{ title: '拉取' }, { title: '合并' }] } },
    { block_type: 'unknown_future', payload: { weird: 1 } },
  ]);
  assert.ok(text.includes('结论：已修复'));
  assert.ok(text.includes('[思考] 先检查锁与游标'));
  assert.ok(text.includes('[工具调用 · shell]'));
  assert.ok(text.includes('npm test'));
  assert.ok(text.includes('[工具结果] 294 passed'));
  assert.ok(text.includes('[附件 · a.png · image/png]'));
  assert.ok(text.includes('[进度] 拉取 → 合并'));
  assert.ok(!text.includes('weird'));
  assert.equal(renderBlocksCompact(null), '');
});

test('恢复包优先使用 canonical blocks 渲染并统计 blocksMessages', () => {
  const pkg = buildRecoveryPackage({
    session: { title: 'blocks 会话', agentType: 'codex', deviceName: 'Mac', cwd: '', originId: 's1' },
    messages: [
      { role: 'user', body: '旧正文（应被 blocks 覆盖）', at: 1 },
      {
        role: 'assistant', at: 2,
        blocks: [
          { block_type: 'thinking', payload: { text: '规划恢复步骤' } },
          { block_type: 'tool_call', name: 'read_file', payload: { arguments: { path: 'a.mjs' } } },
          { block_type: 'tool_result', payload: { output: 'const x=1' } },
          { block_type: 'text', payload: { text: '已读完文件' } },
        ],
      },
    ],
    targetAdapter: 'codex', targetWorkdir: '', recentRounds: 8, maxChars: 12000,
  });
  assert.equal(pkg.stats.blocksMessages, 1);
  assert.ok(pkg.text.includes('[思考] 规划恢复步骤'));
  assert.ok(pkg.text.includes('[工具调用 · read_file]'));
  assert.ok(pkg.text.includes('const x=1'));
  assert.ok(pkg.text.includes('已读完文件'));
});

test('matchRawSource：externalId 精确匹配优先，其次同类型唯一源，多源不猜', () => {
  const sources = [
    { sourceId: 'raw:codex:a1', agentType: 'codex', externalId: 'thread-1' },
    { sourceId: 'raw:codex:a2', agentType: 'codex', externalId: 'thread-2' },
    { sourceId: 'raw:ruyi:b1', agentType: 'ruyi', externalId: 'r-1' },
  ];
  assert.equal(matchRawSource(sources, { agentType: 'codex', externalId: 'thread-2' }).sourceId, 'raw:codex:a2');
  assert.equal(matchRawSource(sources, { agentType: 'ruyi', externalId: 'missing' }).sourceId, 'raw:ruyi:b1');
  assert.equal(matchRawSource(sources, { agentType: 'codex', externalId: 'missing' }), null);
  assert.equal(matchRawSource([], { agentType: 'codex', externalId: 'x' }), null);
});

test('reconstructJsonl 按 line_no 排序并补尾换行；parseCodexSessionMeta 校验首行', () => {
  const text = reconstructJsonl([codexEvent(2, RESP_LINE), codexEvent(1, META_LINE)]);
  const lines = text.trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('session_meta'));
  const meta = parseCodexSessionMeta(text);
  assert.equal(meta.sessionId, 'thread-abc123def456');
  assert.equal(meta.cwd, '/Users/binny/proj');
  assert.equal(parseCodexSessionMeta('not json\n'), null);
  assert.equal(parseCodexSessionMeta(JSON.stringify({ type: 'response_item' })), null);
  assert.equal(parseCodexSessionMeta(''), null);
});

test('writeRestoredCodexRollout：按日期目录原子落盘 0600、字节一致、绝不覆盖、坏 meta 拒绝', () => {
  const codexHome = tempDir('codex-home');
  const fixedNow = new Date('2026-12-29T10:20:30+08:00').getTime();
  const events = [codexEvent(1, META_LINE), codexEvent(2, RESP_LINE)];
  const r1 = writeRestoredCodexRollout({ events, codexHome, now: fixedNow });
  assert.ok(r1.filePath.includes(join('sessions', '2026', '12', '29')));
  assert.ok(r1.filePath.endsWith('.jsonl'));
  assert.equal(r1.sessionId, 'thread-abc123def456');
  assert.equal(r1.eventCount, 2);
  assert.equal(statSync(r1.filePath).mode & 0o777, 0o600);
  assert.equal(readFileSync(r1.filePath, 'utf8'), reconstructJsonl(events));

  // 同一 sessionId 再次恢复：随机后缀生成新文件，绝不覆盖旧文件
  const before = readFileSync(r1.filePath, 'utf8');
  const r2 = writeRestoredCodexRollout({ events, codexHome, now: fixedNow });
  assert.notEqual(r2.filePath, r1.filePath);
  assert.ok(r2.filePath.endsWith('.jsonl'));
  assert.equal(readFileSync(r1.filePath, 'utf8'), before);
  assert.ok(existsSync(r2.filePath));
  assert.equal(readFileSync(r2.filePath, 'utf8'), reconstructJsonl(events));

  // 坏 meta：抛 422，且不创建任何文件
  const badHome = tempDir('codex-bad');
  assert.throws(
    () => writeRestoredCodexRollout({ events: [codexEvent(1, JSON.stringify({ type: 'other' }))], codexHome: badHome, now: fixedNow }),
    err => err.status === 422,
  );
  assert.equal(existsSync(join(badHome, 'sessions')), false);

  // 空事件
  assert.throws(() => writeRestoredCodexRollout({ events: [], codexHome, now: fixedNow }), err => err.status === 400);
  rmSync(codexHome, { recursive: true, force: true });
  rmSync(badHome, { recursive: true, force: true });
});

test('restoreCodexRawForResume：非 codex / 云端无源 / 成功下载重建三条路径', async t => {
  const codexHome = tempDir('codex-restore');
  const downloaded = [];
  const mw = {
    mwRawListEvents: ({ sourceId }) => ({
      events: [
        { line_no: 1, payload: META_LINE },
        { line_no: 2, payload: RESP_LINE },
      ],
    }),
  };
  const client = {
    listRawSources: async () => ({
      sources: [{ sourceId: 'raw:codex:xyz', agentType: 'codex', externalId: 'thread-abc123def456', format: 'codex-rollout-jsonl' }],
    }),
  };
  const source = { session: { agentType: 'codex', sourceExternalId: 'thread-abc123def456', title: 'T' } };

  // 非 codex 直接不支持（不触网）
  const rRuyi = await restoreCodexRawForResume({ mw, client, source: { session: { agentType: 'ruyi' } }, codexHome });
  assert.equal(rRuyi.supported, false);
  assert.ok(rRuyi.reason.includes('Codex'));

  // 云端没有匹配源
  const clientEmpty = { listRawSources: async () => ({ sources: [] }) };
  const rNone = await restoreCodexRawForResume({ mw, client: clientEmpty, source, codexHome });
  assert.equal(rNone.supported, false);
  assert.ok(rNone.reason.includes('未找到'));

  // 成功：下载（这里用真实 downloadRawSourceToLocal，需要 mw 写方法；改为直接验证核心写盘，
  // 因此注入一个会记录调用的 client 并补全 mw 写方法）
  const mwFull = {
    mwRawListEvents: ({ sourceId }) => ({ events: [{ line_no: 1, payload: META_LINE }, { line_no: 2, payload: RESP_LINE }] }),
    mwRawUpsertSource: () => ({ sourceId: 'raw:codex:xyz' }),
    mwRawInsertEvents: () => ({ inserted: 2 }),
  };
  const clientFull = {
    listRawSources: async () => ({ sources: [{ sourceId: 'raw:codex:xyz', agentType: 'codex', externalId: 'thread-abc123def456', format: 'codex-rollout-jsonl', eventCount: 2 }] }),
    getRawEvents: async () => ({
      source: { sourceId: 'raw:codex:xyz', eventCount: 2 },
      events: [{ lineNo: 1, payload: META_LINE }, { lineNo: 2, payload: RESP_LINE }],
      nextAfterLine: 2, hasMore: false, maxLine: 2,
    }),
  };
  const ok = await restoreCodexRawForResume({ mw: mwFull, client: clientFull, source, codexHome });
  assert.equal(ok.supported, true, ok.reason);
  assert.equal(ok.sessionId, 'thread-abc123def456');
  assert.ok(existsSync(ok.filePath));
  assert.equal(statSync(ok.filePath).mode & 0o777, 0o600);
  assert.ok(ok.filePath.includes(codexHome));
  void downloaded;
  rmSync(codexHome, { recursive: true, force: true });
});

test('matchRawSources：同一 externalId 返回全部分页；无 externalId 时同类型唯一源兜底，多源不猜', () => {
  const sources = [
    { sourceId: 'raw:codex:p1', agentType: 'codex', externalId: 'thread-1' },
    { sourceId: 'raw:codex:p2', agentType: 'codex', externalId: 'thread-1' },
    { sourceId: 'raw:codex:other', agentType: 'codex', externalId: 'thread-2' },
  ];
  const pages = matchRawSources(sources, { agentType: 'codex', externalId: 'thread-1' });
  assert.deepEqual(pages.map(s => s.sourceId).sort(), ['raw:codex:p1', 'raw:codex:p2']);
  assert.deepEqual(matchRawSources(sources, { agentType: 'codex', externalId: 'nope' }), []);
  assert.equal(matchRawSources([{ sourceId: 'x', agentType: 'codex' }], { agentType: 'codex' }).length, 1);
  assert.equal(matchRawSources([{ sourceId: 'x', agentType: 'codex' }, { sourceId: 'y', agentType: 'codex' }], { agentType: 'codex' }).length, 0);
});

test('parseRolloutFileName：兼容首页与带分页后缀文件名，拒绝路径穿越与非法名', () => {
  const first = parseRolloutFileName('rollout-2026-12-24T10-34-39-01a2a5e6-8d02-7db0-9b0a-97dce8b4483b.jsonl');
  assert.equal(first.dateDir, join('2026', '12', '24'));
  const page = parseRolloutFileName('rollout-2026-12-24T10-41-01-01a2a5e6-8d02-7db0-9b0a-97dce8b4483b_01a2a5ec-5eb2-7ae0-9a93-96a08dd115dd.jsonl');
  assert.ok(page);
  assert.equal(page.dateDir, join('2026', '12', '24'));
  assert.equal(parseRolloutFileName('../../etc/evil.jsonl'), null);
  assert.equal(parseRolloutFileName('evil.jsonl'), null);
  assert.equal(parseRolloutFileName(''), null);
});

test('writeRestoredCodexRolloutPage：非法 sourceName 不允许穿越，回退生成文件名且仍在 codexHome 内', () => {
  const codexHome = tempDir('codex-trav');
  const events = [codexEvent(1, META_LINE), codexEvent(2, RESP_LINE)];
  const r = writeRestoredCodexRolloutPage({
    events, codexHome, sourceName: '../../../../tmp/evil.jsonl', now: Date.parse('2026-12-29T10:20:30+08:00'),
  });
  assert.ok(r.filePath.startsWith(codexHome));
  assert.ok(basename(r.filePath).startsWith('rollout-'));
  assert.equal(existsSync(r.filePath), true);
  rmSync(codexHome, { recursive: true, force: true });
});

test('restoreCodexRawForResume：同一 thread 多分页按原始文件名/日期目录完整恢复，重复执行幂等复用', async () => {
  const codexHome = tempDir('codex-pages');
  const threadId = '01a2a5e6-8d02-7db0-9b0a-97dce8b4483b';
  const page1Name = `rollout-2026-12-24T10-34-39-${threadId}.jsonl`;
  const page2Name = `rollout-2026-12-24T10-41-01-${threadId}_01a2a5ec-5eb2-7ae0-9a93-96a08dd115dd.jsonl`;
  const meta1 = JSON.stringify({ type: 'session_meta', timestamp: '2026-12-24T02:34:39.000Z', payload: { id: threadId, cwd: '/Users/binny/proj' } });
  const meta2 = JSON.stringify({
    type: 'session_meta', timestamp: '2026-12-24T02:41:01.000Z',
    payload: { id: threadId, cwd: '/Users/binny/proj', history_base: { thread_id: threadId, end_ordinal_exclusive: 62, end_byte_offset: 217692 } },
  });
  const pages = {
    'raw:codex:p1': { name: page1Name, events: [{ lineNo: 1, payload: meta1 }, { lineNo: 2, payload: RESP_LINE }] },
    'raw:codex:p2': { name: page2Name, events: [{ lineNo: 1, payload: meta2 }, { lineNo: 2, payload: RESP_LINE }] },
  };
  const sources = Object.entries(pages).map(([sourceId, p]) => ({
    sourceId, agentType: 'codex', externalId: threadId, format: 'codex-rollout-jsonl',
    sourceName: p.name, eventCount: p.events.length,
  }));
  const stored = new Map();
  const mw = {
    mwRawListEvents: ({ sourceId }) => ({
      events: (stored.get(sourceId) || []).map(e => ({ line_no: e.lineNo, payload: e.payload })),
    }),
    mwRawUpsertSource: () => ({}),
    mwRawInsertEvents: ({ sourceId, events }) => { stored.set(sourceId, events); return { inserted: events.length }; },
  };
  const client = {
    listRawSources: async () => ({ sources }),
    getRawEvents: async ({ sourceId }) => {
      const p = pages[sourceId];
      return {
        source: { sourceId, eventCount: p.events.length, sourceName: p.name },
        events: p.events, nextAfterLine: p.events.length, hasMore: false, maxLine: p.events.length,
      };
    },
  };
  const source = { session: { agentType: 'codex', sourceExternalId: threadId, title: '分页会话' } };

  const r = await restoreCodexRawForResume({ mw, client, source, codexHome });
  assert.equal(r.supported, true, r.reason);
  assert.equal(r.pageCount, 2);
  assert.equal(r.files.length, 2);
  assert.equal(r.sessionId, threadId);
  const dir = join(codexHome, 'sessions', '2026', '12', '24');
  const f1 = join(dir, page1Name);
  const f2 = join(dir, page2Name);
  assert.ok(existsSync(f1), '首页应按原始文件名落盘');
  assert.ok(existsSync(f2), '续页应按原始文件名落盘');
  assert.equal(readFileSync(f1, 'utf8'), reconstructJsonl(pages['raw:codex:p1'].events));
  assert.equal(readFileSync(f2, 'utf8'), reconstructJsonl(pages['raw:codex:p2'].events));
  assert.equal(statSync(f1).mode & 0o777, 0o600);

  // 再次恢复：内容一致幂等复用同一路径，不产生 -restored 副本
  const r2 = await restoreCodexRawForResume({ mw, client, source, codexHome });
  assert.equal(r2.files.every(f => f.reused), true);
  assert.equal(r2.files[0].filePath, f1);
  assert.equal(r2.files[1].filePath, f2);
  assert.deepEqual(readdirSync(dir).sort(), [page1Name, page2Name].sort());
  rmSync(codexHome, { recursive: true, force: true });
});

function makeResumeFakes({ mirrorMessages, rawRestorer } = {}) {
  const links = new Map();
  const settings = new Map();
  const created = [];
  const sent = [];
  const mw = {
    getCloudMirrorSession: () => ({
      session: {
        key: 'dev-1:codex:thread-1', deviceId: 'dev-1', deviceName: 'Mac', platform: 'darwin',
        originId: 'codex:thread-1', agentType: 'codex', title: '支付重构', cwd: '/Users/binny/proj',
        sourceExternalId: 'thread-1',
      },
      messages: mirrorMessages || [
        { seq: 1, role: 'user', kind: 'chat', body: '开始做幂等表', at: 100 },
        { seq: 2, role: 'assistant', kind: 'chat', body: '已完成初稿', at: 200, blocks: [
          { block_type: 'tool_call', name: 'shell', payload: { arguments: { command: 'npm test' } } },
          { block_type: 'text', payload: { text: '测试通过' } },
        ] },
      ],
    }),
    saveCloudResumeLink: link => links.set(link.localSessionId, link),
    updateCloudResumeStatus: (id, status, note) => { const l = links.get(id); if (l) { l.status = status; l.note = note || l.note; } },
    getCloudResumeLink: id => links.get(id) || null,
    setAgentSetting: (k, v) => settings.set(k, v),
    getAgentSetting: k => settings.get(k) || '',
    agentSession: id => ({ session: { id }, messages: [] }),
  };
  const agentChat = {
    async createSession({ agentType, title, workdir }) {
      const id = `${agentType}:new-${created.length + 1}`;
      created.push({ id, agentType, title, workdir });
      return { session: { id } };
    },
    async sendMessage({ id, body }) {
      sent.push({ id, body });
      return { session: { id }, reply: `回复@${id}` };
    },
  };
  const manager = createResumeManager({ mw, agentChat, homeDir: homedir(), rawRestorer });
  return { mw, agentChat, manager, created, sent, links, settings };
}

test('resume-manager：auto 命中 rawRestorer 时走 raw 分支，不新建会话、不发恢复包', async () => {
  const workdir = mkdtempSync(join(homedir(), '.ah-m3c-wd-'));
  try {
    const calls = [];
    const fakes = makeResumeFakes({
      rawRestorer: async ({ source, plan, userPrompt, mode }) => {
        calls.push({ mode, agentType: source.session.agentType, adapter: plan.adapter, userPrompt });
        // 与 service 注入的真实 hook 一致：raw 回放成功后由 hook 走官方通道首发
        await fakes.agentChat.sendMessage({ id: 'codex:thread-1', body: userPrompt });
        return {
          handled: true, sessionId: 'codex:thread-1', sent: true, reply: 'raw 续接回复',
          restored: { filePath: '/tmp/rollout-x.jsonl', sessionId: 'thread-1' },
        };
      },
    });
    const r = await fakes.manager.executeResume({
      key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir, mode: 'auto', initialPrompt: '继续',
    });
    assert.equal(r.mode, 'raw');
    assert.equal(r.sent, true);
    assert.equal(r.sessionId, 'codex:thread-1');
    assert.equal(fakes.created.length, 0, 'raw 命中不应 createSession');
    assert.equal(fakes.sent.length, 1);
    assert.equal(fakes.sent[0].id, 'codex:thread-1');
    assert.equal(calls[0].mode, 'auto');
    assert.equal(fakes.links.get('codex:thread-1').mode, 'raw');
    assert.ok(fakes.links.get('codex:thread-1').rawFile.includes('rollout-x.jsonl'));
    const preview = await fakes.manager.previewResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir });
    assert.equal(preview.rawRestoreAvailable, true);
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
});

test('resume-manager：auto 下 raw 返回未命中/抛错均回退 canonical；mode=canonical 不调用 hook；raw 强制失败直接抛', async () => {
  const workdir = mkdtempSync(join(homedir(), '.ah-m3c-wd2-'));
  try {
    // 1) handled:false + reason → 回退 canonical
    const f1 = makeResumeFakes({ rawRestorer: async () => ({ handled: false, reason: '云端未上传 raw' }) });
    const r1 = await f1.manager.executeResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir, mode: 'auto' });
    assert.equal(r1.mode, 'canonical');
    assert.equal(f1.created.length, 1);
    assert.ok(r1.warnings.some(w => w.includes('云端未上传 raw')));
    assert.equal(f1.links.get(r1.sessionId).mode, 'canonical');

    // 2) hook 抛错（auto 吞掉并回退）
    const f2 = makeResumeFakes({ rawRestorer: async () => { throw new Error('下载中断'); } });
    const r2 = await f2.manager.executeResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir, mode: 'auto' });
    assert.equal(r2.mode, 'canonical');
    assert.ok(r2.warnings.some(w => w.includes('下载中断')));

    // 3) mode=canonical 完全不调 hook
    let hookCalled = false;
    const f3 = makeResumeFakes({ rawRestorer: async () => { hookCalled = true; return { handled: true }; } });
    const r3 = await f3.manager.executeResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir, mode: 'canonical' });
    assert.equal(r3.mode, 'canonical');
    assert.equal(hookCalled, false);

    // 4) mode=raw 且 hook 抛错 → 直接抛出，不回退
    const f4 = makeResumeFakes({ rawRestorer: async () => { throw new Error('raw 重建失败'); } });
    await assert.rejects(
      () => f4.manager.executeResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir, mode: 'raw' }),
      /raw 重建失败/,
    );
    assert.equal(f4.created.length, 0);

    // 5) mode=raw 且 hook 返回 handled:false（如首发失败/无源）→ 同样直接报错，禁止静默回退 canonical
    const f5 = makeResumeFakes({ rawRestorer: async () => ({ handled: false, reason: 'raw 回放后首发失败：modelProviderNotConfigured' }) });
    await assert.rejects(
      () => f5.manager.executeResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir, mode: 'raw' }),
      /modelProviderNotConfigured/,
    );
    assert.equal(f5.created.length, 0);
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
});
