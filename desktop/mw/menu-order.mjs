export const DEFAULT_MENU_ORDER = ['agentSessions', 'worktrees', 'notices', 'index'];

export function normalizeMenuOrder(saved, defaults = DEFAULT_MENU_ORDER) {
  const source = Array.isArray(saved) ? saved : [];
  const known = new Set(defaults);
  const order = [];
  const push = key => {
    if (!known.has(key) || order.includes(key)) return;
    order.push(key);
  };
  const add = key => {
    // 已精简下线的旧一级键（team/board/requests/plan/rules 等）自动丢弃；
    // 旧版 agent / conversations 键归并到 Agent 会话
    if (key === 'agent' || key === 'conversations') {
      push('agentSessions');
      return;
    }
    push(key);
  };
  source.forEach(add);
  defaults.forEach(add);
  return order;
}
