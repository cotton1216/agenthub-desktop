import { $ } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { leaveAgents } from './agents.mjs';
import { loadSpace } from './space-actions.mjs';
import { refresh, bindShell, navigateTo } from './shell.mjs';
import { initTheme } from './theme.mjs';
import { initMobileAccess } from './mobile-access.mjs';
import './chat.mjs';

initTheme();
bindShell();
initMobileAccess();
$('mwClose').onclick = () => $('mwDialog').close();

function setWorkspaceMode(inWorkspace) {
  $('mwLayout').hidden = !inWorkspace;
  $('drillLayout').hidden = inWorkspace;
  $('mwSpaceSwitch').hidden = !inWorkspace;
  const drill = $('openDrill');
  drill.setAttribute('aria-pressed', String(!inWorkspace));
  drill.textContent = inWorkspace ? '接入演练' : '返回工作台';
  document.documentElement.dataset.viewMode = inWorkspace ? 'workspace' : 'drill';
}
document.documentElement.dataset.viewMode = 'workspace';

$('openDrill').onclick = () => {
  if ($('drillLayout').hidden) leaveAgents(() => setWorkspaceMode(false));
  else setWorkspaceMode(true);
};

run(async () => {
  const [first] = await call('mwList');
  if (first) app.current = await loadSpace(first.id);
  const hashKey = location.hash.replace(/^#/, '');
  if (hashKey) navigateTo(hashKey);
  await refresh();
});