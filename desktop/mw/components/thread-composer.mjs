import { make, btn } from '../dom.mjs';
import { createMentionPicker } from './mention-picker.mjs';

export function createThreadComposer({ draft, getMembers, onSubmit, onError, onDraftChange }) {
  const form = make('form', '', 'mw-conversation-form');
  const area = make('textarea');
  area.rows = 3;
  area.maxLength = 3000;
  area.required = true;
  area.value = draft.text;
  area.setAttribute('aria-label', '会话消息');
  area.placeholder = '输入消息；不 @ 时通知默认对象，输入 @ 可选择具体会话';

  let sending = false;
  const isSending = () => sending;
  const picker = createMentionPicker({ textarea: area, draft, getMembers, isSending, onChange: onDraftChange });
  const mentionButton = btn('@ 提及会话', () => {
    if (!isSending()) picker.togglePicker(picker.picker.hidden, true);
  });
  const send = make('button', '发送消息');
  send.type = 'submit';

  form.append(picker.chips, area, picker.picker, mentionButton, send);
  form.onsubmit = async event => {
    event.preventDefault();
    if (sending || !onSubmit) return;
    sending = true;
    send.disabled = true;
    area.readOnly = true;
    try {
      await onSubmit();
      draft.text = '';
      draft.mentions = [];
      draft.request = null;
      area.value = '';
      picker.drawChips();
      picker.togglePicker(false);
      onDraftChange?.();
    } catch (error) {
      onError?.(error);
    } finally {
      sending = false;
      send.disabled = false;
      area.readOnly = false;
    }
  };
  return { form, area, send, picker };
}
