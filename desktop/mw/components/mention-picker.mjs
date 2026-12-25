import { make, btn } from '../dom.mjs';

export function createMentionPicker({ textarea, draft, getMembers, isSending, onChange }) {
  const chips = make('div', '', 'mw-mention-chips');
  const picker = make('div', '', 'mw-mention-picker');
  picker.hidden = true;
  const search = make('input');
  search.placeholder = '搜索 Agent 或会话';
  search.setAttribute('aria-label', '搜索可提及会话');
  const choicesList = make('div', '', 'mw-mention-options');
  picker.append(search, choicesList);
  let activeIndex = 0;

  function drawChips() {
    chips.replaceChildren(...draft.mentions.map(id => {
      const person = getMembers()?.find(member => member.id === id);
      const label = person ? person.agent + ' / ' + person.name : '已移除的会话';
      const chip = btn('@' + label + ' ×', () => {
        if (isSending()) return;
        draft.mentions = draft.mentions.filter(mention => mention !== id);
        draft.request = null;
        drawChips();
        drawPicker();
        onChange?.();
      });
      chip.title = '移除提及';
      return chip;
    }));
  }

  const atTrigger = () => /@[^@\s]{0,80}$/.exec(textarea.value.slice(0, textarea.selectionStart));

  function togglePicker(open, focus) {
    picker.hidden = !open;
    if (open) {
      activeIndex = 0;
      if (focus) search.value = '';
      drawPicker();
      if (focus) search.focus();
    }
  }

  function optionButtons() {
    return [...choicesList.querySelectorAll('.mw-mention-option')];
  }

  function applyHighlight(scroll = false) {
    const opts = optionButtons();
    if (!opts.length) return;
    activeIndex = Math.max(0, Math.min(activeIndex, opts.length - 1));
    opts.forEach((el, i) => el.classList.toggle('is-active', i === activeIndex));
    if (scroll) opts[activeIndex]?.scrollIntoView?.({ block: 'nearest' });
  }

  function drawPicker() {
    if (picker.hidden) return;
    const query = search.value.trim().toLowerCase();
    const available = (getMembers() ?? []).filter(member => !draft.mentions.includes(member.id) &&
      (member.agent + ' ' + member.name).toLowerCase().includes(query));
    const groups = new Map();
    for (const member of available) {
      if (!groups.has(member.agent)) groups.set(member.agent, []);
      groups.get(member.agent).push(member);
    }
    choicesList.replaceChildren();
    for (const [agent, sessions] of groups) {
      choicesList.append(make('strong', agent));
      for (const member of sessions) {
        const option = btn(
          member.name + ' · ' + ({ dispatcher: '总调度', master: '管理会话', worker: '工作会话' }[member.kind] ?? member.kind) +
          ' · ' + (member.paired ? '已自注册' : '未确认接入'),
          () => {
            if (isSending()) return;
            draft.mentions.push(member.id);
            draft.request = null;
            const match = atTrigger();
            if (match) textarea.setRangeText('', match.index, textarea.selectionStart, 'end');
            draft.text = textarea.value;
            togglePicker(false);
            drawChips();
            onChange?.();
            textarea.focus();
          },
        );
        option.type = 'button';
        option.tabIndex = -1;
        option.classList.add('mw-mention-option');
        choicesList.append(option);
      }
    }
    if (!available.length) choicesList.append(make('p', '没有匹配的线程成员。先用「管理参与会话」添加。', 'muted'));
    applyHighlight();
  }

  textarea.oninput = () => {
    draft.text = textarea.value;
    draft.request = null;
    const match = atTrigger();
    if (match) {
      search.value = match[0].slice(1);
      activeIndex = 0;
      togglePicker(true);
    } else {
      togglePicker(false);
    }
  };
  search.oninput = () => { activeIndex = 0; drawPicker(); };

  const onKeydown = event => {
    if (picker.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      togglePicker(false);
      textarea.focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const opts = optionButtons();
      if (!opts.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      activeIndex = ((activeIndex + delta) % opts.length + opts.length) % opts.length;
      applyHighlight(true);
      return;
    }
    if (event.key === 'Enter') {
      const opts = optionButtons();
      if (!opts.length) return;
      event.preventDefault();
      opts[Math.max(0, Math.min(activeIndex, opts.length - 1))]?.click();
    }
  };
  textarea.onkeydown = onKeydown;
  picker.onkeydown = onKeydown;

  const onDocClick = event => {
    if (!textarea.isConnected) { document.removeEventListener('click', onDocClick); return; }
    if (picker.hidden) return;
    if (event.target === textarea || picker.contains(event.target) || event.target?.closest?.('.mw-conversation-form > button')) return;
    togglePicker(false);
  };
  document.addEventListener('click', onDocClick);

  return { chips, picker, drawChips, drawPicker, togglePicker };
}
