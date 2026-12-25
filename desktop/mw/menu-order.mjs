export const DEFAULT_MENU_ORDER = ['requests', 'team', 'agentSessions', 'notices', 'board', 'plan', 'rules', 'index'];

export function normalizeMenuOrder(saved, defaults = DEFAULT_MENU_ORDER) {
  const source = Array.isArray(saved) ? saved : [];
  const known = new Set(defaults);
  const order = [];
  const push = key => {
    if (!known.has(key) || order.includes(key)) return;
    order.push(key);
  };
  const add = key => {
    // 旧一级键 agent（Agent 协作）原位展开为两个独立一级菜单
    if (key === 'agent') {
      push('team');
      push('agentSessions');
      return;
    }
    if (key === 'conversations') {
      push('team');
      return;
    }
    push(key);
  };
  source.forEach(add);
  defaults.forEach(add);
  return order;
}
