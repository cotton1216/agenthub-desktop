import { $ } from './dom.mjs';
import { app } from './app-state.mjs';

const bridge = window.agentHub;

export async function call(name, arg) {
  const result = await bridge[name](arg);
  if (result.error) { const err = Error(result.error); if (result.code) err.code = result.code; if (result.status) err.status = result.status; throw err; }
  return result.data;
}

export function notify(message) {
  const status = $('mwStatus');
  status.hidden = !message;
  status.textContent = message;
}

export async function run(fn) {
  if (app.busy) return;
  app.busy = true;
  notify('');
  try {
    await fn();
  } catch (error) {
    notify(error.message);
  } finally {
    app.busy = false;
  }
}