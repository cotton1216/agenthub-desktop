import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyWorktree,
  classifyStage,
  prettyFeature,
  subjectKind,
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

test('scanWorktreeBoard onProgress 报告统计过程：先 scan 0/N，逐个推进到 N/N，最后 summary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wt-board-progress-'));
  try {
    const now = Date.now();
    await mkdir(join(root, 'wt-a-f1'));
    await mkdir(join(root, 'wt-b-f2'));
    await mkdir(join(root, 'wt-c-f3'));
    const fakeGit = () => ({ branch: 'feat', lastCommit: String(Math.floor((now - HOUR) / 1000)), dirty: '0', ahead: '0', remote: 'git@github.com:me/a.git' });
    const events = [];
    await scanWorktreeBoard({ root, git: fakeGit, now, concurrency: 2, onProgress: e => events.push({ ...e }) });
    const scans = events.filter(e => e.phase === 'scan');
    assert.equal(scans[0].done, 0);
    assert.equal(scans[0].total, 3);
    const dones = scans.map(e => e.done);
    assert.deepEqual(dones, [...dones].sort((a, b) => a - b), 'done 单调递增');
    assert.equal(Math.max(...dones), 3);
    assert.equal(scans[Math.max(...dones) === 3 ? scans.length - 1 : 0].current.length > 0, true, '完成后带最近目录名');
    assert.equal(events[events.length - 1].phase, 'summary');
    assert.equal(events[events.length - 1].done, 3);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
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


test('classifyStage 站在人的视角：有未提交改动=在做，提交没推=待合并，并入主干=已完成，久无进展=停滞', () => {
  const now = Date.now();
  const recent = (now - 2 * HOUR) / 1000;
  assert.equal(classifyStage({ dirty: 3, own: 2, lastCommit: recent }, { now }).stage, 'doing');
  assert.equal(classifyStage({ dirty: 0, ahead: 4, own: 4, lastCommit: recent }, { now }).stage, 'review');
  assert.equal(classifyStage({ dirty: 0, ahead: 0, own: 5, merged: false, lastCommit: recent }, { now }).stage, 'review');
  assert.equal(classifyStage({ dirty: 0, ahead: 0, own: 5, merged: true, lastCommit: recent }, { now }).stage, 'done');
  assert.equal(classifyStage({ dirty: 0, ahead: 0, own: 0, merged: true, lastCommit: (now - 40 * 86400000) / 1000 }, { now }).stage, 'stuck');
  assert.equal(classifyStage({ error: '不是 git 仓库' }, { now }).stage, 'stuck');
  assert.match(classifyStage({ dirty: 3, own: 2, lastCommit: recent }, { now }).reason, /还没提交/);
});

test('prettyFeature 把目录里的英文功能名变成可读词组，中文原样保留', () => {
  assert.equal(prettyFeature('ci-flaky-tests'), 'CI Flaky Tests');
  assert.equal(prettyFeature('access-member-create'), 'Access Member Create');
  assert.equal(prettyFeature('acp-接入'), 'acp-接入');
  assert.equal(prettyFeature(''), '');
});

test('subjectKind 用提交前缀判断需求 / 缺陷 / 维护', () => {
  assert.equal(subjectKind('feat: 会话图片云端上传'), 'feat');
  assert.equal(subjectKind('feat(ui): 三端改名入口'), 'feat');
  assert.equal(subjectKind('fix: 修复登录失败'), 'fix');
  assert.equal(subjectKind('修复工作台弹窗偏移'), 'fix');
  assert.equal(subjectKind('docs: 记录验证结果'), 'docs');
  assert.equal(subjectKind('chore: 依赖升级'), 'docs');
  assert.equal(subjectKind('随便一条提交'), 'other');
});

test('scanWorktreeBoard 输出人的阶段与项目分组（注入假 git 探针）', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wt-stage-'));
  try {
    const now = Date.now();
    await mkdir(join(root, 'wt_alpha_doing'));
    await mkdir(join(root, 'wt_alpha_done'));

    const fakeGit = path => {
      if (path.endsWith('wt_alpha_doing')) {
        return {
          branch: 'feat-doing', lastCommit: String(Math.floor((now - HOUR) / 1000)),
          dirty: '1', ahead: '0', own: '2', week: '3', merged: false,
          remote: 'git@github.com:me/alpha.git', subjects: ['feat: 新增会话看板', 'docs: 补文档'],
        };
      }
      return {
        branch: 'feat-done', lastCommit: String(Math.floor((now - 2 * HOUR) / 1000)),
        dirty: '0', ahead: '0', own: '4', week: '4', merged: true,
        remote: 'git@github.com:me/alpha.git', subjects: ['fix: 修正会话时间戳'],
      };
    };

    const board = await scanWorktreeBoard({ root, git: fakeGit, now });
    assert.equal(board.stages.doing.length, 1);
    assert.equal(board.stages.done.length, 1);
    assert.equal(board.stages.doing[0].kind, 'feat');
    assert.equal(board.stages.done[0].kind, 'fix');
    assert.equal(board.stages.doing[0].latestSubject, 'feat: 新增会话看板');
    assert.equal(board.stages.doing[0].title, 'Doing');
    assert.equal(board.stats.doing, 1);
    assert.equal(board.stats.done, 1);
    assert.equal(board.stats.weekCommits, 7);
    assert.equal(board.projects.length, 1);
    assert.equal(board.projects[0].repo, 'alpha');
    assert.equal(board.projects[0].count, 2);

    const filtered = filterWorktreeBoard(board, '时间戳');
    assert.equal(filtered.stages.done.length, 1);
    assert.equal(filtered.stages.doing.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
