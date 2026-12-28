import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import electron from 'electron';

export async function createHarness() {
  const home = await mkdtemp(join(tmpdir(), 'agenthub-desktop-test-'));
  const codexHome = join(home, 'codex-home-fixture');
  const codexSessions = join(codexHome, 'sessions');
  await mkdir(join(codexHome, 'sqlite'), { recursive: true });
  await mkdir(join(codexSessions, '2026', '12', '25'), { recursive: true });
  const sessionPath = join(codexSessions, '2026', '12', '25', 'rollout-smoke-session.jsonl');
  const line = (timestamp, payload, type = 'response_item') => JSON.stringify({ timestamp, type, payload });
  await writeFile(sessionPath, [
    line('2026-12-25T10:00:00.000Z', { id: 'smoke-session-1', session_id: 'smoke-session-1', timestamp: '2026-12-25T10:00:00.000Z', cwd: '/tmp/fake-project', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' }, 'session_meta'),
    line('2026-12-25T10:00:01.000Z', { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '开发系统指令不应同步' }] }),
    line('2026-12-25T10:00:02.000Z', { type: 'message', role: 'user', content: [{ type: 'input_text', text: '冒烟样例：核对虚构记录。' }] }),
    line('2026-12-25T10:00:03.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '**已完成**核对，令牌 Bearer smoke-secret-token-1234567890 已隐藏。\n\n- 只读展示\n- 脱敏处理\n\n| 项 | 状态 |\n| --- | --- |\n| 正文 | 富文本 |\n\n[详情](https://example.test) 与 `code`。\n\n第一行\n第二行\n\n<script>raw-html</script>' }] }),
    line('2026-12-25T10:00:04.000Z', { type: 'reasoning', summary: [] }),
    line('2026-12-25T10:00:05.000Z', { type: 'custom_tool_call', name: 'shell', input: 'echo tool-secret' }),
    line('2026-12-25T10:00:06.000Z', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '补充结论：会话只读。' }] }),
  ].join('\n') + '\n');
  const stateDb = new DatabaseSync(join(codexHome, 'state_5.sqlite'));
  stateDb.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,is_pinned INTEGER)');
  stateDb.prepare('INSERT INTO threads VALUES (?,?,?,?)').run('smoke-session-1', sessionPath, 'Codex 列表标题样例', 1);
  stateDb.close();
  const fakeCli = join(home, 'fake-cli.cjs');
  const bridgeLog = join(home, 'bridge-cli.log');
  await writeFile(fakeCli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.includes('--list')) {
  if (process.env.AGENTHUB_FAKE_CLI_LOG) fs.appendFileSync(process.env.AGENTHUB_FAKE_CLI_LOG, JSON.stringify({ args, externalCall: 'list' }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: { type: 'session_list', count: 2, sessions: [
    { session_id: 'doubao-smoke-old-1', title: '豆包历史会话一', updated_at: '2026-12-25T10:00:00+08:00' },
    { session_id: 'doubao-smoke-old-2', title: '豆包历史会话二', updated_at: '2026-12-24T10:00:00+08:00' },
  ] } }));
  process.exit(0);
}
if (args.includes('--export')) {
  if (process.env.AGENTHUB_FAKE_CLI_LOG) fs.appendFileSync(process.env.AGENTHUB_FAKE_CLI_LOG, JSON.stringify({ args, externalCall: 'export' }) + '\\n');
  process.stdout.write(JSON.stringify([
    { query: '豆包历史提问：整理样例', response: '豆包历史回答：已完成样例整理' },
  ]));
  process.exit(0);
}
if (args.includes('app-server')) {
  let created = 0;
  let turnSeq = 0;
  const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
  let buf = '';
  process.stdin.on('data', chunk => {
    buf += chunk.toString('utf8');
    let i;
    while ((i = buf.indexOf('\\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const req = JSON.parse(line);
      if (req.method === 'initialize') { send({ id: req.id, result: { userAgent: 'smoke' } }); continue; }
      if (!req.id) continue;
      const p = req.params || {};
      if (process.env.AGENTHUB_FAKE_CLI_LOG) fs.appendFileSync(process.env.AGENTHUB_FAKE_CLI_LOG, JSON.stringify({ args, appServer: true, method: req.method, params: p }) + '\\n');
      if (req.method === 'thread/start') { created += 1; send({ id: req.id, result: { thread: { id: 'smoke-codex-created-' + Date.now() + '-' + created, source: 'vscode' } } }); continue; }
      if (req.method === 'thread/resume') {
        const bf = process.env.AGENTHUB_FAKE_CLI_BUSY_FILE;
        const busyId = bf && fs.existsSync(bf) ? String(fs.readFileSync(bf, 'utf8') || '').trim() : '';
        if (busyId && p.threadId === busyId) { send({ id: req.id, error: { code: -32600, message: 'thread ' + p.threadId + ' already has an active writer' } }); continue; }
        send({ id: req.id, result: { thread: { id: p.threadId } } }); continue;
      }
      if (req.method === 'turn/interrupt') {
        send({ id: req.id, result: {} });
        continue;
      }
      if (req.method === 'turn/start') {
        turnSeq += 1;
        const turnId = 'smoke-turn-' + turnSeq;
        const text = p.input?.[0]?.text || '';
        const threadId = p.threadId;
        send({ id: req.id, result: { turn: { id: turnId } } });
        if (text.includes('SMOKE_LONG_RUNNING')) {
          setImmediate(() => {
            send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'smoke-live-cmd', type: 'commandExecution', command: 'npm run long-smoke', status: 'completed', aggregatedOutput: 'SMOKE_LIVE_PARTIAL 已完成第一步检查' } } });
            send({ method: 'item/agentMessage/delta', params: { threadId, turnId, itemId: 'smoke-live-msg', delta: 'SMOKE_LIVE_PARTIAL ' } });
            send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'smoke-live-msg', type: 'agentMessage', text: 'SMOKE_LIVE_PARTIAL 阶段性结果已产生，正在继续执行后续步骤' } } });
          });
          continue;
        }
        setImmediate(() => {
          const marker = process.env.AGENTHUB_FAKE_CLI_FAIL_ONCE;
          if (text.includes('触发桥接失败') && marker && !fs.existsSync(marker)) {
            fs.writeFileSync(marker, '1');
            send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'failed', error: { message: 'smoke bridge failure（退出码 7）' }, items: [] } } });
            return;
          }
          const body = text.includes('请协助核对登录方案') ? '目标已完成登录方案核对：建议增加双因素校验' : text.trim() === 'Codex直接对话测试' ? 'Codex会话内回复：已收到直接消息' : (text.includes('写锁冲突测试消息') ? '写锁冲突回复自新线程' + threadId + '：' : '') + 'Codex 桥接回复：已收到' + (text.includes('触发桥接失败') ? '重试消息' : text.includes('自动新建独立会话验证') ? '自动新建会话消息' : '消息');
          if (text.trim() === 'Codex直接对话测试') {
            send({ method: 'item/completed', params: { threadId, turnId, item: { id: 'smoke-chat-cmd', type: 'commandExecution', command: 'ls docs', status: 'completed', aggregatedOutput: 'README.md' } } });
          }
          send({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', text: body } } });
          send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [{ type: 'agentMessage', text: body }] } } });
        });
        continue;
      }
      send({ id: req.id, result: {} });
    }
  });
  process.stdin.resume();
  return;
}
if (args[0] === 'acp') {
  const logAcp = obj => {
    if (process.env.AGENTHUB_FAKE_CLI_LOG) fs.appendFileSync(process.env.AGENTHUB_FAKE_CLI_LOG, JSON.stringify({ args, acp: true, ...obj }) + '\\n');
  };
  logAcp({ method: '__acp_process_start' });
  let buf = '';
  let permSeq = 500;
  let msgSeq = 0;
  const perms = new Map();
  const openPrompts = new Map();
  const send = obj => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\\n');
  const chunk = (sessionId, messageId, text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } } } });
  process.stdin.on('data', c => {
    buf += c.toString('utf8');
    let i;
    while ((i = buf.indexOf('\\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (!msg.method && msg.id !== undefined) {
        const perm = perms.get(msg.id);
        if (perm) {
          perms.delete(msg.id);
          logAcp({ method: 'session/request_permission:response', params: { sessionId: perm.sessionId, result: msg.result } });
          if (msg.result?.outcome?.outcome === 'selected' && String(msg.result.outcome.optionId || '').startsWith('allow')) {
            chunk(perm.sessionId, 'm-perm-' + (msgSeq++), '豆包ACP权限自动放行回复');
            openPrompts.delete(perm.sessionId);
            send({ id: perm.promptId, result: { stopReason: 'end_turn' } });
          }
        }
        continue;
      }
      if (msg.method === 'session/cancel') {
        logAcp({ method: 'session/cancel', params: msg.params || {} });
        const sid = msg.params?.sessionId;
        const open = openPrompts.get(sid);
        if (open) {
          openPrompts.delete(sid);
          send({ id: open.id, result: { stopReason: 'cancelled' } });
        }
        continue;
      }
      if (!msg.method || msg.id === undefined) continue;
      const p = msg.params || {};
      logAcp({ method: msg.method, params: p });
      if (msg.method === 'initialize') {
        if (!p.clientInfo || !p.clientInfo.name) { send({ id: msg.id, error: { code: -32602, message: 'clientInfo.name required' } }); continue; }
        send({ id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'smoke-doubao', version: '2.41.1' }, agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }, authMethods: [] } });
        continue;
      }
      if (msg.method === 'session/list') {
        send({ id: msg.id, result: { sessions: [
          { sessionId: 'conversation-doubao-smoke-old-1', cwd: '/tmp', title: '豆包历史会话一' },
        ] } });
        continue;
      }
      if (msg.method === 'session/new') {
        const sid = 'doubao-acp-smoke-' + Date.now() + '-' + (++msgSeq);
        send({ id: msg.id, result: { sessionId: sid, modes: { currentModeId: 'bypass_permissions' } } });
        continue;
      }
      if (msg.method === 'session/load') {
        if (!p.cwd || !p.cwd.startsWith('/') || !Array.isArray(p.mcpServers)) { send({ id: msg.id, error: { code: -32602, message: 'invalid load params' } }); continue; }
        if (p.sessionId !== 'conversation-doubao-smoke-old-1' && !String(p.sessionId).startsWith('doubao-acp-smoke-')) { send({ id: msg.id, error: { code: -32002, message: 'Resource not found', data: { sessionId: p.sessionId } } }); continue; }
        chunk(p.sessionId, 'replay-a', '烟测历史重放OLD_MARKER_一');
        chunk(p.sessionId, 'replay-b', '烟测历史重放OLD_MARKER_二');
        send({ id: msg.id, result: { modes: { currentModeId: 'auto', availableModes: [{ id: 'default' }, { id: 'auto' }, { id: 'bypass_permissions' }] } } });
        continue;
      }
      if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
        send({ id: msg.id, result: {} });
        continue;
      }
      if (msg.method === 'session/prompt') {
        const sid = p.sessionId;
        const text = (p.prompt && p.prompt[0] && p.prompt[0].text) || '';
        openPrompts.set(sid, { id: msg.id });
        if (text.includes('SMOKE_DOUBAO_ACP_LONG')) {
          send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'acp-long-t', title: '模拟长任务', kind: 'execute', rawInput: { command: 'sleep 90' }, status: 'in_progress' } } });
          chunk(sid, 'm-long', 'SMOKE_ACP_PARTIAL 豆包实时阶段输出');
          continue;
        }
        if (text.includes('豆包ACP权限测试')) {
          const permId = permSeq++;
          perms.set(permId, { promptId: msg.id, sessionId: sid });
          send({ id: permId, method: 'session/request_permission', params: { sessionId: sid, toolCall: { toolCallId: 'perm-tc', title: '执行权限测试命令' }, options: [{ optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }, { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' }] } });
          continue;
        }
        if (text.includes('豆包直接对话测试')) {
          send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call', toolCallId: 'acp-t1', title: 'ls docs', kind: 'execute', rawInput: { command: 'ls docs' }, status: 'in_progress' } } });
          send({ method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'tool_call_update', toolCallId: 'acp-t1', status: 'completed', rawOutput: 'README.md' } } });
          chunk(sid, 'm-basic', '豆包会话内回复：');
          chunk(sid, 'm-basic', '已收到直接消息');
        } else {
          chunk(sid, 'm-cont-' + (msgSeq++), '豆包ACP续接回复：已收到多轮流式消息');
        }
        openPrompts.delete(sid);
        send({ id: msg.id, result: { stopReason: 'end_turn' } });
        continue;
      }
      send({ id: msg.id, result: {} });
    }
  });
  process.stdin.resume();
  return;
}
const input = fs.readFileSync(0, 'utf8');
if (process.env.AGENTHUB_FAKE_CLI_LOG) fs.appendFileSync(process.env.AGENTHUB_FAKE_CLI_LOG, JSON.stringify({ args, cwd: process.cwd() }) + '\\n');
const failed = () => {
  if (!input.includes('触发桥接失败')) return false;
  const marker = process.env.AGENTHUB_FAKE_CLI_FAIL_ONCE;
  if (marker && !fs.existsSync(marker)) { fs.writeFileSync(marker, '1'); return true; }
  return false;
};
if (args[0] === 'exec') {
  if (failed()) { process.stderr.write('smoke bridge failure'); process.exit(7); }
  const out = args[args.indexOf('-o') + 1];
  if (input.includes('SMOKE_LONG_RUNNING')) {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'smoke-long-thread' }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'step-live-1', type: 'command_execution', command: 'npm run long-smoke', status: 'completed', aggregated_output: 'SMOKE_LIVE_PARTIAL 已完成第一步检查' } }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'msg-live-1', type: 'agent_message', text: 'SMOKE_LIVE_PARTIAL 阶段性结果已产生，正在继续执行后续步骤' } }) + '\\n');
    setInterval(() => {}, 1000);
    return;
  }
  const body = input.includes('请协助核对登录方案') ? '目标已完成登录方案核对：建议增加双因素校验' : input.includes('Codex直接对话测试') ? 'Codex会话内回复：已收到直接消息' : 'Codex 桥接回复：已收到' + (input.includes('触发桥接失败') ? '重试消息' : input.includes('自动新建独立会话验证') ? '自动新建会话消息' : '消息');
  fs.writeFileSync(out, body);
  if (!args.includes('resume') || input.includes('请协助核对登录方案')) {
    process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'smoke-codex-created-' + Date.now() }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { id: 'smoke-step-1', type: 'command_execution', command: 'ls docs', status: 'completed', aggregated_output: 'README.md' } }) + '\\n');
    process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: body } }) + '\\n');
  }
} else {
  if (failed()) { process.exit(7); }
  const idx = args.indexOf('--resume');
  const sid = idx >= 0 ? args[idx + 1] : 'doubao-smoke-created-' + Date.now();
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: sid, result: { type: 'text', content: input.includes('豆包云端会话回退测试') ? '豆包CLI回退回复：云端会话已收到' : input.includes('豆包直接对话测试') ? '豆包会话内回复：已收到直接消息' : input.includes('自动新建独立会话验证') ? '自动新建会话消息' : '豆包桥接回复：已收到消息' } }));
}
`, { mode: 0o755 });
  await chmod(fakeCli, 0o755);
  const extraAgentBinDir = join(home, 'agent-extra-bins');
  await mkdir(extraAgentBinDir, { recursive: true });
  const fakeClaude = join(extraAgentBinDir, 'claude');
  await writeFile(fakeClaude, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  await chmod(fakeClaude, 0o755);
  const app = spawn(electron, ['--remote-debugging-port=0', '.'], {
    env: {
      ...process.env, AGENTHUB_HOME: home, CODEX_HOME: codexHome, AGENTHUB_CODEX_SESSIONS: codexSessions,
      AGENTHUB_CODEX_LOCK_STRATEGY: 'error',
      AGENTHUB_CODEX_CLI: fakeCli, AGENTHUB_DOUBAO_CLI: fakeCli, AGENTHUB_A2A_PORT: '0',
      AGENTHUB_LOCAL_AGENT_AUTO: '0', AGENTHUB_EXTRA_BIN_DIRS: extraAgentBinDir,
      AGENTHUB_MOBILE_LAN_PORT: '0', AGENTHUB_MOBILE_RELAY: '0', AGENTHUB_SMOKE: '1',
      AGENTHUB_WORKBUDDY_HOME: join(home, 'empty-workbuddy-home'), AGENTHUB_RUYI_SESSIONS_DIR: join(home, 'empty-ruyi-sessions'),
      AGENTHUB_FAKE_CLI_LOG: bridgeLog, AGENTHUB_FAKE_CLI_FAIL_ONCE: join(home, 'bridge-fail-once'), AGENTHUB_FAKE_CLI_BUSY_FILE: join(home, 'fake-codex-busy'),
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  let ws;
  const context = { home, daemon: null, codexSessions, fakeCli, bridgeLog };

  async function wait(check) {
    for (let i = 0; i < (process.argv.includes('--live-doubao') ? 1900 : 100); i++) {
      const value = await check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 70));
    }
    throw Error('等待桌面应用超时');
  }

  async function boot() {
    const port = await wait(async () => {
      try {
        return (await readFile(join(home, 'desktop-profile', 'DevToolsActivePort'), 'utf8')).split('\n')[0];
      } catch {
        return '';
      }
    });
    const [tab] = await wait(async () => {
      const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      const page = tabs.find(item => item.url.endsWith('/desktop/index.html'));
      return page && [page];
    });
    ws = new WebSocket(tab.webSocketDebuggerUrl);
    await once(ws, 'open');
    const pending = new Map();
    let counter = 0;
    ws.onmessage = event => {
      const message = JSON.parse(event.data);
      pending.get(message.id)?.(message);
      pending.delete(message.id);
    };
    const run = async expression => {
      const id = ++counter;
      const result = await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
      });
      assert.equal(result.error ?? result.result.exceptionDetails, undefined);
      return result.result.result.value;
    };
    const cdp = (method, params = {}) => {
      const id = ++counter;
      return new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
    };
    // 应用安全策略在 will-navigate 拦截渲染进程 location.reload()，测试改用浏览器级 CDP Page.reload 做真实重载
    const reloadPage = async () => {
      await run('window.__smokePreReload = 1; true');
      cdp('Page.reload', { ignoreCache: true }).catch(() => {});
      await wait(async () => {
        try {
          return await run('window.__smokePreReload !== 1 && Boolean(document.querySelector("#mwMenu"))');
        } catch {
          return false;
        }
      });
    };
    const text = () => run("document.querySelector('#state').textContent");
    const stage = expected => wait(async () => await text() === expected).catch(async error => {
      throw Error(error.message + '：' + expected + '，实际：' + await text() + '，提示：' + await run("document.querySelector('#notice').textContent"));
    });
    const input = (selector, value) => run(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);
    const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
    const record = async (selector, summary) => {
      await input('#current [name=summary]', summary);
      await input('#current [name=evidence]', '隔离样例 A、B');
      await click(selector);
    };
    const mwButton = label => run(`[...document.querySelectorAll('#mwLayout button')].find(b=>b.textContent===${JSON.stringify(label)})?.click()`);
    const openMwPage = async key => {
      await run("history.replaceState(null, '', '#' + " + JSON.stringify(key) + "); window.dispatchEvent(new HashChangeEvent('hashchange')); true");
    };
    const openMwWorkspace = () => run("if (!document.querySelector('#drillLayout').hidden) document.querySelector('#openDrill').click(); true");
    const openDrillWorkspace = () => run("if (document.querySelector('#drillLayout').hidden) document.querySelector('#openDrill').click(); true");
    const mwFill = async data => {
      await wait(() => run("document.querySelector('#mwDialog').open"));
      for (const [name, value] of Object.entries(data)) await input('#mwForm [name=' + name + ']', value);
      await click('#mwFooter button');
      await wait(() => run("!document.querySelector('#mwDialog').open")).catch(async error => {
        throw Error(error.message + '：' + await run("document.querySelector('#mwForm .notice').textContent"));
      });
    };
    const mwText = () => run("document.querySelector('#mwBody').innerText");
    const moveMouse = async (x, y) => {
      const id = ++counter;
      await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method: 'Input.dispatchMouseEvent', params: { type: 'mouseMoved', x, y } }));
      });
    };
    const hover = async selector => {
      const point = await run(`(() => {
        const box=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return {x:box.left+Math.min(30, box.width/2), y:box.top+box.height/2};
      })()`);
      await moveMouse(point.x, point.y);
    };
    const screenshot = async file => {
      const id = ++counter;
      const result = await new Promise(resolve => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method: 'Page.captureScreenshot', params: { format: 'png' } }));
      });
      assert.equal(result.error, undefined);
      await writeFile(file, Buffer.from(result.result.data, 'base64'));
    };

    await wait(() => run("typeof window.agentHub?.create === 'function'"));
    assert.equal(await run('typeof window.require'), 'undefined');
    await wait(() => run("document.querySelector('#mwLayout')?.hidden === false"));
    await wait(() => run("typeof document.querySelector('#mwNew').onclick==='function'"));

    const openedTargetIds = new Set();
    const openTarget = async (targetUrl, { width = 390, height = 844 } = {}) => {
      const portFile = (await readFile(join(home, 'desktop-profile', 'DevToolsActivePort'), 'utf8')).split('\n').map(x => x.trim());
      const created = await run(`window.agentHub.smokeOpenWindow({ url: ${JSON.stringify(targetUrl)}, width: ${width}, height: ${height} })`);
      if (created?.error) throw new Error('打开测试窗口失败：' + created.error);
      const target = await wait(async () => {
        const list = await (await fetch('http://127.0.0.1:' + portFile[0] + '/json/list')).json();
        return list.find(t => t.type === 'page' && t.url.startsWith(targetUrl.split('?')[0]) && !openedTargetIds.has(t.id) && t.webSocketDebuggerUrl);
      });
      openedTargetIds.add(target.id);
      const pageWs = new WebSocket(target.webSocketDebuggerUrl);
      await once(pageWs, 'open');
      const pending2 = new Map();
      let counter2 = 0;
      pageWs.onmessage = event => {
        const message = JSON.parse(event.data);
        pending2.get(message.id)?.(message);
        pending2.delete(message.id);
      };
      const send = (method, params = {}) => {
        const id = ++counter2;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => { if (pending2.has(id)) { pending2.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 15000);
          pending2.set(id, message => {
            clearTimeout(timer);
            if (message.error) reject(new Error(message.error.message || 'CDP error'));
            else resolve(message.result || {});
          });
          pageWs.send(JSON.stringify({ id, method, params }));
        });
      };
      await send('Page.enable');
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
      const targetRun = async expression => {
        const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || '页面脚本执行异常');
        return result.result?.value;
      };
      const targetWait = async (check, label = '') => {
        for (let i = 0; i < 150; i++) {
          try { if (await check()) return; } catch {}
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw new Error('等待手机页面条件超时：' + label + '；当前文本：' + String(await targetRun('document.body?.innerText || ""').catch(() => '')).slice(0, 300));
      };
      const targetShot = async file => {
        const result = await send('Page.captureScreenshot', { format: 'png' });
        await writeFile(file, Buffer.from(result.data, 'base64'));
      };
      const targetClose = async () => {
        try { pageWs.close(); } catch {}
        try { await fetch(`http://127.0.0.1:${portFile[0]}/json/close/${target.id}`); } catch {}
      };
      return { run: targetRun, wait: targetWait, screenshot: targetShot, close: targetClose };
    };

    Object.assign(context, { run, reloadPage, openTarget, wait, text, stage, input, click, record, mwButton, openMwPage, openMwWorkspace, openDrillWorkspace, mwFill, mwText, hover, moveMouse, screenshot });
    return context;
  }

  async function close() {
    ws?.close();
    if (context.daemon?.listening) await new Promise(resolve => context.daemon.close(resolve));
    if (app.exitCode === null && app.signalCode === null) {
      const ended = once(app, 'exit');
      app.kill();
      await ended;
    }
    await rm(home, { recursive: true, force: true });
  }

  return { home, boot, close };
}