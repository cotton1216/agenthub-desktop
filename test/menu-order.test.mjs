import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MENU_ORDER, normalizeMenuOrder } from '../desktop/mw/menu-order.mjs';

test('一级菜单包含 Agent 团队与 Agent 会话，旧 Agent 协作键原位展开迁移', () => {
  assert.deepEqual(DEFAULT_MENU_ORDER, ['requests', 'team', 'agentSessions', 'notices', 'board', 'plan', 'rules', 'index']);
  assert.deepEqual(
    normalizeMenuOrder(['rules', 'requests', 'agent', 'board', 'plan', 'index', 'notices']),
    ['rules', 'requests', 'team', 'agentSessions', 'board', 'plan', 'index', 'notices'],
    '旧 mw.menuOrder 中的 agent 在最早出现的位置展开为 team 与 agentSessions，其余顺序保持',
  );
  assert.deepEqual(
    normalizeMenuOrder(['rules', 'conversations', 'board', 'agentSessions', 'unknown', 'plan', 'team']),
    ['rules', 'team', 'board', 'agentSessions', 'plan', 'requests', 'notices', 'index'],
    '旧 conversations 归入 team 且去重，未知键忽略，缺失的默认菜单追加到末尾',
  );
  assert.deepEqual(normalizeMenuOrder(null), DEFAULT_MENU_ORDER);
});
