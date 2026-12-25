export const DEFAULT_MENU_ORDER = ['requests', 'agent', 'notices', 'board', 'plan', 'rules', 'index'];
export const AGENT_PAGE_KEYS = ['team', 'agentSessions'];
const LEGACY_AGENT_KEYS = new Set(['conversations', 'team', 'agentSessions']);

export function normalizeMenuOrder(saved, defaults = DEFAULT_MENU_ORDER) {
  const source = Array.isArray(saved) ? saved : [];
  const known = new Set(defaults);
  const order = [];
  const add = key => {
    const normalized = LEGACY_AGENT_KEYS.has(key) ? 'agent' : key;
    if (!known.has(normalized) || order.includes(normalized)) return;
    order.push(normalized);
  };
  source.forEach(add);
  defaults.forEach(add);
  return order;
}
