import assert from 'node:assert/strict';
import test from 'node:test';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openMw } from '../src/mw.mjs';
import { resolveCli } from '../src/cli-adapters.mjs';
import { discoverLocalAgents } from '../src/local-agent-discovery.mjs';

function tempRoot(prefix = 'ah-local-agent-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeExecutable(path) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, '#!/bin/sh\nexit 0\n');
  chmodSync(path, 0o755);
}

test('discoverLocalAgents 只凭文件探测发现 CLI 与应用包，区分可自动接入项', t => {
  const root = tempRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  makeExecutable(join(binDir, 'codex'));
  makeExecutable(join(binDir, 'claude'));
  // doubao 故意不可执行，不应被发现
  writeFileSync(join(binDir, 'doubao'), 'not-executable');
  const appDir = join(root, 'Applications');
  mkdirSync(join(appDir, 'Doubao.app'), { recursive: true });
  mkdirSync(join(appDir, 'WorkBuddy.app'), { recursive: true });

  const found = discoverLocalAgents({
    env: { PATH: binDir, HOME: join(root, 'home'), AGENTHUB_CODEX_CLI: '' },
    appDirs: [appDir],
  });
  const byKey = Object.fromEntries(found.map(item => [item.key, item]));
  assert.equal(byKey.codex.available, true);
  assert.equal(byKey.codex.autoSupported, true);
  assert.equal(byKey.codex.path, join(binDir, 'codex'));
  assert.equal(byKey.doubao.available, false, '不可执行的 doubao 不算已安装');
  assert.equal(byKey.claude.available, true);
  assert.equal(byKey.claude.autoSupported, false, '无桥接适配器的运行时仅作展示');
  assert.equal(byKey.workbuddy.available, true);
  assert.equal(byKey.workbuddy.autoSupported, false);
  assert.equal(byKey['doubao-app'].available, true, '只有豆包桌面 App 未装 CLI 时给出原因提示');

  const codexOverride = join(root, 'custom-codex');
  makeExecutable(codexOverride);
  const overridden = discoverLocalAgents({
    env: { PATH: '/nonexistent-dir', HOME: join(root, 'empty-home'), AGENTHUB_CODEX_CLI: codexOverride, AGENTHUB_DOUBAO_CLI: '/bad/doubao' },
    appDirs: [],
  });
  assert.equal(overridden.find(item => item.key === 'codex').path, codexOverride);
  assert.equal(overridden.find(item => item.key === 'doubao').available, false);
});

test('resolveCli 能搜索 nvm 各版本 bin（覆盖从 Dock 启动 Electron 的精简 PATH）', t => {
  const home = tempRoot('ah-home-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const oldDoubao = join(home, '.nvm/versions/node/v20.9.0/bin/doubao');
  const newDoubao = join(home, '.nvm/versions/node/v22.21.1/bin/doubao');
  makeExecutable(oldDoubao);
  makeExecutable(newDoubao);
  const env = { HOME: home, PATH: join(home, 'empty-bin') };
  assert.equal(resolveCli('doubao', env), newDoubao, '优先使用较新的 node 版本下的 doubao');
});

test('autoOnboardLocalAgents 默认开启接入包与 auto 绑定，幂等且不覆盖手动绑定', t => {
  const root = tempRoot();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  mkdirSync(projectDir, { recursive: true });
  const file = join(root, 'mw.sqlite');
  let mw = openMw(file);
  t.after(() => { try { mw.close(); } catch {} });

  assert.equal(mw.getLocalAgentAuto(), true, '设置默认开启');
  const space = mw.create({ name: '自动接入测试集', root: projectDir });
  const candidates = [
    { adapter: 'codex', agentLabel: 'Codex', available: true, autoSupported: true, masterName: 'Codex 管理会话', workerName: 'Codex 工作会话' },
    { adapter: 'doubao', agentLabel: '豆包', available: true, autoSupported: true, masterName: '豆包 管理会话', workerName: '豆包 工作会话' },
    { adapter: null, agentLabel: 'Claude Code', available: true, autoSupported: false, masterName: '', workerName: '' },
    { adapter: 'codex', agentLabel: 'Codex 无 CLI', available: false, autoSupported: true, masterName: 'X', workerName: 'Y' },
  ];
  const first = mw.autoOnboardLocalAgents({ id: space.id, candidates, defaultWorkdir: root });
  assert.equal(first.added.length, 2);
  assert.equal(first.boundCount, 4);
  assert.equal(first.workdir, realpathSync(projectDir));
  assert.deepEqual(first.skipped.map(item => item.reason), []);
  assert.equal(first.snapshot.sessions.filter(s => s.agent === 'Codex').length, 2);
  assert.equal(first.snapshot.sessions.filter(s => s.agent === '豆包').length, 2);
  for (const binding of first.snapshot.cliBindings) {
    assert.equal(binding.cliSession, 'auto');
    assert.equal(binding.workdir, realpathSync(projectDir));
  }

  // 手动改一个绑定，再次运行不能覆盖
  const codexMaster = first.added.find(a => a.adapter === 'codex').masterSession;
  mw.bindCli({ id: space.id, session: codexMaster, adapter: 'codex', cliSession: 'manual-thread-123', workdir: projectDir });
  const second = mw.autoOnboardLocalAgents({ id: space.id, candidates, defaultWorkdir: root });
  assert.equal(second.added.length, 0);
  assert.equal(mw.cliBinding({ session: codexMaster }).cliSession, 'manual-thread-123');

  // 用户把 Codex 分组改名移走后：自动重扫不复活（尊重手动改动），手动扫描可重新补入
  const codexWorker = first.added.find(a => a.adapter === 'codex').workerSession;
  mw.editSession({ id: space.id, session: codexMaster, name: codexMasterName(mw, space.id, codexMaster), agent: '自定义改名组' });
  mw.editSession({ id: space.id, session: codexWorker, name: codexMasterName(mw, space.id, codexWorker), agent: '自定义改名组' });
  const autoThird = mw.autoOnboardLocalAgents({ id: space.id, candidates, defaultWorkdir: root });
  assert.equal(autoThird.added.filter(a => a.adapter === 'codex').length, 0);
  assert.ok(autoThird.skipped.some(s => s.adapter === 'codex' && s.reason === 'previously-removed'));
  const manualThird = mw.autoOnboardLocalAgents({ id: space.id, candidates, manual: true, defaultWorkdir: root });
  assert.equal(manualThird.added.filter(a => a.adapter === 'codex').length, 1);

  // 开关持久化
  mw.setLocalAgentAuto({ enabled: false });
  mw.close();
  mw = openMw(file);
  assert.equal(mw.getLocalAgentAuto(), false);
  const disabledAuto = mw.autoOnboardLocalAgents({ id: space.id, candidates: candidates.slice(0, 0) });
  assert.equal(disabledAuto.enabled, false);
  assert.throws(() => mw.setLocalAgentAuto({ enabled: 'yes' }), /布尔值/);
});

function codexMasterName(mw, spaceId, sessionId) {
  return mw.get(spaceId).sessions.find(s => s.id === sessionId).name;
}
