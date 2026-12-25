import { make } from '../dom.mjs';
import { renderMarkdownMessage } from '../../components/markdown-preview.mjs';

export function renderRichText(text, className = '') {
  const body = make('div', '', ['mw-rich-text', className].filter(Boolean).join(' '));
  body.innerHTML = renderMarkdownMessage(typeof text === 'string' ? text : '');
  return body;
}