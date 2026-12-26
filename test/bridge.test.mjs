import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createBridge } from '../src/bridge.mjs';
import { runCliTurn, bridgePrompt } from '../src/cli-adapters.mjs';
import { listCodexCliSessions, listDoubaoCliSessions } from '../src/cli-sessions.mjs';

const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const log = entry => { if (process.env.FAKE_CLI_LOG) fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify(entry) + '\\n'); };
if (args.includes('app-server')) {
  let createdCount = 0;
  let turnCount = 0;
  const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
  let buf = '';
  process.stdin.on('data', chunk => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\\n')) >= 0) {
      const line = buf.slice(0, idx); buf = buf.slice(idx + 1);
      if (!line.trim()) continue;
      const req = JSON.parse(line);
      if (req.method === 'initialize') { send({ id: req.id, result: { userAgent: 'fake' } }); continue; }
      if (!req.id) continue;
      const p = req.params || {};
      log({ appServer: true, args, method: req.method, params: p, cwd: process.cwd(), input: req.method === 'turn/start' ? (p.input?.[0]?.text || '') : '' });
      if (req.method === 'thread/start') {
        createdCount += 1;
        send({ id: req.id, result: { thread: { id: createdCount === 1 ? 'codex-created-session-9' : 'codex-created-session-9-' + createdCount, source: 'vscode' } } });
        continue;
      }
      if (req.method === 'thread/resume') {
        if (process.env.FAKE_CODEX_BUSY_ID && p.threadId === process.env.FAKE_CODEX_BUSY_ID) {
          send({ id: req.id, error: { code: -32600, message: 'thread ' + p.threadId + ' already has an active writer' } });
        } else send({ id: req.id, result: { thread: { id: p.threadId } } });
        continue;
      }
      if (req.method === 'thread/unsubscribe') {
        send({ id: req.id, result: { status: 'unsubscribed' } });
        continue;
      }
      if (req.method === 'turn/start') {
        turnCount += 1;
        const turnId = 'turn-' + turnCount;
        const text = p.input?.[0]?.text || '';
        const threadId = p.threadId;
        const reply = () => 'Codex 回复：已核对 ' + (text.includes('失败用例') ? '失败重试用例' : text.includes('自动新建标记') ? '自动新建消息' : '新消息');
        send({ id: req.id, result: { turn: { id: turnId } } });
        setImmediate(() => {
          const failOnce = process.env.FAKE_CLI_FAIL_ONCE;
          if (text.includes('失败用例') && failOnce && fs.existsSync(failOnce)) {
            fs.unlinkSync(failOnce);
            send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', error: { message: '模拟 Codex 模型失败' }, items: [] } } });
            return;
          }
          const body = reply();
          send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'item-' + turnId, type: 'agentMessage', text: body } } });
          send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', text: body }] } } });
        });
      } else {
        send({ id: req.id, result: {} });
      }
    }
  });
  process.stdin.resume();
  return;
}
if (args.includes('--list')) {
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: { type: 'session_list', count: 2, sessions: [
    { session_id: 'doubao-old-1', title: '豆包主会话旧对话', updated_at: '2026-12-25T10:00:00+08:00' },
    { session_id: 'doubao-old-2', title: '另一个历史会话', updated_at: '2026-12-24T10:00:00+08:00' },
  ] } }));
  process.exit(0);
}
const input = fs.readFileSync(0, 'utf8');
if (process.env.FAKE_CLI_LOG) fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ args, cwd: process.cwd(), input }) + '\\n');
if (args[0] === 'exec') {
  if (input.includes('失败用例') && process.env.FAKE_CLI_FAIL_ONCE && fs.existsSync(process.env.FAKE_CLI_FAIL_ONCE)) {
    fs.unlinkSync(process.env.FAKE_CLI_FAIL_ONCE);
    process.stderr.write('fake failure');
    process.exit(7);
  }
  const out = args[args.indexOf('-o') + 1];
  const body = 'Codex 回复：已核对 ' + (input.includes('失败用例') ? '失败重试用例' : input.includes('自动新建标记') ? '自动新建消息' : '新消息');
  fs.writeFileSync(out, body);
  if (!args.includes('resume')) {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'codex-created-session-9' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: body } }) + '\\n');
  }
} else {
  if (input.includes('失败用例') && process.env.FAKE_DOUBAO_FAIL) {
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: 'x', errors: ['模拟豆包失败'] }));
    process.exit(0);
  }
  const resumeIdx = args.indexOf('--resume');
  const sessionId = resumeIdx >= 0 ? args[resumeIdx + 1] : 'doubao-created-session-7';
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: { type: 'text', content: '豆包回复：已收到点对点消息' } }));
}
`;


function setup(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hub-bridge-')));
  const workdir = join(home, 'work');
  mkdirSync(workdir, { recursive: true });
  const fakeCli = join(home, 'fake-cli.cjs');
  writeFileSync(fakeCli, FAKE_CLI, { mode: 0o755 });
  chmodSync(fakeCli, 0o755);
  const logPath = join(home, 'cli.log');
  const env = {
    ...process.env,
    AGENTHUB_CODEX_CLI: fakeCli,
    AGENTHUB_DOUBAO_CLI: fakeCli,
    FAKE_CLI_LOG: logPath,
    FAKE_CLI_FAIL_ONCE: join(home, 'fail-once'),
  };
  const db = openMw(join(home, 'test.sqlite'));
  const cleanup = () => { db.close(); rmSync(home, { recursive: true, force: true }); };
  const { id } = db.create({ name: 'CLI 桥接项目集', root: workdir });
  const dispatcher = db.dispatcher({ id, name: '项目总调度', agent: 'Codex' }).sessions.find(s => s.kind === 'dispatcher');
  const master = db.manager({ id, name: '豆包管理', agent: '豆包' }).sessions.find(s => s.kind === 'master');
  return { home, workdir, fakeCli, logPath, env, db, id, dispatcher, master, cleanup };
}

async function waitFor(check, label, timeout = 5000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw Error('等待超时：' + label);
}

test('CLI 绑定校验、快照与解除绑定', t => {
  const { db, id, dispatcher, master, workdir, cleanup } = setup(t);
  t.after(cleanup);
  assert.throws(() => db.bindCli({ id, session: dispatcher.id, adapter: 'other', cliSession: 'x', workdir }), /CLI 类型/);
  assert.throws(() => db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: '  ', workdir }), /CLI 会话/);
  assert.throws(() => db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'thread-1', workdir: 'relative' }), /工作目录/);
  assert.throws(() => db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'thread-1', workdir: join(workdir, 'missing') }), /工作目录/);
  assert.throws(() => db.bindCli({ id, session: '00000000-0000-0000-0000-000000000000', adapter: 'codex', cliSession: 'thread-1', workdir }), /不存在或不在当前项目集/);

  const snapshot = db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'codex-thread-1', workdir });
  assert.deepEqual(snapshot.cliBindings.map(b => [b.session, b.adapter, b.cliSession, b.workdir]), [
    [dispatcher.id, 'codex', 'codex-thread-1', workdir],
  ]);
  assert.equal(db.cliBinding({ session: dispatcher.id }).cliSession, 'codex-thread-1');
  const updated = db.bindCli({ id, session: dispatcher.id, adapter: 'doubao', cliSession: 'doubao-session-1', workdir });
  assert.equal(updated.cliBindings[0].adapter, 'doubao');
  assert.equal(updated.cliBindings[0].cliSession, 'doubao-session-1');
  db.bindCli({ id, session: master.id, adapter: 'doubao', cliSession: 'doubao-master', workdir });
  assert.equal(db.cliBindings().length, 2);
  assert.equal(db.cliBindings(id).length, 2);
  assert.equal(db.unbindCli({ id, session: master.id }).cliBindings.length, 1);
  assert.equal(db.cliBinding({ session: master.id }), null);
});

test('桥接只处理启动后的新消息，按会话并发调用 CLI 并幂等回写线程与点对点消息', async t => {
  const { db, id, dispatcher, master, workdir, logPath, env, cleanup } = setup(t);
  const bridge = createBridge({ mw: db, env, pollMs: 20, timeoutMs: 5000 });
  assert.throws(() => bridge.start(), /先为至少一个会话绑定 CLI/);
  db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'codex-thread-1', workdir });
  db.bindCli({ id, session: master.id, adapter: 'doubao', cliSession: 'doubao-session-1', workdir });
  const project = db.openThread({ id, kind: 'project' });
  db.threadSend({ id, thread: project.id, request: 'before-start', body: '启动前的历史消息', mentions: [dispatcher.id, master.id] });
  t.after(async () => { await bridge.stop(); cleanup(); });
  assert.equal(bridge.start().running, true);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(existsSync(logPath), false, '启动前的历史消息不应自动补跑');

  db.threadSend({ id, thread: project.id, request: 'after-start', body: '请核对本轮虚构记录', mentions: [dispatcher.id, master.id] });
  bridge.wake();
  await waitFor(() => {
    const posts = db.threadRead({ id, thread: project.id }).posts;
    return posts.some(p => p.sender === dispatcher.id) && posts.some(p => p.sender === master.id);
  }, '线程回写两条 CLI 回复');
  const posts = db.threadRead({ id, thread: project.id }).posts;
  const original = posts.find(p => p.id === 'after-start');
  assert.equal(original.mentions.length, 2);
  assert(original.mentions.every(m => m.delivered), 'CLI 回写后确认收件');
  assert.match(posts.find(p => p.sender === dispatcher.id).body, /Codex 回复：已核对 新消息/);
  assert.match(posts.find(p => p.sender === master.id).body, /豆包回复：已收到点对点消息/);
  assert.equal(posts.some(p => p.body === '启动前的历史消息' && p.sender !== null), false, '历史消息没有产生回复');

  const calls = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const codexResume = calls.find(c => c.appServer && c.method === 'thread/resume');
  assert(codexResume, 'Codex 默认通过 app-server thread/resume 续接');
  assert.equal(codexResume.params.threadId, 'codex-thread-1');
  assert.equal(codexResume.cwd, workdir);
  const codexTurn = calls.find(c => c.appServer && c.method === 'turn/start');
  assert(codexTurn, '存在 app-server turn/start 调用');
  assert.match(codexTurn.input, /上下文：项目集会话/);
  assert.match(codexTurn.input, /消息正文：\n请核对本轮虚构记录/);
  assert(calls.some(c => c.appServer && c.method === 'thread/unsubscribe' && c.params.threadId === 'codex-thread-1'), '轮次结束后 unsubscribe 释放写锁');
  const doubaoCall = calls.find(call => !call.appServer && call.args.includes('--output-format'));
  assert.deepEqual(doubaoCall.args.slice(0, 8), ['-C', workdir, '--resume', 'doubao-session-1', '--permission-mode', 'ask_risky', '-p', '-']);
  assert.match(doubaoCall.input, /请核对本轮虚构记录/);

  db.message({ id, sender: null, recipient: master.id, body: '点对点请回复' });
  bridge.wake();
  await waitFor(() => db.messages({ id, a: null, b: master.id }).some(m => m.sender === master.id && m.recipient === null), '点对点消息回写');
  const direct = db.messages({ id, a: null, b: master.id });
  assert.equal(direct.filter(m => m.sender === master.id).length, 1);
  assert.match(direct.find(m => m.sender === master.id).body, /豆包回复/);

  writeFileSync(env.FAKE_CLI_FAIL_ONCE, '1');
  db.threadSend({ id, thread: project.id, request: 'fail-then-retry', body: '失败用例：请回复', mentions: [dispatcher.id] });
  bridge.wake();
  await waitFor(() => db.bridgeStatus(id).some(row => row.session === dispatcher.id && row.failed === 1), '失败回执');
  const failed = db.bridgeStatus(id).find(row => row.session === dispatcher.id);
  assert.match(failed.lastError, /模拟 Codex 模型失败/);
  const failedPost = db.threadRead({ id, thread: project.id }).posts.find(p => p.id === 'fail-then-retry');
  assert.equal(failedPost.mentions[0].delivered, null, '失败不标记已收到');
  assert.equal(db.threadRead({ id, thread: project.id }).posts.some(p => p.sender === dispatcher.id && p.body.includes('失败重试用例')), false);

  db.bridgeRetry({ id, session: dispatcher.id });
  bridge.wake();
  await waitFor(() => db.threadRead({ id, thread: project.id }).posts.some(p => p.sender === dispatcher.id && p.body.includes('失败重试用例')), '重试后回复');
  await waitFor(() => db.bridgeStatus(id).every(row => row.failed === 0), '重试完成');
  assert(db.threadRead({ id, thread: project.id }).posts.find(p => p.id === 'fail-then-retry').mentions[0].delivered, '重试成功后确认收件');

  await bridge.stop();
  assert.equal(bridge.status().running, false);
});

test('CLI 适配器输出解析、自动新建会话 ID 提取、空输出与可读错误', async t => {
  const { home, workdir, env, cleanup } = setup(t);
  t.after(cleanup);
  const echo = join(home, 'echo-cli.cjs');
  writeFileSync(echo, `#!/usr/bin/env node\nconst fs=require('node:fs');const args=process.argv.slice(2);fs.readFileSync(0,'utf8');const out=args[args.indexOf('-o')+1];fs.writeFileSync(out,'  最终文本  ');\n`, { mode: 0o755 });
  chmodSync(echo, 0o755);
  const codexRes = await runCliTurn({ adapter: 'codex', bin: echo, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 2000 });
  assert.deepEqual(codexRes, { text: '最终文本', cliSession: 's' });
  const empty = join(home, 'empty-cli.cjs');
  writeFileSync(empty, `#!/usr/bin/env node\nconst fs=require('node:fs');fs.readFileSync(0,'utf8');\n`, { mode: 0o755 });
  chmodSync(empty, 0o755);
  const emptyRes = await runCliTurn({ adapter: 'codex', bin: empty, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 2000 });
  assert.equal(emptyRes.text, '');
  const broken = join(home, 'broken-cli.cjs');
  writeFileSync(broken, `#!/usr/bin/env node\nconst fs=require('node:fs');fs.readFileSync(0,'utf8');process.stderr.write('真实原因：令牌已过期\\n');process.exit(7);\n`, { mode: 0o755 });
  chmodSync(broken, 0o755);
  await assert.rejects(() => runCliTurn({ adapter: 'doubao', bin: broken, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 2000 }), /退出码 7.*令牌已过期/);
  const slow = join(home, 'slow-cli.cjs');
  writeFileSync(slow, `#!/usr/bin/env node\nconst fs=require('node:fs');fs.readFileSync(0,'utf8');setTimeout(()=>{},5000);\n`, { mode: 0o755 });
  chmodSync(slow, 0o755);
  const controller = new AbortController();
  const started = Date.now();
  const pending = runCliTurn({ adapter: 'doubao', bin: slow, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort('测试中止'), 80);
  await assert.rejects(() => pending, /测试中止/);
  assert(Date.now() - started < 2500, '中止后应尽快结束子进程');

  const fake = join(home, 'fake-cli.cjs');
  const autoCodex = await runCliTurn({ adapter: 'codex', bin: fake, cliSession: 'auto', workdir, prompt: 'p', env, timeoutMs: 3000 });
  assert.equal(autoCodex.cliSession, 'codex-created-session-9');
  assert.equal(autoCodex.text, 'Codex 回复：已核对 新消息');
  const autoDoubao = await runCliTurn({ adapter: 'doubao', bin: fake, cliSession: 'auto', workdir, prompt: 'p', env, timeoutMs: 3000 });
  assert.equal(autoDoubao.cliSession, 'doubao-created-session-7');
  assert.match(autoDoubao.text, /豆包回复/);
  await assert.rejects(() => runCliTurn({ adapter: 'doubao', bin: fake, cliSession: 's', workdir, prompt: '失败用例', env: { ...env, FAKE_DOUBAO_FAIL: '1' }, timeoutMs: 3000 }), /模拟豆包失败/);

  const prompt = bridgePrompt({ thread_id: 't', thread_title: '项目集讨论', sender_label: '我（本机操作者）', body: '请回复', recipient: 's' });
  assert.match(prompt, /项目集会话「项目集讨论」/);
  assert.match(prompt, /最终答复会自动写回 AgentHub/);
});


test('默认绑定全部会话：优先复用本机已有旧会话 ID，不足时自动新建并持久化真实 ID', async t => {
  const { home, workdir, env, logPath, db, id, dispatcher, master, cleanup } = setup(t);
  const worker = db.worker({ id, name: '编码执行', agent: 'Codex' }).sessions.at(-1);
  const codexDir = join(home, 'codex-sessions', '2026', '12', '25');
  mkdirSync(codexDir, { recursive: true });
  const mkRollout = (name, idValue, userText) => {
    const file = join(codexDir, name);
    writeFileSync(file, [
      JSON.stringify({ timestamp: '2026-12-25T11:00:00Z', type: 'session_meta', payload: { id: idValue, cwd: workdir } }),
      JSON.stringify({ timestamp: '2026-12-25T11:01:00Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: userText }] } }),
    ].join('\n') + '\n');
    return file;
  };
  mkRollout('a.jsonl', 'codex-old-001', '项目总调度 旧会话');
  mkRollout('b.jsonl', 'codex-old-002', '编码执行 旧会话');
  const codexList = listCodexCliSessions({ ...env, AGENTHUB_CODEX_SESSIONS: join(home, 'codex-sessions'), CODEX_HOME: join(home, 'no-codex-home') });
  assert.equal(codexList.length, 2);
  assert(codexList.some(item => item.cliSession === 'codex-old-001' && item.workdir === workdir));
  const doubaoList = await listDoubaoCliSessions({ env });
  assert.equal(doubaoList.length, 2);
  assert.equal(doubaoList[0].cliSession, 'doubao-old-1');

  const candidates = [...codexList, ...doubaoList];
  db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'codex-manual-keep', workdir });
  // 已绑定会话默认保留，补齐其余全部会话
  const afterFill = db.bindAllCli({ id, adapter: 'auto', workdir, mode: 'fill', candidates });
  const bindings = new Map(afterFill.cliBindings.map(b => [b.session, b]));
  assert.equal(afterFill.cliBindings.length, 3);
  assert.equal(bindings.get(dispatcher.id).cliSession, 'codex-manual-keep');
  assert.equal(bindings.get(master.id).adapter, 'doubao');
  assert(bindings.get(master.id).cliSession.startsWith('doubao-old-'));
  assert.equal(bindings.get(worker.id).adapter, 'codex');
  assert.equal(bindings.get(worker.id).cliSession, 'codex-old-002', '按标题中的会话名称优先匹配');

  // 新增两个会话：剩余一个旧会话先分配给其中一个，另一个落到 auto，首次消息后新建并持久化真实 ID
  const worker2 = db.worker({ id, name: '第二个执行', agent: 'Codex' }).sessions.at(-1);
  const worker3 = db.worker({ id, name: '第三个执行', agent: 'Codex' }).sessions.at(-1);
  db.bindAllCli({ id, adapter: 'auto', workdir, mode: 'fill', candidates });
  const pair = [db.cliBinding({ session: worker2.id }).cliSession, db.cliBinding({ session: worker3.id }).cliSession];
  assert(pair.includes('codex-old-001') && pair.includes('auto'), '一个分配剩余旧会话，另一个自动新建');
  const autoWorker = pair[0] === 'auto' ? worker2 : worker3;

  const bridge = createBridge({ mw: db, env, pollMs: 20, timeoutMs: 5000 });
  t.after(async () => { await bridge.stop(); cleanup(); });
  bridge.start();
  db.message({ id, sender: null, recipient: autoWorker.id, body: '自动新建标记：你好' });
  bridge.wake();
  await waitFor(() => db.cliBinding({ session: autoWorker.id }).cliSession === 'codex-created-session-9', '自动会话持久化真实 ID');
  await waitFor(() => db.messages({ id, a: null, b: autoWorker.id }).some(m => m.sender === autoWorker.id), '自动会话回复回写');
  assert.match(db.messages({ id, a: null, b: autoWorker.id }).find(m => m.sender === autoWorker.id).body, /自动新建消息/);

  // 第二次消息直接 resume 已持久化的真实会话 ID
  db.message({ id, sender: null, recipient: autoWorker.id, body: '第二条自动消息' });
  bridge.wake();
  await waitFor(() => db.messages({ id, a: null, b: autoWorker.id }).filter(m => m.sender === autoWorker.id).length === 2, '第二次回复');
  const calls = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(c => c.appServer && c.method === 'thread/resume');
  assert(calls.some(c => c.params.threadId === 'codex-created-session-9'), '第二次调用通过 thread/resume 续接新建的真实会话 ID');
  const names = readFileSync(logPath, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(c => c.appServer && c.method === 'thread/name/set');
  assert(names.some(c => c.params.name.startsWith('AH · ')), '新建线程设置了 AH 前缀标题');
  assert(doubaoList[0].cliSession.startsWith('doubao-old-'));
});

test('写锁冲突时不解绑直接改绑 auto 保留失败回执并重发原消息到新线程', async t => {
  const { id, db, dispatcher, workdir, env, logPath, cleanup } = setup(t);
  db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'codex-busy-lock', workdir });
  env.FAKE_CODEX_BUSY_ID = 'codex-busy-lock';
  env.AGENTHUB_CODEX_LOCK_STRATEGY = 'error';
  const bridge = createBridge({ mw: db, env, pollMs: 20, timeoutMs: 8000 });
  t.after(async () => { await bridge.stop(); cleanup(); });
  bridge.start();
  db.message({ id, sender: null, recipient: dispatcher.id, body: '写锁冲突原消息-一键改绑验证' });
  bridge.wake();
  await waitFor(() => db.bridgeStatus(id).find(r => r.session === dispatcher.id)?.failed === 1, '写锁冲突失败回执', 12000);
  assert.match(db.bridgeStatus(id).find(r => r.session === dispatcher.id).lastError, /仅切走标签页不会释放写锁/);

  // 直接覆盖绑定为 auto（非 unbindCli）：失败回执保留，次数不丢
  db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'auto', workdir });
  assert.equal(db.bridgeStatus(id).find(r => r.session === dispatcher.id)?.failed, 1, '覆盖绑定不会删除失败回执');
  db.bridgeRetry({ id, session: dispatcher.id });
  bridge.wake();
  await waitFor(() => db.messages({ id, a: null, b: dispatcher.id }).some(m => m.sender === dispatcher.id), '改绑 auto 后新线程回复回写', 10000);
  await waitFor(() => {
    const row = db.bridgeStatus(id).find(r => r.session === dispatcher.id);
    return !row || (!row.failed && !row.running && !row.queued);
  }, '改绑后失败回执清零', 5000);

  const snap = db.cliBindings(id).find(b => b.session === dispatcher.id);
  assert(snap.cliSession.startsWith('codex-created-session-'), 'auto 新建真实会话 ID 已回填绑定');
  const calls = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  assert(calls.every(c => !(c.method === 'turn/start' && c.params.threadId === 'codex-busy-lock')), '不再向被占用旧线程发起模型轮次');
  assert(calls.some(c => c.method === 'turn/start' && c.params.threadId === snap.cliSession && c.params.input?.[0]?.text?.includes('写锁冲突原消息-一键改绑验证')), '原失败消息正文被重发到新 auto 线程');
});

test('默认绑定 Codex 优先新建独立线程，写锁冲突给出明确提示且释放订阅', async t => {
  const { id, db, dispatcher, master, workdir, env, logPath, cleanup } = setup(t);
  const worker = db.worker({ id, name: '执行', agent: 'Codex' }).sessions.at(-1);
  const candidates = [
    { adapter: 'codex', cliSession: 'codex-old-x', title: '执行', workdir, updatedAt: 999 },
    { adapter: 'doubao', cliSession: 'doubao-old-x', title: '豆包', workdir, updatedAt: 999 },
  ];
  db.bindCli({ id, session: dispatcher.id, adapter: 'codex', cliSession: 'codex-busy-thread', workdir });
  const preferNew = db.bindAllCli({ id, adapter: 'auto', mode: 'fill', workdir, candidates, preferNewCodex: true });
  const map = new Map(preferNew.cliBindings.map(b => [b.session, b]));
  assert.equal(map.get(dispatcher.id).cliSession, 'codex-busy-thread', '已绑定会话保持不动');
  assert.equal(map.get(worker.id).cliSession, 'auto', 'Codex 未绑定会话在 preferNewCodex 下直接 auto');
  assert.equal(map.get(master.id).adapter, 'doubao');

  env.FAKE_CODEX_BUSY_ID = 'codex-busy-thread';
  env.AGENTHUB_CODEX_LOCK_STRATEGY = 'error';
  const bridge = createBridge({ mw: db, env, pollMs: 20, timeoutMs: 8000 });
  t.after(async () => { await bridge.stop(); cleanup(); });
  bridge.start();
  db.message({ id, sender: null, recipient: dispatcher.id, body: '给被占用会话发消息' });
  bridge.wake();
  await waitFor(() => db.bridgeStatus(id).find(r => r.session === dispatcher.id)?.failed === 1, '写锁冲突失败回执', 10000);
  const row = db.bridgeStatus(id).find(r => r.session === dispatcher.id);
  assert.match(row.lastError, /占用写锁/);
  assert.match(row.lastError, /重试/);
  const calls = existsSync(logPath) ? readFileSync(logPath, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  assert(calls.every(c => !(c.method === 'turn/start' && c.params.threadId === 'codex-busy-thread')), '写锁冲突时不会进入模型轮次');

  db.bindCli({ id, session: worker.id, adapter: 'codex', cliSession: 'codex-free-thread', workdir });
  await bridge.stop();
  bridge.start();
  db.message({ id, sender: null, recipient: worker.id, body: '给空闲会话发消息' });
  bridge.wake();
  await waitFor(() => db.messages({ id, a: null, b: worker.id }).some(m => m.sender === worker.id), '空闲会话正常回复', 8000);
  assert(db.bridgeStatus(id).find(r => r.session === dispatcher.id)?.failed === 1, '失败回执保留等待手动重试，不自动重跑');
});
