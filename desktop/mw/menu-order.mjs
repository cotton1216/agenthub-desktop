export const DEFAULT_MENU_ORDER = ['requests', 'agent', 'board', 'plan', 'rules', 'index'];
export const AGENT_PAGE_KEYS = ['conversations', 'team', 'agentSessions'];

export function normalizeMenuOrder(saved, defaults = DEFAULT_MENU_ORDER) {
  const source = Array.isArray(saved) ? saved : [];
  const known = new Set(defaults);
  const order = [];
  const add = key => {
    const normalized = AGENT_PAGE_KEYS.includes(key) ? 'agent' : key;
    if (!known.has(normalized) || order.includes(normalized)) return;
    order.push(normalized);
  };
  source.forEach(add);
  defaults.forEach(add);
  return order;
}