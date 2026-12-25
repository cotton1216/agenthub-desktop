import { btn } from './dom.mjs';
import { call, run } from './api.mjs';
import { app } from './app-state.mjs';
import { render } from './router.mjs';
import { openThreadDialog } from './thread-dialog.mjs';

export async function update(name, data) {
  app.current = await call(name, { id: app.current.id, ...data });
  render();
}

export function loadSpace(id) {
  return call('mwAutoIndex', { id });
}

export function refreshButton() {
  return btn('刷新', () => run(async () => {
    app.current = await loadSpace(app.current.id);
    render();
  }));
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
  openThreadDialog(thread.id);
  return thread;
}