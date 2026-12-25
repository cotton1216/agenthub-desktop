import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { createBridge } from '../src/bridge.mjs';
import { runCliTurn, bridgePrompt } from '../src/cli-adapters.mjs';

const FAKE_CLI = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
if (process.env.FAKE_CLI_LOG) fs.appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ args, cwd: process.cwd(), input }) + '\\n');
const codex = args.includes('exec') && args.includes('resume');
if (codex) {
  if (input.includes('失败用例') && process.env.FAKE_CLI_FAIL_ONCE && fs.existsSync(process.env.FAKE_CLI_FAIL_ONCE)) {
    fs.unlinkSync(process.env.FAKE_CLI_FAIL_ONCE);
    process.stderr.write('fake failure');
    process.exit(7);
  }
  const out = args[args.indexOf('-o') + 1];
  fs.writeFileSync(out, 'Codex 回复：已核对 ' + (input.includes('失败用例') ? '失败重试用例' : '新消息'));
} else {
  process.stdout.write('豆包回复：已收到点对点消息');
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
  assert.equal(calls.length, 2);
  const codexCall = calls.find(call => call.args.includes('exec'));
  const rest = [...codexCall.args];
  rest.splice(rest.indexOf('-o'), 2);
  assert.deepEqual(rest, ['exec', 'resume', '--all', 'codex-thread-1', '-']);
  assert.equal(codexCall.cwd, workdir);
  assert.match(codexCall.input, /上下文：项目集会话/);
  assert.match(codexCall.input, /消息正文：\n请核对本轮虚构记录/);
  const doubaoCall = calls.find(call => call.args.includes('--output-format'));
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
  assert.match(failed.lastError, /Codex CLI 执行失败/);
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

test('CLI 适配器输出解析、空输出与可读错误', async t => {
  const { home, workdir, env, cleanup } = setup(t);
  t.after(cleanup);
  const echo = join(home, 'echo-cli.cjs');
  writeFileSync(echo, `#!/usr/bin/env node\nconst fs=require('node:fs');const args=process.argv.slice(2);fs.readFileSync(0,'utf8');const out=args[args.indexOf('-o')+1];fs.writeFileSync(out,'  最终文本  ');\n`, { mode: 0o755 });
  chmodSync(echo, 0o755);
  assert.equal(await runCliTurn({ adapter: 'codex', bin: echo, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 2000 }), '最终文本');
  const empty = join(home, 'empty-cli.cjs');
  writeFileSync(empty, `#!/usr/bin/env node\nconst fs=require('node:fs');fs.readFileSync(0,'utf8');\n`, { mode: 0o755 });
  chmodSync(empty, 0o755);
  assert.equal(await runCliTurn({ adapter: 'doubao', bin: empty, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 2000 }), '');
  const broken = join(home, 'broken-cli.cjs');
  writeFileSync(broken, `#!/usr/bin/env node\nconst fs=require('node:fs');fs.readFileSync(0,'utf8');process.exit(7);\n`, { mode: 0o755 });
  chmodSync(broken, 0o755);
  await assert.rejects(() => runCliTurn({ adapter: 'doubao', bin: broken, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 2000 }), /退出码 7/);
  const slow = join(home, 'slow-cli.cjs');
  writeFileSync(slow, `#!/usr/bin/env node\nconst fs=require('node:fs');fs.readFileSync(0,'utf8');setTimeout(()=>{},5000);\n`, { mode: 0o755 });
  chmodSync(slow, 0o755);
  const controller = new AbortController();
  const started = Date.now();
  const pending = runCliTurn({ adapter: 'doubao', bin: slow, cliSession: 's', workdir, prompt: 'p', env, timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort('测试中止'), 80);
  await assert.rejects(() => pending, /测试中止/);
  assert(Date.now() - started < 2500, '中止后应尽快结束子进程');
  const prompt = bridgePrompt({ thread_id: 't', thread_title: '项目集讨论', sender_label: '我（本机操作者）', body: '请回复', recipient: 's' });
  assert.match(prompt, /项目集会话「项目集讨论」/);
  assert.match(prompt, /最终答复会自动写回 AgentHub/);
});
