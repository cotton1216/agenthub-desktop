import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';

test('消息列表持久化、去重、筛选、标已读与清空', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-notices-'));
  const file = join(dir, 'test.sqlite');
  const db = openMw(file);
  t.after(() => { try { db.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });

  assert.deepEqual(db.noticeSummary(), { total: 0, unread: 0 });
  const a = db.addNotice({ kind: 'success', source: 'sync', title: 'Agent 会话同步', body: '已同步 1 个会话，跳过 27 个未变化文件' });
  assert.equal(a.kind, 'success');
  const dup = db.addNotice({ kind: 'info', source: 'sync', title: 'Agent 会话同步', body: '已同步 1 个会话，跳过 27 个未变化文件' });
  assert.equal(dup.id, a.id, '30 分钟内相同同步摘要合并为一条，避免重复刷屏');
  db.addNotice({ kind: 'error', source: 'bridge', title: 'CLI 桥接消息执行失败', body: '退出码 7' });

  assert.deepEqual(db.noticeSummary(), { total: 2, unread: 2 });
  assert.equal(db.notices({ unreadOnly: true }).rows.length, 2);
  assert.equal(db.notices({ source: 'bridge' }).rows.length, 1);
  db.markNoticesRead({ ids: [a.id] });
  assert.deepEqual(db.noticeSummary(), { total: 2, unread: 1 });

  db.close();
  const reopened = openMw(file);
  t.after(() => reopened.close());
  assert.deepEqual(reopened.noticeSummary(), { total: 2, unread: 1 }, '重启数据库后消息与已读状态保留');
  reopened.markNoticesRead({ all: true });
  assert.equal(reopened.notices({ unreadOnly: true }).rows.length, 0);
  reopened.clearNotices();
  assert.equal(reopened.notices({}).rows.length, 0);
});

test('消息列表最多保留最近 500 条', t => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-notices-cap-'));
  const db = openMw(join(dir, 'test.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  for (let i = 0; i < 510; i++) {
    db.addNotice({ kind: 'info', source: 'system', title: '消息 ' + i, body: String(i) });
  }
  assert.equal(db.noticeSummary().total, 500);
  assert.equal(db.notices({}).rows[0].title, '消息 509');
});
