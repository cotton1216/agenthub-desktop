import MarkdownIt from 'markdown-it';

function createPreview(options = {}, { imageSlot = false } = {}) {
  const preview = new MarkdownIt({ html: false, ...options });
  preview.renderer.rules.link_open = () => '<span class="markdown-preview-link">';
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
