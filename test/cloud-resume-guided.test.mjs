import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  createResumeManager,
  autoRestoreDir,
  isBackgroundAgentSession,
  classifyResumeError,
} from '../src/cloud/resume-manager.mjs';

function makeHarness({ source = {}, rawRestorer = null, readiness = null, sendImpl = null } = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'ah-resume-guide-')));
  const links = new Map();
  const settings = new Map();
  const created = [];
  const sent = [];
  const mirror = {
    session: {
      key: source.key || 'dev-1:ruyi:session-1',
      deviceId: 'dev-1', deviceName: 'Mac', platform: 'darwin',
      originId: source.originId || 'ruyi:session-1',
      agentType: source.agentType || 'ruyi',
      title: source.title || '测试会话',
      cwd: source.cwd ?? '',
      messageCount: 2,
      sourceExternalId: source.sourceExternalId || 'session-1',
    },
    messages: [
      { seq: 1, role: 'user', kind: 'chat', body: '你好', at: 1 },
      { seq: 2, role: 'assistant', kind: 'chat', body: '在的', at: 2 },
    ],
  };
  const mw = {
    getCloudMirrorSession: () => mirror,
    saveCloudResumeLink: l => links.set(l.localSessionId, l),
    updateCloudResumeStatus: (id, status, note) => { const l = links.get(id); if (l) { l.status = status; if (note) l.note = note; } },
    getCloudResumeLink: id => links.get(id) || null,
    setAgentSetting: (k, v) => settings.set(k, v),
    getAgentSetting: k => settings.get(k) || '',
    agentSession: id => ({ session: { id: typeof id === 'string' ? id : id?.id }, messages: [] }),
  };
  const agentChat = {
    async createSession({ agentType, title, workdir }) {
      const id = `${agentType}:new-${created.length + 1}`;
      created.push({ id, agentType, title, workdir });
      return { session: { id } };
    },
    async sendMessage({ id, body }) {
      sent.push({ id, body });
      if (sendImpl) return sendImpl({ id, body });
      return { session: { id }, reply: 'ok' };
    },
  };
  const manager = createResumeManager({
    mw, agentChat, homeDir: home, rawRestorer,
    checkTargetReadiness: readiness || (async () => ({ ready: true })),
  });
  return { home, mirror, mw, agentChat, manager, created, sent, links, settings, cleanup: () => rmSync(home, { recursive: true, force: true }) };
}

test('autoRestoreDir：位于 ~/Compere/恢复 下，标题 slug 化并带时间戳', () => {
  const d = autoRestoreDir('/Users/binny', '生成测试技能包/ v2', new Date('2026-12-30T18:12:01+08:00').getTime());
  assert.ok(d.startsWith(join('/Users/binny', 'Compere', '恢复')), d);
  assert.ok(d.includes('生成测试技能包-v2'), d);
  assert.ok(/\d{8}-\d{4}$/.test(d), d);
});

test('isBackgroundAgentSession：识别 digest/import 后台会话，不误伤正常会话', () => {
  assert.equal(isBackgroundAgentSession({ sourceExternalId: 'digest-6c433cf7-a8f7-4de4-ae92-9b6a03973ef0' }), true);
  assert.equal(isBackgroundAgentSession({ key: 'dev-1:ruyi:digest-welcome-9ad4d2d5-6cbc-4243-a0d6-cf0f4a50fd9e' }), true);
  assert.equal(isBackgroundAgentSession({ originId: 'import-abc123' }), true);
  assert.equal(isBackgroundAgentSession({ originId: 'ruyi:session-6f33b1ca-ad9a-4cc6-842d-2e43114aa238' }), false);
  assert.equal(isBackgroundAgentSession({ title: '小通记忆摘要器' }), true);
  assert.equal(isBackgroundAgentSession({ title: '生成测试技能包' }), false);
});

test('classifyResumeError：凭证/写锁/目录/超时/后台会话/未知 分类与可操作提示', () => {
  const cred = classifyResumeError(new Error('Internal error: turn failed: llm-pi-ai: no credential for provider route "aiServer"; its profile resolves AI_SERVER_API_KEY, which is not set'), { adapter: 'ruyi' });
  assert.equal(cred.errorCode, 'credential');
  assert.ok(cred.hint.includes('如意'));
  assert.equal(cred.retryable, true);

  const lock = classifyResumeError(Object.assign(new Error('already owned by an active write handle'), { status: 409 }), { adapter: 'ruyi' });
  assert.equal(lock.errorCode, 'lock');
  assert.ok(lock.hint.includes('关闭'));

  const wd = classifyResumeError(new Error('目标目录不存在：/x/y'), { adapter: 'codex' });
  assert.equal(wd.errorCode, 'workdir');
  assert.equal(wd.retryable, false);

  const timeout = classifyResumeError(Object.assign(new Error('timeout'), { status: 504 }), { adapter: 'ruyi' });
  assert.equal(timeout.errorCode, 'timeout');

  const bg = classifyResumeError(new Error('session "digest-6c43" not found（session/not-found）'), { adapter: 'ruyi' });
  assert.equal(bg.errorCode, 'session_not_found');

  const unknown = classifyResumeError(new Error('boom'), { adapter: 'doubao' });
  assert.equal(unknown.errorCode, 'unknown');
});

test('previewResume：ruyi 空目录给自动目录建议与凭证预检，模式固定 canonical', async () => {
  const h = makeHarness({ source: { agentType: 'ruyi', cwd: '' }, readiness: async () => ({ ready: false, reason: 'credentials-file-missing' }) });
  try {
    const pv = await h.manager.previewResume({ key: 'dev-1:ruyi:session-1', targetAdapter: 'ruyi' });
    assert.equal(pv.effectiveMode, 'canonical');
    assert.deepEqual(pv.restoreModes, ['canonical']);
    assert.equal(pv.workdirAutoCreate, true);
    assert.ok(pv.suggestedWorkdir.startsWith(join(h.home, 'Compere', '恢复')), pv.suggestedWorkdir);
    assert.equal(pv.workdirReady, false);
    assert.equal(pv.targetReadiness.ready, false);
    assert.ok(pv.warnings.some(w => w.includes('自动创建工作目录')));
  } finally { h.cleanup(); }
});

test('previewResume：codex 保留 auto/raw 模式且 rawRestoreAvailable', async () => {
  const h = makeHarness({ source: { agentType: 'codex', cwd: '' }, rawRestorer: async () => ({ handled: false }) });
  try {
    const pv = await h.manager.previewResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir: h.home });
    assert.equal(pv.effectiveMode, 'auto');
    assert.deepEqual(pv.restoreModes, ['auto', 'raw', 'canonical']);
    assert.equal(pv.rawRestoreAvailable, true);
  } finally { h.cleanup(); }
});

test('executeResume：无源目录时自动创建 ~/Compere/恢复 并成功恢复', async () => {
  const h = makeHarness({ source: { agentType: 'ruyi', cwd: '' } });
  try {
    const r = await h.manager.executeResume({ key: 'dev-1:ruyi:session-1', targetAdapter: 'ruyi' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.sent, true);
    assert.equal(r.workdirCreated, true);
    assert.ok(h.created[0].workdir.startsWith(join(h.home, 'Compere', '恢复')));
    assert.ok(existsSync(h.created[0].workdir));
    assert.ok(r.warnings.some(w => w.includes('已自动创建')));
  } finally { h.cleanup(); }
});

test('executeResume：首发消息以简短标题行开头，避免上游用恢复包长标题自动命名', async () => {
  const h = makeHarness({ source: { agentType: 'ruyi', title: '生成测试技能包', cwd: '' } });
  try {
    const r = await h.manager.executeResume({ key: 'dev-1:ruyi:session-1', targetAdapter: 'ruyi' });
    assert.equal(r.ok, true, r.error);
    assert.equal(h.created[0].title, '生成测试技能包（云端恢复）');
    assert.equal(h.sent.length, 1);
    const body = h.sent[0].body;
    assert.ok(body.startsWith('生成测试技能包（云端恢复）\n\n'), `首发消息应以标题行开头：${body.slice(0, 40)}`);
    const leadAt = body.indexOf('生成测试技能包（云端恢复）');
    const pkgAt = body.indexOf('跨机历史会话恢复包');
    assert.ok(pkgAt > leadAt, '标题行必须位于恢复包正文之前');
    assert.ok(body.includes('请先阅读以上跨机交接上下文'));
  } finally { h.cleanup(); }
});

test('executeResume：源 cwd 来自另一台机器（home 外且不存在）时回退自动目录', async () => {
  const foreign = join(tmpdir(), `ah-foreign-${process.pid}-${Date.now()}`, 'proj');
  const h = makeHarness({ source: { agentType: 'ruyi', cwd: foreign } });
  try {
    const r = await h.manager.executeResume({ key: 'dev-1:ruyi:session-1', targetAdapter: 'ruyi' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.workdirSource, 'auto-fallback');
    assert.ok(h.created[0].workdir.startsWith(join(h.home, 'Compere', '恢复')));
    assert.ok(existsSync(h.created[0].workdir));
  } finally { h.cleanup(); }
});

test('executeResume：非 codex 目标不调用 rawRestorer，也不产生 raw 回退警告', async () => {
  let rawCalled = false;
  const h = makeHarness({
    source: { agentType: 'ruyi', cwd: '' },
    rawRestorer: async () => { rawCalled = true; return { handled: false, reason: '仅 Codex' }; },
  });
  try {
    const r = await h.manager.executeResume({ key: 'dev-1:ruyi:session-1', targetAdapter: 'ruyi', workdir: h.home, mode: 'auto' });
    assert.equal(rawCalled, false);
    assert.equal(r.ok, true, r.error);
    assert.ok(!r.warnings.some(w => w.includes('raw 回放未采用')));
  } finally { h.cleanup(); }
});

test('executeResume：首发凭证失败时保留恢复包并返回可操作分类，不重复新建会话', async () => {
  const h = makeHarness({
    source: { agentType: 'ruyi', cwd: '' },
    sendImpl: async () => {
      throw Object.assign(new Error('Internal error: llm-pi-ai: no credential for provider route "aiServer"; AI_SERVER_API_KEY is not set'), { status: 502 });
    },
  });
  try {
    const r = await h.manager.executeResume({ key: 'dev-1:ruyi:session-1', targetAdapter: 'ruyi' });
    assert.equal(r.ok, false);
    assert.equal(r.recoveryPending, true);
    assert.equal(r.errorCode, 'credential');
    assert.ok(r.hint.includes('如意'));
    assert.ok(r.sessionId.startsWith('ruyi:new-'));
    assert.equal(h.created.length, 1);
    assert.ok(h.settings.get(`cloud_resume_pending:${r.sessionId}`));
  } finally { h.cleanup(); }
});

test('executeResume：用户显式选择 home 外不存在目录时拒绝且不创建', async () => {
  const outside = join(tmpdir(), `ah-explicit-outside-${process.pid}-${Date.now()}`);
  const h = makeHarness({ source: { agentType: 'codex', cwd: '' } });
  try {
    await assert.rejects(
      () => h.manager.executeResume({ key: 'dev-1:codex:thread-1', targetAdapter: 'codex', workdir: outside }),
      err => err.status === 400 && /主目录/.test(err.message),
    );
    assert.equal(existsSync(outside), false);
  } finally { h.cleanup(); }
});

test('executeResume：后台 digest 会话恢复时给出说明性警告但仍按云端内容恢复', async () => {
  const h = makeHarness({ source: { agentType: 'ruyi', sourceExternalId: 'digest-6c433cf7-a8f7-4de4-ae92-9b6a03973ef0', cwd: '' } });
  try {
    const r = await h.manager.executeResume({ key: 'dev-1:ruyi:digest-1', targetAdapter: 'ruyi', workdir: h.home });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.backgroundSession, true);
    assert.ok(r.warnings.some(w => w.includes('后台自动会话')));
  } finally { h.cleanup(); }
});
