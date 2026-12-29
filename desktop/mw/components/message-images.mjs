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

// 统一的会话图片水合：data: 直接显示；本机路径 / 在线地址走 mwAgentSessionImage 由 Hub 读取并回 dataUrl。
// 模块级成功缓存 + 在途去重，避免消息重绘、meta 画廊与正文路径画廊对同一文件重复 RPC 或闪烁。
const imageDataCache = new Map(); // sessionId|src -> dataUrl
const imageInflight = new Map();  // key -> Promise<dataUrl>

function imageCacheKey(sessionId, src) { return `${sessionId || ''}|${src}`; }

export function fetchSessionImage(src, sessionId) {
  const key = imageCacheKey(sessionId, src);
  if (imageDataCache.has(key)) return Promise.resolve(imageDataCache.get(key));
  if (imageInflight.has(key)) return imageInflight.get(key);
  const task = call('mwAgentSessionImage', { src, sessionId })
    .then(res => {
      const dataUrl = res?.dataUrl || '';
      if (!SAFE_DATA_IMG.test(dataUrl)) throw new Error('图片数据无效');
      imageDataCache.set(key, dataUrl);
      return dataUrl;
    })
    .finally(() => imageInflight.delete(key));
  imageInflight.set(key, task);
  return task;
}

function imageErrorText(src, err) {
  const base = String(src || '').split('/').pop() || String(src || '').slice(0, 40);
  const name = base.length > 32 ? base.slice(0, 32) + '…' : base;
  return {
    text: `图片未显示：${name}（文件已清理或不可读取）`,
    title: String(err?.message || err || '') + '\n' + src,
  };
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
    const key = imageCacheKey(sessionId, src);
    if (imageDataCache.has(key)) {
      slot.replaceWith(makeZoomableImg(imageDataCache.get(key), alt || src));
      continue;
    }
    const wrap = make('span', '', 'mw-md-image-pending');
    wrap.textContent = '加载图片中…';
    slot.replaceWith(wrap);
    fetchSessionImage(src, sessionId)
      .then(dataUrl => {
        if (wrap.isConnected) wrap.replaceWith(makeZoomableImg(dataUrl, alt || src));
      })
      .catch(err => {
        if (!wrap.isConnected) return;
        wrap.className = 'mw-md-image-error';
        const { text, title } = imageErrorText(src, err);
        wrap.textContent = text;
        wrap.title = title;
      });
  }
}

function normalizeImageItem(it) {
  if (typeof it === 'string') return { src: it, name: '', mime: '' };
  if (!it || typeof it !== 'object') return null;
  return { src: String(it.src || ''), name: it.name || '', mime: it.mime || '' };
}

/**
 * 渲染 meta.images 画廊：data: 内联图直接显示；本机绝对/相对路径（例如手机上传到
 * ~/.compere/mobile-uploads 的图片）通过 mwAgentSessionImage 水合，避免被 data: 白名单静默丢弃。
 * scope 为消息内容容器，异步落地时与正文路径画廊按最终 dataUrl 双向去重。
 */
export function renderMessageImages(images, sessionId = '', scope = null) {
  if (!Array.isArray(images) || !images.length) return null;
  const items = images.map(normalizeImageItem).filter(it => it && it.src).slice(0, 9);
  if (!items.length) return null;
  const wrap = make('div', '', 'mw-message-image-gallery mw-meta-image-gallery');
  items.forEach((item, i) => {
    const alt = item.name || item.mime || `图片 #${i + 1}`;
    if (SAFE_DATA_IMG.test(item.src)) {
      wrap.append(makeZoomableImg(item.src, alt));
      return;
    }
    const pending = make('span', '', 'mw-md-image-pending');
    pending.textContent = '加载图片中…';
    wrap.append(pending);
    fetchSessionImage(item.src, sessionId)
      .then(dataUrl => {
        if (!pending.isConnected) return;
        const live = scope?.querySelectorAll?.('img.mw-md-image');
        if (live && [...live].some(im => im.src === dataUrl)) { pending.remove(); return; }
        pending.replaceWith(makeZoomableImg(dataUrl, alt));
      })
      .catch(err => {
        if (!pending.isConnected) return;
        pending.className = 'mw-md-image-error';
        const { text, title } = imageErrorText(item.name || item.src, err);
        pending.textContent = text;
        pending.title = title;
      });
  });
  return wrap;
}


/**
 * 在消息容器底部渲染文本中提取出的图片路径预览；与已有画廊按最终 dataUrl 去重。
 * 绝对/带目录路径加载失败显示占位提示；纯文件名候选找不到时静默忽略（避免噪音）。
 */
export function hydratePathImages(container, paths, sessionId, existingGallery = null) {
  if (!Array.isArray(paths) || !paths.length) return;
  const seen = new Set();
  existingGallery?.querySelectorAll('img.mw-md-image')?.forEach(im => { if (im.src) seen.add(im.src); });
  const gallery = make('div', '', 'mw-message-image-gallery mw-path-image-gallery');
  container.append(gallery);

  for (const src of paths) {
    const key = imageCacheKey(sessionId, src);
    if (imageDataCache.has(key)) {
      const cached = imageDataCache.get(key);
      if (!seen.has(cached)) { seen.add(cached); gallery.append(makeZoomableImg(cached, src.split('/').pop() || src)); }
      continue;
    }
    const wrapSpan = make('span', '', 'mw-md-image-pending');
    wrapSpan.textContent = '加载图片中…';
    gallery.append(wrapSpan);
    fetchSessionImage(src, sessionId)
      .then(dataUrl => {
        const live = new Set([...container.querySelectorAll('img.mw-md-image')].map(im => im.src));
        if (seen.has(dataUrl) || live.has(dataUrl) || !wrapSpan.isConnected) {
          if (wrapSpan.isConnected) wrapSpan.remove();
        } else {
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
          const { text } = imageErrorText(src, null);
          wrapSpan.textContent = text;
          wrapSpan.title = src;
        }
        cleanupGallery();
      });
  }

  function cleanupGallery() {
    if (!gallery.children.length) gallery.remove();
  }
}
