import { make, btn } from '../dom.mjs';
import { createMentionPicker } from './mention-picker.mjs';

export function createThreadComposer({ draft, getMembers, isSending }) {
  const form = make('form', '', 'mw-conversation-form');
  const area = make('textarea');
  area.rows = 3;
  area.maxLength = 3000;
  area.required = true;
  area.value = draft.text;
  area.setAttribute('aria-label', '会话消息');
  area.placeholder = '输入消息；输入 @ 选择具体会话';

  const picker = createMentionPicker({ textarea: area, draft, getMembers, isSending });
  const mentionButton = btn('@ 提及会话', () => {
    if (!isSending()) picker.togglePicker(picker.picker.hidden, true);
  });
  const send = make('button', '发送消息');
  send.type = 'submit';

  form.append(picker.chips, area, picker.picker, mentionButton, send);
  return { form, area, send, picker };
}