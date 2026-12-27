import test from 'node:test';
import assert from 'node:assert/strict';
import { createDetailSnapshotLedger } from '../desktop/mw/detail-snapshot-ledger.mjs';

test('detail-snapshot-ledger 拒绝乱序晚到的旧快照与已切换会话的快照', () => {
  const ledger = createDetailSnapshotLedger();
  const first = ledger.beginRequest('s1'); // seq 1
  const second = ledger.beginRequest('s1'); // seq 2

  // 第二个请求先返回并提交
  assert.equal(ledger.commit(second, 's1'), true);
  // 第一个请求晚到：不得覆盖已提交的新快照
  assert.equal(ledger.canCommit(first, 's1'), false);
  assert.equal(ledger.commit(first, 's1'), false);

  // 切换到 s2 后，s1 的后续请求即使序号最新也不能写入 s2
  const thirdForS1 = ledger.beginRequest('s1');
  assert.equal(ledger.commit(thirdForS1, 's2'), false);
  assert.equal(ledger.committedSeq(), second.seq);

  // 切回 s1 的新请求可正常提交
  const fourth = ledger.beginRequest('s1');
  assert.equal(ledger.commit(fourth, 's1'), true);
  assert.equal(ledger.committedSeq(), fourth.seq);
});
