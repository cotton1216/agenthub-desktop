import { call } from './api.mjs';
import { app } from './app-state.mjs';
import { render } from './router.mjs';

export async function update(name, data) {
  app.current = await call(name, { id: app.current.id, ...data });
  render();
}

export function move(workPackage, actor, action, target, note) {
  return update('mwMove', {
    wp: workPackage.id,
    revision: workPackage.revision,
    actor,
    action,
    target,
    note,
  });
}

export async function openProjectThread(kind, context) {
  const thread = await call('mwThreadOpen', { id: app.current.id, kind, context });
  app.chatThread = thread.id;
  app.page = 'conversations';
  render();
}