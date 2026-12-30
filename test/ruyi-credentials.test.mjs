import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveRuyiCredentials, checkRuyiCredentials, pickRuyiCredentialFromDoc } from '../src/ruyi-credentials.mjs';

function tempHome(prefix = 'ruyi-cred') {
  const dir = mkdtempSync(join(tmpdir(), `ah-${prefix}-`));
  return dir;
}

test('凭证解析：env 优先于文件，且来源标记正确', () => {
  const home = tempHome();
  try {
    writeFileSync(join(home, '.credentials.yaml'), 'refs:\n  AI_SERVER_API_KEY: sk-file-0123456789abcdef\n', { mode: 0o600 });
    const r = resolveRuyiCredentials({ ruyiHome: home, env: { AI_SERVER_API_KEY: 'sk-env-0123456789abcdef' }, yamlParse: () => ({ refs: { AI_SERVER_API_KEY: 'sk-file-0123456789abcdef' } }) });
    assert.equal(r.key, 'sk-env-0123456789abcdef');
    assert.equal(r.source, 'env');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('凭证解析：yaml refs 与 account 记录两条路径', () => {
  const home = tempHome();
  try {
    writeFileSync(join(home, '.credentials.yaml'), 'placeholder: true\n');
    const refs = resolveRuyiCredentials({
      ruyiHome: home, env: {},
      yamlParse: () => ({ refs: { AI_SERVER_API_KEY: 'sk-refs-0123456789abcdef' } }),
    });
    assert.equal(refs.key, 'sk-refs-0123456789abcdef');
    assert.equal(refs.source, 'file');

    const account = resolveRuyiCredentials({
      ruyiHome: home, env: {},
      yamlParse: () => ({ records: { 'ai-server-account/account': { payload: { apiKey: { value: 'sk-account-0123456789abcdef' } } } } }),
    });
    assert.equal(account.key, 'sk-account-0123456789abcdef');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('凭证解析：无 yaml 解析器时正则兜底读取 refs 行', () => {
  const home = tempHome();
  try {
    writeFileSync(join(home, '.credentials.yaml'), '# comment\nrefs:\n  AI_SERVER_API_KEY: sk-regex-0123456789abcdef\n');
    const r = resolveRuyiCredentials({ ruyiHome: home, env: {}, yamlParse: null });
    assert.equal(r.key, 'sk-regex-0123456789abcdef');
    assert.equal(r.source, 'file');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('凭证解析：.env dotenv 兜底；缺失时为空且不抛错', () => {
  const home = tempHome();
  try {
    writeFileSync(join(home, '.env'), 'AI_SERVER_API_KEY=sk-dotenv-0123456789abcdef\n');
    const r = resolveRuyiCredentials({ ruyiHome: home, env: {}, yamlParse: null });
    assert.equal(r.key, 'sk-dotenv-0123456789abcdef');
    assert.equal(r.source, 'dotenv');

    const empty = tempHome();
    try {
      const none = resolveRuyiCredentials({ ruyiHome: empty, env: {}, yamlParse: null });
      assert.equal(none.key, '');
      assert.equal(none.source, '');
      const safe = checkRuyiCredentials({ ruyiHome: empty, env: {}, yamlParse: null });
      assert.equal(safe.ready, false);
      assert.equal(safe.reason, 'credentials-file-missing');
      assert.ok(!('key' in safe), '面向界面的状态对象不得包含明文 key');
    } finally { rmSync(empty, { recursive: true, force: true }); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('checkRuyiCredentials：文件存在但缺 key 给出可区分原因，且序列化不含明文', () => {
  const home = tempHome();
  try {
    writeFileSync(join(home, '.credentials.yaml'), 'refs:\n  OTHER_KEY: abc\n');
    const safe = checkRuyiCredentials({ ruyiHome: home, env: {}, yamlParse: () => ({ refs: { OTHER_KEY: 'abc' } }) });
    assert.equal(safe.ready, false);
    assert.equal(safe.reason, 'credentials-file-present-but-key-missing');
    assert.equal(safe.filePresent, true);
    assert.ok(!JSON.stringify(safe).includes('abc'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('pickRuyiCredentialFromDoc：兼容对象形式的 secret 字段', () => {
  assert.equal(pickRuyiCredentialFromDoc({ refs: { AI_SERVER_API_KEY: { value: 'sk-obj-0123456789abcdef' } } }), 'sk-obj-0123456789abcdef');
  assert.equal(pickRuyiCredentialFromDoc(null), '');
});
