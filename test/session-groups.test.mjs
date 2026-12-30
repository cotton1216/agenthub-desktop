import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAgentGroups,
  flattenProjectGroups,
  projectLabelOf,
  projectKeyOf,
  NO_PROJECT_KEY,
} from '../desktop/mw/session-groups.mjs';

const s = (id, agentType, cwd, updated_at = 0, pinned = 0) => ({ id, agent_type: agentType, cwd, updated_at, pinned });

test('buildAgentGroups：空输入与非数组安全返回空数组', () => {
  assert.deepEqual(buildAgentGroups([]), []);
  assert.deepEqual(buildAgentGroups(null), []);
  assert.deepEqual(buildAgentGroups(undefined), []);
  assert.deepEqual(buildAgentGroups('nope'), []);
});

test('buildAgentGroups：按智能体 -> 工作目录两级分组并计数', () => {
  const groups = buildAgentGroups([
    s('c1', 'codex', '/Users/x/ws-a'),
    s('c2', 'codex', '/Users/x/ws-a'),
    s('c3', 'codex', '/Users/x/ws-b'),
    s('d1', 'doubao', '/Users/x/ws-a'),
  ], { typeLabel: t => ({ codex: 'Codex', doubao: '豆包' })[t] || t });

  assert.equal(groups.length, 2);
  const codex = groups.find(g => g.agentType === 'codex');
  assert.equal(codex.label, 'Codex');
  assert.equal(codex.count, 3);
  assert.equal(codex.projects.length, 2);
  assert.deepEqual(codex.projects.map(p => p.label), ['ws-a', 'ws-b']);
  assert.equal(codex.projects[0].count, 2);
  assert.deepEqual(codex.projects[0].sessions.map(x => x.id), ['c1', 'c2']);

  const doubao = groups.find(g => g.agentType === 'doubao');
  assert.equal(doubao.label, '豆包');
  assert.equal(doubao.projects[0].label, 'ws-a');
});

test('buildAgentGroups：组顺序严格跟随入参首次出现顺序（不按时间重排），保住首行契约', () => {
  // 入参已按 pinned/updated 排序：第一条是 doubao（即便它 updated_at 更小）
  const groups = buildAgentGroups([
    s('d-top', 'doubao', '/p/d', 100),
    s('c-new', 'codex', '/p/c', 9999),
    s('r-new', 'ruyi', '/p/r', 8888),
  ]);
  assert.deepEqual(groups.map(g => g.agentType), ['doubao', 'codex', 'ruyi']);
  const codex = groups.find(g => g.agentType === 'codex');
  assert.equal(codex.projects[0].sessions[0].id, 'c-new');
});

test('buildAgentGroups：同一目录被不同智能体使用时归入各自智能体，项目 key 不冲突', () => {
  const groups = buildAgentGroups([
    s('c1', 'codex', '/same/proj'),
    s('r1', 'ruyi', '/same/proj'),
  ]);
  const keys = groups.flatMap(g => g.projects.map(p => p.key));
  assert.equal(new Set(keys).size, 2);
  assert.ok(keys[0].startsWith('project:codex:'));
  assert.ok(keys[1].startsWith('project:ruyi:'));
});

test('buildAgentGroups：缺 cwd 归到「未记录工作目录」，同智能体合并；agent_type 缺失默认 codex', () => {
  const groups = buildAgentGroups([
    s('x1', undefined, ''),
    s('x2', 'codex', null),
    s('x3', 'codex', '   '),
  ]);
  assert.equal(groups.length, 1);
  const project = groups[0].projects[0];
  assert.equal(project.label, '未记录工作目录');
  assert.equal(project.key, `project:codex:${NO_PROJECT_KEY}`);
  assert.equal(project.count, 3);
  assert.equal(projectKeyOf({ cwd: undefined }), NO_PROJECT_KEY);
  assert.equal(projectLabelOf({ cwd: undefined }), '未记录工作目录');
});

test('buildAgentGroups：兼容 Windows 与尾部斜杠路径，目录名取末段', () => {
  const groups = buildAgentGroups([
    s('w1', 'codex', 'C:\\Users\\x\\proj-win\\'),
    s('m1', 'codex', '/Users/x/proj-mac/'),
  ]);
  const labels = groups[0].projects.map(p => p.label).sort();
  assert.deepEqual(labels, ['proj-mac', 'proj-win']);
});

test('buildAgentGroups：不修改入参数组或会话对象', () => {
  const input = [s('c1', 'codex', '/a'), s('c2', 'codex', '/b')];
  const snapshot = JSON.stringify(input);
  buildAgentGroups(input);
  assert.equal(JSON.stringify(input), snapshot);
});

test('flattenProjectGroups：单类型 Tab 平铺项目组且保持顺序，非法输入安全', () => {
  const tree = buildAgentGroups([
    s('c1', 'codex', '/a'),
    s('c2', 'codex', '/b'),
    s('d1', 'doubao', '/a'),
  ]);
  const flat = flattenProjectGroups(tree);
  assert.equal(flat.length, 3);
  assert.ok(flat.every(p => p.type === 'project'));
  assert.deepEqual(flat.map(p => p.key), tree.flatMap(a => a.projects.map(p => p.key)));
  assert.deepEqual(flattenProjectGroups(null), []);
  assert.deepEqual(flattenProjectGroups([]), []);
});
