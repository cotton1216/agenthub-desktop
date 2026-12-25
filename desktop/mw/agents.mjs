import { $, make, btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';

const agentsPage = $('agentsPage');
const agentsText = $('agentsText');
const agentsSave = $('agentsSave');
let agentsFile;
let pendingAgentsNavigation;

function agentsStatus(message) {
  const status = $('agentsStatus');
  status.hidden = !message;
  status.textContent = message;
}

function loadAgents(id, file, path) {
  agentsFile = { ...file, id, projectPath: path };
  $('agentsTitle').title = file.path;
  agentsText.value = file.text;
  agentsFile.editorText = agentsText.value;
  pendingAgentsNavigation = undefined;
  $('agentsDiscard').hidden = true;
  agentsSave.disabled = file.revision !== null;
  agentsSave.textContent = file.revision === null ? '创建 AGENTS.md' : '保存';
  agentsStatus(file.revision === null ? '当前目录尚无 AGENTS.md。点击「创建」后才写入磁盘。' : '');
}

function showAgents(show) {
  agentsPage.hidden = !show;
  $('mwBody').hidden = show;
  indexTree();
  $('mwMain').scrollTop = 0;
}

export function leaveAgents(next = () => {}) {
  if (agentsPage.hidden) {
    next();
    return;
  }
  if (agentsText.readOnly) return;
  if (agentsText.value !== agentsFile.editorText) {
    pendingAgentsNavigation = next;
    $('agentsDiscard').hidden = false;
    agentsStatus('还有未保存的更改。可以先保存，或点「放弃更改」后继续。');
    return;
  }
  showAgents(false);
  next();
}

export function openAgents(path) {
  if (!agentsPage.hidden && agentsFile?.projectPath === path && agentsFile.id === app.current.id) return;
  leaveAgents(() => run(async () => {
    const id = app.current.id;
    loadAgents(id, await call('mwReadAgents', { id, path }), path);
    showAgents(true);
  }));
}

agentsText.oninput = () => {
  agentsSave.disabled = agentsFile.revision !== null && agentsText.value === agentsFile.editorText;
  pendingAgentsNavigation = undefined;
  $('agentsDiscard').hidden = true;
};

agentsSave.onclick = async () => {
  if (agentsSave.disabled) return;
  agentsSave.disabled = true;
  agentsText.readOnly = true;
  try {
    const { id, revision, projectPath } = agentsFile;
    const text = agentsText.value;
    loadAgents(id, await call('mwSaveAgents', { id, path: projectPath, revision, text }), projectPath);
    agentsStatus('已保存到本机原文件。');
  } catch (error) {
    agentsStatus(error.message);
    agentsSave.disabled = false;
  } finally {
    agentsText.readOnly = false;
  }
};

$('agentsClose').onclick = () => leaveAgents();

$('agentsDiscard').onclick = () => {
  if (agentsText.readOnly) return;
  const next = pendingAgentsNavigation;
  pendingAgentsNavigation = undefined;
  showAgents(false);
  next?.();
};

export function indexTree() {
  const tree = $('mwTree');
  tree.replaceChildren();
  if (!app.current) return;

  const top = make('details', '', 'mw-tree-root');
  top.open = true;
  top.append(make('summary', 'Agents 列表'));
  if (app.current.root) {
    const rule = btn('AGENTS.md', () => openAgents());
    rule.title = app.current.root + '/AGENTS.md';
    if (!agentsPage.hidden && !agentsFile?.projectPath) rule.setAttribute('aria-current', 'true');
    top.append(rule);
  }

  const groups = new Map();
  const grouped = (parent, label, key) => {
    if (groups.has(key)) return groups.get(key);
    const group = make('details', '', 'mw-tree-project');
    group.open = true;
    group.append(make('summary', label));
    parent.append(group);
    groups.set(key, group);
    return group;
  };

  for (const path of [...app.current.directories].filter(path => path !== app.current.root).sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
    const local = app.current.root && (path === app.current.root || path.startsWith(app.current.root + '/'));
    const parts = local
      ? (path === app.current.root ? ['根目录项目'] : path.slice(app.current.root.length + 1).split('/'))
      : [path.split('/').at(-1) || path];
    let node = local ? top : grouped(top, '外部项目', 'external');
    let key = 'local';
    for (const label of parts.slice(0, -1)) {
      key += '/' + label;
      node = grouped(node, label, key);
    }
    const row = make('details', '', 'mw-tree-project');
    row.append(make('summary', parts.at(-1)));
    row.title = path;
    const rule = btn('AGENTS.md', () => openAgents(path));
    if (!agentsPage.hidden && agentsFile?.projectPath === path) {
      row.open = true;
      rule.setAttribute('aria-current', 'true');
    }
    row.append(rule);
    node.append(row);
  }
  tree.append(top);
}