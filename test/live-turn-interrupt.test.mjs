import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createAgentSessionChat } from '../src/agent-session-chat.mjs';
import { runCliTurn } from '../src/cli-adapters.mjs';
import { createTurnStreamState, ingestTurnLine, liveProgressMarkdown, streamStateSnapshot } from '../src/cli-stream-events.mjs';
import { Fault } from '../src/store.mjs';

function line(ts, payload, type = 'response_item') {
  return JSON.stringify({ timestamp: ts, type, payload });
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hub-live-turn-'));
  const codexDir = join(root, 'codex', 'sessions', '2026', '12', '25');
  const workdir = join(root, 'project');
  mkdirSync(codexDir, { recursive: true });
  mkdirSync(workdir, { recursive: true });
  writeFileSync(join(codexDir, 'rollout-live-1.jsonl'), [
    line('2026-12-25T10:00:00.000Z', { id: 'live-codex-1', session_id: 'live-codex-1', cwd: workdir, originator: 'codex_cli_rs' }, 'session_meta'),
    line('2026-12-25T10:00:01.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '原问题' }] }),
    line('2026-12-25T10:00:02.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '原回答' }] }),
  ].join('\n') + '\n');
  const mw = openMw(join(root, 'mw.sqlite'), { agentSessions: { codexSessionsDir: join(root, 'codex', 'sessions'), codexHome: join(root, 'codex') } });
  mw.setAgentSync({ enabled: true });
  mw.syncAgentSessions();
  t.after(() => { try { mw.close(); } catch {} rmSync(root, { recursive: true, force: true }); });
  return { root, workdir, mw };
}

test('流式事件解析：Codex 工具步骤与豆包 text_delta/tool_use 实时归一化', () => {
  const cx = createTurnStreamState();
  ingestTurnLine(cx, 'codex', JSON.stringify({ type: 'thread.started', thread_id: 'th-1' }));
  ingestTurnLine(cx, 'codex', JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'npm test', status: 'in_progress' } }));
  ingestTurnLine(cx, 'codex', JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'npm test', status: 'completed', aggregated_output: 'all green' } }));
  ingestTurnLine(cx, 'codex', JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '测试已全部通过' } }));
  assert.equal(cx.sessionId, 'th-1');
  assert.match(liveProgressMarkdown(cx), /npm test/);
  assert.match(liveProgressMarkdown(cx), /测试已全部通过/);
  assert.equal(streamStateSnapshot(cx).steps[0].status, 'done');

  const db = createTurnStreamState();
  ingestTurnLine(db, 'doubao', JSON.stringify({ type: 'system', subtype: 'init', session_id: 'db-100' }));
  ingestTurnLine(db, 'doubao', JSON.stringify({ type: 'assistant', message: { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hi', description: 'Run echo' } }] } }));
  ingestTurnLine(db, 'doubao', JSON.stringify({ type: 'user', message: { id: 'u1', role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: [{ type: 'text', text: 'hi\n' }] }] } }));
  ingestTurnLine(db, 'doubao', JSON.stringify({ type: 'stream_event', message_id: 'm2', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '执行' } } }));
  ingestTurnLine(db, 'doubao', JSON.stringify({ type: 'stream_event', message_id: 'm2', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '完成' } } }));
  ingestTurnLine(db, 'doubao', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'db-100', result: { type: 'text', content: '执行完成' } }));
  assert.equal(db.sessionId, 'db-100');
  assert.equal(streamStateSnapshot(db).currentText, '执行完成');
  assert.equal(db.resultText, '执行完成');
  const toolStep = db.steps.find(s => s.kind === 'tool');
  assert.equal(toolStep.status, 'done');
  assert.match(toolStep.detail, /hi/);
});

test('Hub 会话流式过程实时落库与手动打断保留部分输出', async t => {
  const { workdir, mw } = setup(t);
  const session = mw.agentSessions().sessions.find(s => s.agent_type === 'codex');
  let startedResolve;
  const started = new Promise(r => { startedResolve = r; });
  let sawLiveBody = '';
  const changes = [];

  const chat = createAgentSessionChat({
    mw,
    resolve: () => '/fake/codex',
    liveIntervalMs: 60,
    onChanged: info => changes.push(info),
    runTurn: async ({ onEvent, signal }) => {
      onEvent(JSON.stringify({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'npm run long-task', status: 'in_progress' } }));
      onEvent(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: '阶段性结论：模块 A 已检查完毕' } }));
      startedResolve();
      await new Promise(resolve => {
        const done = () => { clearTimeout(ticker); resolve(); };
        const ticker = setInterval(() => {
          if (signal?.aborted) done();
        }, 20);
        ticker;
        signal?.addEventListener('abort', () => {}, { once: true });
      });
      if (signal?.aborted) throw new Fault(499, String(signal.reason || '已被手动打断'));
      return { text: '不应到达', cliSession: session.external_id };
    },
  });

  const sending = chat.sendMessage({ id: session.id, body: '请帮我跑长任务', workdir });
  await started;
  await new Promise(r => setTimeout(r, 180));
  const midDetail = mw.agentSession({ id: session.id });
  const liveRow = midDetail.messages.find(m => m.kind === 'progress' && m.meta?.status === 'running');
  assert.ok(liveRow, '执行中应存在 progress 消息');
  sawLiveBody = liveRow.body;
  assert.match(sawLiveBody, /npm run long-task/);
  assert.match(sawLiveBody, /模块 A 已检查完毕/);
  assert.ok(chat.isBusy(session.id));

  const stopped = chat.interrupt({ id: session.id });
  assert.equal(stopped.interrupted, true);
  await assert.rejects(sending, /手动打断|已被用户在 Hub/);
  assert.equal(chat.isBusy(session.id), false);
  const after = mw.agentSession({ id: session.id });
  assert.equal(after.messages.some(m => m.kind === 'progress'), false);
  const last = after.messages.at(-1);
  assert.equal(last.meta.status, 'interrupted');
  assert.match(last.body, /模块 A 已检查完毕/);
  assert.match(last.body, /手动打断/);
  assert.ok(changes.some(c => c.reason === 'chat-start'));
});

test('真实子进程：空闲超时与 signal 打断能杀掉整个进程组', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hub-cli-spawn-'));
  try {
    const script = join(root, 'fake-stream-cli.mjs');
    writeFileSync(script, `
      process.stdin.resume();
      let n = 0;
      setInterval(() => {
        n += 1;
        process.stdout.write(JSON.stringify({ type: 'stream_event', message_id: 'm1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'chunk' + n + ' ' } } }) + '\\n');
      }, 30);
    `);
    chmodSync(script, 0o755);

    const wrapper = join(root, 'run-node.sh');
    writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`);
    chmodSync(wrapper, 0o755);

    // 打印一行后再无输出 → 触发空闲超时并终止进程组
    const silentScript = join(root, 'silent.mjs');
    writeFileSync(silentScript, `process.stdout.write('ready\\n'); setInterval(() => {}, 1000);\n`);
    const silentWrap = join(root, 'silent.sh');
    writeFileSync(silentWrap, `#!/bin/sh\nexec "${process.execPath}" "${silentScript}"\n`);
    chmodSync(silentWrap, 0o755);
    await assert.rejects(runCliTurn({
      adapter: 'doubao', bin: silentWrap, cliSession: 'sess-x', workdir: root, prompt: 'hi',
      timeoutMs: 10_000, idleTimeoutMs: 200, outputFormat: 'stream-json',
    }), /没有任何输出/);

    // 持续有输出 → 不触发空闲超时，由 signal 手动打断；先确认首条输出到达再 abort，避免高负载下固定延时抢跑。
    const ctrl2 = new AbortController();
    const seen2 = [];
    let abortTimer;
    const safetyTimer = setTimeout(() => ctrl2.abort('用户打断'), 5000);
    const turnPromise = runCliTurn({
      adapter: 'doubao', bin: wrapper, cliSession: 'sess-x', workdir: root, prompt: 'hi',
      timeoutMs: 10_000, idleTimeoutMs: 0, outputFormat: 'stream-json',
      signal: ctrl2.signal,
      onEvent: l => {
        seen2.push(l);
        if (seen2.length === 1) {
          clearTimeout(safetyTimer);
          abortTimer = setTimeout(() => ctrl2.abort('用户打断'), 50);
        }
      },
    });
    await assert.rejects(turnPromise, /用户打断/);
    clearTimeout(abortTimer);
    clearTimeout(safetyTimer);
    assert.ok(seen2.length >= 1, '打断前应已收到流式输出');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
