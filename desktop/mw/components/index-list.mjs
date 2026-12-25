import { make, btn } from '../dom.mjs';

export function indexStats(entries) {
  const stats = make('div', '', 'mw-index-stats');
  for (const [label, value, cls = ''] of entries) {
    const item = make('span', '', cls);
    item.append(document.createTextNode(label + ' '), make('strong', String(value)));
    stats.append(item);
  }
  return stats;
}

export function indexHeader({ title, stats, actions = [] }) {
  const head = make('div', '', 'bar mw-agents-head');
  const heading = make('div', '', 'mw-agents-heading');
  heading.append(make('h2', title), stats);
  const actionBox = make('div', '', 'actions');
  actionBox.append(...actions);
  head.append(heading, actionBox);
  return head;
}

export function indexPage({ title, stats, actions = [], className = '' }) {
  const box = make('section', '', ['mw-index-page', className].filter(Boolean).join(' '));
  const list = make('div', '', 'mw-index-list');
  box.append(indexHeader({ title, stats, actions }), list);
  return { box, list };
}

export function indexDocButton(label, onClick, { state = 'ok', title = '' } = {}) {
  const button = btn(label, onClick);
  if (state !== 'ok') {
    button.classList.add('is-empty');
    button.dataset.fileState = state;
    if (title) button.title = title;
  }
  return button;
}

export function indexRow({ label, action, trailing, className = '', root = false }) {
  const row = make('article', '', ['mw-index-row', root ? 'mw-index-root' : '', className].filter(Boolean).join(' '));
  row.append(make('p', label, 'content'), action);
  if (trailing !== undefined && trailing !== null) row.append(trailing);
  return row;
}
