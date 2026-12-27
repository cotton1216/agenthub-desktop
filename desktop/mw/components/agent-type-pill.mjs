import { make } from '../dom.mjs';
import { agentLogo } from '../agent-logos.mjs';

const TYPE_LABELS = { codex: 'Codex', doubao: '豆包', workbuddy: 'WorkBuddy', ruyi: '如意', dsh: '如意' };

export const typeLabel = type => TYPE_LABELS[type] || type || '未知';
export const typeClass = type => (['codex', 'doubao', 'workbuddy'].includes(type) ? type : (type === 'ruyi' || type === 'dsh' ? 'ruyi' : 'other'));

/** 智能体类型胶囊：textContent 严格等于类型文字（内置 Logo 为无文字 SVG），列表、详情与消息 item 共用。 */
export function typePill(type) {
  const pill = make('span', '', `mw-agent-type-pill is-${typeClass(type)}`);
  pill.dataset.agentType = type || '';
  pill.append(agentLogo(type, { size: 14 }), document.createTextNode(typeLabel(type)));
  return pill;
}

/** 角色/动作文字胶囊（用户、交接、回执等）：textContent 严格等于传入文字。 */
export function labelPill(text, variant = 'other') {
  const pill = make('span', String(text ?? ''), `mw-agent-type-pill is-${variant}`);
  pill.dataset.roleVariant = variant;
  return pill;
}
