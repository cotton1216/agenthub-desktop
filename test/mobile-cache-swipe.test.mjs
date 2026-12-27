import test from 'node:test';
import assert from 'node:assert/strict';
import {
  nextFromSeq, mergeSessionMessages, mergeDetailPayload,
  rubberBandDx, swipeTargetIndex, indicatorProgressForDrag,
} from '../desktop/mobile/cache-logic.mjs';

test('H5 增量缓存：overlap 拉取范围与 progress 原地更新合并', () => {
  const cached = Array.from({ length: 120 }, (_, i) => ({ seq: i + 1, body: `m${i + 1}`, at: i + 1 }));
  assert.equal(nextFromSeq([]), 0);
  assert.equal(nextFromSeq(cached), 71);
  const incoming = Array.from({ length: 5 }, (_, i) => ({ seq: 117 + i, body: i === 1 ? 'stream-updated' : `new${i}`, at: 117 + i }));
  const r = mergeSessionMessages(cached, incoming, { isFull: false, totalMessages: 121, minSeq: 1, maxSeq: 121 });
  assert.equal(r.needsFullReload, false);
  assert.equal(r.messages.length, 121);
  assert.equal(r.messages.find(m => m.seq === 118).body, 'stream-updated');
});

test('H5 增量缓存：发现区间空洞时请求全量兜底，乐观消息不重复保留', () => {
  const cached = [{ seq: 1, body: 'a' }, { seq: 2, body: 'b' }, { seq: 3, body: 'hello' }];
  const inc = [{ seq: 10, body: 'j' }, { seq: 11, body: 'k' }];
  const r = mergeSessionMessages(cached, inc, { isFull: false, totalMessages: 12, minSeq: 1, maxSeq: 11 });
  assert.equal(r.needsFullReload, true);

  const optimistic = { seq: -123, body: 'hello', role: 'user', localOptimistic: true };
  const merged = mergeSessionMessages([...cached, optimistic], cached, { isFull: true, totalMessages: 3 });
  assert.equal(merged.messages.filter(m => m.body === 'hello').length, 1, '服务端已有同正文时去掉乐观副本');
  const pendingOpt = mergeSessionMessages([...cached, { ...optimistic, body: '尚未落库' }], cached, { isFull: true, totalMessages: 3 });
  assert.ok(pendingOpt.messages.some(m => m.body === '尚未落库'), '尚未落库的乐观消息仍保留');

  const d = mergeDetailPayload({ session: { id: 's' }, messages: cached }, { session: { id: 's', model: 'm' }, messages: inc, totalMessages: 12, minSeq: 1, maxSeq: 11 }, 3);
  assert.equal(d.needsFullReload, true);
});

test('H5 平滑滑动纯逻辑：橡皮筋阻尼、切页阈值与下划线进度', () => {
  assert.equal(rubberBandDx(-100, 360, false, false), -88);
  assert.equal(rubberBandDx(100, 360, true, false), 22);
  assert.equal(swipeTargetIndex(0, 6, -30, 0, 360), 0);
  assert.equal(swipeTargetIndex(0, 6, -100, 0, 360), 1);
  assert.equal(swipeTargetIndex(1, 6, -40, -1400, 360), 2);
  assert.equal(swipeTargetIndex(0, 6, 200, 2000, 360), 0);
  assert.ok(indicatorProgressForDrag(1, 6, -120, 360) > 1);
  assert.equal(indicatorProgressForDrag(0, 6, 120, 360), 0);
});
