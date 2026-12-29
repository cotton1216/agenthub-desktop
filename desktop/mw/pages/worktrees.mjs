import { make, btn } from '../dom.mjs';
import { call, notify, run } from '../api.mjs';

/**
 * 项目进展：把 ~/worktrees 的工作树翻译成「人在做什么、到哪一步了」。
 *
 * 与上一版「工作区看板」的区别：
 * - 卡片主信息是业务进展（中文提交标题），不是目录名 / 分支 / dirty 计数；
 * - 阶段是人的话：在做 / 待合并 / 已完成 / 停滞；
 * - 按项目分组，一屏只铺本周真正动过的那些事项，历史台账折叠收起；
 * - 只读：点卡片复制路径，不做删除、checkout、worktree remove。
 */

const STAGE_ORDER = ['doing', 'review', 'done', 'stuck'];
const STAGE_TITLES = { doing: '在做', review: '待合并', done: '已完成', stuck: '停滞' };
const STAGE_HINT = {
  doing: '手上还在改，没提交',
  review: '改完了，等合并进主干',
  done: '已并入 main/dev',
  stuck: '久未推进，可收尾',
};
const KIND_CLASS = { feat: 'is-feat', fix: 'is-fix', docs: 'is-docs', other: 'is-other' };

const GROUP_PREVIEW = 4;
const LANE_PREVIEW = 8;

function relativeTime(epochSeconds) {
  const at = Number(epochSeconds || 0) * 1000;
  if (!at) return '无提交记录';
  const diff = Date.now() - at;
  if (diff < 60_000) return '刚刚';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return '昨天';
  if (days < 31) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

/** 事项名：优先用提交里最有信息量的那条（feat/fix），其次首条提交，最后退回目录名 */
function headlineOf(item) {
  const subjects = item.subjects || [];
  const informative = subjects.find(text => /^(feat|fix|hotfix|bugfix|feature)(\(|:|：|\s)/i.test(text))
    || subjects.find(text => !/^(docs|chore|test|ci|build|release|style)(\(|:|：|\s)/i.test(text))
    || subjects[0];
  const cleaned = String(informative || '').replace(/^(feat|fix|hotfix|bugfix|feature|docs|chore|refactor|test|ci|build|style|perf|release)(\([^)]*\))?[:：]\s*/i, '').trim();
  return cleaned || item.title || item.feature || item.name;
}

function stripPrefix(text, len) {
  const value = String(text || '').trim();
  return value.length > len ? value.slice(0, len - 1) + '…' : value;
}

function itemNode(item, opts = {}) {
  const compact = opts.compact === true;
  const hideStage = opts.hideStage === true;
  const node = make('button', '', `mw-wb-item${compact ? ' is-compact' : ''}`);
  node.type = 'button';
  node.dataset.stage = item.stage;
  node.title = `${item.path}\n分支：${item.detached ? 'HEAD (detached)' : item.branch || '—'}\n点击复制完整路径`;

  const top = make('div', '', 'mw-wb-item-top');
  if (!hideStage) top.append(make('span', STAGE_TITLES[item.stage] || '事项', `mw-wb-stage is-${item.stage}`));
  top.append(make('b', stripPrefix(headlineOf(item), 46), 'mw-wb-item-title'));
  if (item.kind === 'feat' || item.kind === 'fix') {
    top.append(make('span', item.kindTitle, `mw-wb-kind ${KIND_CLASS[item.kind]}`));
  }
  node.append(top);

  // 进展行：优先取「不是标题那句」的另一条提交，避免标题与进展重复同一句话
  const headlineSource = headlineOf(item);
  const otherSubject = (item.subjects || []).find(text => {
    const cleaned = String(text || '').replace(/^(feat|fix|hotfix|bugfix|feature|docs|chore|refactor|test|ci|build|style|perf|release)(\([^)]*\))?[:：]\s*/i, '').trim();
    return cleaned && cleaned !== headlineSource;
  }) || '';
  const progressText = otherSubject
    ? otherSubject.replace(/^(feat|fix|hotfix|bugfix|feature|docs|chore|refactor|test|ci|build|style|perf|release)(\([^)]*\))?[:：]\s*/i, '').trim()
    : (item.stageReason || '还没有提交记录');
  if (!compact) {
    const progress = make('p', '', 'mw-wb-item-progress');
    progress.append(make('i', otherSubject ? '前一步' : '当前状态', 'mw-wb-progress-label'));
    progress.append(make('span', progressText, 'mw-wb-progress-text'));
    node.append(progress);
  }

  const meta = make('div', '', 'mw-wb-item-meta');
  meta.append(make('span', relativeTime(item.lastCommit), 'mw-wb-time'));
  if (item.weekCommits > 0) meta.append(make('span', `本周 ${item.weekCommits} 次提交`, 'mw-wb-meta-chip'));
  if (item.stage === 'review') {
    meta.append(make('span', item.ahead > 0 ? '还没推到远端' : '等合并进主干', 'mw-wb-reason'));
  } else if (item.stage === 'doing' && item.repo) {
    meta.append(make('span', '有改动没提交', 'mw-wb-reason'));
  }
  if (item.repoShort) {
    // 矩阵视图里同一状态会并排多张卡片，徽标改用 feature 短名更好区分是哪个工作树
    const label = hideStage && item.feature ? stripPrefix(item.feature, 22) : item.repoShort;
    const repo = make('span', label, 'mw-wb-repo');
    repo.title = hideStage ? `${item.feature || item.repoShort}\n${item.repo}` : item.repo;
    meta.append(repo);
  }
  node.append(meta);

  node.onclick = async () => {
    try {
      await navigator.clipboard.writeText(item.path);
      notify(`已复制路径：${item.path}`);
    } catch {
      notify(item.path);
    }
    node.classList.add('is-copied');
    setTimeout(() => node.classList.remove('is-copied'), 1000);
  };
  return node;
}

function allItems(board) {
  const list = [];
  for (const stage of STAGE_ORDER) for (const item of board?.stages?.[stage] || []) list.push(item);
  return list;
}

/** 有没有真正干过活：有自有提交、有未提交改动、或能读到提交记录 */
function hasWork(item) {
  if (Number(item.dirty || 0) > 0 || Number(item.own || 0) > 0) return true;
  return (item.subjects || []).some(text => !/^(initial commit|orphan|root commit)$/i.test(String(text || '').trim()));
}

function isActive(item) {
  return Number(item.dirty || 0) > 0 || Number(item.weekCommits || 0) > 0;
}

export function worktreesPage() {
  const page = make('section', '', 'mw-worktrees-page mw-wb-page');
  let board = null;
  let keyword = '';
  let stageFilter = 'all';
  let activeOnly = false;
  const expanded = new Set();
  const collapsedProjects = new Set();
  let selectedRepo = '';

  const head = make('div', '', 'mw-wb-head');
  const titleWrap = make('div', '', 'mw-wb-title');
  const heading = make('h2', '项目进展', 'mw-wb-heading');
  const sub = make('span', '正在统计…', 'mw-wb-sub');
  titleWrap.append(heading, sub);

  const chips = make('div', '', 'mw-wb-chips');
  const searchWrap = make('label', '', 'mw-wb-search');
  const search = make('input');
  search.type = 'search';
  search.placeholder = '搜索事项 / 项目 / 提交内容';
  searchWrap.append(make('span', '⌕', 'mw-wb-search-icon'), search);
  const refresh = btn('刷新', () => load(true));
  refresh.className = 'mw-wb-refresh';

  head.append(titleWrap, chips, searchWrap, refresh);

  // 统计过程：进度条 + 「已分析 42 / 275 · 正在读 wt-xxx」，由 mwWorktreeBoardProgress 轮询驱动
  const progressBox = make('div', '', 'mw-wb-progress');
  progressBox.hidden = true;
  const progressText = make('span', '正在统计…', 'mw-wb-progress-text');
  const progressPct = make('span', '', 'mw-wb-progress-pct');
  const progressFill = make('i', '', 'mw-wb-progress-fill');
  const progressTrack = make('div', '', 'mw-wb-progress-track');
  progressTrack.append(progressFill);
  const progressRow = make('div', '', 'mw-wb-progress-row');
  progressRow.append(progressText, progressPct);
  progressBox.append(progressRow, progressTrack);

  const toolbar = make('div', '', 'mw-wb-toolbar');
  const projectTabs = make('div', '', 'mw-wb-project-tabs');
  const groupsWrap = make('div', '', 'mw-wb-groups');
  const foot = make('div', '', 'mw-wb-foot');
  page.append(head, progressBox, toolbar, projectTabs, groupsWrap, foot);

  /** 矩阵视图的统一取数：有真实进展，且满足「只看本周动过的」 */
  function boardItems() {
    if (!board) return [];
    return allItems(board).filter(hasWork).filter(item => !activeOnly || isActive(item));
  }

  function matches(item) {
    if (keyword) {
      const query = keyword.toLowerCase();
      const hay = [item.title, item.feature, item.repo, item.branch, item.path, item.latestSubject, item.name, ...(item.subjects || [])];
      if (!hay.some(value => String(value || '').toLowerCase().includes(query))) return false;
    }
    return true;
  }

  function renderChips() {
    chips.replaceChildren();
    const list = boardItems();
    const stats = {};
    for (const stage of STAGE_ORDER) stats[stage] = list.filter(item => item.stage === stage).length;
    const chip = (stage, label, value) => {
      const node = make('button', '', `mw-wb-chip is-${stage}${stageFilter === stage ? ' is-on' : ''}`);
      node.type = 'button';
      node.append(make('span', label, 'mw-wb-chip-label'), make('b', String(value || 0), 'mw-wb-chip-value'));
      node.onclick = () => {
        stageFilter = stageFilter === stage ? 'all' : stage;
        render();
      };
      return node;
    };
    const all = make('button', '', `mw-wb-chip is-all${stageFilter === 'all' ? ' is-on' : ''}`);
    all.type = 'button';
    all.append(make('span', '全部事项', 'mw-wb-chip-label'), make('b', String(list.length), 'mw-wb-chip-value'));
    all.onclick = () => {
      stageFilter = 'all';
      render();
    };
    chips.append(all);
    chips.append(chip('doing', '在做', stats.doing));
    chips.append(chip('review', '待合并', stats.review));
    chips.append(chip('done', '已完成', stats.done));
    chips.append(chip('stuck', '停滞', stats.stuck));
  }

  function renderToolbar() {
    toolbar.replaceChildren();
    const toggle = make('button', '', `mw-wb-toggle${activeOnly ? ' is-on' : ''}`);
    toggle.type = 'button';
    toggle.textContent = activeOnly ? '显示全部事项' : '只看本周动过的';
    toggle.onclick = () => {
      activeOnly = !activeOnly;
      render();
    };
    toolbar.append(toggle);
    toolbar.append(make('span', '顶部选项目；四种进度状态各一列，每列各自上下滑动，卡片即「哪个需求/缺陷做到哪一步」', 'mw-wb-hint'));
  }

  const ROW_PREVIEW = 24;

  /** 按项目分组并排序：本周提交多的在前，其次最近有提交的 */
  function buildGroups(items) {
    const byRepo = new Map();
    for (const item of items) {
      const key = item.repo || '其它';
      if (!byRepo.has(key)) byRepo.set(key, []);
      byRepo.get(key).push(item);
    }
    return [...byRepo.entries()].map(([repo, list]) => {
      list.sort((a, b) => (Number(b.weekCommits) - Number(a.weekCommits)) || (Number(b.lastCommit) - Number(a.lastCommit)));
      const week = list.reduce((sum, item) => sum + Number(item.weekCommits || 0), 0);
      const counts = {};
      for (const stage of STAGE_ORDER) counts[stage] = list.filter(item => item.stage === stage).length;
      return { repo, list, week, counts, lastCommit: Math.max(...list.map(item => Number(item.lastCommit) || 0)) };
    }).filter(group => group.list.length).sort((a, b) => (b.week - a.week) || (b.lastCommit - a.lastCommit));
  }

  /** 顶部项目 Tab：一个项目一个 Tab，切换后下方只展示该项目的四条状态行 */
  function renderProjectTabs(groups) {
    projectTabs.replaceChildren();
    if (!groups.length) { projectTabs.hidden = true; return; }
    projectTabs.hidden = false;
    for (const group of groups) {
      const tab = make('button', '', `mw-wb-project-tab${group.repo === selectedRepo ? ' is-on' : ''}`);
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', group.repo === selectedRepo ? 'true' : 'false');
      tab.append(make('span', group.repo, 'mw-wb-project-tab-name'), make('em', String(group.list.length), 'mw-wb-project-tab-count'));
      tab.onclick = () => {
        if (selectedRepo === group.repo) return;
        selectedRepo = group.repo;
        renderGroups();
      };
      projectTabs.append(tab);
      if (group.repo === selectedRepo) requestAnimationFrame(() => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
    }
  }

  /** 整合视图：选中项目，每个进度状态各一条可独立横滑的行 */
  function renderMatrix(groups) {
    for (const group of groups) {
      const isCollapsed = collapsedProjects.has(group.repo);
      const section = make('section', '', `mw-wb-project${isCollapsed ? ' is-collapsed' : ''}`);
      const head = make('div', '', 'mw-wb-project-head');
      head.setAttribute('role', 'button');
      head.tabIndex = 0;
      head.title = isCollapsed ? '展开这个项目' : '收起这个项目';
      head.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      const toggleProject = () => {
        if (collapsedProjects.has(group.repo)) collapsedProjects.delete(group.repo);
        else collapsedProjects.add(group.repo);
        renderGroups();
      };
      head.onclick = toggleProject;
      head.onkeydown = (event) => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleProject(); }
      };
      const nameWrap = make('div', '', 'mw-wb-project-name');
      nameWrap.append(make('span', isCollapsed ? '▸' : '▾', 'mw-wb-project-caret'));
      nameWrap.append(make('b', group.repo, 'mw-wb-project-title'));
      nameWrap.append(make('span', group.week ? `本周 ${group.week} 次提交 · 共 ${group.list.length} 项` : `共 ${group.list.length} 项`, 'mw-wb-project-summary'));
      head.append(nameWrap);

      const badges = make('div', '', 'mw-wb-project-badges');
      for (const stage of STAGE_ORDER) {
        const badge = make('span', '', `mw-wb-pbadge is-${stage}${group.counts[stage] ? '' : ' is-zero'}`);
        badge.append(make('i', '', 'mw-wb-pbadge-dot'), document.createTextNode(`${STAGE_TITLES[stage]} ${group.counts[stage]}`));
        badges.append(badge);
      }
      head.append(badges);
      section.append(head);
      if (isCollapsed) { groupsWrap.append(section); continue; }

      const cols = make('div', '', 'mw-wb-cols');
      for (const stage of STAGE_ORDER) {
        const list = group.list.filter(item => item.stage === stage);
        const col = make('div', '', `mw-wb-col is-${stage}${list.length ? '' : ' is-empty'}`);
        const colHead = make('div', '', 'mw-wb-col-head');
        colHead.append(make('i', '', `mw-wb-group-dot is-${stage}`));
        colHead.append(make('span', STAGE_TITLES[stage], 'mw-wb-col-name'));
        colHead.append(make('em', String(list.length), 'mw-wb-col-count'));
        col.append(colHead);

        if (!list.length) {
          col.append(make('span', '暂无', 'mw-wb-col-empty'));
          cols.append(col);
          continue;
        }

        const scroller = make('div', '', 'mw-wb-col-scroll');
        const expandedKey = `col:${group.repo}:${stage}`;
        const isExpanded = expanded.has(expandedKey);
        const visible = isExpanded ? list : list.slice(0, ROW_PREVIEW);
        for (const item of visible) scroller.append(itemNode(item, { compact: true, hideStage: true }));
        if (list.length > visible.length) {
          const more = make('button', '', 'mw-wb-row-more');
          more.type = 'button';
          more.textContent = `＋ 还有 ${list.length - visible.length} 项`;
          more.onclick = () => {
            expanded.add(expandedKey);
            renderGroups();
          };
          scroller.append(more);
        } else if (isExpanded && list.length > ROW_PREVIEW) {
          const collapse = make('button', '', 'mw-wb-row-more');
          collapse.type = 'button';
          collapse.textContent = '收起';
          collapse.onclick = () => {
            expanded.delete(expandedKey);
            renderGroups();
          };
          scroller.append(collapse);
        }
        col.append(scroller);
        cols.append(col);
      }
      section.append(cols);
      groupsWrap.append(section);
    }
  }

  function renderGroups() {
    groupsWrap.replaceChildren();
    if (!board) return;
    const items = boardItems()
      .filter(item => stageFilter === 'all' || item.stage === stageFilter)
      .filter(matches);
    const groups = buildGroups(items);
    if (!groups.length) {
      projectTabs.replaceChildren();
      projectTabs.hidden = true;
      groupsWrap.append(make('p', '这个筛选下没有事项', 'mw-wb-empty'));
      return;
    }
    if (!groups.some(group => group.repo === selectedRepo)) selectedRepo = groups[0].repo;
    renderProjectTabs(groups);
    renderMatrix(groups.filter(group => group.repo === selectedRepo));
  }

  function render() {
    if (!board) return;
    renderChips();
    renderToolbar();
    renderGroups();
    const stats = board.stats || {};
    sub.textContent = `${board.root} · ${board.total} 个工作树 · 本周 ${stats.weekCommits || 0} 次提交${keyword ? ` · 搜索「${keyword}」` : ''}`;
    foot.replaceChildren();
    if (board.error) {
      foot.append(make('span', `无法读取：${board.error}`, 'mw-wb-foot-error'));
    } else {
      const at = board.scannedAt ? new Date(board.scannedAt).toLocaleTimeString() : '—';
      foot.append(make('span', `统计于 ${at} · 只读视图，不会改动或删除任何工作树`, 'mw-wb-foot-text'));
    }
  }

  let progressTimer = null;
  function applyProgress(p) {
    if (!progressTimer) return false;
    if (!p || !p.active) return false;
    const done = Number(p.done || 0);
    const total = Number(p.total || 0);
    const pct = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
    const phaseText = p.phase === 'list'
      ? '正在列出工作树目录…'
      : p.phase === 'summary'
        ? '正在汇总四列状态…'
        : `正在统计 ${done} / ${total} 个工作树${p.current ? ` · ${p.current}` : ''}`;
    progressText.textContent = phaseText;
    progressPct.textContent = total > 0 ? `${pct}%` : '';
    progressFill.style.width = `${total > 0 ? Math.max(3, pct) : 6}%`;
    progressBox.hidden = false;
    return true;
  }

  function startProgressPoll() {
    if (progressTimer) return;
    progressBox.hidden = false;
    progressText.textContent = '正在准备统计…';
    progressPct.textContent = '';
    progressFill.style.width = '6%';
    const tick = async () => {
      try {
        const p = await call('mwWorktreeBoardProgress', {});
        applyProgress(p);
      } catch {}
    };
    tick();
    progressTimer = setInterval(tick, 400);
  }

  function stopProgressPoll() {
    if (progressTimer) clearInterval(progressTimer);
    progressTimer = null;
    progressBox.hidden = true;
    progressText.textContent = '正在统计…';
    progressPct.textContent = '';
    progressFill.style.width = '0%';
  }

  async function load(force = false) {
    await run(async () => {
      if (!board) groupsWrap.replaceChildren();
      notify('');
      if (force) {
        refresh.disabled = true;
        refresh.textContent = '统计中…';
      }
      startProgressPoll();
      try {
        board = await call('mwWorktreeBoard', force ? { force: true } : {});
        render();
        if (force) notify('已重新统计');
      } finally {
        stopProgressPoll();
        refresh.disabled = false;
        refresh.textContent = '刷新';
      }
    });
  }

  let timer = null;
  search.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      keyword = search.value.trim();
      render();
    }, 120);
  };

  load(false);
  return page;
}
