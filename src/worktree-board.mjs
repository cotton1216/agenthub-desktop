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

/* ---------------------------------------------------------------------------
 * 人的视角：项目管理阶段（在做 / 待合并 / 已完成 / 停滞）
 * 判定不看「目录里最后一次提交是什么时候」（新建工作树会继承主干提交，虚高），
 * 只看这个工作树相对主干有没有自己的工作量：own(独占提交) / dirty(未提交) / 未推送。
 * ------------------------------------------------------------------------- */

export const STAGES = ['doing', 'review', 'done', 'stuck'];

export const STAGE_TITLES = {
  doing: '在做',
  review: '待合并',
  done: '已完成',
  stuck: '停滞',
};

export const STAGE_HINTS = {
  doing: '手上还在改',
  review: '改完了，等合并',
  done: '已并入主干',
  stuck: '久未推进，可收尾',
};

const DONE_WINDOW_DAYS = 7;
const STUCK_DAYS = 14;

/** 提交前缀 -> 人认识的类型 */
const KIND_RULES = [
  ['fix', /^(fix|hotfix|bugfix)(\(|:|：|\s)/i, /^(修复|修正|修好|bug)/],
  ['feat', /^(feat|feature)(\(|:|：|\s)/i, /^(新增|新功能|功能|支持|实现)/],
  ['docs', /^(docs?|chore|refactor|test|ci|build|style|perf|release)(\(|:|：|\s)/i, /^(文档|重构|测试|构建|发布|优化构建)/],
];

export function subjectKind(subject) {
  const text = String(subject || '').trim();
  if (!text) return 'other';
  for (const [kind, en, zh] of KIND_RULES) {
    if (en.test(text) || zh.test(text)) return kind;
  }
  return 'other';
}

export const KIND_TITLES = { feat: '需求', fix: '缺陷', docs: '维护', other: '事项' };

/** 英文 feature 名 -> 可读词组：ci-flaky-tests -> CI flaky tests */
const ACRONYMS = new Set(['ci', 'cd', 'api', 'ui', 'ux', 'io', 'id', 'pr', 'mr', 'db', 'sql', 'md', 'h5', 'ios', 'ai', 'cli', 'sdk', 'url', 'jwt', 'ws', 'ota', 'apk', 'gpu', 'cpu', 'mcp', 'acp', 'wbs', 'adp', 'dsh', 'cos', 'cdn', 'sso', 'rbac']);

export function prettyFeature(feature) {
  const raw = String(feature || '').trim();
  if (!raw) return '';
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw;
  const words = raw.split(/[-_]+/).filter(Boolean);
  return words.map(word => {
    const lower = word.toLowerCase();
    if (ACRONYMS.has(lower)) return lower.toUpperCase();
    if (lower === 'ixd' || lower === 'iphone') return word;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  }).join(' ').replace(/\bCi\b/g, 'CI').replace(/\bApi\b/g, 'API').replace(/\bUi\b/g, 'UI');
}

/**
 * 阶段判定。返回 { stage, reason }，reason 是一句人话，直接可以显示在卡片上。
 */
export function classifyStage(item, { now = Date.now(), doneDays = DONE_WINDOW_DAYS, stuckDays = STUCK_DAYS } = {}) {
  if (item?.error) return { stage: 'stuck', reason: item.error };
  const own = Number(item?.own || 0);
  const dirty = Number(item?.dirty || 0);
  const ahead = Number(item?.ahead || 0);
  const last = Number(item?.lastCommit || 0) * 1000;
  const ageDays = last ? (now - last) / 86400000 : 999;

  if (dirty > 0) return { stage: 'doing', reason: dirty > 1 ? `改动了 ${dirty} 个文件，还没提交` : '有改动还没提交' };
  if (ahead > 0) return { stage: 'review', reason: `已提交 ${ahead} 个，还没推送` };
  if (own > 0) {
    return item?.merged
      ? { stage: ageDays <= doneDays ? 'done' : 'done', reason: '已并入主干' }
      : { stage: 'review', reason: `分支有 ${own} 个提交，待合并` };
  }
  // 没有任何独占工作量：要么是刚建的空分支，要么是已经合完的旧工作树
  if (ageDays > stuckDays) return { stage: 'stuck', reason: `${Math.floor(ageDays)} 天没动，可清理` };
  return item?.merged ? { stage: 'done', reason: '已并入主干' } : { stage: 'stuck', reason: '没有独立改动' };
}

const GIT_PROBE = `cd "$1" 2>/dev/null || { printf '{"error":"目录不可访问"}'; exit 0; }
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { printf '{"error":"不是 git 仓库"}'; exit 0; }
b=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')
t=$(git log -1 --format=%ct 2>/dev/null || echo '')
d=$(git status --porcelain 2>/dev/null | wc -l | tr -d ' ')
a=$(git rev-list --count HEAD --not --remotes=origin 2>/dev/null || echo '')
u=$(git config --get remote.origin.url 2>/dev/null || echo '')
base=$(git rev-parse --verify --quiet origin/main || git rev-parse --verify --quiet origin/master || echo '')
o=''
w=''
if [ -n "$base" ]; then
  o=$(git rev-list --count "$base"..HEAD 2>/dev/null || echo '')
  w=$(git rev-list --count --since='7 days ago' "$base"..HEAD 2>/dev/null || echo '')
fi
m=$(git merge-base --is-ancestor HEAD origin/main 2>/dev/null && echo 1 || { git merge-base --is-ancestor HEAD origin/dev 2>/dev/null && echo 1 || echo 0; })
s=$(git log -8 --no-merges --format=%s 2>/dev/null | base64 2>/dev/null | tr -d '\\n')
printf '{"branch":"%s","lastCommit":"%s","dirty":"%s","ahead":"%s","remote":"%s","own":"%s","week":"%s","subjectsBase64":"%s","mergedMain":"%s"}' "$b" "$t" "$d" "$a" "$u" "$o" "$w" "$s" "$m"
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
        if (parsed.subjectsBase64 !== undefined) {
          try {
            parsed.subjects = Buffer.from(String(parsed.subjectsBase64 || ''), 'base64')
              .toString('utf8').split('\n').map(line => line.trim()).filter(Boolean);
          } catch {
            parsed.subjects = [];
          }
          delete parsed.subjectsBase64;
        }
        if (parsed.mergedMain !== undefined) {
          parsed.merged = String(parsed.mergedMain) === '1';
          delete parsed.mergedMain;
        }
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
export async function scanWorktreeBoard({ root, concurrency = 8, now = Date.now(), maxEntries = 600, git = readGitState, onProgress = null } = {}) {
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

  const report = patch => {
    try { onProgress?.({ total: dirs.length, done: 0, current: '', ...patch }); } catch {}
  };
  report({ phase: 'scan', total: dirs.length, done: 0, current: '' });
  let done = 0;

  const cards = await mapLimited(dirs, concurrency, async name => {
    try {
      return await readOne(name);
    } finally {
      done += 1;
      report({ phase: 'scan', total: dirs.length, done, current: name });
    }
  });

  async function readOne(name) {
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
      own: Number(state?.own || 0),
      week: Number(state?.week || 0),
      merged: Boolean(state?.merged),
      subjects: Array.isArray(state?.subjects) ? state.subjects : [],
      remote,
      error: state?.error || '',
      mtime,
    };
    const { lane, reasons } = classifyWorktree(item, { now });
    const { stage, reason: stageReason } = classifyStage(item, { now });
    const latestSubject = item.subjects[0] || '';
    const kind = subjectKind(latestSubject);
    return {
      ...item,
      subjects: item.subjects.slice(0, 5),
      lane,
      reasons,
      stage,
      stageReason,
      kind,
      kindTitle: KIND_TITLES[kind] || '事项',
      title: prettyFeature(feature),
      latestSubject,
      weekCommits: item.week,
      ownCommits: item.own,
    };
  }

  const lanes = { running: [], todo: [], idle: [], cleanup: [] };
  for (const card of cards) lanes[card.lane].push(card);

  const stages = { doing: [], review: [], done: [], stuck: [] };
  for (const card of cards) stages[card.stage].push(card);

  report({ phase: 'summary', total: dirs.length, done: dirs.length, current: '' });
  const byRecency = (a, b) => (Number(b.lastCommit) - Number(a.lastCommit)) || a.name.localeCompare(b.name);
  for (const lane of LANES) lanes[lane].sort(byRecency);
  for (const stage of STAGES) stages[stage].sort(byRecency);

  const recent7d = cards.filter(card => card.lastCommit && now - card.lastCommit * 1000 < 7 * 86400000).length;
  const unpushed = cards.filter(card => card.ahead > 0).length;
  const dirty = cards.filter(card => card.dirty > 0).length;
  const broken = cards.filter(card => card.error).length;
  const weekCommits = cards.reduce((sum, card) => sum + Number(card.weekCommits || 0), 0);

  const projects = {};
  for (const card of cards) {
    const bucket = projects[card.repo] || (projects[card.repo] = {
      repo: card.repo, repoShort: card.repoShort, count: 0, doing: 0, review: 0, weekCommits: 0, lastCommit: 0, latestSubject: '',
    });
    bucket.count += 1;
    if (card.stage === 'doing') bucket.doing += 1;
    if (card.stage === 'review') bucket.review += 1;
    bucket.weekCommits += Number(card.weekCommits || 0);
    if (Number(card.lastCommit) > bucket.lastCommit) {
      bucket.lastCommit = Number(card.lastCommit);
      bucket.latestSubject = card.latestSubject || bucket.latestSubject;
    }
  }

  return {
    root: base,
    scannedAt: now,
    total: cards.length,
    lanes,
    stages,
    projects: Object.values(projects).sort((a, b) => b.lastCommit - a.lastCommit),
    stats: {
      running: lanes.running.length,
      todo: lanes.todo.length,
      idle: lanes.idle.length,
      cleanup: lanes.cleanup.length,
      doing: stages.doing.length,
      review: stages.review.length,
      done: stages.done.length,
      stuck: stages.stuck.length,
      weekCommits,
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
  const match = card => [card.feature, card.title, card.repo, card.branch, card.path, card.name, card.latestSubject]
    .some(value => String(value || '').toLowerCase().includes(query));
  const lanes = {};
  for (const lane of LANES) lanes[lane] = (board.lanes[lane] || []).filter(match);
  const stages = {};
  for (const stage of STAGES) stages[stage] = ((board.stages && board.stages[stage]) || []).filter(match);
  return { ...board, lanes, stages, keyword: query };
}

export function boardFileLabel(board) {
  const root = String(board?.root || '');
  const home = homedir();
  return root.startsWith(home) ? '~' + root.slice(home.length) : root || '~/worktrees';
}

