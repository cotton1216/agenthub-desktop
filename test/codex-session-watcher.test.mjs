import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { MAX_CODEX_FILES, listSpecificCodexFiles } from '../src/codex-sessions.mjs';
import { createCodexSessionWatcher } from '../src/codex-session-watcher.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));

function rolloutFile(dir, id, idx) {
  const sub = join(dir, '2026', '12', '25');
  mkdirSync(sub, { recursive: true });
  const file = join(sub, `rollout-${String(idx).padStart(3, '0')}-${id}.jsonl`);
  writeFileSync(file, [
    JSON.stringify({ timestamp: '2026-12-25T09:00:00.000Z', type: 'session_meta', payload: { id, session_id: id, cwd: '/tmp/demo', originator: 'codex_cli_rs' } }),
    JSON.stringify({ timestamp: '2026-12-25T09:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `任务 ${idx}` }] } }),
  ].join('\n') + '\n');
  return file;
}

test('Codex 上限提升至 500：40 个文件全部同步，paths 参数仅定向同步指定文件', t => {
  assert.ok(MAX_CODEX_FILES >= 500);
  const root = mkdtempSync(join(tmpdir(), 'codex-500-'));
  const dir = join(root, 'sessions');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const mw = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: dir, codexHome: join(root, 'codex') } });
  t.after(() => { try { mw.close(); } catch {} });

  const files = [];
  for (let i = 0; i < 40; i++) files.push(rolloutFile(dir, `s-${i}`, i));
  mw.setAgentSync({ enabled: true });
  const first = mw.syncAgentSessions();
  assert.equal(first.sync.totalFiles, 40);
  assert.equal(first.totalSessions, 40);

  // 同时改 2 个文件，只传其中 1 个路径同步
  appendFileSync(files[0], JSON.stringify({ timestamp: '2026-12-25T09:10:00.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '文件0新消息' }] } }) + '\n');
  appendFileSync(files[1], JSON.stringify({ timestamp: '2026-12-25T09:10:01.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '文件1新消息' }] } }) + '\n');
  const one = mw.syncAgentSessions({ paths: [files[0]] });
  assert.equal(one.sync.handledFiles, 1);
  assert.equal(one.sync.synced, 1);
  assert.deepEqual(one.sync.syncedIds, ['codex:s-0']);

  const id0 = one.sync.syncedIds[0];
  const id1 = 'codex:s-1';
  assert.ok(mw.agentSession({ id: id0 }).messages.some(m => m.body === '文件0新消息'));
  assert.equal(mw.agentSession({ id: id1 }).messages.some(m => m.body === '文件1新消息'), false);

  assert.equal(listSpecificCodexFiles(dir, [files[1], join(dir, '..', 'outside.jsonl'), files[1]]).length, 1);
});

test('Codex 文件监听器：过滤非 jsonl、防抖合并批量同步、停用时不触发', async t => {
  const root = mkdtempSync(join(tmpdir(), 'watcher-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const fakeFs = new EventEmitter();
  fakeFs.close = () => { fakeFs.closed = true; };
  let emitWatch = () => {};
  let enabled = true;
  const calls = [];
  const syncedEvents = [];

  const w = createCodexSessionWatcher({
    isEnabled: () => enabled,
    watchImpl: (dir, opts, cb) => { emitWatch = cb; return fakeFs; },
    debounceMs: 40,
    syncPaths: async paths => { calls.push(paths); return { synced: paths.length, syncedIds: paths.map(p => 'id:' + p) }; },
    onSynced: info => syncedEvents.push(info),
  });

  assert.equal(w.start(root), true);
  emitWatch('rename', 'notes.txt');
  emitWatch('change', 'rollout-a.jsonl');
  emitWatch('change', join('2026', '12', 'rollout-b.jsonl'));
  await sleep(140);
  assert.equal(calls.length, 1, '防抖窗口内多个文件变更合并为一次批量同步');
  assert.equal(calls[0].length, 2);
  assert.equal(syncedEvents.length, 1);

  enabled = false;
  emitWatch('change', 'rollout-c.jsonl');
  await sleep(100);
  assert.equal(calls.length, 1, '同步关闭时忽略文件事件');

  enabled = true;
  w.stop();
  assert.equal(fakeFs.closed, true);
  emitWatch('change', 'rollout-d.jsonl');
  await sleep(80);
  assert.equal(calls.length, 1);
});
