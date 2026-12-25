export const NEAR_BOTTOM_PX = 32;

export function isNearBottom(el, threshold = NEAR_BOTTOM_PX) {
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
}

export function scrollToBottom(el, { raf = globalThis.requestAnimationFrame } = {}) {
  if (!el) return;
  el.scrollTop = el.scrollHeight;
  if (raf && el.isConnected !== false) {
    raf(() => {
      if (el.isConnected !== false) el.scrollTop = el.scrollHeight;
    });
  }
}

export function preserveAfterPrepend(el, prevHeight, prevTop) {
  if (!el) return;
  el.scrollTop = Math.max(0, prevTop + (el.scrollHeight - prevHeight));
}
