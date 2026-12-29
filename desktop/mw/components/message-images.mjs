import { make, btn } from '../dom.mjs';
import { call } from '../api.mjs';

const SAFE_DATA_IMG = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml);base64,/i;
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

const mdImageCache = new Map(); // sessionId|src -> dataUrl（重建消息列表时同步挂载，避免反复请求与闪烁）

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
    const cacheKey = `${sessionId || ''}|${src}`;
    if (mdImageCache.has(cacheKey)) {
      slot.replaceWith(makeZoomableImg(mdImageCache.get(cacheKey), alt || src));
      continue;
    }
    const wrap = make('span', '', 'mw-md-image-pending');
    wrap.textContent = '加载图片中…';
    slot.replaceWith(wrap);
    call('mwAgentSessionImage', { src, sessionId })
      .then(res => {
        const dataUrl = res?.dataUrl || '';
        if (!SAFE_DATA_IMG.test(dataUrl)) throw new Error('图片数据无效');
        mdImageCache.set(cacheKey, dataUrl);
        wrap.replaceWith(makeZoomableImg(dataUrl, alt || src));
      })
      .catch(err => {
        wrap.className = 'mw-md-image-error';
        wrap.dataset.errorReason = String(err?.message || err || '');
        const shortName = src.split('/').pop() || src.slice(0, 40);
        wrap.textContent = `图片未显示：${shortName.length > 32 ? shortName.slice(0, 32) + '…' : shortName}（文件已清理或不可读取）`;
        wrap.title = String(err?.message || err || '') + '\n' + src;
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


/**
 * 在消息容器底部渲染文本中提取出的图片路径预览；与已有画廊按最终 dataUrl 去重。
 * 绝对/带目录路径加载失败显示占位提示；纯文件名候选找不到时静默忽略（避免噪音）。
 */
const pathImageCache = new Map(); // sessionId|src -> dataUrl（成功结果缓存，重绘时同步挂载避免闪烁）

export function hydratePathImages(container, paths, sessionId, existingGallery = null) {
  if (!Array.isArray(paths) || !paths.length) return;
  const seen = new Set();
  existingGallery?.querySelectorAll('img.mw-md-image')?.forEach(im => { if (im.src) seen.add(im.src); });
  const gallery = make('div', '', 'mw-message-image-gallery mw-path-image-gallery');
  container.append(gallery);

  for (const src of paths) {
    const cacheKey = `${sessionId || ''}|${src}`;
    if (pathImageCache.has(cacheKey)) {
      const cached = pathImageCache.get(cacheKey);
      if (!seen.has(cached)) { seen.add(cached); gallery.append(makeZoomableImg(cached, src.split('/').pop() || src)); }
      continue;
    }
    const wrapSpan = make('span', '', 'mw-md-image-pending');
    wrapSpan.textContent = '加载图片中…';
    gallery.append(wrapSpan);
    call('mwAgentSessionImage', { src, sessionId })
      .then(res => {
        const dataUrl = res?.dataUrl || '';
        if (!SAFE_DATA_IMG.test(dataUrl)) throw new Error('图片数据无效');
        pathImageCache.set(cacheKey, dataUrl);
        if (seen.has(dataUrl) || !wrapSpan.isConnected) { if (wrapSpan.isConnected) wrapSpan.remove(); }
        else {
          seen.add(dataUrl);
          wrapSpan.replaceWith(makeZoomableImg(dataUrl, src.split('/').pop() || src));
        }
        cleanupGallery();
      })
      .catch(() => {
        if (!wrapSpan.isConnected) return;
        if (!src.includes('/')) { wrapSpan.remove(); }
        else {
          wrapSpan.className = 'mw-md-image-error';
          const shortName = src.split('/').pop() || src.slice(0, 40);
          wrapSpan.textContent = `图片未显示：${shortName.length > 32 ? shortName.slice(0, 32) + '…' : shortName}（文件已清理或不可读取）`;
          wrapSpan.title = src;
        }
        cleanupGallery();
      });
  }

  function cleanupGallery() {
    if (!gallery.children.length) gallery.remove();
  }
}
