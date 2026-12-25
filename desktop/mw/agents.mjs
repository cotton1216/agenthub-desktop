import { $, make, btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { render } from './router.mjs';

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
  if (app.current?.id === id) {
    app.current.agentFiles ??= {};
    app.current.agentFiles[path ?? app.current.root] = file.revision === null ? 'missing' : (file.text === '' ? 'empty' : 'ok');
  }
  agentsFile = { ...file, id, projectPath: path };
  $('agentsTitle').title = file.path;
  agentsText.value = file.text;
  agentsFile.editorText = agentsText.value;
  pendingAgentsNavigation = undefined;
  $('agentsDiscard').hidden = true;
  agentsSave.disabled = file.revision !== null;
  agentsSave.textContent = file.revision === null ? '创建 AGENTS.md' : '保存';
  agentsStatus(file.revision === null ? '当前目录尚无 AGENTS.md。点击「创建」后才写入磁盘。' : '');
  indexTree();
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

$('agentsClose').onclick = () => leaveAgents(() => {
  if (app.page === 'index') render();
});

$('agentsDiscard').onclick = () => {
  if (agentsText.readOnly) return;
  const next = pendingAgentsNavigation;
  pendingAgentsNavigation = undefined;
  showAgents(false);
  next?.();
};

export function indexTree() {
  const tree = $('mwAgentsSubmenu');
  if (!tree) return;
  tree.replaceChildren();
  if (!app.current) return;

  const stateLabel = { missing: '未创建', empty: '空文件', invalid: '不可读取' };
  const addEntry = (label, projectPath) => {
    const path = projectPath ?? app.current.root;
    const state = app.current.agentFiles?.[path] ?? 'missing';
    const rule = btn('', () => openAgents(projectPath));
    rule.className = state === 'ok' ? 'mw-agent-doc' : 'mw-agent-doc is-empty';
    if (state !== 'ok') rule.dataset.agentsState = state;
    rule.title = path + '/AGENTS.md' + (state === 'ok' ? '' : ' · ' + stateLabel[state]);
    const status = state === 'ok' ? '' : ' · ' + stateLabel[state];
    rule.append(make('span', label), make('small', 'AGENTS.md' + status));
    if (!agentsPage.hidden && agentsFile?.projectPath === projectPath) rule.setAttribute('aria-current', 'true');
    tree.append(rule);
  };

  if (app.current.root) addEntry('根目录');
  for (const path of [...app.current.directories].filter(path => path !== app.current.root).sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
    const local = app.current.root && path.startsWith(app.current.root + '/');
    const label = local ? path.slice(app.current.root.length + 1) : (path.split('/').at(-1) || path);
    addEntry(label, path);
  }
}
