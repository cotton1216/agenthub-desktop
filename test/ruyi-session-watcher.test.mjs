import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuyiSessionWatcher } from '../src/ruyi-session-watcher.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function fakeWatchImpl() {
  const watchers = new Map();
  const impl = (dir, opts, cb) => {
    const w = new EventEmitter();
    w.close = () => { w.closed = true; };
    w.dir = dir;
    w.cb = cb;
    watchers.set(dir, w);
    return w;
  };
  return { impl, watchers };
}

test('如意监听器：只处理 session.v4.jsonl.zstd、防抖合并、停用与停止生效', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ruyi-watch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { impl, watchers } = fakeWatchImpl();
  const syncCalls = [];
  const syncedEvents = [];
  let enabled = true;

  const w = createRuyiSessionWatcher({
    watchDirs: () => [root],
    isEnabled: () => enabled,
    watchImpl: impl,
    debounceMs: 40,
    sync: async () => { syncCalls.push(Date.now()); return { ruyiCount: 2 }; },
    onSynced: info => syncedEvents.push(info),
  });

  assert.equal(w.start(), true);
  assert.equal(w.status().watchedDirs, 1);
  const emit = (file) => watchers.get(root).cb('change', file);

  emit('session.v4.jsonl.zstd');
  emit(join('cwd-a', 'session-1', 'session.v4.jsonl.zstd'));
  emit('notes.txt');
  emit(join('cwd-a', 'session-1', 'other.jsonl'));
  await sleep(140);
  assert.equal(syncCalls.length, 1, '防抖窗口内多次变更合并为一次定向同步');
  assert.equal(syncedEvents.length, 1);
  assert.equal(syncedEvents[0].ruyiCount, 2);

  // 不带文件名的目录事件也应触发（部分平台事件无 filename）
  watchers.get(root).cb('rename', null);
  await sleep(120);
  assert.equal(syncCalls.length, 2);

  enabled = false;
  emit('session.v4.jsonl.zstd');
  await sleep(100);
  assert.equal(syncCalls.length, 2, '同步关闭时忽略事件');

  enabled = true;
  w.stop();
  assert.equal(watchers.get(root).closed, true);
  assert.equal(w.status().active, false);
  emit('session.v4.jsonl.zstd');
  await sleep(100);
  assert.equal(syncCalls.length, 2, '停止后不再触发同步');
});

test('如意监听器：目录不存在时启动失败且不注册 watcher', t => {
  const { impl, watchers } = fakeWatchImpl();
  const w = createRuyiSessionWatcher({
    watchDirs: () => [join(tmpdir(), 'definitely-missing-ruyi-dir-' + Date.now())],
    watchImpl: impl,
    debounceMs: 20,
    sync: async () => ({ ruyiCount: 0 }),
  });
  assert.equal(w.start(), false);
  assert.equal(watchers.size, 0);
  w.stop();
});

test('如意监听器：sync 返回 disabled 时不上报 onSynced', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ruyi-watch-disabled-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { impl, watchers } = fakeWatchImpl();
  const events = [];
  const w = createRuyiSessionWatcher({
    watchDirs: () => [root],
    watchImpl: impl,
    debounceMs: 20,
    sync: async () => ({ skipped: 'disabled', ruyiCount: 0 }),
    onSynced: info => events.push(info),
  });
  w.start();
  watchers.get(root).cb('change', 'session.v4.jsonl.zstd');
  await sleep(90);
  assert.equal(events.length, 0);
  w.stop();
});
