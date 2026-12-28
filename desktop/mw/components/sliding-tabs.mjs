// Lucian UX/UI Prompt #039 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#039
// 移植自 Sliding pill tabs（https://lucianlabs.dev/uxui-prompt/#039）的滑动胶囊标签栏结构：
// 胶囊滑块通过 --w / --x 驱动宽度与位移过渡，支持左右方向键切换；样式见 desktop/styles/pages/index.css。

import { make, btn } from '../dom.mjs';

export function createSlidingTabs({ items, selectedKey, onSelect, label = '切换视图' }) {
  const root = make('div', '', 'ux u039 mw-index-tabs');
  const bar = make('div', '', 'u039-tabs');
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', label);
  const pill = make('span', '', 'u039-pill');
  pill.setAttribute('aria-hidden', 'true');
  bar.append(pill);

  const buttons = [];
  let currentKey = selectedKey || items[0]?.key;

  function syncPill({ animate = true } = {}) {
    const activeBtn = buttons.find(b => b.dataset.tabKey === currentKey) || buttons[0];
    if (!activeBtn) return;
    if (!animate) pill.style.transition = 'none';
    pill.style.setProperty('--w', `${activeBtn.offsetWidth}px`);
    pill.style.setProperty('--x', `${activeBtn.offsetLeft}px`);
    if (!animate) {
      void pill.offsetWidth;
      pill.style.transition = '';
    }
  }

  function applySelection(nextKey, { focus = false } = {}) {
    currentKey = nextKey;
    for (const b of buttons) {
      const selected = b.dataset.tabKey === currentKey;
      b.setAttribute('aria-selected', String(selected));
      b.tabIndex = selected ? 0 : -1;
    }
    syncPill();
    if (focus) buttons.find(b => b.dataset.tabKey === currentKey)?.focus();
  }

  items.forEach((item, idx) => {
    const b = btn(item.label, () => {
      if (item.key === currentKey) return;
      applySelection(item.key);
      onSelect?.(item.key);
    });
    b.classList.add('u039-tab');
    b.dataset.tabKey = item.key;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(item.key === currentKey));
    b.tabIndex = item.key === currentKey ? 0 : -1;
    b.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const nextIdx = event.key === 'Home' ? 0
        : event.key === 'End' ? items.length - 1
          : (idx + (event.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
      applySelection(items[nextIdx].key, { focus: true });
      onSelect?.(items[nextIdx].key);
    });
    buttons.push(b);
    bar.append(b);
  });

  root.append(bar);
  requestAnimationFrame(() => { if (root.isConnected) syncPill({ animate: false }); });
  return root;
}
