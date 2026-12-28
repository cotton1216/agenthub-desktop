import { $ } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { loadSpace } from './space-actions.mjs';
import { refresh, bindShell, navigateTo } from './shell.mjs';
import { initTheme } from './theme.mjs';
import { initMobileAccess } from './mobile-access.mjs';
import './chat.mjs';

initTheme();
bindShell();
initMobileAccess();
$('mwClose').onclick = () => $('mwDialog').close();

document.documentElement.dataset.viewMode = 'workspace';

run(async () => {
  const [first] = await call('mwList');
  if (first) app.current = await loadSpace(first.id);
  const hashKey = location.hash.replace(/^#/, '');
  if (hashKey) navigateTo(hashKey);
  await refresh();
});