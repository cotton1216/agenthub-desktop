import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  defaultCodexSessionsDir,
  listCodexSessionFiles,
  parseCodexSessionFile,
  redactSecrets,
} from '../src/codex-sessions.mjs';

function fixtureLines(overrides = {}) {
  return [
    { timestamp: '2026-12-25T10:00:00.000Z', type: 'session_meta', payload: { id: 'fake-session-1', session_id: 'fake-session-1', timestamp: '2026-12-25T10:00:00.000Z', cwd: '/tmp/fake-project', originator: 'codex_cli_rs', cli_version: '0.1.0', model_provider: 'openai' } },
    { timestamp: '2026-12-25T10:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: '内部系统指令不应同步' }] } },
    { timestamp: '2026-12-25T10:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: overrides.user ?? '请检查 Authorization: Bearer abcdefghijklmnopqrstuvwxyz 和 sk-1234567890abcdefghijklmnop' }] } },
    { timestamp: '2026-12-25T10:00:03.000Z', type: 'response_item', payload: { type: 'reasoning', summary: [] } },
    { timestamp: '2026-12-25T10:00:04.000Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'shell', input: '{"cmd":"echo secret"}' } },
    { timestamp: '2026-12-25T10:00:05.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: overrides.assistant ?? '收到，开始处理。' }] } },
    { timestamp: '2026-12-25T10:00:06.000Z', type: 'event_msg', payload: { type: 'token_count' } },
  ];
}

function writeJsonl(path, lines) {
  writeFileSync(path, lines.map(line => JSON.stringify(line)).join('\n') + '\n');
}

test('解析 Codex 会话：只保留用户/助手文本并脱敏', () => {
  const folder = mkdtempSync(join(tmpdir(), 'codex-sessions-'));
  try {
    const file = join(folder, 'rollout-fake.jsonl');
    writeJsonl(file, fixtureLines());
    const parsed = parseCodexSessionFile(file);
    assert.equal(parsed.externalId, 'fake-session-1');
    assert.equal(parsed.cwd, '/tmp/fake-project');
    assert.equal(parsed.modelProvider, 'openai');
    assert.equal(parsed.originator, 'codex_cli_rs');
    assert.equal(parsed.messages.length, 2);
    assert.deepEqual(parsed.messages.map(message => message.role), ['user', 'assistant']);
    assert.match(parsed.title, /^请检查 Authorization: Bearer \[已隐藏\]/);
    assert.match(parsed.messages[0].text, /Bearer \[已隐藏\]/);
    assert.doesNotMatch(parsed.messages[0].text, /abcdefghijklmnopqrstuvwxyz|sk-1234567890abcdefghijklmnop/);
    assert.equal(parsed.messages[1].text, '收到，开始处理。');
    assert.equal(parsed.messages[1].at, Date.parse('2026-12-25T10:00:05.000Z'));
    assert.doesNotMatch(JSON.stringify(parsed), /内部系统指令不应同步|echo secret/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('脱敏覆盖常见令牌、URL 参数与键值写法', () => {
  const text = redactSecrets('ghp_1234567890abcdefghijklmnopqrstuvwx ?token=abc123&x=1 api_key="secret-value" password: hunter2');
  assert.doesNotMatch(text, /ghp_1234567890abcdefghijklmnopqrstuvwx|abc123|secret-value|hunter2/);
  assert.match(text, /\[已隐藏\]/);
});

test('枚举 Codex 会话文件：按更新时间倒序、限制数量并跳过符号链接与隐藏项', () => {
  const folder = mkdtempSync(join(tmpdir(), 'codex-files-'));
  try {
    const day = join(folder, '2026', '12', '25');
    mkdirSync(day, { recursive: true });
    const older = join(day, 'older.jsonl');
    const newer = join(day, 'newer.jsonl');
    writeJsonl(older, fixtureLines());
    writeJsonl(newer, fixtureLines());
    const oldTime = new Date('2026-12-24T00:00:00Z');
    const newTime = new Date('2026-12-25T00:00:00Z');
    utimesSync(older, oldTime, oldTime);
    utimesSync(newer, newTime, newTime);
    writeFileSync(join(day, 'note.txt'), 'ignore');
    writeFileSync(join(day, '.hidden.jsonl'), '');
    symlinkSync(newer, join(day, 'link.jsonl'));
    const all = listCodexSessionFiles(folder, { limit: 10 });
    assert.equal(all.total, 2);
    assert.deepEqual(all.files.map(file => file.path), [newer, older]);
    assert.equal(all.truncated, false);
    const limited = listCodexSessionFiles(folder, { limit: 1 });
    assert.equal(limited.files.length, 1);
    assert.equal(limited.truncated, true);
    assert.equal(limited.files[0].path, newer);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('Codex 会话目录优先级：显式覆盖 > CODEX_HOME > 家目录', () => {
  assert.equal(defaultCodexSessionsDir({ AGENTHUB_CODEX_SESSIONS: '/tmp/custom' }, '/home/u'), '/tmp/custom');
  assert.equal(defaultCodexSessionsDir({ CODEX_HOME: '/tmp/codex' }, '/home/u'), '/tmp/codex/sessions');
  assert.equal(defaultCodexSessionsDir({}, '/home/u'), '/home/u/.codex/sessions');
});