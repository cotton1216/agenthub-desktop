import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  defaultCodexHome,
  defaultCodexSessionsDir,
  listCodexSessionFiles,
  loadCodexThreadPins,
  loadCodexThreadTitles,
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
  assert.equal(defaultCodexHome({ CODEX_HOME: '/tmp/codex' }, '/home/u'), '/tmp/codex');
  assert.equal(defaultCodexHome({ AGENTHUB_CODEX_SESSIONS: '/tmp/custom' }, '/home/u'), '/home/u/.codex');
});

test('读取 Codex 线程标题：优先 threads.name，缺省时回退本地目录展示标题', () => {
  const home = mkdtempSync(join(tmpdir(), 'codex-titles-'));
  try {
    mkdirSync(join(home, 'sqlite'), { recursive: true });
    const state = new DatabaseSync(join(home, 'state_5.sqlite'));
    state.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT)');
    state.prepare('INSERT INTO threads VALUES (?,?,?)').run('id-1', '/tmp/rollout-a.jsonl', '  用户重命名\n会话  ');
    state.prepare('INSERT INTO threads VALUES (?,?,?)').run('id-2', '/tmp/rollout-b.jsonl', '');
    state.prepare('INSERT INTO threads VALUES (?,?,?)').run('id-3', '/tmp/rollout-c.jsonl', 'Bearer abcdefghijklmnopqrstuvwxyz');
    state.close();
    const catalog = new DatabaseSync(join(home, 'sqlite', 'codex.db'));
    catalog.exec('CREATE TABLE local_thread_catalog(thread_id TEXT,display_title TEXT)');
    catalog.prepare('INSERT INTO local_thread_catalog VALUES (?,?)').run('id-2', '目录展示标题');
    catalog.close();
    const titles = loadCodexThreadTitles(home);
    assert.equal(titles.get(resolve('/tmp/rollout-a.jsonl')), '用户重命名 会话');
    assert.equal(titles.get(resolve('/tmp/rollout-b.jsonl')), '目录展示标题');
    assert.equal(titles.get(resolve('/tmp/rollout-c.jsonl')), 'Bearer [已隐藏]');
    assert.equal(loadCodexThreadTitles(join(home, 'missing')).size, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
test('读取 Codex 置顶状态：只读 is_pinned，缺列或缺库安全回退', () => {
  const home = mkdtempSync(join(tmpdir(), 'codex-pins-'));
  try {
    const state = new DatabaseSync(join(home, 'state_5.sqlite'));
    state.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT,is_pinned INTEGER)');
    state.prepare('INSERT INTO threads VALUES (?,?,?,?)').run('t-1', '/tmp/a.jsonl', 'A', 1);
    state.prepare('INSERT INTO threads VALUES (?,?,?,?)').run('t-2', '/tmp/b.jsonl', 'B', 0);
    state.close();
    const pins = loadCodexThreadPins(home);
    assert.equal(pins.get('t-1'), true);
    assert.equal(pins.get('t-2'), false);

    const legacyHome = mkdtempSync(join(tmpdir(), 'codex-pins-legacy-'));
    try {
      const legacy = new DatabaseSync(join(legacyHome, 'state_5.sqlite'));
      legacy.exec('CREATE TABLE threads(id TEXT,rollout_path TEXT,name TEXT)');
      legacy.close();
      assert.equal(loadCodexThreadPins(legacyHome).size, 0);
    } finally {
      rmSync(legacyHome, { recursive: true, force: true });
    }
    assert.equal(loadCodexThreadPins(join(home, 'missing')).size, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('解析 Codex 图片附件：input_image 保留为 meta.images（魔数校验），纯图片消息不丢弃且拒绝伪造图片', () => {
  const folder = mkdtempSync(join(tmpdir(), 'codex-img-'));
  try {
    const file = join(folder, 'rollout-img.jsonl');
    const good = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAAC0CAIAAABqhmJGAAACcUlEQVR42u3TQQ2AQAxFwdXCCRFYwApKkIAhnHAiOFhEkNB2Mz9PQdNp83pKKlpzAglgSQBLAlgCWFJBwNfTJSUMYAlgSQBLAlgCGGAJYEkASwJYAlgSwJIAlgAGWAJYEsCSAJYABlgCWBLAkgCWAJYEsCSAJYABlgCWBLAkgCWAJQEsCWBJAEsASwJYEsASwABLAEsCWBLAEsCSAJYEsAQwwBLAkgCWBLAEMMDSCIC7maUcwGYAmxnAZgawGcAAmwFsZgCbGcBmAJsZwGYGsBnAAJsBbGYAmxnAZgADbAawmQFsZn8AnvZNUX38iftYFBXAAhhggAEWwAJYAAtggAEGGGCAAQZYAAtgASyAAQYYYIABBhhgASyAAQYYYIABBhhgASyABbAABhhggAEGGGCABbAAFsACGGCAAQYYYIABFsACGGCAAQYYYIABFsACWAALYIABBhhggAEGWAALYAEsgAEGGGCQAAYJYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBhhggAWwAAYYYIABBhhggAWwABbAAhhggAEGGGCAARbAAlgAC2CAAQYYYIABBlgAC2CAAQYYYIABBlgAC2ABLIABBhhggAEGGGABLIAFsAAGGGCAAQYYYIAFsAAGGGCAAQYYYIAFsAAWwAIYYIABBhhggAEWwAJYAAtggAEGWAALYAEsgAEGGGCAAQYYYAEsgAWwAAYYYIABBtjMAgawGcBmBrCZAWwGMMBmAJsZwGYGsBnAZgawmQFsBjDAZgCbGcBmBrAZwACbAWxmAJsZwGYAmxnAZgawGcAAm40HWFKVAJYAlgSwJIAlgCWl7wV5OBKydszZngAAAABJRU5ErkJggg==';
    const fake = 'data:image/png;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==';
    writeJsonl(file, [
      { timestamp: '2026-12-25T11:00:00.000Z', type: 'session_meta', payload: { id: 'img-sess-1', cwd: '/tmp/fake-project' } },
      { timestamp: '2026-12-25T11:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '请看我贴的图' }, { type: 'input_image', image_url: good }, { type: 'input_image', image_url: fake }, { type: 'input_image', image_url: 'https://example.com/a.png' }] } },
      { timestamp: '2026-12-25T11:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_image', image_url: good }] } },
    ]);
    const parsed = parseCodexSessionFile(file);
    assert.equal(parsed.messages.length, 2);
    assert.equal(parsed.messages[0].text, '请看我贴的图');
    assert.equal(parsed.messages[0].meta.images.length, 1, '非 data 或魔数伪造的 input_image 被过滤');
    assert.ok(parsed.messages[0].meta.images[0].src.startsWith('data:image/png;base64,'));
    assert.equal(parsed.messages[1].meta.images.length, 1, '纯图片消息也保留入库');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
