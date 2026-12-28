import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { resolveDataHome } from '../src/data-home.mjs';

async function tempHome() {
  return mkdtemp(join(tmpdir(), 'compere-home-'));
}

test('显式 COMPERE_HOME 优先且不触发旧目录迁移', async () => {
  const home = await tempHome();
  try {
    const custom = join(home, 'custom');
    const legacy = join(home, 'Library', 'Application Support', 'AgentHubDev');
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, 'marker.txt'), 'old');
    assert.equal(resolveDataHome({ env: { COMPERE_HOME: custom }, home, os: 'darwin' }), custom);
    assert.equal(existsSync(custom), false);
    assert.equal(await readFile(join(legacy, 'marker.txt'), 'utf8'), 'old');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('COMPERE_HOME 优先于旧 AGENTHUB_HOME，旧名仍可回退', async () => {
  const home = await tempHome();
  try {
    const next = join(home, 'next');
    const legacy = join(home, 'legacy');
    assert.equal(resolveDataHome({ env: { COMPERE_HOME: next, AGENTHUB_HOME: legacy }, home, os: 'darwin' }), next);
    assert.equal(resolveDataHome({ env: { AGENTHUB_HOME: legacy }, home, os: 'darwin' }), legacy);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('无旧数据时默认使用家目录 .compere', async () => {
  const home = await tempHome();
  try {
    assert.equal(resolveDataHome({ env: {}, home, os: 'darwin' }), join(home, '.compere'));
    assert.equal(resolveDataHome({ env: {}, home, os: 'linux' }), join(home, '.compere'));
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('检测到旧 AgentHubDev 目录时自动迁移到 ~/.compere', async () => {
  const home = await tempHome();
  try {
    const legacy = join(home, 'Library', 'Application Support', 'AgentHubDev');
    const target = join(home, '.compere');
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, 'credentials.json'), '{"operator":"x"}');
    await mkdir(join(legacy, 'nested'));
    await writeFile(join(legacy, 'nested', 'state.txt'), 'kept');
    assert.equal(resolveDataHome({ env: {}, home, os: 'darwin' }), target);
    assert.equal(existsSync(legacy), false);
    assert.equal(await readFile(join(target, 'credentials.json'), 'utf8'), '{"operator":"x"}');
    assert.equal(await readFile(join(target, 'nested', 'state.txt'), 'utf8'), 'kept');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('检测到上一次默认目录 ~/.agenthub 时自动迁移到 ~/.compere（全平台）', async () => {
  for (const os of ['darwin', 'linux']) {
    const home = await tempHome();
    try {
      const previous = join(home, '.agenthub');
      const target = join(home, '.compere');
      await mkdir(previous, { recursive: true });
      await writeFile(join(previous, 'agenthub.sqlite'), 'db');
      assert.equal(resolveDataHome({ env: {}, home, os }), target);
      assert.equal(existsSync(previous), false);
      assert.equal(await readFile(join(target, 'agenthub.sqlite'), 'utf8'), 'db');
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
});

test('新目录已有数据时不覆盖旧目录', async () => {
  const home = await tempHome();
  try {
    const legacy = join(home, 'Library', 'Application Support', 'AgentHubDev');
    const target = join(home, '.compere');
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, 'old.txt'), 'old');
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'new.txt'), 'new');
    assert.equal(resolveDataHome({ env: {}, home, os: 'darwin' }), target);
    assert.equal(await readFile(join(target, 'new.txt'), 'utf8'), 'new');
    assert.equal(await readFile(join(legacy, 'old.txt'), 'utf8'), 'old');
    assert.equal(existsSync(join(target, 'old.txt')), false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('~/.compere 已有数据时不覆盖 ~/.agenthub 旧目录', async () => {
  const home = await tempHome();
  try {
    const previous = join(home, '.agenthub');
    const target = join(home, '.compere');
    await mkdir(previous, { recursive: true });
    await writeFile(join(previous, 'old.txt'), 'old');
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'new.txt'), 'new');
    assert.equal(resolveDataHome({ env: {}, home, os: 'linux' }), target);
    assert.equal(await readFile(join(target, 'new.txt'), 'utf8'), 'new');
    assert.equal(await readFile(join(previous, 'old.txt'), 'utf8'), 'old');
    assert.equal(existsSync(join(target, 'old.txt')), false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test('新目录为空目录时可用旧数据补齐迁移', async () => {
  const home = await tempHome();
  try {
    const legacy = join(home, 'Library', 'Application Support', 'AgentHubDev');
    const target = join(home, '.compere');
    await mkdir(legacy, { recursive: true });
    await writeFile(join(legacy, 'old.txt'), 'old');
    await mkdir(target, { recursive: true });
    assert.equal(resolveDataHome({ env: {}, home, os: 'darwin' }), target);
    assert.equal(await readFile(join(target, 'old.txt'), 'utf8'), 'old');
    assert.equal(existsSync(legacy), false);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
