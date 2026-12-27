import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  resolveDshHome,
  readDshAccountKey,
  extractTopLevelSection,
  buildDshPatchContent,
  prepareDshRuntime,
  parseDshHeadlessOutput,
  friendlyDshError,
  DSH_CHATABLE_TYPES,
} from '../src/dsh-common.mjs';
import { Fault } from '../src/store.mjs';

function makeXxtHome(t, { withCredentials = true, withPatch = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-common-'));
  const home = join(root, '.xianxingtong');
  mkdirSync(join(home, 'profiles', 'desktop'), { recursive: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  if (withCredentials) {
    writeFileSync(join(home, '.credentials.yaml'), [
      'version: 1',
      'records:',
      '  ai-server-account/account:',
      '    id: ai-server-account/account',
      '    payload:',
      '      accessToken: eyJhbGciOiJIUzI1NiJ9.fake.token',
      '      refreshToken: rt_fake_refresh_token',
      '      expiresAt: 1798423809917',
      '      apiKey:',
      '        id: ai-server-api-key',
      '        reference: AI_SERVER_API_KEY',
      '        value: sk-test-0123456789abcdef0123456789abcdef',
      '  mcp-manager/enterprise:',
      '    id: mcp-manager/enterprise',
      '    payload:',
      '      apiKey:',
      '        value: sk-other-record-should-not-leak-zzzzzzzzzz',
      '',
    ].join('\n'), { mode: 0o600 });
  }
  if (withPatch) {
    writeFileSync(join(home, 'profiles', 'desktop', 'cordis.patch.yml'), [
      '- id: webserver',
      '  config:',
      '    port: 39150',
      '- id: llm-pi-ai',
      '  config:',
      '    providers:',
      '      aiServer:',
      '        apiKeyEnv: AI_SERVER_API_KEY',
      '        baseURL: https://ai.thchengtay.com/aiserver/v1',
      '        models:',
      '          - id: deepseek-v4-pro',
      '            contextWindow: 272000',
      '- id: agent-default-model',
      '  config:',
      '    provider: aiServer',
      '    model: deepseek-v4-pro',
      '    reasoningEffort: high',
      '- id: ui-chat',
      '  config: {}',
      '',
    ].join('\n'));
  }
  return { root, home };
}

test('DSH_CHATABLE_TYPES 只包含 ruyi（不新增 dsh 数据类型）', () => {
  assert.deepEqual([...DSH_CHATABLE_TYPES], ['ruyi']);
});

test('resolveDshHome：显式 env 优先，其次 ~/.xianxingtong，最后 ~/.dsh', t => {
  const { root, home } = makeXxtHome(t);
  assert.equal(resolveDshHome({ AGENTHUB_DSH_HOME: '/custom/dsh-home' }, root), '/custom/dsh-home');
  assert.equal(resolveDshHome({}, root), home);
  const empty = mkdtempSync(join(tmpdir(), 'dsh-home-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.equal(resolveDshHome({}, empty), join(empty, '.dsh'));
});

test('readDshAccountKey：只取 ai-server-account 段的 apiKey，隔离其它 record', t => {
  const { home } = makeXxtHome(t);
  const cred = readDshAccountKey(home);
  assert.ok(cred, '应读到凭据');
  assert.equal(cred.apiKey, 'sk-test-0123456789abcdef0123456789abcdef');
  assert.equal(cred.expiresAt, 1798423809917);
  assert.ok(!cred.apiKey.includes('other-record'), '不得串取其它 record 的 key');

  const noCred = mkdtempSync(join(tmpdir(), 'dsh-nocred-'));
  t.after(() => rmSync(noCred, { recursive: true, force: true }));
  assert.equal(readDshAccountKey(noCred), null);
});

test('extractTopLevelSection：按顶层 - id 边界原样提取，不吞后续插件段', () => {
  const text = [
    '- id: webserver',
    '  config:',
    '    port: 1',
    '- id: llm-pi-ai',
    '  config:',
    '    providers: {}',
    '- id: agent-default-model',
    '  config:',
    '    model: deepseek-v4-pro',
    '',
  ].join('\n');
  const llm = extractTopLevelSection(text, 'llm-pi-ai');
  assert.match(llm, /^- id: llm-pi-ai/);
  assert.match(llm, /providers: \{\}/);
  assert.ok(!llm.includes('agent-default-model'), '下一段必须被截断');
  const adm = extractTopLevelSection(text, 'agent-default-model');
  assert.match(adm, /model: deepseek-v4-pro/);
  assert.equal(extractTopLevelSection(text, 'not-exist'), null);
});

test('buildDshPatchContent：只保留模型两段并追加 acp 覆盖段，剔除 desktop 专属插件', t => {
  const { home } = makeXxtHome(t);
  const patch = buildDshPatchContent(home);
  assert.equal(patch.source, 'ruyi-desktop');
  assert.equal(patch.provider, 'aiServer');
  assert.equal(patch.model, 'deepseek-v4-pro');
  assert.match(patch.content, /^- id: llm-pi-ai/m);
  assert.match(patch.content, /baseURL: https:\/\/ai\.thchengtay\.com\/aiserver\/v1/);
  assert.match(patch.content, /^- id: agent-default-model/m);
  assert.match(patch.content, /^- id: acp/m);
  assert.match(patch.content, /provider: aiServer/);
  assert.ok(!patch.content.includes('webserver'), 'desktop 专属 webserver 段不得带入');
  assert.ok(!patch.content.includes('ui-chat'), 'desktop 专属 ui-chat 段不得带入');

  const empty = mkdtempSync(join(tmpdir(), 'dsh-nopatch-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  const builtin = buildDshPatchContent(empty);
  assert.equal(builtin.content, null);
  assert.equal(builtin.source, 'builtin');
});

test('prepareDshRuntime：注入 DSH_HOME/AI_SERVER_API_KEY/PATH 与 --patch，且不覆盖已有 key', t => {
  const { home } = makeXxtHome(t);
  const patchDir = join(home, '..', 'runtime-patch');
  const runtime = prepareDshRuntime(
    { ...process.env, HOME: home.replace(/\/.xianxingtong$/, '') },
    { homeDir: home.replace(/\/.xianxingtong$/, ''), patchDir, bin: '/fake/nvm/bin/dsh' },
  );
  assert.equal(runtime.home, home);
  assert.equal(runtime.credentialPresent, true);
  assert.equal(runtime.env.DSH_HOME, home);
  assert.equal(runtime.env.AI_SERVER_API_KEY, 'sk-test-0123456789abcdef0123456789abcdef');
  assert.ok(runtime.env.PATH.split(process.platform === 'win32' ? ';' : ':').includes('/fake/nvm/bin'), 'dsh 所在 bin 目录前置到 PATH');
  assert.ok(runtime.patchFile && readFileSync(runtime.patchFile, 'utf8').includes('llm-pi-ai'));
  assert.deepEqual(runtime.acpArgs.slice(0, 2), ['--profile', 'acp']);
  assert.ok(runtime.acpArgs.includes('--patch') && runtime.acpArgs.includes(runtime.patchFile));
  assert.deepEqual(runtime.headlessArgs.slice(0, 2), ['--profile', 'headless']);

  const kept = prepareDshRuntime(
    { AI_SERVER_API_KEY: 'sk-keep-existing', HOME: home.replace(/\/.xianxingtong$/, '') },
    { homeDir: home.replace(/\/.xianxingtong$/, ''), patchDir, bin: '/fake/nvm/bin/dsh' },
  );
  assert.equal(kept.env.AI_SERVER_API_KEY, 'sk-keep-existing', '用户显式 env 优先，不被凭据覆盖');
});

test('parseDshHeadlessOutput：成功 final 事件取完整文本与 sessionId', () => {
  const stdout = [
    JSON.stringify({ type: 'session', sessionId: 'session-abc-123', cwd: '/private/tmp' }),
    JSON.stringify({ type: 'status', phase: 'turn_start', turn: 1 }),
    JSON.stringify({ type: 'status', phase: 'step_end', turn: 1, step: 1, usage: { totalTokens: 10 } }),
    JSON.stringify({ type: 'final', sessionId: 'session-abc-123', reason: { kind: 'completed' }, text: 'pong' }),
    '',
  ].join('\n');
  const parsed = parseDshHeadlessOutput(stdout, '', 0, 'auto');
  assert.equal(parsed.text, 'pong');
  assert.equal(parsed.cliSession, 'session-abc-123');
});

test('parseDshHeadlessOutput：error 事件与 final.reason.error 归一化为友好 Fault', () => {
  const missing = JSON.stringify({ type: 'error', message: 'session "session-x" does not exist; omit --session-id to start a new Session' });
  assert.throws(() => parseDshHeadlessOutput(missing, '', 1, 'session-x'), err => err.status === 404 && /不存在/.test(err.message));

  const unauthorized = [
    JSON.stringify({ type: 'status', phase: 'turn_end', reason: { kind: 'error', error: { message: '401: {"code":"INVALID_API_KEY","message":"Invalid API key"}', code: 'AUTH' } } }),
    JSON.stringify({ type: 'final', reason: { kind: 'error', error: { message: '401: {"code":"INVALID_API_KEY"}', code: 'AUTH' } }, text: '' }),
  ].join('\n');
  assert.throws(() => parseDshHeadlessOutput(unauthorized, '', 1, 's1'), err => err.status === 401 && /重新登录/.test(err.message));

  const busy = JSON.stringify({ type: 'error', message: 'session is already active: session-busy' });
  assert.throws(() => parseDshHeadlessOutput(busy, '', 1, 'session-busy'), err => err.status === 409 && /占用/.test(err.message));
});

test('parseDshHeadlessOutput：无 JSON 时纯文本兜底；非零退出用 stderr 归一化 429', () => {
  const plain = parseDshHeadlessOutput('这是纯文本答案\n第二行', '', 0, 's1');
  assert.equal(plain.text, '这是纯文本答案\n第二行');

  assert.throws(
    () => parseDshHeadlessOutput('', 'dsh: 429 rate limit exceeded', 1, 's1'),
    err => err.status === 429 && /限流/.test(err.message),
  );
});

test('friendlyDshError：cwd 不一致与网关 5xx 映射', () => {
  const cwdErr = friendlyDshError({ code: -32602, message: 'session cwd does not match: /a vs /b' }, 's1', 'resume');
  assert.equal(cwdErr.status, 409);
  assert.match(cwdErr.message, /工作目录/);

  const gwErr = friendlyDshError({ code: -32603, message: '502 Bad Gateway: upstream fetch failed' }, 's1', 'prompt');
  assert.equal(gwErr.status, 502);
  assert.match(gwErr.message, /网关|网络/);

  const timeout = friendlyDshError(new Fault(504, 'timeout'), 's1', 'prompt');
  assert.equal(timeout.status, 504);
});
