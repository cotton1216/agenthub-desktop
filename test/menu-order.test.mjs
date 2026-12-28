import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MENU_ORDER, normalizeMenuOrder } from '../desktop/mw/menu-order.mjs';

test('侧栏默认一级菜单：Agent 会话、工作区看板、消息与 Agents 列表', () => {
  assert.deepEqual(DEFAULT_MENU_ORDER, ['agentSessions', 'worktrees', 'notices', 'index']);
});

test('旧 mw.menuOrder 中的已下线菜单键被剔除，缺失默认项补齐且去重', () => {
  assert.deepEqual(
    normalizeMenuOrder(['rules', 'requests', 'team', 'board', 'plan', 'index', 'notices', 'agentSessions']),
    ['index', 'notices', 'agentSessions', 'worktrees'],
    '保留用户原相对顺序中的有效菜单，追加缺失默认项',
  );
  assert.deepEqual(
    normalizeMenuOrder(['rules', 'agent', 'board', 'agentSessions', 'unknown', 'conversations', 'team']),
    ['agentSessions', 'worktrees', 'notices', 'index'],
    '旧 agent/conversations 归并到 Agent 会话，已隐藏键与未知键忽略',
  );
  assert.deepEqual(normalizeMenuOrder(null), DEFAULT_MENU_ORDER);
});
