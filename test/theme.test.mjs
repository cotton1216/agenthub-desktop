import test from 'node:test';
import assert from 'node:assert/strict';
import { THEME_CHOICES, normalizeTheme, resolveTheme } from '../desktop/mw/theme.mjs';

test('主题偏好规范化与系统深浅解析', () => {
  assert.deepEqual(THEME_CHOICES, ['light', 'dark', 'system']);
  assert.equal(normalizeTheme('light'), 'light');
  assert.equal(normalizeTheme('dark'), 'dark');
  assert.equal(normalizeTheme('system'), 'system');
  assert.equal(normalizeTheme('unknown'), 'light');
  assert.equal(normalizeTheme(null), 'light');
  assert.equal(resolveTheme('light', true), 'light', '显式浅色不受系统深色影响');
  assert.equal(resolveTheme('dark', false), 'dark', '显式深色不受系统浅色影响');
  assert.equal(resolveTheme('system', true), 'dark', '系统深色时跟随为深色');
  assert.equal(resolveTheme('system', false), 'light', '系统浅色时跟随为浅色');
});
