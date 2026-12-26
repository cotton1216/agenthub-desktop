import { make } from '../dom.mjs';
import { renderMessageHtml, isAutomationMessage } from '../../components/automation-format.mjs';

export function renderRichText(text, className = '') {
  const body = make('div', '', ['mw-rich-text', className].filter(Boolean).join(' '));
  if (isAutomationMessage(text)) body.classList.add('is-automation');
  body.innerHTML = renderMessageHtml(text);
  return body;
}