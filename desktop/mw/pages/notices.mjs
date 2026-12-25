import { make, btn } from '../dom.mjs';
import { call, run } from '../api.mjs';
import { fields } from '../dialog.mjs';
import { indexHeader, indexStats } from '../components/index-list.mjs';
import { openProjectThread } from '../space-actions.mjs';

const KIND_LABELS = { info: '消息', success: '完成', warn: '提醒', error: '错误' };
const SOURCE_LABELS = { sync: '会话同步', bridge: 'CLI 桥接', conversation: '会话通信', system: '系统' };
const FILTERS = [
  ['all', '全部'],
  ['unread', '未读'],
  ['sync', '同步'],
  ['bridge', '桥接'],
  ['conversation', '会话'],
];

const fmtTime = at => at ? new Date(Number(at)).toLocaleString('zh-CN', { hour12: false }) : '';

export function noticesPage() {
  const page = make('section', '', 'mw-index-page mw-notices-page');
  const headerHost = make('div');
  const filterBar = make('div', '', 'mw-notice-filters');
  filterBar.setAttribute('role', 'tablist');
  filterBar.setAttribute('aria-label', '消息筛选');
  const listHost = make('div', '', 'mw-notice-list');
  page.append(headerHost, filterBar, listHost);

  let filter = 'all';
  let rows = [];
  let summary = { total: 0, unread: 0 };
  let loading = false;

  async function load({ silent = false } = {}) {
    if (loading) return;
    loading = true;
    const top = listHost.scrollTop;
    try {
      const params = {};
      if (filter === 'unread') params.unreadOnly = true;
      else if (['sync', 'bridge', 'conversation'].includes(filter)) params.source = filter;
      const data = await call('mwNotices', params);
      if (!page.isConnected) return;
      rows = data.rows;
      summary = { total: data.total ?? data.rows.length, unread: data.unread };
      draw();
      if (silent) listHost.scrollTop = top;
    } catch (error) {
      if (!silent) listHost.replaceChildren(make('p', error.message, 'notice'));
    } finally {
      loading = false;
    }
  }

  function drawFilters() {
    filterBar.replaceChildren(...FILTERS.map(([key, label]) => {
      const button = btn(label, () => {
        if (filter === key) return;
        filter = key;
        draw();
        load();
      });
      button.classList.add('mw-notice-filter');
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(filter === key));
      button.dataset.filter = key;
      return button;
    }));
  }

  async function markRead(ids) {
    summary = await call('mwNoticeRead', { ids });
    window.dispatchEvent(new Event('mw-notices-changed'));
    await load({ silent: true });
  }

  function markAllRead() {
    run(async () => {
      await call('mwNoticeRead', { all: true });
      window.dispatchEvent(new Event('mw-notices-changed'));
      await load();
    });
  }

  function clearAll() {
    fields('清空消息列表', [
      ['confirm', '将删除本机消息列表中的全部通知记录（不影响会话与同步数据）。输入“清空”确认：'],
    ], async data => {
      if (String(data.confirm || '').trim() !== '清空') throw Error('请输入“清空”确认');
      return call('mwNoticeClear');
    }, {
      submitLabel: '确认清空',
      afterSubmit: async () => {
        window.dispatchEvent(new Event('mw-notices-changed'));
        await load();
      },
    });
  }

  function noticeCard(item) {
    const card = make('article', '', `mw-notice-card is-${item.kind || 'info'}${item.read_at ? '' : ' is-unread'}`);
    card.dataset.noticeId = item.id;
    const head = make('div', '', 'mw-notice-card-head');
    head.append(
      make('span', SOURCE_LABELS[item.source] || '系统', 'mw-notice-source'),
      make('span', KIND_LABELS[item.kind] || '消息', `mw-notice-kind is-${item.kind || 'info'}`),
      make('time', fmtTime(item.created_at), 'mw-notice-time'),
    );
    if (!item.read_at) head.append(make('span', '未读', 'mw-notice-unread-tag'));
    const body = make('p', item.body || '（无详情）', 'mw-notice-body');
    card.append(head, make('h3', item.title), body);
    if (!item.read_at) {
      card.append(btn('标为已读', event => {
        event?.stopPropagation?.();
        markRead([item.id]).catch(() => {});
      }));
    }
    card.onclick = () => {
      if (!item.read_at) markRead([item.id]).catch(() => {});
    };
    return card;
  }

  function draw() {
    drawFilters();
    const actions = [
      btn('项目集讨论', () => run(() => openProjectThread('project'))),
      btn('全部标为已读', markAllRead),
      btn('清空消息', clearAll),
      btn('刷新', () => run(() => load())),
    ];
    headerHost.replaceChildren(indexHeader({
      title: '消息',
      stats: indexStats([
        ['消息', summary.total],
        ['未读', summary.unread, summary.unread ? 'is-empty' : 'is-ok'],
      ]),
      actions,
    }));
    listHost.replaceChildren();
    if (!rows.length) {
      const empty = filter === 'all'
        ? '暂无消息。Agent 会话同步结果、CLI 桥接通知和会话通信错误会汇总到这里。'
        : '当前筛选条件下没有消息。';
      listHost.append(make('p', empty, 'muted mw-notice-empty'));
      return;
    }
    for (const item of rows) listHost.append(noticeCard(item));
  }

  queueMicrotask(() => {
    load();
    const timer = setInterval(() => {
      if (!page.isConnected) {
        clearInterval(timer);
        return;
      }
      load({ silent: true });
    }, 5000);
  });

  draw();
  return page;
}
