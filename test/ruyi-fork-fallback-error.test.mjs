import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRuyiAcpBus } from '../src/ruyi-acp-bus.mjs';

function makeLockClient() {
  return {
    calls: [],
    async ensureReady() {},
    onNotification() { return () => {}; },
    isClosed() { return false; },
    close() {},
    cancelPermissionsForSession() {},
    notify() {},
    async call(method) {
      this.calls.push(method);
      if (method === 'session/resume') {
        throw new Error('session "session-orig-1" is already owned by an active write handle');
      }
      if (method === 'session/close') return {};
      return {};
    },
  };
}

test('fork 代跑创建抛裸异常（如 dsh 升级 ctx.effect 缺失）时回退原始写锁 409 指引并附原因', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruyi-fork-fallback-'));
  const entry = path.join(dir, 'dsh-entry.js');
  fs.writeFileSync(entry, '// fake dsh entry\n');
  const bus = createRuyiAcpBus({
    env: { AGENTHUB_RUYI_DSH_ENTRY: entry, AGENTHUB_RUYI_HOME: path.join(dir, 'home') },
    clientFactory: () => makeLockClient(),
    lockRetryDelaysMs: [],
    forkMapFile: path.join(dir, 'fork-map.json'),
    forkSessionImpl: async () => { throw new TypeError('ctx.effect is not a function'); },
  });
  try {
    await assert.rejects(
      () => bus.runTurn({ cliSession: 'session-orig-1', workdir: '/tmp', prompt: 'hi' }),
      (err) => {
        assert.equal(err.status, 409);
        assert.equal(err.ruyiResumeLockHeld, true);
        assert.match(err.message, /关闭该会话的标签页/);
        assert.match(err.message, /自动代跑副本创建失败/);
        assert.match(err.message, /ctx\.effect is not a function/);
        assert.equal(err.forkCreateError, 'ctx.effect is not a function');
        return true;
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
