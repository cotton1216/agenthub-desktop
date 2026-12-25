import assert from 'node:assert/strict';
import test from 'node:test';
import { isNearBottom, preserveAfterPrepend, scrollToBottom } from '../desktop/mw/scroll-position.mjs';

test('会话滚动位置：底部判定、贴底校正与前插历史保持锚点', () => {
  const box = { scrollTop: 0, scrollHeight: 1000, clientHeight: 200, isConnected: true };
  assert.equal(isNearBottom(box), false);
  box.scrollTop = 800 - 24;
  assert.equal(isNearBottom(box), true);
  box.scrollTop = 800 - 33;
  assert.equal(isNearBottom(box), false);

  const rafs = [];
  scrollToBottom(box, { raf: fn => rafs.push(fn) });
  assert.equal(box.scrollTop, 1000);
  box.scrollHeight = 1100;
  rafs.shift()();
  assert.equal(box.scrollTop, 1100, 'rAF 二次校正跟随延迟布局后的高度');

  const disconnected = { scrollTop: 0, scrollHeight: 500, clientHeight: 100, isConnected: false };
  scrollToBottom(disconnected, { raf: fn => fn() });
  assert.equal(disconnected.scrollTop, 500);

  const before = { height: 600, top: 120 };
  box.scrollHeight = 1000;
  preserveAfterPrepend(box, before.height, before.top);
  assert.equal(box.scrollTop, 520);
});
