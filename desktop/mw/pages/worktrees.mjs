import { make, btn } from '../dom.mjs';
import { call, notify, run } from '../api.mjs';

/**
 * 工作区看板：把 ~/worktrees 下的工作树按 git 状态分成「进行中 / 待处理 / 空闲 / 待清理」四列。
 * 数据来自主进程 mwWorktreeBoard（文件系统 + git 扫描，默认 60s 缓存），前端只做本地关键字过滤。
 */

const LANES = [
  ['running', '进行中', '最近有提交'],
  ['todo', '待处理', '未提交 / 未推送'],
  ['idle', '空闲', '最近提交、无需跟进'],
  ['cleanup', '待清理', '失效 / detached / 久未更新'],
];

const MAX_CARDS = 9;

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

function matches(card, keyword) {
  if (!keyword) return true;
  const query = keyword.toLowerCase();
  return [card.feature, card.repo, card.branch, card.path, card.name]
    .some(value => String(value || '').toLowerCase().includes(query));
}

function cardNode(card) {
  const node = make('button', '', `mw-wt-card is-${card.lane}`);
  node.type = 'button';
  node.title = `${card.path}\n点击复制完整路径`;
  const row = make('div', '', 'mw-wt-card-row');
  row.append(make('span', card.feature || card.name, 'mw-wt-feature'));
  if (card.repo) row.append(make('span', card.repoShort || card.repo, 'mw-wt-repo', ));
  if (card.repo && card.repoShort) row.lastChild.title = card.repo;
  node.append(row);

  const branch = make('div', '', 'mw-wt-branch');
  branch.append(make('span', '⌥', 'mw-wt-branch-icon'));
  branch.append(make('span', card.detached ? 'HEAD (detached)' : (card.branch || '未知分支'), 'mw-wt-branch-name'));
  node.append(branch);

  const meta = make('div', '', 'mw-wt-meta');
  meta.append(make('span', relativeTime(card.lastCommit), 'mw-wt-time'));
  if (card.ahead > 0) meta.append(make('span', `未推送 ${card.ahead}`, 'mw-wt-badge is-unpush'));
  if (card.dirty > 0) meta.append(make('span', card.dirty > 1 ? `未提交 ${card.dirty}` : '未提交', 'mw-wt-badge is-dirty'));
  if (card.error) meta.append(make('span', card.error, 'mw-wt-badge is-dead'));
  node.append(meta);

  node.onclick = async () => {
    try {
      await navigator.clipboard.writeText(card.path);
      notify(`已复制路径：${card.path}`);
      node.classList.add('is-copied');
      setTimeout(() => node.classList.remove('is-copied'), 1200);
    } catch {
      notify(card.path);
    }
  };
  return node;
}

function laneNode(lane, title, hint, cards) {
  const section = make('section', '', `mw-wt-lane is-${lane}`);
  const head = make('div', '', 'mw-wt-lane-head');
  head.append(make('i', '', 'mw-wt-dot'));
  head.append(make('b', title, 'mw-wt-lane-name'));
  head.append(make('span', String(cards.length), 'mw-wt-count'));
  head.append(make('span', hint, 'mw-wt-lane-hint'));
  section.append(head);

  const list = make('div', '', 'mw-wt-cards');
  const visible = cards.slice(0, MAX_CARDS);
  if (!visible.length) {
    list.append(make('p', '这一列暂时没有工作树', 'mw-wt-empty'));
  }
  for (const card of visible) list.append(cardNode(card));
  section.append(list);

  if (cards.length > visible.length) {
    const more = make('div', '', 'mw-wt-more');
    more.append(make('span', `＋ 还有 ${cards.length - visible.length} 个工作树`, 'mw-wt-more-text'));
    more.onclick = () => {
      const expanded = section.classList.toggle('is-expanded');
      for (const extra of cards.slice(MAX_CARDS)) if (expanded) list.append(cardNode(extra));
      if (!expanded) {
        for (const node of [...list.children].slice(MAX_CARDS)) node.remove();
      }
      more.textContent = expanded ? '收起' : `＋ 还有 ${cards.length - MAX_CARDS} 个工作树`;
    };
    section.append(more);
  }
  return section;
}

function statChip(label, value, tone) {
  const chip = make('span', '', `mw-wt-chip is-${tone}`);
  chip.append(make('i', '', 'mw-wt-chip-dot'));
  chip.append(make('span', label, 'mw-wt-chip-label'));
  chip.append(make('b', String(value), 'mw-wt-chip-value'));
  return chip;
}

export function worktreesPage() {
  const page = make('section', '', 'mw-worktrees-page');
  let board = null;
  let keyword = '';

  const head = make('div', '', 'mw-wt-head');
  const titleWrap = make('div', '', 'mw-wt-title');
  const heading = make('h2', '工作区看板', 'mw-wt-heading');
  const sub = make('span', '~/worktrees', 'mw-wt-sub');
  titleWrap.append(heading, sub);

  const chips = make('div', '', 'mw-wt-chips');
  const searchWrap = make('label', '', 'mw-wt-search');
  const search = make('input');
  search.type = 'search';
  search.placeholder = '搜索功能名 / 仓库 / 分支';
  searchWrap.append(make('span', '⌕', 'mw-wt-search-icon'), search);
  const refresh = btn('重新扫描', () => load(true));
  refresh.className = 'mw-wt-refresh';

  head.append(titleWrap, chips, searchWrap, refresh);
  const lanesWrap = make('div', '', 'mw-wt-lanes');
  const foot = make('div', '', 'mw-wt-foot');
  page.append(head, lanesWrap, foot);

  function render() {
    chips.replaceChildren();
    const stats = board?.stats || {};
    chips.append(statChip('进行中', stats.running || 0, 'running'));
    chips.append(statChip('7 天活跃', stats.recent7d || 0, 'active'));
    chips.append(statChip('待推送', stats.unpushed || 0, 'unpush'));
    chips.append(statChip('待清理', stats.cleanup || 0, 'cleanup'));

    sub.textContent = `${board?.root || '~/worktrees'} · ${board?.total || 0} 个工作树${keyword ? ` · 匹配「${keyword}」` : ''}`;

    lanesWrap.replaceChildren();
    for (const [lane, label, hint] of LANES) {
      const cards = (board?.lanes?.[lane] || []).filter(card => matches(card, keyword));
      lanesWrap.append(laneNode(lane, label, hint, cards));
    }

    foot.replaceChildren();
    if (board?.error) {
      foot.append(make('span', `无法扫描：${board.error}`, 'mw-wt-foot-error'));
    } else {
      const at = board?.scannedAt ? new Date(board.scannedAt).toLocaleTimeString() : '';
      foot.append(make('span', `扫描于 ${at || '—'} · 点卡片复制完整路径 · 未提交 / 未推送徽标仅供决策，不做任何自动删除`, 'mw-wt-foot-text'));
    }
  }

  async function load(force = false) {
    await run(async () => {
      lanesWrap.replaceChildren(make('p', force ? '正在重新扫描工作树……' : '正在扫描工作树……', 'mw-wt-loading'));
      notify('');
      if (force) refresh.disabled = true;
      try {
        board = await call('mwWorktreeBoard', force ? { force: true } : {});
        render();
        if (force) notify(`已重新扫描：${board.total} 个工作树`);
      } finally {
        refresh.disabled = false;
      }
    });
  }

  let timer = null;
  search.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      keyword = search.value.trim();
      if (board) render();
    }, 120);
  };

  if (!board) load(false);
  return page;
}
