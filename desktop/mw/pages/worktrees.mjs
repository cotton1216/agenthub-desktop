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
  const node = make('button', '', `mw-wb-item${compact ? ' is-compact' : ''}`);
  node.type = 'button';
  node.dataset.stage = item.stage;
  node.title = `${item.path}\n分支：${item.detached ? 'HEAD (detached)' : item.branch || '—'}\n点击复制完整路径`;

  const top = make('div', '', 'mw-wb-item-top');
  top.append(make('span', STAGE_TITLES[item.stage] || '事项', `mw-wb-stage is-${item.stage}`));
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
    const repo = make('span', item.repoShort, 'mw-wb-repo');
    repo.title = item.repo;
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
  let activeOnly = true;
  let viewMode = (() => { try { return localStorage.getItem('mw.boardView') === 'stage' ? 'stage' : 'project'; } catch { return 'project'; } })();
  const expanded = new Set();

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

  const toolbar = make('div', '', 'mw-wb-toolbar');
  const groupsWrap = make('div', '', 'mw-wb-groups');
  const foot = make('div', '', 'mw-wb-foot');
  page.append(head, toolbar, groupsWrap, foot);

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
    const stats = board?.stats || {};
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
    const activeCount = (stats.doing || 0) + (stats.review || 0);
    all.append(make('span', '全部事项', 'mw-wb-chip-label'), make('b', String(activeCount), 'mw-wb-chip-value'));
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
    const switcher = make('div', '', 'mw-wb-switch');
    for (const [mode, label] of [['project', '项目视角'], ['stage', '进度视角']]) {
      const node = make('button', '', `mw-wb-switch-btn${viewMode === mode ? ' is-on' : ''}`);
      node.type = 'button';
      node.textContent = label;
      node.onclick = () => {
        if (viewMode === mode) return;
        viewMode = mode;
        try { localStorage.setItem('mw.boardView', mode); } catch {}
        render();
      };
      switcher.append(node);
    }
    toolbar.append(switcher);

    if (viewMode === 'project') {
      const toggle = make('button', '', `mw-wb-toggle${activeOnly ? ' is-on' : ''}`);
      toggle.type = 'button';
      toggle.textContent = activeOnly ? '只看本周动过的' : '显示全部事项';
      toggle.onclick = () => {
        activeOnly = !activeOnly;
        render();
      };
      toolbar.append(toggle);
    }
    toolbar.append(make('span', viewMode === 'stage'
      ? '四列即四个阶段，按本机 git 状态推导；已完成 = 已并入主干（main/dev）'
      : '阶段与进度按本机 git 状态推导；已完成 = 已并入主干（main/dev）', 'mw-wb-hint'));
  }

  function sectionFor(key, title, summary, list, tone) {
    const section = make('section', '', `mw-wb-group${tone ? ` is-${tone}` : ''}`);
    const ghead = make('div', '', 'mw-wb-group-head');
    const nameWrap = make('div', '', 'mw-wb-group-name');
    if (tone) nameWrap.append(make('i', '', `mw-wb-group-dot is-${tone}`));
    nameWrap.append(make('b', title, 'mw-wb-group-title'));
    nameWrap.append(make('span', summary, 'mw-wb-group-summary'));
    ghead.append(nameWrap);
    section.append(ghead);

    const expandedKey = `${viewMode}:${key}`;
    const isExpanded = expanded.has(expandedKey);
    const visible = isExpanded ? list : list.slice(0, GROUP_PREVIEW);
    const wrap = make('div', '', 'mw-wb-items');
    for (const item of visible) wrap.append(itemNode(item));
    section.append(wrap);

    if (list.length > visible.length) {
      const more = make('button', '', 'mw-wb-more');
      more.type = 'button';
      more.textContent = `＋ 还有 ${list.length - visible.length} 项`;
      more.onclick = () => {
        expanded.add(expandedKey);
        renderGroups();
      };
      section.append(more);
    } else if (isExpanded) {
      const collapse = make('button', '', 'mw-wb-more');
      collapse.type = 'button';
      collapse.textContent = '收起';
      collapse.onclick = () => {
        expanded.delete(expandedKey);
        renderGroups();
      };
      section.append(collapse);
    }
    return section;
  }

  /** 项目视角：一行一个项目，组内是这件事的进度 */
  function renderByProject(items) {
    const byRepo = new Map();
    for (const item of items) {
      const key = item.repo || '其它';
      if (!byRepo.has(key)) byRepo.set(key, []);
      byRepo.get(key).push(item);
    }

    const groups = [...byRepo.entries()].map(([repo, list]) => {
      list.sort((a, b) => (Number(b.weekCommits) - Number(a.weekCommits)) || (Number(b.lastCommit) - Number(a.lastCommit)));
      const week = list.reduce((sum, item) => sum + Number(item.weekCommits || 0), 0);
      const doing = list.filter(item => item.stage === 'doing').length;
      const review = list.filter(item => item.stage === 'review').length;
      const done = list.filter(item => item.stage === 'done').length;
      return { repo, list, week, doing, review, done, lastCommit: Math.max(...list.map(item => Number(item.lastCommit) || 0)) };
    }).filter(group => group.list.length).sort((a, b) => (b.week - a.week) || (b.lastCommit - a.lastCommit));

    for (const group of groups) {
      const summary = [];
      if (group.week) summary.push(`本周 ${group.week} 次提交`);
      if (group.doing) summary.push(`在做 ${group.doing}`);
      if (group.review) summary.push(`待合并 ${group.review}`);
      if (!summary.length) summary.push(`${group.list.length} 项`);
      groupsWrap.append(sectionFor(group.repo, group.repo, summary.join(' · '), group.list, ''));
    }
  }

  /** 进度视角：四列泳道，一眼看这件事卡在哪一环 */
  function renderByStage(items) {
    const lanes = make('div', '', 'mw-wb-lanes');
    for (const stage of STAGE_ORDER) {
      const list = items
        .filter(item => item.stage === stage)
        .sort((a, b) => (Number(b.weekCommits) - Number(a.weekCommits)) || (Number(b.lastCommit) - Number(a.lastCommit)));

      const lane = make('section', '', `mw-wb-lane is-${stage}`);
      const head = make('div', '', 'mw-wb-lane-head');
      const name = make('div', '', 'mw-wb-lane-name');
      name.append(make('i', '', `mw-wb-group-dot is-${stage}`));
      name.append(make('b', STAGE_TITLES[stage]));
      head.append(name);
      head.append(make('span', String(list.length), 'mw-wb-lane-count'));
      lane.append(head);
      lane.append(make('p', STAGE_HINT[stage] || '', 'mw-wb-lane-hint'));

      const body = make('div', '', 'mw-wb-lane-body');
      const expandedKey = `lane:${stage}`;
      const isExpanded = expanded.has(expandedKey);
      const visible = isExpanded ? list : list.slice(0, LANE_PREVIEW);
      if (!list.length) body.append(make('p', '这里暂时没有事项', 'mw-wb-lane-empty'));
      for (const item of visible) body.append(itemNode(item, { compact: true }));
      lane.append(body);

      if (list.length > visible.length) {
        const more = make('button', '', 'mw-wb-more');
        more.type = 'button';
        more.textContent = `＋ 还有 ${list.length - visible.length} 项`;
        more.onclick = () => {
          expanded.add(expandedKey);
          renderGroups();
        };
        lane.append(more);
      } else if (isExpanded && list.length > LANE_PREVIEW) {
        const collapse = make('button', '', 'mw-wb-more');
        collapse.type = 'button';
        collapse.textContent = '收起';
        collapse.onclick = () => {
          expanded.delete(expandedKey);
          renderGroups();
        };
        lane.append(collapse);
      }
      lanes.append(lane);
    }
    groupsWrap.append(lanes);
  }

  function renderGroups() {
    groupsWrap.replaceChildren();
    if (!board) return;
    const items = allItems(board)
      .filter(item => stageFilter === 'all' || item.stage === stageFilter)
      .filter(item => viewMode === 'stage' ? hasWork(item) : (!activeOnly || isActive(item)))
      .filter(matches);

    if (!items.length) {
      groupsWrap.append(make('p', '这个筛选下没有事项', 'mw-wb-empty'));
      return;
    }
    if (viewMode === 'stage') renderByStage(items);
    else renderByProject(items);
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

  async function load(force = false) {
    await run(async () => {
      if (!board) groupsWrap.replaceChildren(make('p', '正在读取各工作树的进度…', 'mw-wb-loading'));
      notify('');
      if (force) {
        refresh.disabled = true;
        refresh.textContent = '统计中…';
      }
      try {
        board = await call('mwWorktreeBoard', force ? { force: true } : {});
        render();
        if (force) notify('已重新统计');
      } finally {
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
