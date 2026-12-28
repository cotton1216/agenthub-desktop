import { readdir, stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 工作区看板：把 ~/worktrees 下的工作树按状态分成四列泳道。
 *
 * 设计要点：
 * 1. 数据源以文件系统 + git 为主（Hub 库里的会话 cwd 往往不落在 worktrees 下，不能作主源）；
 * 2. 每个目录只跑一条 bash，把分支/最后提交/dirty/ahead/远端仓名一次取回，避免 4×N 次进程创建；
 * 3. 分类逻辑抽成纯函数 classifyWorktree，便于单测与后续移动端复用。
 */

export const LANES = ['running', 'todo', 'idle', 'cleanup'];

export const LANE_TITLES = {
  running: '进行中',
  todo: '待处理',
  idle: '空闲',
  cleanup: '待清理',
};

export const LANE_HINTS = {
  running: '最近有提交',
  todo: '未提交 / 未推送',
  idle: '最近提交、无需跟进',
  cleanup: '失效 / detached / 久未更新',
};

const ACTIVE_MS = 15 * 60 * 1000;
const STALE_MS = 30 * 24 * 60 * 60 * 1000;

/** 默认工作树根目录，可用 AGENTHUB_WORKTREES_DIR 覆盖（测试与多仓布局用） */
export function defaultWorktreesRoot(env = process.env) {
  const fromEnv = env.AGENTHUB_WORKTREES_DIR;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return join(env.HOME || homedir(), 'worktrees');
}

/** 从远端地址取仓库名：git@github.com:cotton1216/compere-desktop.git -> compere-desktop */
export function repoNameFromRemote(remote) {
  const raw = typeof remote === 'string' ? remote.trim() : '';
  if (!raw) return '';
  const cleaned = raw.replace(/\/+$/, '').replace(/\.git$/, '');
  const last = cleaned.split(/[/:]/).filter(Boolean).pop() || '';
  return last;
}

/** 仓库短名：长仓库名只留最后两段（agent-platform-api-v2 -> api-v2），便于卡片徽标排版 */
const GENERIC_REPO_WORDS = new Set(['agent', 'platform', 'ai', 'compere', 'app', 'new', 'hub']);

export function shortRepoName(repo) {
  const raw = String(repo || '').trim();
  if (!raw) return '';
  const parts = raw.split('-').filter(Boolean);
  const meaningful = parts.filter(part => !GENERIC_REPO_WORDS.has(part.toLowerCase()));
  const picked = (meaningful.length ? meaningful : parts).slice(-2);
  return picked.join('-');
}

/**
 * 目录名 -> { repo, feature }。兼容两种历史命名：wt-<仓库>-<功能> 与 wt_<仓库>_<功能>。
 * 仓库名自身含连字符（dsh-Go、agent-platform-api-v2）时优先用 git 远端解析出的仓库名做前缀匹配。
 */
export function splitWorktreeName(name, knownRepo = '') {
  const raw = typeof name === 'string' ? name.trim() : '';
  if (!raw) return { repo: '', feature: '' };
  const stripped = raw.replace(/^wt[-_]/, '');
  // 历史命名 wt_<仓库>_<功能> 一律用下划线分隔仓库与功能，优先按 _ 拆（功能名内部可再含 _ 或 -）
  const underscore = stripped.split('_');
  if (underscore.length >= 2 && underscore[0]) {
    return { repo: underscore[0], feature: underscore.slice(1).join('_') };
  }
  if (knownRepo) {
    const prefix = stripped.toLowerCase();
    for (const sep of ['-', '_']) {
      const head = knownRepo.toLowerCase() + sep;
      if (prefix.startsWith(head) && prefix.length > head.length) {
        return { repo: knownRepo, feature: stripped.slice(head.length) };
      }
    }
  }
  const match = stripped.match(/^(.+?)-(.+)$/);
  if (match) return { repo: match[1], feature: match[2] };
  return { repo: stripped, feature: '' };
}

/**
 * 泳道分类纯函数。优先级：坏掉/游离/太久没动 -> cleanup；最近有提交 -> running；
 * 有未提交或未推送 -> todo；其余 idle。
 */
export function classifyWorktree(item, { now = Date.now(), activeMs = ACTIVE_MS, staleMs = STALE_MS } = {}) {
  const reasons = [];
  if (item?.error) reasons.push(item.error);
  if (item?.detached) reasons.push('detached');
  if (reasons.length) return { lane: 'cleanup', reasons };

  const last = Number(item?.lastCommit || 0) * 1000;
  if (!last) return { lane: 'cleanup', reasons: ['无提交记录'] };
  const age = now - last;

  if (age > staleMs) return { lane: 'cleanup', reasons: [`${Math.floor(age / 86400000)} 天无提交`] };
  if (age <= activeMs) return { lane: 'running', reasons: ['最近有提交'] };

  const ahead = Number(item?.ahead || 0);
  const dirty = Number(item?.dirty || 0);
  if (ahead > 0) reasons.push(`未推送 ${ahead}`);
  if (dirty > 0) reasons.push(dirty > 1 ? `未提交 ${dirty} 个文件` : '未提交');
  if (reasons.length) return { lane: 'todo', reasons };
  return { lane: 'idle', reasons: [] };
}

const GIT_PROBE = `
cd "$1" 2>/dev/null || { printf '{"error":"目录不可访问"}'; exit 0; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { printf '{"error":"不是 git 仓库"}'; exit 0; }
b=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')
t=$(git log -1 --format=%ct 2>/dev/null || echo '')
d=$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')
a=$(git rev-list --count HEAD --not --remotes=origin 2>/dev/null || echo '')
u=$(git config --get remote.origin.url 2>/dev/null || echo '')
printf '{"branch":"%s","lastCommit":"%s","dirty":"%s","ahead":"%s","remote":"%s"}' "$b" "$t" "$d" "$a" "$u"
`;

/** 单目录 git 探针（可注入替换，便于测试） */
export async function readGitState(dir, { exec = execFile, timeoutMs = 8000 } = {}) {
  return new Promise(resolveExec => {
    exec('bash', ['-c', GIT_PROBE, 'probe', dir], { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error) return resolveExec({ error: 'git 读取失败' });
      const text = String(stdout || '').trim();
      if (!text) return resolveExec({ error: 'git 无输出' });
      try {
        const parsed = JSON.parse(text);
        return resolveExec(parsed);
      } catch {
        return resolveExec({ error: 'git 输出无法解析' });
      }
    });
  });
}

async function mapLimited(items, limit, worker) {
  const out = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      out[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return out;
}

/**
 * 扫描工作树根目录并返回泳道视图数据。
 * 兼容两类目录：wt-* 工作树（常规功能开发）与隔离副本（detached / 临时目录）。
 */
export async function scanWorktreeBoard({ root, concurrency = 8, now = Date.now(), maxEntries = 600, git = readGitState } = {}) {
  const base = root || defaultWorktreesRoot();
  let entries;
  try {
    entries = await readdir(base, { withFileTypes: true });
  } catch (error) {
    return {
      root: base,
      scannedAt: now,
      total: 0,
      lanes: { running: [], todo: [], idle: [], cleanup: [] },
      stats: { running: 0, todo: 0, idle: 0, cleanup: 0, recent7d: 0, unpushed: 0, dirty: 0, broken: 0 },
      error: error?.code === 'ENOENT' ? '工作树目录不存在' : '工作树目录不可读取',
    };
  }

  const dirs = [];
  for (const entry of entries) {
    if (dirs.length >= maxEntries) break;
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    if (entry.name.startsWith('.')) continue;
    dirs.push(entry.name);
  }
  dirs.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));

  const cards = await mapLimited(dirs, concurrency, async name => {
    const path = join(base, name);
    let mtime = 0;
    try {
      mtime = (await stat(path)).mtimeMs;
    } catch {}
    const state = await git(path);
    const remote = state?.remote || '';
    const parsed = splitWorktreeName(name, repoNameFromRemote(remote));
    const repoFull = repoNameFromRemote(remote) || parsed.repo || name;
    // feature 落到 main/master 这类主分支名时没有辨识度，退回目录名（去 wt 前缀）
    const feature = (!parsed.feature || ['main', 'master', 'dev', 'test'].includes(parsed.feature))
      ? name.replace(/^wt[-_]/, '')
      : parsed.feature;
    const item = {
      name,
      path,
      repo: repoFull,
      repoShort: shortRepoName(repoFull),
      feature,
      branch: state?.branch || '',
      detached: !state?.branch || state?.branch === 'HEAD',
      lastCommit: Number(state?.lastCommit || 0),
      dirty: Number(state?.dirty || 0),
      ahead: Number(state?.ahead || 0),
      remote,
      error: state?.error || '',
      mtime,
    };
    const { lane, reasons } = classifyWorktree(item, { now });
    return { ...item, lane, reasons };
  });

  const lanes = { running: [], todo: [], idle: [], cleanup: [] };
  for (const card of cards) lanes[card.lane].push(card);

  const byRecency = (a, b) => (Number(b.lastCommit) - Number(a.lastCommit)) || a.name.localeCompare(b.name);
  for (const lane of LANES) lanes[lane].sort(byRecency);

  const recent7d = cards.filter(card => card.lastCommit && now - card.lastCommit * 1000 < 7 * 86400000).length;
  const unpushed = cards.filter(card => card.ahead > 0).length;
  const dirty = cards.filter(card => card.dirty > 0).length;
  const broken = cards.filter(card => card.error).length;

  return {
    root: base,
    scannedAt: now,
    total: cards.length,
    lanes,
    stats: {
      running: lanes.running.length,
      todo: lanes.todo.length,
      idle: lanes.idle.length,
      cleanup: lanes.cleanup.length,
      recent7d,
      unpushed,
      dirty,
      broken,
    },
  };
}

/** 看板内的关键字过滤（功能名 / 仓库 / 分支 / 路径） */
export function filterWorktreeBoard(board, keyword) {
  const query = String(keyword || '').trim().toLowerCase();
  if (!query) return board;
  const match = card => [card.feature, card.repo, card.branch, card.path, card.name]
    .some(value => String(value || '').toLowerCase().includes(query));
  const lanes = {};
  for (const lane of LANES) lanes[lane] = (board.lanes[lane] || []).filter(match);
  return { ...board, lanes, keyword: query };
}

export function boardFileLabel(board) {
  const root = String(board?.root || '');
  const home = homedir();
  return root.startsWith(home) ? '~' + root.slice(home.length) : root || '~/worktrees';
}

