// 任务级 Git worktree 安全隔离与变更检查模块（自研实现，零第三方依赖）
// 安全不变量（借鉴 Antumi 设计思想重写）：
// 1. 建 worktree 前 caller 仓库必须已提交干净（untracked 未跟踪文件也算脏），记录固定 baseCommit；
// 2. 目录放 ~/worktrees/wt-<仓库>-<功能>（不覆盖任何已存在目录），分支保留永不强删；
// 3. 清理只在“可证明安全”时执行：无未提交/未跟踪文件、无嵌套 worktree、非主仓本体、HEAD 已被其他 ref 包含；永不使用 --force。
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { Fault } from './store.mjs';

function fault(status, message, code) {
  const e = new Fault(status, message);
  if (code) e.code = code;
  return e;
}

export function git(cwd, args, { allowFail = false } = {}) {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (allowFail) return null;
    const stderr = String(error?.stderr || error?.message || '').trim().slice(0, 300);
    throw fault(400, `git ${args[0] || ''} 执行失败：${stderr || '未知错误'}`);
  }
}

export function findRepoRoot(dir) {
  if (!dir || typeof dir !== 'string') return null;
  try {
    const out = git(dir, ['rev-parse', '--show-toplevel'], { allowFail: true });
    return out ? out.trim() : null;
  } catch {
    return null;
  }
}

function dirtyPaths(repoPath) {
  const raw = git(repoPath, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const entries = raw.split('\0').filter(Boolean);
  return entries.map(line => (line.length > 3 ? line.slice(3) : line)).slice(0, 12);
}

/** 校验仓库 HEAD 存在且工作区完全干净（含 untracked），返回 HEAD commit SHA */
export function committedHead(repoPath) {
  const root = findRepoRoot(repoPath);
  if (!root) throw fault(400, `路径不在 Git 仓库内：${repoPath}`, 'not-git-repo');
  const head = git(root, ['rev-parse', '--verify', 'HEAD'], { allowFail: true })?.trim();
  if (!head) throw fault(409, `仓库尚无提交（没有 HEAD），无法创建隔离工作树：${root}`, 'no-head');
  const raw = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const count = raw.split('\0').filter(Boolean).length;
  const dirty = dirtyPaths(root);
  if (count) {
    throw fault(409, `工作目录存在未提交或未跟踪改动（共 ${count} 项，含未跟踪文件），请先提交或 stash 后再启用独立工作树：${dirty.slice(0, 5).join('、')}`, 'repo-dirty');
  }
  return head;
}

function asciiSlug(text, fallback = 'task') {
  const s = String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  return s || fallback;
}

function dirSlug(text) {
  // 目录名沿用中文友好规范：wt-<仓库>-<功能>，剔除路径分隔符与特殊字符
  const s = String(text || 'task').trim().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
  return s || 'task';
}

export function defaultWorktreesRoot() {
  return join(homedir(), 'worktrees');
}

export function createTaskWorktree({ repoPath, feature = 'task', tag = '', rootDir } = {}) {
  const baseCommit = committedHead(repoPath); // 先脏检查，任何目录/分支创建都在此之后
  const repoRoot = findRepoRoot(repoPath);
  const baseDir = rootDir || defaultWorktreesRoot();
  mkdirSync(baseDir, { recursive: true });
  const repoName = dirSlug(basename(repoRoot));
  const featName = dirSlug(feature);
  const suffix = tag ? String(tag).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) : randomBytes(3).toString('hex');
  const slug = asciiSlug(feature, 'task');

  let targetPath = join(baseDir, `wt-${repoName}-${featName}-${suffix}`);
  let branch = `wt/${slug}-${suffix.toLowerCase()}`;
  // 永不覆盖已存在的目录：若重名自动追加随机短码
  let attempt = 0;
  while (existsSync(targetPath)) {
    attempt += 1;
    const extra = randomBytes(2).toString('hex');
    targetPath = join(baseDir, `wt-${repoName}-${featName}-${suffix}-${extra}`);
    branch = `wt/${slug}-${suffix.toLowerCase()}-${extra}`;
    if (attempt > 20) throw fault(409, '无法分配不冲突的工作树目录名', 'worktree-name-conflict');
  }
  git(repoRoot, ['worktree', 'add', '-b', branch, targetPath, baseCommit]);
  return { repoRoot: realpathSync(repoRoot), path: targetPath, branch, baseCommit };
}

function listWorktrees(repoRoot) {
  const raw = git(repoRoot, ['worktree', 'list', '--porcelain']);
  return raw.split('\n').filter(l => l.startsWith('worktree ')).map(l => resolve(l.slice(9).trim()));
}

/** 查看任务 worktree 相对固定 baseCommit 的变更（含已提交到任务分支的改动 + 未提交 + 未跟踪新文件） */
export function inspectWorktreeDiff({ path, baseCommit, maxPatchChars = 60000 } = {}) {
  if (!path || !existsSync(path)) return { exists: false, files: [], fileCount: 0, additions: 0, deletions: 0, patch: '' };
  const repoRoot = findRepoRoot(path);
  if (!repoRoot) return { exists: false, files: [], fileCount: 0, additions: 0, deletions: 0, patch: '' };
  const base = baseCommit || git(repoRoot, ['merge-base', 'HEAD', 'main'], { allowFail: true })?.trim() || git(path, ['rev-parse', 'HEAD~1'], { allowFail: true })?.trim();
  const headCommit = git(path, ['rev-parse', 'HEAD']).trim();
  if (!base) return { exists: true, path, baseCommit: null, headCommit, files: [], fileCount: 0, additions: 0, deletions: 0, patch: '', error: '缺少 baseCommit' };

  const filesMap = new Map();
  const nsRaw = git(path, ['diff', '--name-status', '-z', base]);
  const parts = nsRaw.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i].slice(0, 1);
    filesMap.set(parts[i + 1], { status, path: parts[i + 1] });
  }
  const untrackedRaw = git(path, ['ls-files', '--others', '--exclude-standard', '-z']);
  for (const p of untrackedRaw.split('\0').filter(Boolean)) {
    if (!filesMap.has(p)) filesMap.set(p, { status: 'A', path: p });
  }
  let additions = 0;
  let deletions = 0;
  for (const line of git(path, ['diff', '--numstat', base]).split('\n').filter(Boolean)) {
    const [a, d] = line.split('\t');
    additions += Number(a) || 0;
    deletions += Number(d) || 0;
  }
  const patchRaw = git(path, ['diff', '--stat', base]) + '\n' + git(path, ['diff', base]);
  const truncated = patchRaw.length > maxPatchChars;
  return {
    exists: true, path, baseCommit: base, headCommit,
    branch: git(path, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(),
    files: [...filesMap.values()].slice(0, 500),
    fileCount: filesMap.size,
    additions, deletions,
    patch: truncated ? patchRaw.slice(0, maxPatchChars) + '\n…（diff 已截断）' : patchRaw,
    truncated,
  };
}

/** 安全判据检查：返回 { safe, reasons }，绝不抛异常，供 UI 预览或清理前判断 */
export function worktreeSafetyCheck({ repoRoot, path }) {
  const reasons = [];
  if (!repoRoot || !path) return { safe: false, reasons: ['缺少仓库或工作树路径'] };
  const mainRoot = resolve(repoRoot);
  const target = resolve(path);
  if (target === mainRoot) reasons.push('目标是主仓库本体，禁止移除');
  if (!existsSync(target)) return { safe: false, reasons: [...reasons, '目录已不存在'] };
  const registered = listWorktrees(mainRoot).map(p => { try { return resolve(realpathSync(p)); } catch { return resolve(p); } });
  let realTarget = target;
  try { realTarget = resolve(realpathSync(target)); } catch {}
  if (!registered.includes(realTarget)) reasons.push('该目录不是已登记的 git worktree');

  const dirty = dirtyPaths(realTarget);
  if (dirty.length) reasons.push(`存在未提交或未跟踪文件（${dirty.slice(0, 3).join('、')} 等）`);

  // 嵌套 worktree 检查：其他 worktree 落在本目录内部
  for (const w of registered) {
    if (w !== realTarget && w.startsWith(realTarget + sep)) {
      reasons.push('内部包含嵌套 worktree');
      break;
    }
  }

  // 提交包含检查：HEAD 必须被除自身分支以外的 ref 包含（即便目录被移除，提交也已沉淀在其他分支）
  const head = git(realTarget, ['rev-parse', 'HEAD'], { allowFail: true })?.trim();
  if (!head) reasons.push('无法读取 HEAD 提交');
  else {
    const selfBranch = git(realTarget, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })?.trim();
    const allRefs = git(mainRoot, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']).split('\n').map(s => s.trim()).filter(Boolean);
    const otherBranches = allRefs.filter(b => b !== selfBranch && b !== 'HEAD');
    let containedElsewhere = false;
    if (otherBranches.length) {
      const out = git(mainRoot, ['branch', '--contains', head, '--format=%(refname:short)'], { allowFail: true }) || '';
      const remoteOut = git(mainRoot, ['branch', '-r', '--contains', head, '--format=%(refname:short)'], { allowFail: true }) || '';
      const containing = [...out.split('\n'), ...remoteOut.split('\n')].map(s => s.trim()).filter(Boolean);
      containedElsewhere = containing.some(b => b !== selfBranch);
    }
    if (!containedElsewhere) reasons.push('存在尚未合并到其他分支的提交（分支会保留，但按安全纪律暂不自动移除目录）');
  }
  return { safe: reasons.length === 0, reasons, head, branch: git(realTarget, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })?.trim() || null };
}

/** 永不 --force：只有安全检查通过才执行 git worktree remove（不带 --force），且分支保留 */
export function removeWorktreeIfSafe({ repoRoot, path } = {}) {
  const check = worktreeSafetyCheck({ repoRoot, path });
  if (!check.safe) return { removed: false, reason: check.reasons.join('；'), reasons: check.reasons, branch: check.branch };
  // git 自身也会拒绝带未跟踪/修改文件的移除（非 --force 双保险）
  git(repoRoot, ['worktree', 'remove', path]);
  return { removed: true, branchRetained: Boolean(check.branch), branch: check.branch };
}
