import { $ } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { leaveAgents } from './agents.mjs';
import { loadSpace } from './space-actions.mjs';
import { refresh, bindShell } from './shell.mjs';
import { initTheme } from './theme.mjs';
import { initMobileAccess } from './mobile-access.mjs';
import './chat.mjs';

initTheme();
bindShell();
initMobileAccess();
$('mwClose').onclick = () => $('mwDialog').close();

for (const [button, show] of [['openMw', true], ['openDrill', false]]) {
  $(button).onclick = () => {
    const change = () => {
      $('mwLayout').hidden = !show;
      $('drillLayout').hidden = show;
      $('mwSpaceSwitch').hidden = !show;
      $('openMw').setAttribute('aria-pressed', String(show));
      $('openDrill').setAttribute('aria-pressed', String(!show));
    };
    if (show) change();
    else leaveAgents(change);
  };
}

run(async () => {
  const [first] = await call('mwList');
  if (first) app.current = await loadSpace(first.id);
  await refresh();
});