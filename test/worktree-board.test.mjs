import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyWorktree,
  splitWorktreeName,
  repoNameFromRemote,
  filterWorktreeBoard,
  scanWorktreeBoard,
} from '../src/worktree-board.mjs';

const HOUR = 3600 * 1000;

test('classifyWorktree：坏掉 / detached / 久未更新 都进待清理', () => {
  const now = Date.now();
  assert.equal(classifyWorktree({ error: '不是 git 仓库' }, { now }).lane, 'cleanup');
  assert.equal(classifyWorktree({ detached: true, lastCommit: now / 1000 }, { now }).lane, 'cleanup');
  assert.equal(classifyWorktree({ lastCommit: (now - 40 * 86400000) / 1000 }, { now }).lane, 'cleanup');
  assert.equal(classifyWorktree({ lastCommit: 0 }, { now }).lane, 'cleanup');
});

test('classifyWorktree：最近有提交 -> 进行中，未提交/未推送 -> 待处理，其余 -> 空闲', () => {
  const now = Date.now();
  assert.equal(classifyWorktree({ lastCommit: (now - 2 * 60 * 1000) / 1000 }, { now }).lane, 'running');
  const todo = classifyWorktree({ lastCommit: (now - 3 * HOUR) / 1000, dirty: 2 }, { now });
  assert.equal(todo.lane, 'todo');
  assert.ok(todo.reasons.some(reason => reason.includes('未提交')));
  assert.equal(classifyWorktree({ lastCommit: (now - 3 * HOUR) / 1000, ahead: 3 }, { now }).lane, 'todo');
  assert.equal(classifyWorktree({ lastCommit: (now - 2 * 86400000) / 1000 }, { now }).lane, 'idle');
});

test('splitWorktreeName 兼容 wt- 与 wt_ 两种历史命名', () => {
  assert.deepEqual(splitWorktreeName('wt_agent-platform-api-v2_access-member-create', 'agent-platform-api-v2'),
    { repo: 'agent-platform-api-v2', feature: 'access-member-create' });
  assert.deepEqual(splitWorktreeName('wt_agenthub-desktop_main'), { repo: 'agenthub-desktop', feature: 'main' });
  assert.deepEqual(splitWorktreeName('wt-agenthub-desktop-session-title'), { repo: 'agenthub', feature: 'desktop-session-title' });
  assert.deepEqual(splitWorktreeName('r02-drafts.4AOrjR8p'), { repo: 'r02', feature: 'drafts.4AOrjR8p' });
});

test('repoNameFromRemote 支持 https/ssh 形式', () => {
  assert.equal(repoNameFromRemote('git@github.com:cotton1216/compere-desktop.git'), 'compere-desktop');
  assert.equal(repoNameFromRemote('https://github.com/x/y.git'), 'y');
  assert.equal(repoNameFromRemote(''), '');
});

test('filterWorktreeBoard 按功能名/分支/路径过滤且不动原对象', () => {
  const board = {
    root: '/tmp/wt',
    lanes: {
      running: [],
      todo: [{ feature: '会话改名', repo: 'compere-desktop', branch: 'feat-title', path: '/tmp/wt/a', name: 'a' }],
      idle: [{ feature: '支付回调', repo: 'api', branch: 'feat-pay', path: '/tmp/wt/b', name: 'b' }],
      cleanup: [],
    },
  };
  const hit = filterWorktreeBoard(board, '支付');
  assert.equal(hit.lanes.idle.length, 1);
  assert.equal(hit.lanes.todo.length, 0);
  assert.equal(board.lanes.todo.length, 1, '原 board 不应被修改');
  assert.equal(filterWorktreeBoard(board, '').lanes.todo.length, 1);
});

test('scanWorktreeBoard 汇总泳道与统计（注入假 git 探针，不依赖真实仓库）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wt-board-'));
  try {
    const now = Date.now();
    await mkdir(join(root, 'wt-alpha-feat-a'));
    await mkdir(join(root, 'wt-beta-feat-b'));
    await mkdir(join(root, 'wt-gamma-dead'));
    await mkdir(join(root, 'isolated-copy'));
    await writeFile(join(root, 'plain.txt'), 'x');

    const fakeGit = path => {
      if (path.endsWith('wt-alpha-feat-a')) {
        return { branch: 'feat-a', lastCommit: String(Math.floor((now - 3 * HOUR) / 1000)), dirty: '2', ahead: '1', remote: 'git@github.com:me/alpha.git' };
      }
      if (path.endsWith('wt-beta-feat-b')) {
        return { branch: 'feat-b', lastCommit: String(Math.floor((now - 2 * 86400000) / 1000)), dirty: '0', ahead: '0', remote: 'git@github.com:me/beta.git' };
      }
      if (path.endsWith('wt-gamma-dead')) return { error: '不是 git 仓库' };
      return { error: '不是 git 仓库' };
    };

    const board = await scanWorktreeBoard({ root, git: fakeGit, now });
    assert.equal(board.total, 4, '只统计目录，跳过普通文件');
    assert.equal(board.lanes.todo.length, 1);
    assert.equal(board.lanes.idle.length, 1);
    assert.equal(board.lanes.cleanup.length, 2);
    assert.equal(board.lanes.running.length, 0);
    assert.equal(board.stats.unpushed, 1);
    assert.equal(board.stats.dirty, 1);
    assert.equal(board.stats.broken, 2);

    const [todoCard] = board.lanes.todo;
    assert.equal(todoCard.repo, 'alpha');
    assert.equal(todoCard.feature, 'feat-a');
    assert.equal(todoCard.branch, 'feat-a');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('scanWorktreeBoard 根目录不存在时给出可读错误', async () => {
  const board = await scanWorktreeBoard({ root: join(tmpdir(), 'wt-board-missing-xyz'), git: async () => ({ error: 'x' }) });
  assert.equal(board.total, 0);
  assert.equal(board.error, '工作树目录不存在');
});
