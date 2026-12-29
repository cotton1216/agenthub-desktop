import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { createCodexAppServerClient } from '../src/codex-app-server.mjs';

function createFakeProcess() {
  const proc = new EventEmitter();
  proc.pid = 0;
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.writes = [];
  proc.stdin = new Writable({
    write(chunk, encoding, callback) {
      proc.writes.push(chunk.toString('utf8'));
      callback();
    },
  });
  proc.kill = () => true;
  return proc;
}

async function waitFor(predicate) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < 1000) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('等待 app-server 写入超时');
}

test('Codex app-server 在途 RPC 可被 AbortSignal 立即取消', async t => {
  const proc = createFakeProcess();
  const client = createCodexAppServerClient({
    bin: '/fake/codex',
    spawnImpl: () => proc,
    handshakeTimeoutMs: 1000,
  });
  t.after(async () => { await client.close(); });

  const ready = client.ensureReady();
  await waitFor(() => proc.writes.some(line => line.includes('"method":"initialize"')));
  proc.stdout.emit('data', JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }) + '\n');
  await ready;

  const controller = new AbortController();
  const pending = client.call('thread/resume', { threadId: 'thread-1' }, {
    timeoutMs: 5000,
    signal: controller.signal,
  });
  await waitFor(() => proc.writes.some(line => line.includes('"method":"thread/resume"')));

  controller.abort('用户取消');
  await assert.rejects(pending, error => error.status === 499 && /用户取消/.test(error.message));

  const preAborted = new AbortController();
  preAborted.abort('已经取消');
  await assert.rejects(
    client.call('thread/start', {}, { signal: preAborted.signal }),
    error => error.status === 499 && /已经取消/.test(error.message),
  );
});
