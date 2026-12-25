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
      if (focus) search.value = '';
      drawPicker();
      if (focus) search.focus();
    }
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
        choicesList.append(btn(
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
        ));
      }
    }
    if (!available.length) choicesList.append(make('p', '没有匹配的线程成员。先用「管理参与会话」添加。', 'muted'));
  }

  textarea.oninput = () => {
    draft.text = textarea.value;
    draft.request = null;
    const match = atTrigger();
    if (match) {
      search.value = match[0].slice(1);
      togglePicker(true);
    } else {
      togglePicker(false);
    }
  };
  search.oninput = drawPicker;
  picker.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      togglePicker(false);
      textarea.focus();
    }
  };
  textarea.onkeydown = event => {
    if (event.key === 'Escape' && !picker.hidden) {
      event.preventDefault();
      togglePicker(false);
    }
  };

  return { chips, picker, drawChips, drawPicker, togglePicker };
}