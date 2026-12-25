import { $, make, btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { render } from './router.mjs';

const agentsPage = $('agentsPage');
const agentsText = $('agentsText');
const agentsSave = $('agentsSave');
let agentsFile;
let pendingAgentsNavigation;

const fileState = file => file.revision === null ? 'missing' : (file.text === '' ? 'empty' : 'ok');

function agentsStatus(message) {
  const status = $('agentsStatus');
  status.hidden = !message;
  status.textContent = message;
}

function updateFileState(id, target, file) {
  if (app.current?.id !== id) return;
  const state = fileState(file);
  if (target.kind === 'index') {
    const item = app.current.indexFiles?.find(entry => entry.relative === target.relative);
    if (item) item.state = state;
    return;
  }
  app.current.agentFiles ??= {};
  app.current.agentFiles[target.path ?? app.current.root] = state;
  indexTree();
}

function loadFile(id, file, target) {
  const isIndex = target.kind === 'index';
  const label = isIndex ? target.relative : 'AGENTS.md';
  $('agentsTitle').textContent = label;
  $('agentsTitle').title = file.path;
  agentsText.setAttribute('editor-label', label);
  agentsText.value = file.text;
  agentsFile = {
    ...file,
    id,
    kind: target.kind,
    projectPath: isIndex ? undefined : target.path,
    relative: isIndex ? target.relative : undefined,
  };
  agentsFile.editorText = agentsText.value;
  pendingAgentsNavigation = undefined;
  $('agentsDiscard').hidden = true;
  agentsSave.disabled = file.revision !== null;
  agentsSave.textContent = file.revision === null && !isIndex ? '创建 AGENTS.md' : '保存';
  agentsStatus(file.revision === null
    ? (isIndex ? `${label} 尚不存在。` : '当前目录尚无 AGENTS.md。点击「创建」后才写入磁盘。')
    : '');
  updateFileState(id, target, file);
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

function sameTarget(file, target) {
  if (!file || file.id !== app.current?.id || file.kind !== target.kind) return false;
  return target.kind === 'index' ? file.relative === target.relative : file.projectPath === target.path;
}

function openFile(target, request, api) {
  if (!app.current?.root) return;
  if (!agentsPage.hidden && sameTarget(agentsFile, target)) return;
  leaveAgents(() => run(async () => {
    const id = app.current.id;
    loadFile(id, await call(api, { id, ...request }), target);
    showAgents(true);
  }));
}

export function openAgents(path) {
  openFile({ kind: 'agents', path }, { path }, 'mwReadAgents');
}

export function openIndex(relative) {
  openFile({ kind: 'index', relative }, { relative }, 'mwReadIndex');
}

agentsText.oninput = () => {
  if (!agentsFile) return;
  agentsSave.disabled = agentsFile.revision !== null && agentsText.value === agentsFile.editorText;
  pendingAgentsNavigation = undefined;
  $('agentsDiscard').hidden = true;
};

agentsSave.onclick = async () => {
  if (agentsSave.disabled || !agentsFile) return;
  agentsSave.disabled = true;
  agentsText.readOnly = true;
  try {
    const { id, revision, kind, projectPath, relative } = agentsFile;
    const text = agentsText.value;
    const target = kind === 'index' ? { kind: 'index', relative } : { kind: 'agents', path: projectPath };
    const request = kind === 'index' ? { id, relative, revision, text } : { id, path: projectPath, revision, text };
    const api = kind === 'index' ? 'mwSaveIndex' : 'mwSaveAgents';
    loadFile(id, await call(api, request), target);
    agentsStatus('已保存到本机原文件。');
  } catch (error) {
    agentsStatus(error.message);
    agentsSave.disabled = false;
  } finally {
    agentsText.readOnly = false;
  }
};

$('agentsClose').onclick = () => leaveAgents(() => {
  if (['index', 'rules'].includes(app.page)) render();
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
    if (!agentsPage.hidden && agentsFile?.kind === 'agents' && agentsFile.projectPath === projectPath) rule.setAttribute('aria-current', 'true');
    tree.append(rule);
  };

  if (app.current.root) addEntry('根目录');
  for (const path of [...app.current.directories].filter(path => path !== app.current.root).sort((a, b) => a.localeCompare(b, 'zh-CN'))) {
    const local = app.current.root && path.startsWith(app.current.root + '/');
    const label = local ? path.slice(app.current.root.length + 1) : (path.split('/').at(-1) || path);
    addEntry(label, path);
  }
}
