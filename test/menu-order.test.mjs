import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MENU_ORDER, normalizeMenuOrder } from '../desktop/mw/menu-order.mjs';

test('一级菜单包含消息中心，旧会话/团队子键合并迁移', () => {
  assert.deepEqual(DEFAULT_MENU_ORDER, ['requests', 'agent', 'notices', 'board', 'plan', 'rules', 'index']);
  assert.deepEqual(
    normalizeMenuOrder(['rules', 'requests', 'conversations', 'agentSessions', 'board', 'plan', 'team', 'index']),
    ['rules', 'requests', 'agent', 'board', 'plan', 'index', 'notices'],
    '旧菜单顺序中会话、Agent 团队与 Agent 会话合并到最早出现的 agent 位置，新消息菜单追加到末尾',
  );
  assert.deepEqual(
    normalizeMenuOrder(['rules', 'conversations', 'board', 'team', 'agentSessions', 'unknown', 'plan']),
    ['rules', 'agent', 'board', 'plan', 'requests', 'notices', 'index'],
    '重复旧键只保留一个 agent，未知键忽略，缺失的默认菜单追加到末尾',
  );
  assert.deepEqual(normalizeMenuOrder(null), DEFAULT_MENU_ORDER);
});
