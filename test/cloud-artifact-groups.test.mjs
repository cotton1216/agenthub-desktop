import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { buildArtifactGroups } from '../src/cloud/artifact-groups.mjs';
import { CLOUD_CONSOLE_HTML, CLOUD_CONSOLE_JS, CLOUD_CONSOLE_CSS } from '../src/cloud/cloud-console-assets.mjs';

test('buildArtifactGroups：按 cwd 分组、会话去重、按最近更新降序', () => {
  const items = [
    { deviceId: 'd1', originId: 's1', cwd: '/Users/x/ws-a', sessionTitle: 'A', updatedAt: 100, name: 'a1.png' },
    { deviceId: 'd1', originId: 's2', cwd: '/Users/x/ws-a', sessionTitle: 'A2', updatedAt: 300, name: 'a2.md' },
    { deviceId: 'd1', originId: 's3', cwd: '/Users/x/ws-b', sessionTitle: 'B', updatedAt: 200, name: 'b1.png' },
  ];
  const groups = buildArtifactGroups(items);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].key, 'cwd:/Users/x/ws-a', '最近更新的项目排在最前');
  assert.equal(groups[0].title, 'ws-a');
  assert.equal(groups[0].items.length, 2);
  assert.equal(groups[0].sessionCount, 2, '同 cwd 下不同会话去重计数');
  assert.equal(groups[1].title, 'ws-b');
  assert.equal(groups[1].sessionCount, 1);
  assert.equal(groups[1].items.length, 1);
});

test('buildArtifactGroups：无 cwd 时按 设备+会话 分组，标题回退会话名或占位', () => {
  const items = [
    { deviceId: 'd1', originId: 's1', sessionTitle: '会话一', updatedAt: 1 },
    { deviceId: 'd1', originId: 's1', sessionTitle: '会话一', updatedAt: 2 },
    { deviceId: 'd2', originId: 's9', sessionTitle: '', updatedAt: 3 },
  ];
  const groups = buildArtifactGroups(items);
  assert.equal(groups.length, 2);
  const g1 = groups.find(g => g.key === 'sess:d1:s1');
  assert.ok(g1, '无 cwd 时以 sess:device:origin 为 key');
  assert.equal(g1.title, '会话一');
  assert.equal(g1.sessionCount, 1);
  assert.equal(g1.items.length, 2);
  const g2 = groups.find(g => g.key === 'sess:d2:s9');
  assert.equal(g2.title, '未关联项目目录');
});

test('buildArtifactGroups：空输入与非数组安全返回空数组', () => {
  assert.deepEqual(buildArtifactGroups([]), []);
  assert.deepEqual(buildArtifactGroups(null), []);
  assert.deepEqual(buildArtifactGroups(undefined), []);
});

test('buildArtifactGroups：兼容 Windows 路径分隔符，缺省时间归零', () => {
  const groups = buildArtifactGroups([
    { deviceId: 'd', originId: 's', cwd: 'C:\\Users\\x\\proj', updatedAt: undefined },
  ]);
  assert.equal(groups[0].title, 'proj');
  assert.equal(groups[0].maxAt, 0);
  assert.equal(groups[0].sessionCount, 1);
});

test('云端产物库模板：项目 Tab 分组结构、折叠样式与无内联事件，且不回退返回导航', () => {
  assert.ok(CLOUD_CONSOLE_HTML.includes('id="artTabs"'), '产物库必须有项目 Tab 栏容器');
  assert.ok(CLOUD_CONSOLE_JS.includes('renderArtifactTabs'), 'JS 渲染项目 Tab');
  assert.ok(CLOUD_CONSOLE_JS.includes('data-group'), 'Tab 按钮带 data-group 标识');
  assert.ok(CLOUD_CONSOLE_JS.includes('art-group-fold'), '全部项目视图支持折叠面板');
  assert.ok(CLOUD_CONSOLE_JS.includes("'__all__'"), '存在「全部项目」分组键');
  assert.ok(CLOUD_CONSOLE_JS.includes('buildArtifactGroups'), '浏览器端复用分组纯函数');
  assert.ok(CLOUD_CONSOLE_CSS.includes('.art-tabs'), 'Tab 栏样式存在');
  assert.ok(CLOUD_CONSOLE_CSS.includes('.art-tab.active'), 'Tab 选中态样式存在');
  assert.ok(CLOUD_CONSOLE_CSS.includes('.art-group-fold'), '折叠面板样式存在');

  // 既有 PR#8 返回导航约束不得回退
  assert.ok(CLOUD_CONSOLE_HTML.includes('id="artBackBtn"'), '保留返回会话库按钮');
  assert.ok(CLOUD_CONSOLE_JS.includes('artBackBtn'), '返回按钮仍绑定事件');
  assert.ok(CLOUD_CONSOLE_JS.includes("addEventListener('hashchange'"), '保留 hash 路由');
  assert.ok(CLOUD_CONSOLE_CSS.includes('.art-back-bar') && /position:\s*sticky/.test(CLOUD_CONSOLE_CSS), '返回条仍吸顶');

  // 安全约束：无内联事件，app.js 为合法脚本（含注入的纯函数）
  assert.ok(!/\sonclick\s*=/.test(CLOUD_CONSOLE_JS), '不得使用内联 onclick');
  assert.doesNotThrow(() => new vm.Script(CLOUD_CONSOLE_JS), 'CLOUD_CONSOLE_JS 必须是合法脚本');
});
