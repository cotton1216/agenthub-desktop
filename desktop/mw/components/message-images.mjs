import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';

const SAFE_DATA_IMG = /^data:image\/(png|jpeg|webp|gif);base64,/i;
let openDialog = null;

export function openImageLightbox(src, alt = '') {
  if (typeof src !== 'string' || !SAFE_DATA_IMG.test(src)) return;
  if (openDialog?.open) openDialog.close();
  const dlg = make('dialog', '', 'mw-image-lightbox');
  dlg.setAttribute('aria-label', '图片大图预览');
  const bar = make('div', '', 'mw-image-lightbox-bar');
  bar.append(make('span', alt || '会话图片预览', 'mw-image-lightbox-title'));
  const closeBtn = btn('关闭 ✕', () => dlg.close());
  closeBtn.type = 'button';
  closeBtn.className = 'mw-image-lightbox-close';
  bar.append(closeBtn);
  const img = document.createElement('img');
  img.src = src;
  img.alt = alt || '会话图片预览';
  img.className = 'mw-image-lightbox-img';
  dlg.append(bar, img);
  dlg.addEventListener('click', event => { if (event.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => { dlg.remove(); if (openDialog === dlg) openDialog = null; }, { once: true });
  document.body.append(dlg);
  openDialog = dlg;
  dlg.showModal();
}

function makeZoomableImg(src, alt = '') {
  const img = document.createElement('img');
  img.src = src;
  img.alt = alt || '会话图片';
  img.className = 'mw-md-image';
  img.title = '点击放大查看';
  img.tabIndex = 0;
  img.addEventListener('click', () => openImageLightbox(src, alt));
  img.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); openImageLightbox(src, alt); }
  });
  return img;
}

export function hydrateMarkdownImages(container, sessionId) {
  if (!container) return;
  for (const slot of container.querySelectorAll('.mw-md-image-slot')) {
    if (slot.dataset.hydrated === '1') continue;
    slot.dataset.hydrated = '1';
    const src = slot.dataset.imageSrc || '';
    const alt = slot.textContent.replace(/^图片：/, '') || '';
    if (SAFE_DATA_IMG.test(src)) {
      slot.replaceWith(makeZoomableImg(src, alt));
      continue;
    }
    const wrap = make('span', '', 'mw-md-image-pending');
    wrap.textContent = '加载图片中…';
    slot.replaceWith(wrap);
    call('mwAgentSessionImage', { src, sessionId })
      .then(res => {
        const dataUrl = res?.dataUrl || '';
        if (!SAFE_DATA_IMG.test(dataUrl)) throw new Error('图片数据无效');
        wrap.replaceWith(makeZoomableImg(dataUrl, alt || src));
      })
      .catch(() => {
        wrap.className = 'mw-md-image-error';
        const shortName = src.split('/').pop() || src.slice(0, 40);
        wrap.textContent = `图片未显示：${shortName.length > 32 ? shortName.slice(0, 32) + '…' : shortName}（文件已清理或不可读取）`;
        wrap.title = src;
      });
  }
}

export function renderMessageImages(images) {
  if (!Array.isArray(images) || !images.length) return null;
  const valid = images.filter(it => SAFE_DATA_IMG.test(it?.src || ''));
  if (!valid.length) return null;
  const wrap = make('div', '', 'mw-message-image-gallery');
  valid.forEach((it, i) => wrap.append(makeZoomableImg(it.src, `${it.mime || '图片'} #${i + 1}`)));
  return wrap;
}
