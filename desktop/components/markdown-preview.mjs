import MarkdownIt from 'markdown-it';

/**
 * 判断链接目标本身是否是图片（支持常见光栅/SVG 后缀、火山/字节图片处理的 ~tplv 与 OSS 图片参数、data:image）。
 * 仅会话消息（imageSlot=true）把这类链接渲染成图片预览槽，编辑器预览行为不变。
 */
export function isImageLinkSource(src) {
  const raw = String(src || '').trim();
  if (!raw || /^(?:javascript|vbscript|mailto|tel):/i.test(raw)) return false;
  if (/^data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,/i.test(raw)) return true;
  const base = raw.split(/[?#]/)[0];
  let decoded = base;
  try { decoded = decodeURIComponent(base); } catch {}
  return /\.(?:png|jpe?g|webp|gif|svg)$/i.test(decoded) || /\.(?:png|jpe?g|webp|gif|svg)~[^/]*$/i.test(decoded);
}

function createPreview(options = {}, { imageSlot = false } = {}) {
  const preview = new MarkdownIt({ html: false, ...options });
  preview.renderer.rules.link_open = (tokens, idx) => {
    if (imageSlot) {
      const href = tokens[idx]?.attrGet('href') || '';
      const label = String(tokens[idx + 1]?.content || '').trim();
      if (isImageLinkSource(href) || /^(?:image|screenshot|photo|picture|图片|截图)$/i.test(label)) {
        return `<span class="mw-md-image-slot" data-image-src="${preview.utils.escapeHtml(href)}">图片：`;
      }
    }
    return '<span class="markdown-preview-link">';
  };
  preview.renderer.rules.link_close = () => '</span>';
  preview.renderer.rules.image = (tokens, index) => {
    const token = tokens[index];
    if (!imageSlot) return '<span>' + preview.utils.escapeHtml('图片：' + token.content) + '</span>';
    // 会话消息仅输出转义后的占位槽，由 message-images.mjs 经安全加载器换成 data: 图片，HTML 字符串本身不含 <img>
    const src = token.attrGet('src') || '';
    return `<span class="mw-md-image-slot" data-image-src="${preview.utils.escapeHtml(src)}">图片：${preview.utils.escapeHtml(token.content || '')}</span>`;
  };
  return preview;
}

const preview = createPreview();
const messagePreview = createPreview({ breaks: true }, { imageSlot: true });

export const renderMarkdownPreview = text => preview.render(text ?? '');
export const renderMarkdownMessage = text => messagePreview.render(text ?? '');
