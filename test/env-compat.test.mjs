import test from 'node:test';
import assert from 'node:assert/strict';
import { hubEnv, hubEnvName } from '../src/env-compat.mjs';

test('hubEnv 新前缀 COMPERE_* 优先，未定义时回退旧 AGENTHUB_*', () => {
  const env = { COMPERE_HOME: '/new', AGENTHUB_HOME: '/old' };
  assert.equal(hubEnv('AGENTHUB_HOME', env), '/new');
  assert.equal(hubEnv('COMPERE_HOME', env), '/new');
  assert.equal(hubEnv('HOME', env), '/new');
  assert.equal(hubEnv('AGENTHUB_PORT', env), undefined);
  assert.equal(hubEnv('AGENTHUB_HOME', { AGENTHUB_HOME: '/old' }), '/old');
});

test('hubEnv 保留显式空串语义，不当成未设置', () => {
  const env = { COMPERE_RELAY_URL: '', AGENTHUB_RELAY_URL: 'wss://legacy' };
  assert.equal(hubEnv('AGENTHUB_RELAY_URL', env), '');
});

test('hubEnv 容忍缺失 env 参数并默认读 process.env；hubEnvName 输出新前缀', () => {
  assert.equal(hubEnv('AGENTHUB_NOT_EXIST_XYZ', null), undefined);
  assert.equal(hubEnvName('AGENTHUB_CODEX_CLI'), 'COMPERE_CODEX_CLI');
  assert.equal(hubEnvName('COMPERE_CODEX_CLI'), 'COMPERE_CODEX_CLI');
  assert.equal(hubEnvName('CODEX_CLI'), 'COMPERE_CODEX_CLI');
});
