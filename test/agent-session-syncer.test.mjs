import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentSessionSyncer } from '../src/agent-session-syncer.mjs';

function fakeTimers() {
  const tasks = new Map();
  let seq = 0;
  return {
    tasks,
    setTimer: (fn, ms) => { const id = ++seq; tasks.set(id, { fn, ms }); return id; },
    clearTimer: id => { tasks.delete(id); },
    async fireAll() {
      const current = [...tasks.values()];
      tasks.clear();
      for (const t of current) await t.fn();
      await new Promise(r => setImmediate(r));
    },
  };
}

test('后台同步调度器：按间隔触发、遵守开关与间隔开关、错误回调不中断后续调度、stop 清理定时器', async () => {
  const timers = fakeTimers();
  let runs = 0;
  let enabled = true;
  let interval = 60_000;
  const errors = [];
  const syncer = createAgentSessionSyncer({
    runSync: async () => {
      runs++;
      if (runs === 2) throw new Error('模拟同步异常');
    },
    shouldRun: () => enabled,
    getIntervalMs: () => interval,
    onError: e => errors.push(e.message),
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  syncer.start();
  assert.equal(timers.tasks.size, 1, 'start 后安排一次定时任务');
  await timers.fireAll();
  assert.equal(runs, 1);
  assert.equal(timers.tasks.size, 1, '执行后重新排下一次');
  assert.equal([...timers.tasks.values()][0].ms, 60_000);

  await timers.fireAll();
  assert.equal(runs, 2, '定时再次触发');
  assert.deepEqual(errors, ['模拟同步异常'], '异常进入 onError 不抛出未捕获异常');
  assert.equal(timers.tasks.size, 1, '出错后仍继续排下一轮');

  enabled = false;
  await timers.fireAll();
  assert.equal(runs, 2, '同步总开关关闭时不拉取');
  assert.equal(timers.tasks.size, 1);

  enabled = true;
  interval = 0;
  await timers.fireAll();
  assert.equal(runs, 2, '自动更新间隔设为 0 时不拉取');

  interval = 300_000;
  syncer.restart();
  assert.equal([...timers.tasks.values()][0].ms, 300_000, 'restart 立即按新间隔重排');
  await timers.fireAll();
  assert.equal(runs, 3);

  syncer.stop();
  assert.equal(timers.tasks.size, 0, 'stop 清空所有定时器');
  assert.equal(syncer.isRunning(), false);
});
