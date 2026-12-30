import test from 'node:test';
import assert from 'node:assert/strict';
import { workdirSummaryModel } from '../desktop/mw/components/resume-workdir-model.mjs';

test('同机源目录存在（source-cwd）：绿色「沿用会话目录」，路径直接可见且零选择', () => {
  const m = workdirSummaryModel({
    sourceCwd: '/Users/binny/Documents/ChatGPT/运维',
    preview: {
      workdirReady: true, workdirError: '', workdirSource: 'source-cwd', workdirAutoCreate: false,
      suggestedWorkdir: '/Users/binny/Documents/ChatGPT/运维',
      target: { resolvedWorkdir: '/Users/binny/Documents/ChatGPT/运维', exists: true },
    },
  });
  assert.equal(m.tone, 'source');
  assert.match(m.chip, /沿用会话目录/);
  assert.equal(m.path, '/Users/binny/Documents/ChatGPT/运维');
  assert.match(m.detail, /无需选择/);
  assert.equal(m.autoCreate, false);
});

test('跨机目录在主目录外失效（auto-fallback）：提示自动准备隔离恢复目录', () => {
  const m = workdirSummaryModel({
    sourceCwd: '/Users/xiaoxu/Projects/demo',
    preview: {
      workdirReady: false,
      workdirError: '目标目录不存在：/Users/xiaoxu/Projects/demo',
      workdirSource: 'auto-fallback', workdirAutoCreate: true,
      suggestedWorkdir: '/Users/binny/Compere/恢复/demo-20261230-2200',
      target: { resolvedWorkdir: '/Users/binny/Compere/恢复/demo-20261230-2200', exists: false },
    },
  });
  assert.equal(m.tone, 'auto');
  assert.match(m.chip, /自动准备隔离/);
  assert.match(m.path, /Compere\/恢复/);
  assert.equal(m.autoCreate, true);
});

test('会话无 cwd（auto）：提示将在 ~/Compere/恢复 自动创建', () => {
  const m = workdirSummaryModel({
    preview: {
      workdirReady: false, workdirError: '目标目录不存在：/Users/binny/Compere/恢复/云端会话-20261230-2200',
      workdirSource: 'auto', workdirAutoCreate: true,
      suggestedWorkdir: '/Users/binny/Compere/恢复/云端会话-20261230-2200',
    },
  });
  assert.equal(m.tone, 'auto');
  assert.match(m.chip, /自动创建恢复目录/);
  assert.match(m.detail, /Compere\/恢复/);
});

test('源 cwd 缺失但在主目录内（source-cwd，执行时自动创建）：不误报硬错误', () => {
  const m = workdirSummaryModel({
    sourceCwd: '/Users/binny/Documents/ChatGPT/运维',
    preview: {
      workdirReady: false, workdirError: '目标目录不存在：/Users/binny/Documents/ChatGPT/运维',
      workdirSource: 'source-cwd', workdirAutoCreate: false,
      suggestedWorkdir: '/Users/binny/Documents/ChatGPT/运维',
    },
  });
  assert.equal(m.tone, 'auto');
  assert.match(m.chip, /将自动创建/);
  assert.equal(m.path, '/Users/binny/Documents/ChatGPT/运维');
});

test('手动填写目录：优先展示 manual，即使预检尚未返回', () => {
  const m = workdirSummaryModel({ manualWorkdir: '/Users/binny/Work/demo', sourceCwd: '/Users/binny/Documents/old' });
  assert.equal(m.tone, 'manual');
  assert.match(m.chip, /已手动指定/);
  assert.equal(m.path, '/Users/binny/Work/demo');
  assert.equal(m.manual, true);
});

test('手动选择主目录外路径且预检报错：标红 error 并透出安全原因', () => {
  const m = workdirSummaryModel({
    manualWorkdir: '/Volumes/External/demo',
    preview: {
      workdirReady: false,
      workdirError: '目标目录必须在当前用户主目录（/Users/binny）下，不能选择主目录之外的路径：/Volumes/External/demo',
      workdirSource: 'explicit', workdirAutoCreate: false, suggestedWorkdir: '/Volumes/External/demo',
    },
  });
  assert.equal(m.tone, 'error');
  assert.match(m.chip, /主目录/);
  assert.match(m.detail, /主目录/);
});

test('预检未返回但有源 cwd：pending 即时展示会话目录，不武断断言存在', () => {
  const m = workdirSummaryModel({ sourceCwd: '/Users/binny/Documents/ChatGPT/运维', previewLoading: true });
  assert.equal(m.tone, 'pending');
  assert.equal(m.path, '/Users/binny/Documents/ChatGPT/运维');
  assert.match(m.chip, /校验/);
});

test('预检未返回且无 cwd：pending 说明全自动，路径留空', () => {
  const m = workdirSummaryModel({});
  assert.equal(m.tone, 'pending');
  assert.equal(m.path, '');
  assert.match(m.detail, /无需手动选择/);
});

test('预检返回未知硬错误（如权限）：error 并透出原文', () => {
  const m = workdirSummaryModel({
    preview: {
      workdirReady: false, workdirError: '自动创建工作目录失败：EACCES: permission denied, mkdir',
      workdirSource: 'auto', workdirAutoCreate: true, suggestedWorkdir: '/Users/binny/Compere/恢复/x',
    },
  });
  assert.equal(m.tone, 'error');
  assert.match(m.detail, /EACCES/);
});
