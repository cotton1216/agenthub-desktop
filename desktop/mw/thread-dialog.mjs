import { $ } from './dom.mjs';
import { createThreadDetail } from './components/thread-detail.mjs';
import { render } from './router.mjs';

let activeView = null;

export function closeThreadDialog() {
  const dialog = $('mwThreadDialog');
  activeView?.dispose();
  activeView = null;
  if (dialog?.open) dialog.close();
}

export function openThreadDialog(threadId) {
  const dialog = $('mwThreadDialog');
  const host = $('mwThreadDialogBody');
  activeView?.dispose();
  activeView = createThreadDetail({
    threadId,
    onNavigate: () => {
      closeThreadDialog();
      render();
    },
  });
  host.replaceChildren(activeView.element);
  dialog.querySelector('#mwThreadDialogTitle').textContent = '线程会话';
  if (!dialog.open) dialog.showModal();
}
